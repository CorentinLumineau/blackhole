import * as fs from 'fs';
import * as path from 'path';
import { closedIssues } from './campaign-status/merged.ts';
import { oneLine } from './campaign-status/owner-gate.ts';
import { isSameRepoKey } from './campaign-status/queue.ts';
import type { QueueJson } from './campaign-status/types.ts';
import { runGhApiRestJson } from './forge-adapter/cli.ts';
import type { ForgePr, ForgeType } from './forge-adapter/types.ts';
import { readJsonFile, writeJsonAtomic } from './fs.ts';
import { ignoredChecksFromConfig, isIgnoredCheck } from './merge-gate/ci-verdict.ts';
import { median } from './review-noise-report.ts';

// How long each merged pull request of a campaign had CI queued or running, read from the forge's
// run records and cached in `.blackhole/agent-wait.json` (`schemas/agent-wait.json`). A wait that
// could not be read is null with a reason, never 0.

export const AGENT_WAIT_FILE = 'agent-wait.json';
export const AGENT_WAIT_SCHEMA_VERSION = 1;
export const AGENT_WAIT_SOURCE = 'github-actions-runs';
export const MAX_PRS_PER_SYNC = 10;
export const MAX_RUN_PAGES = 5;
const RUNS_PER_PAGE = 100;
const COUNTED_EVENTS = ['push', 'pull_request'];
const DAY_MS = 24 * 60 * 60 * 1000;
const SUMMARY_WINDOW_MS = 7 * DAY_MS;

export type AgentWaitReason = 'no_ci_runs' | 'forge_not_read' | 'fork_head' | 'truncated' | 'unfinished_runs';

export type Wait = { heads: number; agent_wait_ms: number | null; reason: AgentWaitReason | null };

export type AgentWaitReading = Wait & { issue: number; pr: number; merged_at: string; source: typeof AGENT_WAIT_SOURCE };

export type WorkflowRun = {
  name: string;
  head_branch: string | null;
  head_sha: string;
  event: string;
  status: string;
  created_at: string;
  run_started_at: string;
  updated_at: string;
  run_attempt: number;
};

export type RunQuery = { branch: string; from: string | null; to: string };
export type RunList = { runs: WorkflowRun[]; truncated: boolean };
export type ReadRuns = (query: RunQuery) => RunList | Promise<RunList>;

/** The runs of one branch from GitHub's REST API; `truncated` when the last page read was still full. */
export const githubRunReader =
  (repo: string, get: (endpoint: string) => unknown = (endpoint) => runGhApiRestJson('GET', endpoint)): ReadRuns =>
  ({ branch, from, to }) => {
    const created = from ? `${from}..${to}` : `<=${to}`;
    const query = `branch=${encodeURIComponent(branch)}&created=${encodeURIComponent(created)}&per_page=${RUNS_PER_PAGE}`;
    const runs: WorkflowRun[] = [];
    for (let page = 1; page <= MAX_RUN_PAGES; page++) {
      const rows = (get(`repos/${repo}/actions/runs?${query}&page=${page}`) as { workflow_runs?: unknown } | null)?.workflow_runs;
      if (!Array.isArray(rows)) throw new Error('forge answer has no "workflow_runs" list');
      runs.push(...(rows as WorkflowRun[]));
      if (rows.length < RUNS_PER_PAGE) return { runs, truncated: false };
    }
    return { runs, truncated: true };
  };

const unread = (reason: AgentWaitReason, heads = 0): Wait => ({ heads, agent_wait_ms: null, reason });

/** Total length of the union of the intervals, so that time shared by two runs counts once. */
const unionMs = (intervals: Array<[number, number]>): number => {
  let total = 0;
  let covered = -Infinity;
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (end <= covered) continue;
    total += end - Math.max(start, covered);
    covered = end;
  }
  return total;
};

/**
 * The wait of one merged pull request. A run starts when it was created, so that time queued for a
 * runner counts; a re-run starts with its attempt, so that the gap before it does not.
 */
export function measureWait(pr: Pick<ForgePr, 'headRefName' | 'createdAt' | 'mergedAt'>, runs: WorkflowRun[], ignored: readonly string[] = []): Wait {
  const from = pr.createdAt ? Date.parse(pr.createdAt) : -Infinity;
  const to = Date.parse(pr.mergedAt as string);
  const startOf = (run: WorkflowRun): number => Date.parse(run.run_attempt > 1 ? run.run_started_at : run.created_at);
  const counted = runs.filter(
    (run) =>
      run.head_branch === pr.headRefName &&
      COUNTED_EVENTS.includes(run.event) &&
      Date.parse(run.created_at) >= from &&
      startOf(run) <= to &&
      !isIgnoredCheck(run.name, ignored),
  );
  if (counted.length === 0) return unread('no_ci_runs');
  const heads = new Set(counted.map((run) => run.head_sha)).size;
  if (counted.some((run) => run.status !== 'completed')) return unread('unfinished_runs', heads);
  return { heads, agent_wait_ms: unionMs(counted.map((run) => [startOf(run), Date.parse(run.updated_at)])), reason: null };
}

async function waitOf(pr: ForgePr, forge: ForgeType, ignored: readonly string[], readRuns: ReadRuns): Promise<Wait> {
  if (forge !== 'github') return unread('forge_not_read');
  if (pr.headRepoIsFork) return unread('fork_head');
  const { runs, truncated } = await readRuns({ branch: pr.headRefName, from: pr.createdAt ?? null, to: pr.mergedAt as string });
  return truncated ? unread('truncated') : measureWait(pr, runs, ignored);
}

const readingKey = (issue: number, pr: number): string => `${issue}:${pr}`;

/**
 * The merged pull requests still to read, newest first: merged since the campaign started, linked to
 * an issue by a queue entry or a closing keyword, with an issue that has no reading yet.
 */
function pendingPrs(prs: ForgePr[], queue: QueueJson, known: ReadonlyMap<string, unknown>): Array<{ pr: ForgePr; issues: number[] }> {
  if (!queue.campaign_started_at) return [];
  const since = Date.parse(queue.campaign_started_at);
  const entries = Object.entries(queue.issues ?? {});
  return prs
    .filter((pr) => pr.mergedAt !== null && Date.parse(pr.mergedAt) >= since)
    .sort((a, b) => Date.parse(b.mergedAt as string) - Date.parse(a.mergedAt as string))
    .flatMap((pr) => {
      const linked = entries.filter(([key, entry]) => isSameRepoKey(key) && entry.pr === pr.number).map(([key]) => Number(key));
      const issues = [...new Set([...linked, ...closedIssues(pr.body)])].filter((issue) => !known.has(readingKey(issue, pr.number)));
      return issues.length ? [{ pr, issues }] : [];
    })
    .slice(0, MAX_PRS_PER_SYNC);
}

const isReading = (r: unknown): r is AgentWaitReading => {
  if (typeof r !== 'object' || r === null) return false;
  const { issue, pr, merged_at, agent_wait_ms } = r as Partial<AgentWaitReading>;
  return Number.isInteger(issue) && Number.isInteger(pr) && Number.isFinite(Date.parse(String(merged_at))) && (agent_wait_ms === null || Number.isFinite(agent_wait_ms));
};

/** The recorded readings, or null when the campaign has no record yet. Throws on a record that a summary would misread. */
export function readAgentWait(campaignDir: string): AgentWaitReading[] | null {
  const file = path.join(campaignDir, AGENT_WAIT_FILE);
  if (!fs.existsSync(file)) return null;
  const { readings } = readJsonFile(file, file) as { readings?: unknown };
  if (!Array.isArray(readings)) throw new Error(`${file}: no readings array; delete it to have it read again`);
  const bad = readings.findIndex((r) => !isReading(r));
  if (bad >= 0) throw new Error(`${file}: reading ${bad + 1} is malformed; delete the file to have it read again`);
  return readings as AgentWaitReading[];
}

export function writeAgentWait(campaignDir: string, readings: AgentWaitReading[]): void {
  const bad = readings.find((r) => (r.agent_wait_ms === null) === (r.reason === null));
  if (bad) throw new Error(`reading of #${bad.issue} / PR #${bad.pr} needs a number or a reason, not both`);
  writeJsonAtomic(path.join(campaignDir, AGENT_WAIT_FILE), { schema_version: AGENT_WAIT_SCHEMA_VERSION, readings }, { ensureDir: true, verifyReadBack: true, cleanupTmpOnError: true });
}

const messageOf = (error: unknown): string => oneLine(error instanceof Error ? error.message : String(error));

/**
 * Adds a reading for each pending pull request. Never throws: the record is a cache that the next
 * sync completes, so a failed read ends the reading of this one with one line on stderr. A pull request merged in the
 * day before `now` with a run still going is left for a later sync, which can read the finished run.
 */
export async function recordAgentWait({
  campaignDir,
  forge,
  prs,
  queue,
  config,
  now,
  readRuns,
}: {
  campaignDir: string;
  forge: ForgeType;
  prs: ForgePr[];
  queue: QueueJson;
  config: Record<string, unknown>;
  now: string;
  readRuns: ReadRuns;
}): Promise<void> {
  try {
    const ignored = ignoredChecksFromConfig(config);
    const readings = new Map<string, AgentWaitReading>((readAgentWait(campaignDir) ?? []).map((r): [string, AgentWaitReading] => [readingKey(r.issue, r.pr), r]));
    const before = readings.size;
    for (const { pr, issues } of pendingPrs(prs, queue, readings)) {
      let wait: Wait;
      try {
        wait = await waitOf(pr, forge, ignored, readRuns);
      } catch (error) {
        // The next one would fail for the same reason: a forge that is down, or a token that may not read runs.
        console.error(`forge-sync: CI runs of PR #${pr.number} not read, agent wait left to a later sync: ${messageOf(error)}`);
        break;
      }
      if (wait.reason === 'unfinished_runs' && Date.parse(now) - Date.parse(pr.mergedAt as string) < DAY_MS) continue;
      for (const issue of issues) {
        readings.set(readingKey(issue, pr.number), { issue, pr: pr.number, merged_at: pr.mergedAt as string, source: AGENT_WAIT_SOURCE, ...wait });
      }
    }
    if (readings.size > before) writeAgentWait(campaignDir, [...readings.values()]);
  } catch (error) {
    console.error(`forge-sync: agent wait not recorded: ${messageOf(error)}`);
  }
}

export type AgentWaitSummary = { median_ms: number | null; pull_requests: number; without_reading: number };

/** The median wait over the distinct pull requests merged in the window before `now`, 7 days by default. */
export function summarizeAgentWait(readings: AgentWaitReading[], now: string, windowMs = SUMMARY_WINDOW_MS): AgentWaitSummary {
  const since = Date.parse(now) - windowMs;
  const byPr = new Map<number, number | null>();
  for (const r of readings) {
    if (Date.parse(r.merged_at) >= since) byPr.set(r.pr, byPr.get(r.pr) ?? r.agent_wait_ms);
  }
  const waits = [...byPr.values()].filter((ms): ms is number => ms !== null).sort((a, b) => a - b);
  return { median_ms: median(waits), pull_requests: byPr.size, without_reading: byPr.size - waits.length };
}
