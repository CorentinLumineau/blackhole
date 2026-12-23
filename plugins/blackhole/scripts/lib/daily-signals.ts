import * as fs from 'fs';
import * as path from 'path';
import { runDocHealthSignal } from '../doc-health-signal.ts';
import { runWorkerContextReport } from '../worker-context-report.ts';
import { readJsonFile } from './fs.ts';
import { writeGovernanceActive } from './merge-gate/review-artifact.ts';
import { claudeConfigDir } from './rate-limit-cache.ts';
import { WORKER_CONTEXT_FILE } from './worker-context-report.ts';

// The signal files no playbook step can be trusted to refresh: the forge sync runs every turn, so it refreshes them.
// Each is advisory. A failure is one line on stderr, never a failed sync.

const DAY_MS = 24 * 60 * 60_000;
/** Two missed refreshes: from here on a reader says how old the signal is. */
export const SIGNAL_STALE_MS = 2 * DAY_MS;

export const DOC_HEALTH_FILE = 'doc-health.json';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const readSignal = (file: string): Record<string, unknown> | null => {
  try {
    const value = readJsonFile(file, file);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

/** A sync reads its clock before it writes, so an overlapping one may find a signal stamped shortly after its own `now`. */
const CLOCK_SLACK_MS = 60 * 60_000;

/** Milliseconds since `at`; infinite when it is no time, or lies clearly in the future of this clock. */
const ageOf = (at: unknown, now: number): number => {
  const age = now - Date.parse(typeof at === 'string' ? at : '');
  return age >= -CLOCK_SLACK_MS ? Math.max(age, 0) : Number.POSITIVE_INFINITY;
};

/** Why the figures of a `doc-health.json` cannot be taken as current; null when they can. */
export const docHealthStaleness = (signal: unknown, now: number): string | null => {
  if (!isRecord(signal)) return 'never recorded';
  const age = ageOf(signal.refreshed_at, now);
  const aged = Number.isFinite(age) ? `${Math.floor(age / DAY_MS)} days old` : 'of unknown age';
  if (typeof signal.lifecycle_debt !== 'number') return `incomplete, ${aged}`;
  return age > SIGNAL_STALE_MS ? aged : null;
};

/** Whether this checkout has a doc tree the signal is read from: the plugin's own, or a consumer's with docs governance on. */
const hasDocTree = (repoRoot: string, config: Record<string, unknown>): boolean =>
  fs.existsSync(path.join(repoRoot, 'documentation')) &&
  (fs.existsSync(path.join(repoRoot, 'scripts/checks/doc-health.check.ts')) || writeGovernanceActive(config.docs_governance as never));

/** The transcript directories of `checkout` and of the worktrees Claude Code keeps inside it, those that exist. */
export const transcriptDirs = (checkout: string, env: NodeJS.ProcessEnv = process.env): string[] => {
  const projects = path.join(claudeConfigDir(env), 'projects');
  const own = checkout.replace(/[^A-Za-z0-9]/g, '-');
  if (!fs.existsSync(projects)) return [];
  return fs
    .readdirSync(projects)
    .filter((name) => name === own || name.startsWith(`${own}--claude-worktrees-`))
    .map((name) => path.join(projects, name));
};

/** The folders the last record was read from, so one made by hand from another place keeps its workers, and this checkout's own. */
const workerSources = (record: Record<string, unknown> | null, own: string[]): string[] => {
  const recorded = Array.isArray(record?.transcripts) ? record.transcripts.filter((d): d is string => typeof d === 'string' && fs.statSync(d, { throwIfNoEntry: false })?.isDirectory() === true) : [];
  const all = [...new Set([...recorded, ...own])];
  // A folder inside another one would count its workers twice.
  return all.filter((dir) => !all.some((other) => dir.startsWith(other + path.sep)));
};

/**
 * Refreshes `doc-health.json` and `worker-context.json` when the recorded one is missing, incomplete or a day old. Another root's
 * `doc-health.json` stays with the command of `blackhole-state.md` § Doc-Health Signal, and no transcripts means no worker record.
 */
export function refreshDailySignals({
  campaignDir,
  config,
  now,
  env = process.env,
}: {
  campaignDir: string;
  config: Record<string, unknown>;
  now: string;
  env?: NodeJS.ProcessEnv;
}): void {
  const at = Date.parse(now);
  const dir = path.resolve(campaignDir);
  const repoRoot = path.dirname(dir);
  const isDue = (file: string, field: string, isWhole: (s: Record<string, unknown>) => boolean = () => true): boolean => {
    const signal = readSignal(path.join(dir, file));
    return signal === null || !isWhole(signal) || ageOf(signal[field], at) >= DAY_MS;
  };
  const attempt = (file: string, refresh: () => void): void => {
    try {
      refresh();
    } catch (error) {
      console.error(`forge-sync: ${file} not refreshed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  attempt(DOC_HEALTH_FILE, () => {
    // The signal script writes to `<root>/.blackhole`, so a campaign kept elsewhere has no file of its own here.
    if (path.basename(dir) !== '.blackhole' || !hasDocTree(repoRoot, config)) return;
    if (isDue(DOC_HEALTH_FILE, 'refreshed_at', (s) => typeof s.lifecycle_debt === 'number')) runDocHealthSignal(repoRoot);
  });
  attempt(WORKER_CONTEXT_FILE, () => {
    if (!isDue(WORKER_CONTEXT_FILE, 'recorded_at')) return;
    const transcripts = workerSources(readSignal(path.join(dir, WORKER_CONTEXT_FILE)), transcriptDirs(repoRoot, env));
    if (transcripts.length) runWorkerContextReport({ transcripts, campaignDir: dir, record: true });
  });
}
