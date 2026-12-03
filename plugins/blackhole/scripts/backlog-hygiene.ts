import * as fs from 'fs';
import * as path from 'path';
import { readScope } from './forge-scope.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import {
  applyCloseProposals,
  closeCandidates,
  executeStaleClaimReleases,
  executeStrayPhaseCleanup,
  findStaleOwnClaims,
  findStrayPhaseLabels,
  parseCloseProposals,
  planCategoryLabels,
  readAppLabelMap,
  readBacklogHygieneConfig,
  type CloseCandidate,
  type CloseExecutionReport,
  type PlannedLabelUpdate,
  type StaleClaimCandidate,
} from './lib/backlog-hygiene.ts';
import { MERGED_PR_LIMIT } from './lib/campaign-status/forge.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { readLaneConfig } from './lib/lane.ts';
import { ISSUE_LIMIT } from './lib/pareto-score.ts';
import { peerClaims, type DetectResult } from './lib/peer-campaigns.ts';
import { detectForCampaign } from './peer-campaigns.ts';

// Backlog hygiene at bootstrap (`forge-sync.md` § Backlog hygiene, ADR-067):
//   run     release stale own-lane claims and add missing kind/* and app:* labels (plus optional --proposals-file)
//   detect  print {claims, candidates, labels} JSON for the orchestrator's classifier
//   close   gate and apply classifier proposals from --proposals-file <json>

const USAGE = [
  'Usage: bun run scripts/backlog-hygiene.ts run [--campaign-dir <dir>] [--lane <name>] [--dry-run] [--proposals-file <json>]',
  '       bun run scripts/backlog-hygiene.ts detect [--campaign-dir <dir>] [--lane <name>]',
  '       bun run scripts/backlog-hygiene.ts close --proposals-file <json> [--campaign-dir <dir>] [--dry-run]',
].join('\n');

type HygieneConfigJson = {
  repo?: string;
  forge?: string;
  scope_milestone?: string;
  scope_labels?: string[];
  catchup?: unknown;
  backlog_hygiene?: unknown;
  issue_labels?: unknown;
};

type LoadedContext = {
  config: HygieneConfigJson;
  queue: QueueJson | null;
  adapter: ForgeAdapter;
  lane: string | null;
  leaseHours: number;
  peers: Record<string, string>;
  peersUnreadable: boolean;
};

function loadContext(
  campaignDir: string,
  opts: { adapter?: ForgeAdapter; lane?: string; peers?: DetectResult | null } = {},
): LoadedContext {
  const configPath = path.join(campaignDir, 'config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error(`No ${configPath}: backlog-hygiene requires an existing campaign config.`);
  }
  const config = readJsonFile(configPath, configPath) as HygieneConfigJson;
  if (!opts.adapter && !config.repo) {
    throw new Error(`${configPath} has no "repo": the forge cannot be read.`);
  }
  const queuePath = path.join(campaignDir, 'queue.json');
  const queue = fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as QueueJson) : null;
  const laneConfig = readLaneConfig(config);
  const detected = opts.peers === undefined ? detectForCampaign(campaignDir) : opts.peers;
  return {
    config,
    queue,
    adapter: opts.adapter ?? adapterForCampaign(campaignDir, { repo: config.repo as string, forge: config.forge }),
    lane: opts.lane ?? laneConfig.lane,
    leaseHours: laneConfig.leaseHours,
    peers: peerClaims(detected?.peers ?? []),
    peersUnreadable: (detected?.unreadable ?? 0) > 0,
  };
}

export type ReportCounts = {
  released: number;
  closed: number;
  relabelled: number;
  held?: number;
  unresolved?: number;
  failed?: number;
  abortedReason?: string;
  appPassSkipped?: boolean;
};

/** Formats the single-line launch-summary hygiene report. */
export function formatReportLine(counts: ReportCounts): string {
  const base = `Backlog hygiene: released ${counts.released}, closed ${counts.closed}, relabelled ${counts.relabelled}, held ${counts.held ?? 0}, unresolved ${counts.unresolved ?? 0}`;
  const notes: string[] = [];
  if (counts.failed) notes.push(`failed ${counts.failed}`);
  if (counts.abortedReason) notes.push(`held: ${counts.abortedReason}`);
  if (counts.appPassSkipped) notes.push('app labels skipped: issue_labels.apps unset');
  return notes.length ? `${base}; ${notes.join('; ')}` : base;
}

export type DetectOutput = {
  claims: StaleClaimCandidate[];
  candidates: CloseCandidate[];
  labels: PlannedLabelUpdate[];
};

export type HygieneRunResult = {
  actions: string[];
  reportLine: string;
  failedCount: number;
};

type RunOptions = {
  adapter?: ForgeAdapter;
  now?: number;
  dryRun?: boolean;
  lane?: string;
  peers?: DetectResult | null;
  proposalsFile?: string;
};

/** Inspects stale claims, close candidates, and category labels without writing to the forge. */
export async function runDetect(campaignDir: string, opts: RunOptions = {}): Promise<DetectOutput> {
  const ctx = loadContext(campaignDir, opts);
  const hygiene = readBacklogHygieneConfig(ctx.config);
  if (!hygiene.enabled) return { claims: [], candidates: [], labels: [] };

  const appMap = readAppLabelMap(ctx.config);
  const scope = readScope(ctx.config);
  const [issues, prs] = await Promise.all([
    ctx.adapter.issueList({ state: 'open', limit: ISSUE_LIMIT }),
    ctx.adapter.prList({ state: 'all', limit: MERGED_PR_LIMIT }),
  ]);

  const stale = findStaleOwnClaims({
    issues,
    prs,
    queue: ctx.queue,
    lane: ctx.lane,
    leaseHours: ctx.leaseHours,
    now: opts.now ?? Date.now(),
    peerClaims: ctx.peers,
    peersUnreadable: ctx.peersUnreadable,
  });

  const candidates = closeCandidates({
    issues,
    prs,
    queue: ctx.queue,
    peerClaims: ctx.peers,
    scope,
    config: ctx.config,
  });

  const labels = planCategoryLabels(issues, appMap, scope);
  return { claims: stale.release, candidates, labels };
}

function appendCloseActions(actions: string[], closeReport: CloseExecutionReport, dryRun: boolean): void {
  for (const c of closeReport.closed) {
    actions.push(`${dryRun ? 'would close' : 'closed'} #${c.number} (${c.verdict})`);
  }
  for (const n of closeReport.proposed) {
    actions.push(`${dryRun ? 'would propose close for' : 'proposed close for'} #${n}`);
  }
  for (const r of closeReport.rejected) actions.push(`rejected #${r.number}: ${r.reason}`);
  for (const s of closeReport.skipped) actions.push(`skipped #${s.number}: ${s.reason}`);
  for (const f of closeReport.failed) actions.push(`failed #${f.number}: ${f.error}`);
}

/** Validates and applies close proposals from `--proposals-file` (respecting `backlog_hygiene.close_mode` and `--dry-run`). */
export async function runClose(
  campaignDir: string,
  proposalsFile: string,
  opts: RunOptions = {},
): Promise<HygieneRunResult> {
  const proposals = parseCloseProposals(readJsonFile(proposalsFile, proposalsFile));
  const ctx = loadContext(campaignDir, opts);
  const hygiene = readBacklogHygieneConfig(ctx.config);
  const dryRun = opts.dryRun === true;
  const actions: string[] = [];

  const closeReport = await applyCloseProposals(ctx.adapter, proposals, {
    queue: ctx.queue,
    peerClaims: ctx.peers,
    closeMode: hygiene.close_mode,
    enabled: hygiene.enabled,
    dryRun,
  });
  appendCloseActions(actions, closeReport, dryRun);

  return {
    actions,
    failedCount: closeReport.failed.length,
    reportLine: formatReportLine({
      released: 0,
      closed: closeReport.closed.length,
      relabelled: 0,
      held: closeReport.rejected.length + closeReport.skipped.length,
      unresolved: 0,
      failed: closeReport.failed.length,
    }),
  };
}

/** Runs stale own-lane claim release, optional close proposals, and category labelling. */
export async function runHygiene(campaignDir: string, opts: RunOptions = {}): Promise<HygieneRunResult> {
  const ctx = loadContext(campaignDir, opts);
  const hygiene = readBacklogHygieneConfig(ctx.config);
  const dryRun = opts.dryRun === true;
  const actions: string[] = [];

  if (!hygiene.enabled) {
    return {
      actions: ['backlog_hygiene.enabled is false: skipped'],
      failedCount: 0,
      reportLine: formatReportLine({ released: 0, closed: 0, relabelled: 0 }),
    };
  }

  const appMap = readAppLabelMap(ctx.config);
  const scope = readScope(ctx.config);
  const [issues, prs, closedIssuesList, closedPrsList] = await Promise.all([
    ctx.adapter.issueList({ state: 'open', limit: ISSUE_LIMIT }),
    ctx.adapter.prList({ state: 'open', limit: MERGED_PR_LIMIT }),
    ctx.adapter.issueList({ state: 'closed', limit: 100 }),
    ctx.adapter.prList({ state: 'closed', limit: 100 }),
  ]);

  const stale = findStaleOwnClaims({
    issues,
    prs,
    queue: ctx.queue,
    lane: ctx.lane,
    leaseHours: ctx.leaseHours,
    now: opts.now ?? Date.now(),
    peerClaims: ctx.peers,
    peersUnreadable: ctx.peersUnreadable,
  });

  const releaseReport = await executeStaleClaimReleases(ctx.adapter, stale.release, { dryRun });
  for (const r of releaseReport.released) {
    actions.push(`${dryRun ? 'would release' : 'released'} #${r.issue} (${r.label})`);
  }
  for (const f of releaseReport.failed) actions.push(`failed release #${f.issue}: ${f.error}`);

  let closedCount = 0;
  let closeFailedCount = 0;
  const closedNumbers = new Set<number>();
  if (opts.proposalsFile) {
    const proposals = parseCloseProposals(readJsonFile(opts.proposalsFile, opts.proposalsFile));
    const closeReport = await applyCloseProposals(ctx.adapter, proposals, {
      queue: ctx.queue,
      peerClaims: ctx.peers,
      closeMode: hygiene.close_mode,
      enabled: hygiene.enabled,
      dryRun,
    });
    appendCloseActions(actions, closeReport, dryRun);
    closedCount = closeReport.closed.length;
    closeFailedCount = closeReport.failed.length;
    for (const c of closeReport.closed) closedNumbers.add(c.number);
  }

  const labelPlan = planCategoryLabels(issues, appMap, scope, closedNumbers);
  let relabelled = 0;
  let unresolved = 0;
  let labelFailed = 0;
  for (const item of labelPlan) {
    if (item.unresolved.length > 0) unresolved += 1;
    if (item.add.length === 0) continue;
    if (dryRun) {
      actions.push(`would label #${item.number}: ${item.add.join(', ')}`);
      relabelled += 1;
      continue;
    }
    try {
      await ctx.adapter.labelAdd({ type: 'issue', number: item.number }, item.add);
      actions.push(`labelled #${item.number}: ${item.add.join(', ')}`);
      relabelled += 1;
    } catch (error) {
      labelFailed += 1;
      actions.push(`failed label #${item.number}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const releasedSet = new Set(releaseReport.released.map((r) => r.issue));
  const strayPhaseCandidates = findStrayPhaseLabels({
    issues: [...issues, ...closedIssuesList],
    prs: [...prs, ...closedPrsList],
    releasedIssues: releasedSet,
    peerClaims: ctx.peers,
    queue: ctx.queue,
  });
  const phaseCleanup = await executeStrayPhaseCleanup(ctx.adapter, strayPhaseCandidates, { dryRun });
  for (const c of phaseCleanup.cleared) {
    actions.push(
      `${dryRun ? 'would clear' : 'cleared'} stray phase label(s) on ${c.type} #${c.number} (${c.reason}): ${c.labels.join(', ')}`,
    );
  }
  for (const f of phaseCleanup.failed) {
    actions.push(`failed phase clear on ${f.type} #${f.number}: ${f.error}`);
  }

  const failedCount = releaseReport.failed.length + closeFailedCount + labelFailed + phaseCleanup.failed.length;
  return {
    actions,
    failedCount,
    reportLine: formatReportLine({
      released: releaseReport.released.length,
      closed: closedCount,
      relabelled,
      held: stale.held.length,
      unresolved,
      failed: failedCount,
      abortedReason: stale.abortedReason,
      appPassSkipped: appMap === null,
    }),
  };
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'dry-run', 'proposals-file', 'lane']);
  const proposalsFile = flags['proposals-file'];

  if (
    unknown.length ||
    !['run', 'detect', 'close'].includes(command ?? '') ||
    (command === 'close' && typeof proposalsFile !== 'string')
  ) {
    const prefix = unknown.length ? `Unknown flag(s): ${unknown.join(', ')}\n` : '';
    console.error(`${prefix}${USAGE}`);
    process.exit(2);
  }

  const dir = path.resolve(
    process.cwd(),
    typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole',
  );
  const opts: RunOptions = {
    dryRun: flags['dry-run'] === true,
    lane: typeof flags.lane === 'string' ? flags.lane : undefined,
    proposalsFile: typeof proposalsFile === 'string' ? proposalsFile : undefined,
  };

  try {
    if (command === 'detect') {
      console.log(JSON.stringify(await runDetect(dir, opts), null, 2));
      return;
    }
    const result =
      command === 'close' ? await runClose(dir, proposalsFile as string, opts) : await runHygiene(dir, opts);
    for (const line of result.actions) console.log(line);
    console.log(result.reportLine);
  } catch (error) {
    console.error(`backlog-hygiene: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

if (import.meta.main) await main();
