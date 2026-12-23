// Usage: campaign-status.ts [--campaign-dir <dir>] [--no-gh] [--include-security-text]
//   config-summary [--campaign-dir <dir>]  print the resolved campaign config
//   --json   StatusReport JSON on stdout
//   --html [--out <path>]   self-contained page
//   --data <dir>   row files for the data dashboard
//   --db-batch <dir> [--versions <dir>]   the one batch of writes for the data dashboard
//   --stale-check   exit 1 and print the refresh command when state is newer than the last refresh
//   --record-refresh <file>   record the file mtime as the last refresh
//   --summary [--mode run|catchup] [--usage <json>] [--now <epoch s>] [--json] [--unattended] [--usage-file <path>] [--floor <pct>] [--weekly-target <pct>] [--five-hour-target <pct>] [--no-spawn-at <pct>] [--lane <name>] [--stop-workers-at <pct>] [--parallel-max <n>] [--merge-mode <immediate|gated-batch|leave-open>] [--scope-milestone <name>] [--scope-labels <a,b>] [--usage-budget <on|off>] [--kaizen <on|off>] [--staging <on|off>]   the launch summary
//   target [--stated <repo>] [--json]   resolve the target repository
//   activity [--window <days>d] [--json]   runs, agent time and pull requests per initiative (default 7d)
//   usage-caps --enabled <true|false> [--stop-workers-at <6-100>] [--target-at-reset <1-100|none>]
//   release-contract --answer <confirm|edit|keep> [--release-json <json>]
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readScope } from './forge-scope.ts';
import { defaultCampaignDir, parseStatusArgs } from './lib/campaign-status/cli.ts';
import { checkStale, recordRefresh, REFRESH_COMMAND } from './lib/campaign-status/stale-check.ts';
import { readLaneConfig } from './lib/lane.ts';
import { ownerGateLabelOf } from './lib/campaign-status/blocked-classes.ts';
import { formatDashboard, renderConfigSummary } from './lib/campaign-status/dashboard.ts';
import { buildBudgetPanel, givenBudgetPanel, readBudgetPanel, resolveBudgetSettings } from './lib/campaign-status/budget.ts';
import { adjustPacing, applyOverrides, floorBudget, readPacing, resolveCatchup } from './lib/catchup.ts';
import { DEFAULT_USAGE_BUDGET } from './lib/usage-budget.ts';
import { readDecisionEvents } from './lib/decision-events.ts';
import { buildDecisionJournal } from './lib/decision-journal.ts';
import { initiativeActivity, renderActivity, windowDays } from './lib/initiative-activity.ts';
import { readPendingDecisions } from './lib/campaign-status/pending-decisions.ts';
import {
  buildDocCarry,
  buildDocLifecycle,
  type DocCarryIssue,
  type DocCarryRead,
  type DocLifecycleRead,
  type PendingRead,
} from './lib/campaign-status/run-state.ts';
import { planArchive } from './lib/doc-curate.ts';
import { loadManifest, type Manifest } from './lib/carry-staged-artifacts.ts';
import { sweepStaged } from './lib/staged-promotion-sweep.ts';
import { writeGovernanceActive } from './lib/merge-gate/review-artifact.ts';
import { latestRoute, promisedRoutes } from './lib/route-artifacts.ts';
import { resolveHost, usageSourceFor } from './lib/usage-source.ts';
import {
  crossRepoBlockersOf,
  fetchForgeCounts,
  fetchMergedPrs,
  readOpenIssues,
  type OpenIssueRead,
} from './lib/campaign-status/forge.ts';
import { readPrLanding } from './lib/forge-adapter/pr-landing.ts';
import { DONE_STATUSES, isSameRepoKey } from './lib/campaign-status/queue.ts';
import { loadVersions, writeDbBatch, writeStatusData } from './lib/campaign-status/data.ts';
import { fetchPrSignals } from './lib/campaign-status/pr-signals.ts';
import { renderStatusHtml } from './lib/campaign-status/html.ts';
import { readPublishState, readStatusAlerts, statusPageEnabled } from './lib/campaign-status/staleness.ts';
import { releaseContractLine } from './lib/campaign-status/launch-config-rows.ts';
import { buildLaunchSummary, gateCards, renderLaunchSummary, usageCapsPatch, type CatchupInput } from './lib/campaign-status/launch-summary.ts';
import { proposedReleaseBlock, releaseContractPatch, type ReleaseContractAnswer } from './lib/campaign-status/launch-config-rows.ts';
import { readReleaseDiscovery, type ReleaseDiscovery } from './lib/release-discovery.ts';
import { readReleaseContract } from './lib/version-bump-model.ts';
import { resolveLaunchTarget, statedTargetMatches, targetCard, targetLine, type LaunchTarget } from './lib/campaign-status/launch-target.ts';
import { PEER_LEASE_MINUTES, type DetectResult } from './lib/peer-campaigns.ts';
import { readLaunchPeers } from './lib/campaign-status/launch-peers.ts';
import type { StatusArtifact, StatusPageInput } from './lib/campaign-status/status-page-row.ts';
import type { RateLimits } from './lib/rate-limit-cache.ts';
import { parseUsage } from './usage-budget.ts';
import { issuesPerPr } from './lib/campaign-status/issues-per-pr.ts';
import { readAgentWait, type AgentWaitReading } from './lib/agent-wait.ts';
import { buildStatusReport } from './lib/campaign-status/report.ts';
import { CampaignNotFoundError, loadCampaignState } from './lib/campaign-status/state.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { isForgeType, readOriginUrl, resolveForgeForRepo } from './lib/forge-detection.ts';
import { formatPaceLine, readLatestPaceRecord, readLatestScale } from './lib/pace-log.ts';
import { slotsByAccount } from './lib/worker-slots.ts';
import type { ParallelInput } from './lib/campaign-status/parallel-rows.ts';
import { liveAccountWindows, readUsageHistory, USAGE_HISTORY_FILE } from './lib/usage-history.ts';
import { forgeDeclaredCrossRepo } from './lib/pr-dependencies.ts';
import type { CatchupArgs, LaunchOverrides, StatusReport } from './lib/campaign-status/types.ts';
import { applyLaunchOverrides, effectiveConfig, launchRefusal, renderEffectiveConfig, type EffectiveConfig } from './lib/campaign-status/launch-overrides.ts';
import { pluginVersionWarning, readPluginVersion, readPluginVersionCheck } from './lib/plugin-drift.ts';
import { readPluginUpdateDetail } from './plugin-update-signal.ts';
import { readWorkerContext } from './lib/worker-context-report.ts';
import { projectIdentity } from './project-identity.ts';

const PLUGIN_ROOT = path.join(import.meta.dir, '..');

export { parseCheckpointFrontmatter } from './lib/campaign-status/checkpoint.ts';
export {
  computeWaves,
  countLedgerByStatus,
  discoveryFilings,
  DONE_STATUSES,
  groupIssuesByPhase,
  renderRouteChain,
} from './lib/campaign-status/queue.ts';
export { formatDashboard, formatScopeLabel, renderConfigSummary } from './lib/campaign-status/dashboard.ts';
export { fetchForgeCounts } from './lib/campaign-status/forge.ts';
export { loadCampaignState } from './lib/campaign-status/state.ts';
export { buildStatusReport } from './lib/campaign-status/report.ts';
export { escapeHtml, renderStatusHtml } from './lib/campaign-status/html.ts';
export { parseStatusArgs } from './lib/campaign-status/cli.ts';
export type {
  ReadyToMergeItem,
  CheckpointMeta,
  ConfigSummaryInput,
  ForgeCounts,
  LedgerFinding,
  LedgerJson,
  QueueIssue,
  QueueJson,
  Route,
  StatusArgs,
  StatusMode,
  StatusReport,
} from './lib/campaign-status/types.ts';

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

/** Queue issues not yet merged or closed: the ones a cross-repo dependency can still hold up. */
const openQueueIssues = (queue: { issues?: Record<string, { status?: string }> }): Set<number> =>
  new Set(
    Object.entries(queue.issues ?? {})
      .filter(([, i]) => !DONE_STATUSES.includes(i.status ?? ''))
      .map(([n]) => Number(n)),
  );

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
  const state = loadCampaignState(campaignDir);
  const { config, queue, ledger, checkpoint, checkpointBody } = state;
  const scope = readScope(config);
  const resolved = resolveForgeForRepo(path.dirname(path.resolve(campaignDir)), config.forge);
  const forgeType = resolved.ok ? resolved.forge : config.forge && isForgeType(config.forge) ? config.forge : 'github';
  const source = skipGh || !config.repo ? null : (adapter ?? createForgeAdapter({ repo: config.repo, forge: forgeType }));
  // One open-issue read per run, shared by the counts and the cross-repo blockers.
  const openIssues = source ? await readOpenIssues(source) : null;
  const forge = source && openIssues
    ? await fetchForgeCounts(scope, source, openIssues)
    : { openIssues: 0, openPrs: 0, ok: false, error: skipGh ? 'skipped' : 'no repo in config.json' };
  const prSignals = !summaryOnly && source && forge.ok ? await fetchPrSignals(source, boardPrs(queue, forge.openPrList)) : null;
  const merged = source && forge.ok ? await fetchMergedPrs(source) : null;
  const crossRepoBlockers = !summaryOnly && openIssues
    ? crossRepoBlockersOf(openIssues, openQueueIssues(queue), (repo, n) => readPrLanding(forgeType, repo, n), forgeDeclaredCrossRepo(queue.issues ?? {}))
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
    decisionJournal: buildDecisionJournal(campaignDir),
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
    docLifecycle: readDocLifecycle(campaignDir, config as Record<string, any>, queue, ledger, openIssues),
    parallel: readParallelInput(campaignDir, config as { catchup?: unknown }),
    workerContext: readWorkerContext(campaignDir),
    agentWait: readAgentWaitOrNull(campaignDir),
    includeSecurityText: opts?.includeSecurityText === true,
  });
  return { report, state, host, crossRepoBlockers };
}

/** The shipped status-page template's `bh-template-version`, or null when it cannot be read. */
export function readTemplateVersion(pluginRoot: string = path.join(import.meta.dir, '..')): number | null {
  try {
    const html = fs.readFileSync(path.join(pluginRoot, 'templates', 'status-dashboard', 'index.html'), 'utf-8');
    const match = /<meta name="bh-template-version" content="(\d+)">/.exec(html);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

type JsonReadResult =
  | { status: 'ok'; value: unknown }
  | { status: 'missing' }
  | { status: 'error'; error: string };

const readOptionalJson = (file: string): JsonReadResult => {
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
    const repoRoot = path.dirname(campaignDir);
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

function readDocHealthSummary(campaignDir: string): {
  doc_debt: 'yes' | 'no';
  lifecycle_debt: number;
  decision_log_silent_prs: number;
} | null {
  const read = readOptionalJson(path.join(campaignDir, 'doc-health.json'));
  const raw = read.status === 'ok' ? read.value : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if ((rec.doc_debt !== 'yes' && rec.doc_debt !== 'no') || typeof rec.lifecycle_debt !== 'number') return null;
  return {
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
): DocLifecycleRead {
  const docs = config.docs_governance;
  if (!writeGovernanceActive(docs)) return null;
  try {
    const repoRoot = path.dirname(campaignDir);
    const docsDir = path.join(repoRoot, 'documentation');
    if (!fs.existsSync(docsDir) || !fs.statSync(docsDir).isDirectory()) return null;
    const plan = planArchive(repoRoot);
    return buildDocLifecycle({
      enabled: true,
      archivable: plan.archivable.length,
      skipped: plan.skipped.length,
      task: findOpenDocLifecycleTask(queue, ledger, openIssues),
      docHealth: readDocHealthSummary(campaignDir),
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

/** The Status page row's inputs: config, host, `status-artifact.json` and the shipped template version. */
function readStatusPageInput(campaignDir: string, config: Parameters<typeof statusPageEnabled>[0], nowIso: string): StatusPageInput {
  const artifactRead = readOptionalJson(path.join(campaignDir, 'status-artifact.json'));
  const artifact =
    artifactRead.status === 'ok' && artifactRead.value && typeof artifactRead.value === 'object' && !Array.isArray(artifactRead.value)
      ? (artifactRead.value as StatusArtifact)
      : null;
  return {
    enabled: statusPageEnabled(config),
    publishExpected: readPublishState(campaignDir).publishExpected,
    artifact,
    artifactError: artifactRead.status === 'error' ? artifactRead.error : null,
    templateVersion: readTemplateVersion(),
    nowIso,
  };
}

/**
 * The launch gate's print-only mode: this invocation is `--unattended` (the scheduled catchup), or
 * the run context reports no question channel. Never config: not `decisions.mode` (ADR-059 D5), and
 * not a retired `sleep_mode` block, so a forgotten flag can never silently skip an interactive gate.
 */
function readPrintOnly(campaignDir: string, unattended: boolean): { printOnly: boolean; warning: string | null } {
  const runContextRead = readOptionalJson(path.join(campaignDir, 'run-context.json'));
  if (runContextRead.status === 'error') {
    return {
      printOnly: unattended,
      warning: `Corrupt run-context.json (${runContextRead.error}); could not read question channel.`,
    };
  }
  const route = (runContextRead.status === 'ok' && runContextRead.value ? runContextRead.value : {}) as { route?: { question_channel?: unknown } };
  return {
    printOnly: unattended || route.route?.question_channel === 'none',
    warning: null,
  };
}

/** The recent PR trailers and proposed bump for the Release contract row. Git that cannot be read never aborts the launch: the reason is a warning. */
function readDiscovery(repoRoot: string, config: Record<string, unknown>): { release?: ReleaseDiscovery; warning: string | null } {
  try {
    return { release: readReleaseDiscovery(repoRoot, readReleaseContract(config).versionBump.model), warning: null };
  } catch (error) {
    // Git puts the cause on its `fatal:` line, after the command that failed and before any advice.
    const lines = (error instanceof Error ? error.message : String(error)).split('\n');
    return { warning: `Release contract: no version bump is proposed (${lines.find((line) => line.startsWith('fatal')) ?? lines[0]})` };
  }
}

/**
 * `--summary`: the launch gate's 14 rows and question cards. The Budget row reads the same
 * `BudgetPanel` the status page shows: built from `--usage` (restricted to `usage_budget.windows`)
 * when given, else from the host's usage source at `--now`, as `report.budget` is.
 */
/**
 * The catchup launch inputs: the preset with this invocation's overrides applied, the pace reading
 * through the provider chain (`--usage-file` first), and the floor budget the Budget row judges by.
 * An invalid `catchup` block becomes `{ invalid }`, shown on the Pacing row; a bad override exits 2.
 */
function readCatchup(config: Record<string, unknown>, host: ReturnType<typeof resolveHost>, flags: CatchupArgs, nowS: number, historyPath: string) {
  let preset;
  try {
    preset = resolveCatchup(config);
  } catch (error) {
    return { input: { invalid: error instanceof Error ? error.message : String(error) } as CatchupInput, budget: null, pacing: null, preset: null };
  }
  try {
    preset = applyOverrides(preset, { floor_pct: flags.floorPct ?? undefined, weekly_target_pct: flags.weeklyTarget ?? undefined, five_hour_target_pct: flags.fiveHourTarget ?? undefined, no_spawn_at: flags.noSpawnAt ?? undefined, stop_workers_at: flags.stopWorkersAt ?? undefined, lane: flags.lane ?? undefined });
    const source = usageSourceFor(host, config, { usageFile: flags.usageFile ?? undefined, historyPath, recordHistory: false });
    const reading = source.read(nowS);
    const pacing = readPacing(source.report(nowS), preset, nowS);
    const floorPct = flags.floorPct ?? pacing.floor_pct;
    const settings = resolveBudgetSettings(config);
    const budget = floorBudget(settings.invalid === null ? settings.budget : DEFAULT_USAGE_BUDGET, preset, floorPct ?? 100);
    const panel = buildBudgetPanel({
      limits: reading.limits,
      reason: reading.reason,
      ageSeconds: 0,
      now: nowS,
      config,
      source: reading.source,
      budget,
      catchup: { floor: floorPct ?? 100, preset, parallelMax: flags.parallelMax },
    });
    const overridden = (['floorPct', 'weeklyTarget', 'fiveHourTarget', 'noSpawnAt', 'stopWorkersAt', 'lane', 'parallelMax'] as const)
      .filter((k) => flags[k] !== null)
      .map((k) => ({ floorPct: '--floor', weeklyTarget: '--weekly-target', fiveHourTarget: '--five-hour-target', noSpawnAt: '--no-spawn-at', stopWorkersAt: '--stop-workers-at', lane: '--lane', parallelMax: '--parallel-max' })[k]);
    return { input: { preset, floorPct, pacing, budget, overridden, parallelMax: flags.parallelMax } as CatchupInput, budget: panel, pacing: adjustPacing(pacing, floorPct), preset };
  } catch (error) {
    console.error(`status --summary: ${error instanceof Error ? error.message : String(error)}`);
    return process.exit(2);
  }
}

/**
 * Peer detection for the Peers row (ADR-057): the clone registry plus, unless `--no-gh`, the forge
 * leg for the issues this run takes next or has in flight. Undefined outside a git clone, so the row
 * shows the configured role; a detection that throws inside a clone fails closed as one unreadable record.
 */
async function readPeers(campaignDir: string, queue: QueueJson | undefined, config: unknown, skipGh: boolean): Promise<DetectResult | undefined> {
  try {
    const peers = await readLaunchPeers(campaignDir, queue, config, { skipForge: skipGh });
    for (const note of peers?.notes ?? []) console.error(`status --summary: ${note}`);
    return peers?.result;
  } catch (error) {
    console.error(`status --summary: peer detection failed: ${error instanceof Error ? error.message : String(error)}`);
    return { verdict: 'unknown', reach: 'clone', unreadable: 1, unreadable_files: ['(detection failed)'], peers: [] };
  }
}

/**
 * `--summary`: the launch gate's rows and question cards (14 for `run` and for
 * `--mode catchup`). The Budget row reads the same `BudgetPanel` the status page shows: built from
 * `--usage` (restricted to `usage_budget.windows`) when given, else from the host's usage source at
 * `--now`, as `report.budget` is. A catchup reads `--usage-file` through the same source chain.
 */
async function printLaunchSummary(
  campaignDir: string,
  skipGh: boolean,
  usageJson: string | null,
  now: number | null,
  asJson: boolean,
  catchupFlags: CatchupArgs | null,
  unattended: boolean,
  launchOverrides: LaunchOverrides | null,
) {
  let usage: RateLimits | null = null;
  if (usageJson !== null) {
    try {
      usage = parseUsage(usageJson);
    } catch (error) {
      console.error(`status --summary: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
  }
  const nowS = now ?? Math.floor(Date.now() / 1000);
  const nowIso = new Date(nowS * 1000).toISOString();
  let collected: Awaited<ReturnType<typeof collectStatusReport>>;
  try {
    collected = await collectStatusReport(campaignDir, skipGh, nowIso, undefined, { summaryOnly: true });
  } catch (error) {
    if (error instanceof CampaignNotFoundError) return console.log(error.message);
    throw error;
  }
  let config = collected.state.config as Record<string, unknown>;
  let effective: EffectiveConfig | null = null;
  if (launchOverrides) {
    // Headless run: overrides live in this copy only (config.json is never written), and a missing required setting stops the launch (exit 4).
    try {
      const applied = applyLaunchOverrides(config, launchOverrides);
      config = applied.config;
      effective = effectiveConfig(config, applied.overridden);
    } catch (error) {
      console.error(`status --summary: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
    const refusal = launchRefusal(config);
    if (refusal) {
      console.error(refusal);
      process.exit(4);
    }
  }
  const host = resolveHost(campaignDir, process.env);
  const catchup = catchupFlags ? readCatchup(config, host, catchupFlags, nowS, path.join(campaignDir, USAGE_HISTORY_FILE)) : null;
  const printOnlyState = readPrintOnly(campaignDir, unattended);
  const discovery = readDiscovery(path.dirname(path.resolve(campaignDir)), config);
  const rows = buildLaunchSummary({
    report: collected.report,
    config,
    budget: catchup?.budget ?? (usage ? givenBudgetPanel(usage, config, nowS) : readBudgetPanel(config, host, nowS, path.join(campaignDir, USAGE_HISTORY_FILE))),
    statusPage: readStatusPageInput(campaignDir, collected.state.config, nowIso),
    catchup: catchup?.input,
    peers: await readPeers(campaignDir, collected.state.heldQueue, config, skipGh),
    queue: collected.state.heldQueue,
    release: discovery.release,
    printOnly: printOnlyState.printOnly,
    accountWindows: liveAccountWindows(readUsageHistory(path.join(campaignDir, USAGE_HISTORY_FILE)), nowS, PEER_LEASE_MINUTES * 60).length,
  });
  const versionWarning = pluginVersionWarning(
    readPluginVersionCheck({ running: readPluginVersion(PLUGIN_ROOT), homeDir: os.homedir(), pluginName: projectIdentity.name }),
  );
  const pluginUpdateWarningLine = readPluginUpdateDetail(campaignDir);
  const repoRoot = path.dirname(path.resolve(campaignDir));
  const releaseLine = releaseContractLine(config, (rel) => fs.existsSync(path.join(repoRoot, rel)));
  const warnings = [versionWarning, pluginUpdateWarningLine, releaseLine, discovery.warning, printOnlyState.warning].filter((w): w is string => Boolean(w));
  const target = readLaunchTarget(campaignDir, collected.state.config.repo);
  if (asJson) {
    const pacing = catchup?.pacing ? { pacing: { ...catchup.pacing, preset: catchup.preset } } : {};
    const targetJson = { repo: target.repo, campaign_dir: target.campaignDir, source: target.source };
    const effectiveJson = effective ? { effective_config: effective } : {};
    console.log(JSON.stringify({ target: targetJson, rows, cards: gateCards(rows, { printOnly: printOnlyState.printOnly }), warnings, ...effectiveJson, ...pacing }, null, 2));
    return;
  }
  console.log(renderLaunchSummary(rows, warnings, target) + (effective ? `\n${renderEffectiveConfig(effective)}` : ''));
}

/** The resolved launch target: `config.json`'s `repo`, else the campaign's repository origin remote. */
function readLaunchTarget(campaignDir: string, configRepo: string | undefined): LaunchTarget {
  const absolute = path.resolve(campaignDir);
  return resolveLaunchTarget({ campaignDir: absolute, configRepo, originUrl: configRepo ? null : readOriginUrl(path.dirname(absolute)) });
}

const TARGET_USAGE = 'Usage: campaign-status.ts target [--stated <repo name, owner/repo or URL>] [--json] [--campaign-dir <dir>]';

/**
 * `target`: the first step of a `run` or `catchup` start, before any write (`launch-gate.md`
 * § Target check). Prints the resolved repository and campaign directory; reads `config.json` when
 * present and never needs a campaign. Exit 0: no stated target, or it names the resolved repository.
 * Exit 3: it names another one (the output carries the one Continue here / Stop question). Exit 2:
 * usage. Exit 1: `config.json` exists but cannot be read as JSON.
 */
function printTarget(argv: string[]): void {
  let flags: ReturnType<typeof parseFlags>;
  try {
    flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['stated', 'json', 'campaign-dir']);
    if (unknown.length > 0) throw new Error(`unknown flag ${unknown.map((k) => `--${k}`).join(', ')}. ${TARGET_USAGE}`);
    if (flags.stated !== undefined && (typeof flags.stated !== 'string' || flags.stated.trim() === '')) throw new Error(`--stated requires a repository. ${TARGET_USAGE}`);
    if (flags['campaign-dir'] !== undefined && typeof flags['campaign-dir'] !== 'string') throw new Error(`--campaign-dir requires a directory. ${TARGET_USAGE}`);
  } catch (error) {
    console.error(`status target: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const campaignDir = typeof flags['campaign-dir'] === 'string' ? path.resolve(flags['campaign-dir']) : defaultCampaignDir();
  const configPath = path.join(campaignDir, 'config.json');
  let config: { repo?: unknown } = {};
  try {
    if (fs.existsSync(configPath)) config = (readJsonFile(configPath, configPath) ?? {}) as { repo?: unknown };
  } catch (error) {
    console.error(`status target: ${configPath} is unreadable: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`);
    process.exit(1);
  }
  const target = readLaunchTarget(campaignDir, typeof config.repo === 'string' ? config.repo : undefined);
  const stated = typeof flags.stated === 'string' ? flags.stated.trim() : null;
  const mismatch = stated !== null && !statedTargetMatches(stated, target);
  if (flags.json === true) {
    const card = mismatch && stated !== null ? { card: targetCard(target, stated) } : {};
    console.log(JSON.stringify({ repo: target.repo, campaign_dir: target.campaignDir, source: target.source, stated, mismatch, ...card }, null, 2));
  } else {
    console.log(targetLine(target));
    if (mismatch) console.log(`Stated target ${stated} is not ${target.repo ?? 'a resolved repository'}: ask Continue here / Stop before any config write.`);
  }
  if (mismatch) process.exit(3);
}

const USAGE_CAPS_USAGE = 'Usage: campaign-status.ts usage-caps --enabled <true|false> [--stop-workers-at <6-100>] [--target-at-reset <1-100|none>] [--campaign-dir <dir>]';

/** `usage-caps`: print the `usage_budget` block the owner's Adjust answers produce; the caller writes it. Exits 2 on a bad answer. */
function printUsageCaps(argv: string[]): void {
  try {
    const flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['enabled', 'stop-workers-at', 'target-at-reset', 'campaign-dir']);
    if (unknown.length > 0) throw new Error(`unknown flag ${unknown.map((k) => `--${k}`).join(', ')}. ${USAGE_CAPS_USAGE}`);
    const num = (name: string): number | null => {
      const v = flags[name];
      if (v === undefined) return null;
      const n = typeof v === 'string' ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new Error(`--${name} requires a number. ${USAGE_CAPS_USAGE}`);
      return n;
    };
    if (flags.enabled !== 'true' && flags.enabled !== 'false') throw new Error(`--enabled requires true or false. ${USAGE_CAPS_USAGE}`);
    const target = flags['target-at-reset'] === 'none' ? null : flags['target-at-reset'] === undefined ? undefined : num('target-at-reset');
    const campaignDir = typeof flags['campaign-dir'] === 'string' ? path.resolve(flags['campaign-dir']) : path.join(process.cwd(), '.blackhole');
    const configPath = path.join(campaignDir, 'config.json');
    const config = readJsonFile(configPath, configPath) as { usage_budget?: Record<string, unknown> };
    console.log(JSON.stringify(usageCapsPatch({ enabled: flags.enabled === 'true', stopWorkersAt: num('stop-workers-at'), targetAtReset: target }, config.usage_budget ?? {}), null, 2));
  } catch (error) {
    console.error(`status usage-caps: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

const RELEASE_CONTRACT_USAGE = 'Usage: campaign-status.ts release-contract --answer <confirm|edit|keep> [--release-json <json object, edit only>] [--campaign-dir <dir>]';

/**
 * `release-contract`: write the owner's answer to the Release contract question into `config.json`
 * (confirm: the proposed block, edit: `--release-json`, keep: nothing). Every other key is kept.
 * Exits 2 on a bad answer, an invalid block or an already declared contract.
 */
function writeReleaseContract(argv: string[]): void {
  try {
    const flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['answer', 'release-json', 'campaign-dir']);
    if (unknown.length > 0) throw new Error(`unknown flag ${unknown.map((k) => `--${k}`).join(', ')}. ${RELEASE_CONTRACT_USAGE}`);
    if (flags.answer !== 'confirm' && flags.answer !== 'edit' && flags.answer !== 'keep') throw new Error(`--answer requires confirm, edit or keep. ${RELEASE_CONTRACT_USAGE}`);
    if (flags.answer === 'keep') return;
    const campaignDir = typeof flags['campaign-dir'] === 'string' ? path.resolve(flags['campaign-dir']) : path.join(process.cwd(), '.blackhole');
    const configPath = path.join(campaignDir, 'config.json');
    const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
    const contract = readReleaseContract(config);
    if (contract.declared) throw new Error('release is already declared: edit config.json directly');
    let answer: ReleaseContractAnswer;
    if (flags.answer === 'edit') {
      if (typeof flags['release-json'] !== 'string') throw new Error(`--answer edit requires --release-json. ${RELEASE_CONTRACT_USAGE}`);
      answer = { kind: 'edit', release: JSON.parse(flags['release-json']) as Record<string, unknown> };
    } else {
      answer = { kind: 'confirm' };
    }
    const model = contract.versionBump.model;
    const proposal = answer.kind === 'confirm' ? proposedReleaseBlock(model, readReleaseDiscovery(path.dirname(campaignDir), model)) : {};
    const release = releaseContractPatch(answer, proposal);
    if (release !== null) writeJsonAtomic(configPath, { ...config, release });
  } catch (error) {
    console.error(`status release-contract: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

const ACTIVITY_USAGE = 'Usage: campaign-status.ts activity [--window <days>d] [--json] [--campaign-dir <dir>]';

/** What each initiative cost and delivered lately, from the decision log alone: no forge call. */
function printActivity(argv: string[]): void {
  try {
    const flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['window', 'json', 'campaign-dir']);
    if (unknown.length) throw new Error(`unknown flag --${unknown[0]}. ${ACTIVITY_USAGE}`);
    const days = flags.window === undefined ? 7 : typeof flags.window === 'string' ? windowDays(flags.window) : null;
    if (days === null) throw new Error(`--window requires a number of days such as 7d. ${ACTIVITY_USAGE}`);
    if (flags.json !== undefined && flags.json !== true) throw new Error(`--json takes no value. ${ACTIVITY_USAGE}`);
    const stray = argv.find((arg, i) => !arg.startsWith('--') && !['--window', '--campaign-dir'].includes(argv[i - 1]));
    if (stray !== undefined) throw new Error(`unexpected argument ${stray}. ${ACTIVITY_USAGE}`);
    if (flags['campaign-dir'] === true) throw new Error(`--campaign-dir requires a directory. ${ACTIVITY_USAGE}`);
    const campaignDir = typeof flags['campaign-dir'] === 'string' ? path.resolve(flags['campaign-dir']) : defaultCampaignDir();
    const report = initiativeActivity(readDecisionEvents(campaignDir), days, new Date());
    console.log(flags.json === true ? JSON.stringify(report, null, 2) : renderActivity(report));
  } catch (error) {
    console.error(`status: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

async function main() {
  if (process.argv[2] === 'activity') return printActivity(process.argv.slice(3));
  if (process.argv[2] === 'release-contract') return writeReleaseContract(process.argv.slice(3));
  if (process.argv[2] === 'usage-caps') return printUsageCaps(process.argv.slice(3));
  if (process.argv[2] === 'target') return printTarget(process.argv.slice(3));
  let args: ReturnType<typeof parseStatusArgs>;
  try {
    args = parseStatusArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`status: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const { mode, campaignDir, skipGh, outPath, dataDir, dbBatchDir, versionsDir, usage, now, summaryJson, catchup, unattended, launchOverrides } = args;
  // The flag unlocks the local outputs only; the page, `--data` and `--db-batch` are published surfaces and always withhold.
  const includeSecurityText = parseFlags(process.argv.slice(2))['include-security-text'] === true && (mode === 'json' || mode === 'dashboard');

  // Both modes answer from the filesystem alone: no forge call, no report build.
  if (mode === 'stale-check') {
    const result = checkStale(campaignDir);
    if (result.disabled) {
      console.log(result.reason);
      return;
    }
    if (!result.stale) return;
    console.log(`${result.reason}\nRefresh: ${REFRESH_COMMAND} (see status-page.md § Refresh procedure)`);
    process.exit(1);
  }
  if (mode === 'record-refresh') {
    try {
      console.log(`status refresh recorded: ${recordRefresh(campaignDir, args.recordRefreshFile as string)}`);
    } catch (error) {
      console.error(`status: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
    return;
  }

  if (mode === 'summary') return printLaunchSummary(campaignDir, skipGh, usage, now, summaryJson, catchup, unattended, launchOverrides);

  if (mode === 'config-summary') {
    // The routine-resume confirmation gate (coordinator.md § Bootstrap preflight) prints only
    // this — no forge call, no queue/ledger rendering.
    let config: ReturnType<typeof loadCampaignState>['config'];
    try {
      config = loadCampaignState(campaignDir).config;
    } catch (error) {
      if (error instanceof CampaignNotFoundError) return console.log(error.message);
      throw error;
    }
    console.log(renderConfigSummary(config));
    return;
  }

  let collected: Awaited<ReturnType<typeof collectStatusReport>>;
  try {
    collected = await collectStatusReport(campaignDir, skipGh, undefined, undefined, { includeSecurityText });
  } catch (error) {
    // "No campaign here" is a normal, expected state (fresh checkout, wrong --campaign-dir) —
    // print the message and exit 0 (falling off main() already does; no process.exit needed).
    // Anything else (e.g. a corrupt config.json) rethrows uncaught, preserving today's
    // crash-with-stack-trace behavior — AC 2 requires the two cases stay distinguishable.
    if (error instanceof CampaignNotFoundError) {
      console.log(error.message);
      return;
    }
    throw error;
  }
  const { report, state, host, crossRepoBlockers } = collected;

  if (mode === 'json' || mode === 'html' || mode === 'data' || mode === 'db-batch') {
    // stdout carries the JSON, the page path or the row files, so the loud lines go to stderr.
    if (mode !== 'json') for (const alert of report.alerts) console.error(alert.message);
    if (mode === 'json') {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (mode === 'data') {
      for (const file of writeStatusData(dataDir as string, report)) console.log(file);
      return;
    }
    if (mode === 'db-batch') {
      try {
        console.log(writeDbBatch(dbBatchDir as string, report, versionsDir ? loadVersions(versionsDir) : { docs: {} }));
      } catch (error) {
        console.error(`status: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
      }
      return;
    }
    const target = outPath ?? path.join(campaignDir, '.tmp', 'status.html');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}.tmp`, renderStatusHtml(report));
    fs.renameSync(`${target}.tmp`, target);
    console.log(target);
    return;
  }

  const dashboard = formatDashboard({
    scope: readScope(state.config),
    checkpoint: state.checkpoint,
    queue: state.queue,
    ledger: state.ledger,
    forge: report.forge,
    checkpointBody: state.checkpointBody,
    view: report,
    crossRepoBlockers,
    lane: readLaneConfig(state.config as { catchup?: unknown }).lane,
    ownerGateLabel: ownerGateLabelOf(state.config),
    includeSecurityText,
  });

  for (const alert of readStatusAlerts(campaignDir, state, report.generated_at)) console.log(alert.message);
  console.log(dashboard);
  if (host.pace) console.log(host.pace);
}

if (import.meta.main) {
  await main();
}
