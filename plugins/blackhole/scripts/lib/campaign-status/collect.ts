import * as fs from 'fs';
import * as path from 'path';
import { readScope } from '../../forge-scope.ts';
import { awaitsAcceptance, isUnacceptedText } from '../author-trust.ts';
import { readLaneConfig } from '../lane.ts';
import { readBudgetPanel } from './budget.ts';
import { buildDecisionJournal } from '../decision-journal.ts';
import { readPendingDecisions } from './pending-decisions.ts';
import { buildDocCarry, buildDocLifecycle, type DocCarryIssue, type DocCarryRead, type DocLifecycleRead, type PendingRead } from './run-state.ts';
import { planArchive } from '../doc-curate.ts';
import { loadManifest, type Manifest } from '../carry-staged-artifacts.ts';
import { sweepStaged } from '../staged-promotion-sweep.ts';
import { writeGovernanceActive } from '../merge-gate/review-artifact.ts';
import { latestRoute, promisedRoutes } from '../route-artifacts.ts';
import { resolveHost } from '../usage-source.ts';
import { crossRepoBlockersOf, fetchForgeCounts, fetchMergedPrs, readOpenIssues, type OpenIssueRead } from './forge.ts';
import { prRowFetcher, readPrLanding } from '../forge-adapter/pr-landing.ts';
import { DONE_STATUSES, isSameRepoKey } from './queue.ts';
import { fetchPrSignals } from './pr-signals.ts';
import { readPublishState } from './staleness.ts';
import { issuesPerPr } from './issues-per-pr.ts';
import { readAgentWait, type AgentWaitReading } from '../agent-wait.ts';
import { buildStatusReport } from './report.ts';
import { withDesignAnswers } from '../design-approval.ts';
import { loadCampaignState } from './state.ts';
import { readJsonFile } from '../fs.ts';
import type { ForgeAdapter } from '../forge-adapter/types.ts';
import { isForgeType, resolveForgeForRepo } from '../forge-detection.ts';
import { formatPaceLine, readLatestPaceRecord, readLatestScale } from '../pace-log.ts';
import { slotsByAccount } from '../worker-slots.ts';
import type { ParallelInput } from './parallel-rows.ts';
import { USAGE_HISTORY_FILE } from '../usage-history.ts';
import { forgeDeclaredCrossRepo } from '../pr-dependencies.ts';
import { readPluginVersion } from '../plugin-drift.ts';
import { readPluginUpdateDetail } from '../../plugin-update-signal.ts';
import { readWorkerContext } from '../worker-context-report.ts';
import { DOC_HEALTH_FILE, docHealthStaleness } from '../daily-signals.ts';
import type { DocHealthSummary, LedgerJson, QueueIssue, QueueJson, StatusReport } from './types.ts';

/** The plugin (or checkout) the running script ships in. */
export const PLUGIN_ROOT = path.join(import.meta.dir, '..', '..', '..');

// Pace line, read once and shared by the text dashboard and the report modes.
function readHostLines(campaignDir: string): { pace: string | null } {
  const latestPace = readLatestPaceRecord(path.join(campaignDir, 'pace-log.jsonl'));
  return { pace: latestPace ? formatPaceLine(latestPace) : null };
}

/** The recorded CI waits. The record is a cache: one that cannot be read is said on stderr and stops nothing. */
function readAgentWaitOrNull(campaignDir: string): AgentWaitReading[] | null {
  try {
    return readAgentWait(campaignDir);
  } catch (error) {
    console.error(`status: CI wait not read: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** What the Run panel says on parallel work. A slot dir that cannot be read is said on its row and stops nothing. */
function readParallelInput(campaignDir: string, config: { catchup?: unknown }): ParallelInput {
  const scale = readLatestScale(path.join(campaignDir, 'pace-log.jsonl'));
  const read = { scale: scale && { target: scale.target, live: scale.live, direction: scale.direction, limited_by: scale.limited_by, reason: scale.reason, at: scale.at }, lane: readLaneConfig(config).lane };
  try {
    return { ...read, slots: slotsByAccount(), slotsError: null };
  } catch (error) {
    return { ...read, slots: [], slotsError: (error as NodeJS.ErrnoException).code ?? 'not a slot file' };
  }
}

/** The open PRs the board shows: those queue entries name while in flight, then the ones no entry names. */
const boardPrs = (queue: { issues?: Record<string, { status?: string; pr?: number | null }> }, openPrList: Array<{ number: number }> | undefined): number[] => {
  const open = new Set((openPrList ?? []).map((p) => p.number));
  const named = Object.values(queue.issues ?? {}).filter((i) => i.status === 'in-flight' && i.pr != null).map((i) => i.pr as number);
  return [...new Set([...named.filter((n) => open.has(n)), ...open])];
};

/** Queue issues not yet merged or closed: the ones a cross-repo dependency can still hold up. One whose text the owner has not accepted states none. */
const openQueueIssues = (queue: Pick<QueueJson, 'issues'>, open: OpenIssueRead): Set<number> => {
  const rows = new Map(open.ok ? open.issues.map((i) => [i.number, i] as const) : []);
  const isHeld = (n: number, entry: QueueIssue): boolean => {
    const row = rows.get(n);
    return awaitsAcceptance(entry) || (row !== undefined && isUnacceptedText(entry, row));
  };
  return new Set(
    Object.entries(queue.issues ?? {})
      .filter(([n, i]) => !DONE_STATUSES.includes(i.status ?? '') && !isHeld(Number(n), i))
      .map(([n]) => Number(n)),
  );
};

/** `withDesignAnswers`, except that an unreadable decisions file leaves the queue's own notes: a status view still prints. */
const designNotes = (campaignDir: string, queue: QueueJson): QueueJson => {
  try {
    return withDesignAnswers(campaignDir, queue);
  } catch (error) {
    console.error(`status: design answers not read: ${error instanceof Error ? error.message : String(error)}`);
    return queue;
  }
};

/**
 * Loads the campaign and builds the one `StatusReport` every mode prints. `skipGh` makes no forge
 * call at all; otherwise, through the adapter of the configured forge (GitHub, Gitea or GitLab),
 * the forge counts, then the review/CI/conflict signal of each open PR the board shows
 * (`PR_SIGNAL_CAP` at most) and the merged PRs, are read. `adapter` replaces the configured forge's
 * own, for a test.
 */
export async function collectStatusReport(
  campaignDir: string,
  skipGh: boolean,
  generatedAt: string = new Date().toISOString(),
  adapter?: ForgeAdapter,
  opts?: { summaryOnly?: boolean; includeSecurityText?: boolean },
): Promise<{
  report: StatusReport;
  state: ReturnType<typeof loadCampaignState>;
  host: { pace: string | null };
  /** Unmet cross-repo dependencies of open queue issues; undefined when the forge was not read. */
  crossRepoBlockers?: ReturnType<typeof crossRepoBlockersOf>;
}> {
  const summaryOnly = opts?.summaryOnly === true;
  const loaded = loadCampaignState(campaignDir);
  const state = { ...loaded, queue: designNotes(campaignDir, loaded.queue) };
  const { config, queue, ledger, checkpoint, checkpointBody } = state;
  const scope = readScope(config);
  const checkout = path.dirname(path.resolve(campaignDir));
  const resolved = resolveForgeForRepo(checkout, config.forge);
  const forgeType = resolved.ok ? resolved.forge : config.forge && isForgeType(config.forge) ? config.forge : 'github';
  // Loaded only for a forge read, so `--no-gh` starts without the adapters.
  const source = skipGh || !config.repo ? null : (adapter ?? (await import('../forge-adapter/index.ts')).createForgeAdapter({ repo: config.repo, forge: forgeType, checkout }));
  // One open-issue read per run, shared by the counts and the cross-repo blockers.
  const openIssues = source ? await readOpenIssues(source) : null;
  const forge = source && openIssues
    ? await fetchForgeCounts(scope, source, openIssues)
    : { openIssues: 0, openPrs: 0, ok: false, error: skipGh ? 'skipped' : 'no repo in config.json' };
  const prSignals = !summaryOnly && source && forge.ok ? await fetchPrSignals(source, boardPrs(queue, forge.openPrList)) : null;
  const merged = source && forge.ok ? await fetchMergedPrs(source, Date.parse(generatedAt)) : null;
  const crossRepoBlockers = !summaryOnly && openIssues
    ? crossRepoBlockersOf(openIssues, openQueueIssues(queue, openIssues), (repo, n) => readPrLanding(forgeType, repo, n, prRowFetcher(checkout, config.repo)), forgeDeclaredCrossRepo(queue.issues ?? {}), forgeType)
    : undefined;
  const host = readHostLines(campaignDir);
  const runContextRead = readOptionalJson(path.join(campaignDir, 'run-context.json'));
  if (runContextRead.status === 'error') {
    console.error(`status: unreadable run-context.json: ${runContextRead.error}`);
  }
  const report = buildStatusReport({
    config,
    forgeWeb: resolved.ok ? { forge: resolved.forge, host: resolved.host } : undefined,
    queue,
    heldQueue: state.heldQueue,
    ledger,
    checkpoint,
    checkpointBody,
    forge,
    paceLine: host.pace,
    hostNotes: [],
    generatedAt,
    publish: readPublishState(campaignDir),
    decisionJournal: buildDecisionJournal(campaignDir, { includeSecurityText: opts?.includeSecurityText === true }),
    prSignals,
    mergedPrs: merged?.prs ?? null,
    issuesPerPr: issuesPerPr(merged, Date.parse(generatedAt)),
    openIssues,
    pluginVersion: readPluginVersion(PLUGIN_ROOT),
    pluginUpdateDetail: readPluginUpdateDetail(campaignDir),
    budget: summaryOnly ? undefined : readBudgetPanel(config as Record<string, unknown>, resolveHost(campaignDir, process.env), undefined, path.join(campaignDir, USAGE_HISTORY_FILE)),
    runContext: runContextRead.status === 'ok' ? runContextRead.value : null,
    pending: readPending(campaignDir),
    docCarry: readDocCarry(campaignDir, config as Record<string, any>, queue, ledger),
    docLifecycle: readDocLifecycle(campaignDir, config as Record<string, any>, queue, ledger, openIssues, Date.parse(generatedAt)),
    parallel: readParallelInput(campaignDir, config as { catchup?: unknown }),
    workerContext: readWorkerContext(campaignDir),
    agentWait: readAgentWaitOrNull(campaignDir),
    includeSecurityText: opts?.includeSecurityText === true,
  });
  return { report, state, host, crossRepoBlockers };
}

type JsonReadResult =
  | { status: 'ok'; value: unknown }
  | { status: 'missing' }
  | { status: 'error'; error: string };

export const readOptionalJson = (file: string): JsonReadResult => {
  if (!fs.existsSync(file)) return { status: 'missing' };
  try {
    return { status: 'ok', value: readJsonFile(file, file) };
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
};

/** Doc carry totals from each issue's route and `staged/<n>/manifest.json`; null when docs governance is off (gate as `route-artifacts.ts`). */
export function readDocCarry(campaignDir: string, config: Record<string, any>, queue: QueueJson, ledger: LedgerJson): DocCarryRead {
  const docs = config.docs_governance;
  if (!writeGovernanceActive(docs)) return null;
  try {
    const repoRoot = path.dirname(path.resolve(campaignDir));
    const issues: DocCarryIssue[] = [];
    const doneManifests: Array<{ issue: number; manifest: unknown }> = [];
    for (const [key, q] of Object.entries(queue.issues ?? {})) {
      if (!isSameRepoKey(key)) continue;
      const n = Number(key);
      const done = DONE_STATUSES.includes(q?.status ?? '');
      const route = latestRoute(ledger as never, queue as never, n);
      const base = { issue: n, done, phase: q?.phase, promised: route ? promisedRoutes(route) : [] };
      let manifest: Manifest | null = null;
      try {
        manifest = loadManifest(path.join(campaignDir, 'staged', key, 'manifest.json'));
      } catch {
        if (!done) issues.push({ ...base, manifest: null, unreadable: true });
        continue;
      }
      if (done && manifest) doneManifests.push({ issue: n, manifest });
      if (route === null && !manifest) {
        if (!done) issues.push({ ...base, manifest: null, unrouted: true });
        continue;
      }
      issues.push({ ...base, manifest });
    }
    const readFileOrNull = (rel: string): string | null => {
      try {
        return fs.readFileSync(path.resolve(repoRoot, rel), 'utf-8');
      } catch {
        return null;
      }
    };
    const sweepRows = doneManifests.length
      ? sweepStaged({
          manifests: doneManifests,
          queue: queue.issues ?? {},
          targetExists: (t) => fs.existsSync(path.join(repoRoot, t)),
          stagedPathExists: (s) => fs.existsSync(path.resolve(repoRoot, s)),
          readTarget: readFileOrNull,
          readStaged: readFileOrNull,
          repoRoot,
        })
      : [];
    const unpromotedMerged = sweepRows.filter((r) => r.state === 'unpromoted_merged').length;
    return buildDocCarry({
      enabled: true,
      issues,
      isCarried: (t) => fs.existsSync(path.join(repoRoot, t)),
      unpromotedMerged,
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const DOCS_LIFECYCLE_TITLE_PREFIX = 'docs-lifecycle: archive';

function findOpenDocLifecycleTask(
  queue: QueueJson,
  ledger: LedgerJson,
  openIssues?: OpenIssueRead | null,
): number | null {
  if (openIssues?.ok) {
    const forgeMatches = openIssues.issues
      .filter((i) => i.title.startsWith(DOCS_LIFECYCLE_TITLE_PREFIX))
      .map((i) => i.number)
      .sort((a, b) => a - b);
    return forgeMatches[0] ?? null;
  }

  const queueMatches = Object.entries(queue.issues ?? {})
    .filter(
      ([key, q]) =>
        isSameRepoKey(key) &&
        !DONE_STATUSES.includes(q?.status ?? '') &&
        (q?.title ?? '').startsWith(DOCS_LIFECYCLE_TITLE_PREFIX),
    )
    .map(([key]) => Number(key))
    .sort((a, b) => a - b);
  if (queueMatches.length > 0) return queueMatches[0];

  const ledgerMatches = (ledger.findings ?? [])
    .filter((f) => {
      if (f.deferred_to_issue == null) return false;
      if (f.status === 'resolved' || f.status === 'archived') return false;
      if (!(f.summary ?? '').includes(DOCS_LIFECYCLE_TITLE_PREFIX)) return false;
      const queued = queue.issues?.[String(f.deferred_to_issue)];
      return !queued || !DONE_STATUSES.includes(queued.status ?? '');
    })
    .map((f) => f.deferred_to_issue as number)
    .sort((a, b) => a - b);
  return ledgerMatches[0] ?? null;
}

function readDocHealthSummary(campaignDir: string, now: number): DocHealthSummary {
  const read = readOptionalJson(path.join(campaignDir, DOC_HEALTH_FILE));
  if (read.status === 'error') return { stale: 'unreadable' };
  const raw = read.status === 'ok' ? read.value : null;
  const stale = docHealthStaleness(raw, now);
  const rec = (raw ?? {}) as Record<string, unknown>;
  if ((rec.doc_debt !== 'yes' && rec.doc_debt !== 'no') || typeof rec.lifecycle_debt !== 'number') return { stale: stale ?? 'incomplete' };
  return {
    ...(stale ? { stale } : {}),
    doc_debt: rec.doc_debt,
    lifecycle_debt: rec.lifecycle_debt,
    decision_log_silent_prs: typeof rec.decision_log_silent_prs === 'number' ? rec.decision_log_silent_prs : 0,
  };
}

/**
 * Archivable deprecated-doc counts (`planArchive`), open `docs-lifecycle: archive` task, and synced
 * `.blackhole/doc-health.json` metrics; null when docs governance is off or
 * `documentation/` is absent.
 */
export function readDocLifecycle(
  campaignDir: string,
  config: Record<string, any>,
  queue: QueueJson,
  ledger: LedgerJson,
  openIssues?: OpenIssueRead | null,
  now = Date.now(),
): DocLifecycleRead {
  const docs = config.docs_governance;
  if (!writeGovernanceActive(docs)) return null;
  try {
    const repoRoot = path.dirname(path.resolve(campaignDir));
    const docsDir = path.join(repoRoot, 'documentation');
    if (!fs.existsSync(docsDir) || !fs.statSync(docsDir).isDirectory()) return null;
    const plan = planArchive(repoRoot);
    return buildDocLifecycle({
      enabled: true,
      archivable: plan.archivable.length,
      skipped: plan.skipped.length,
      task: findOpenDocLifecycleTask(queue, ledger, openIssues),
      docHealth: readDocHealthSummary(campaignDir, now),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** `pending-decisions.json` for the page: a malformed file is shown as unreadable, never as none parked. */
function readPending(campaignDir: string): PendingRead {
  try {
    return readPendingDecisions(campaignDir).decisions;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
