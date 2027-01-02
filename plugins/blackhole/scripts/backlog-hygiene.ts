import * as fs from 'fs';
import * as path from 'path';
import { readScope } from './forge-scope.ts';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import {
  applyCloseProposals,
  closeCandidates,
  executeStaleClaimReleases,
  executeStateLabelPlan,
  executeStrayPhaseCleanup,
  findStaleOwnClaims,
  findStrayPhaseLabels,
  parseCloseProposals,
  planCategoryLabels,
  planStateLabels,
  readAppLabelMap,
  waitsForAcceptance,
  withForkPrAuthors,
  withNewAuthors,
  type CloseCandidate,
  type CloseExecutionReport,
  type PlannedLabelUpdate,
  type StaleClaimCandidate,
} from './lib/backlog-hygiene.ts';
import { readTrustedAuthors } from './lib/author-trust.ts';
import { MERGED_PR_LIMIT } from './lib/campaign-status/forge.ts';
import { readClaimLabels } from './lib/claim-release.ts';
import { STATE_LABEL_WRITE_CAP } from './lib/config-defaults.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ForgeAdapter, ForgeIssue } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { LANE_LABEL_PREFIX, readLaneConfig } from './lib/lane.ts';
import { readDecisions } from './lib/campaign-status/record.ts';
import { campaignLoops } from './lib/initiative-pauses.ts';
import { executeStaleAgentPrHygiene, readOwnerApprovedLabels, supersededPrBody } from './lib/open-pr-cap.ts';
import { ISSUE_LIMIT } from './lib/pareto-score.ts';
import { prHolds } from './lib/pr-drain.ts';
import { isSupersededAndQuiet, liveEntriesOf, supersededBy, type PrView } from './lib/pr-state.ts';
import { peerClaims, peersUndetermined, type DetectResult } from './lib/peer-campaigns.ts';
import { detectForCampaign } from './peer-campaigns.ts';
import { resolveCampaignDir, UsageError } from './lib/claim-cli.ts';

// Backlog hygiene at bootstrap (`forge-sync.md` § Backlog hygiene, ADR-067):
//   run     release stale own-lane claims, add missing kind/* and app:* labels, repair state labels (plus optional --proposals-file)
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
  issue_labels?: { campaign?: string; apps?: unknown };
  claim_labels?: unknown;
  trusted_authors?: unknown;
  decisions?: unknown;
};

type LoadedContext = {
  config: HygieneConfigJson;
  queue: QueueJson | null;
  adapter: ForgeAdapter;
  claimLabels: string[];
  lane: string | null;
  leaseHours: number;
  peers: Record<string, string>;
  peersUnreadable: boolean;
  trusted: ReadonlySet<string>;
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
    claimLabels: readClaimLabels(config),
    lane: opts.lane ?? laneConfig.lane,
    leaseHours: laneConfig.leaseHours,
    peers: peerClaims(detected?.peers ?? []),
    peersUnreadable: peersUndetermined(detected),
    trusted: readTrustedAuthors(config),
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
  stateLabels?: number;
  stateDeferred?: number;
  stateCap?: number;
  stateHeld?: number;
  stateAbortedReason?: string;
  claimLabelsUnset?: number;
  stalePrsWarned?: number;
  stalePrsClosed?: number;
  supersededPrsClosed?: number;
};

/** Formats the single-line launch-summary hygiene report. */
export function formatReportLine(counts: ReportCounts): string {
  const base = `Backlog hygiene: released ${counts.released}, closed ${counts.closed}, relabelled ${counts.relabelled}, held ${counts.held ?? 0}, unresolved ${counts.unresolved ?? 0}`;
  const notes: string[] = [];
  if (counts.failed) notes.push(`failed ${counts.failed}`);
  if (counts.abortedReason) notes.push(`held: ${counts.abortedReason}`);
  if (counts.appPassSkipped) notes.push('app labels skipped: issue_labels.apps unset');
  if (counts.stateLabels) notes.push(`state labels ${counts.stateLabels}`);
  if (counts.stateDeferred) notes.push(`deferred ${counts.stateDeferred} (cap ${counts.stateCap})`);
  if (counts.stateHeld) notes.push(`state held ${counts.stateHeld}`);
  if (counts.stateAbortedReason) notes.push(`state labels held: ${counts.stateAbortedReason}`);
  if (counts.claimLabelsUnset) notes.push(`claim_labels unset: ${counts.claimLabelsUnset} open issues carry in-progress:*`);
  if (counts.stalePrsWarned) notes.push(`stale agent PRs warned ${counts.stalePrsWarned}`);
  if (counts.stalePrsClosed) notes.push(`stale agent PRs closed ${counts.stalePrsClosed}`);
  if (counts.supersededPrsClosed) notes.push(`superseded agent PRs closed ${counts.supersededPrsClosed}`);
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

/** The issues that wait for the owner to accept them: no label follows from their titles. */
const waitingIssues = (issues: ForgeIssue[], ctx: LoadedContext): number[] => issues.filter((i) => waitsForAcceptance(i, ctx.queue, ctx.trusted)).map((i) => i.number);

/** Inspects stale claims, close candidates, and category labels without writing to the forge. */
export async function runDetect(campaignDir: string, opts: RunOptions = {}): Promise<DetectOutput> {
  const ctx = loadContext(campaignDir, opts);
  const appMap = readAppLabelMap(ctx.config);
  const scope = readScope(ctx.config);
  const [issues, prs] = await Promise.all([
    ctx.adapter.issueList({ state: 'open', limit: ISSUE_LIMIT }).then((rows) => withNewAuthors(ctx.adapter, rows, ctx.queue, ctx.trusted)),
    ctx.adapter.prList({ state: 'all', limit: MERGED_PR_LIMIT }).then((rows) => withForkPrAuthors(ctx.adapter, rows, ctx.trusted)),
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
    trusted: ctx.trusted,
  });

  const candidates = closeCandidates({
    issues,
    prs,
    queue: ctx.queue,
    peerClaims: ctx.peers,
    trusted: ctx.trusted,
    scope,
  });

  const labels = planCategoryLabels(issues, appMap, scope, new Set(waitingIssues(issues, ctx)));
  return { claims: stale.release, candidates, labels };
}

function appendCloseActions(actions: string[], closeReport: CloseExecutionReport, dryRun: boolean): void {
  for (const c of closeReport.closed) {
    actions.push(`${dryRun ? 'would close' : 'closed'} #${c.number} (${c.verdict})`);
  }
  for (const r of closeReport.rejected) actions.push(`rejected #${r.number}: ${r.reason}`);
  for (const f of closeReport.failed) actions.push(`failed #${f.number}: ${f.error}`);
}

/** Validates and applies close proposals from `--proposals-file` (respecting `--dry-run`). */
export async function runClose(
  campaignDir: string,
  proposalsFile: string,
  opts: RunOptions = {},
): Promise<HygieneRunResult> {
  if (!proposalsFile.trim()) throw new UsageError('--proposals-file needs a value');
  const proposals = parseCloseProposals(readJsonFile(proposalsFile, proposalsFile));
  const ctx = loadContext(campaignDir, opts);
  const dryRun = opts.dryRun === true;
  const actions: string[] = [];

  const closeReport = await applyCloseProposals(ctx.adapter, proposals, {
    queue: ctx.queue,
    peerClaims: ctx.peers,
    trusted: ctx.trusted,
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
      held: closeReport.rejected.length,
      unresolved: 0,
      failed: closeReport.failed.length,
    }),
  };
}

/** Runs stale own-lane claim release, optional close proposals, and category labelling. */
export async function runHygiene(campaignDir: string, opts: RunOptions = {}): Promise<HygieneRunResult> {
  if (opts.proposalsFile !== undefined && !opts.proposalsFile.trim()) {
    throw new UsageError('--proposals-file needs a value');
  }
  const proposals = opts.proposalsFile ? parseCloseProposals(readJsonFile(opts.proposalsFile, opts.proposalsFile)) : null;
  const ctx = loadContext(campaignDir, opts);
  const dryRun = opts.dryRun === true;
  const actions: string[] = [];

  const appMap = readAppLabelMap(ctx.config);
  const scope = readScope(ctx.config);
  const [issues, prs, closedIssuesList, closedPrsList, closedByClaimLabel] = await Promise.all([
    ctx.adapter.issueList({ state: 'open', limit: ISSUE_LIMIT }).then((rows) => withNewAuthors(ctx.adapter, rows, ctx.queue, ctx.trusted)),
    ctx.adapter.prList({ state: 'open', limit: MERGED_PR_LIMIT }).then((rows) => withForkPrAuthors(ctx.adapter, rows, ctx.trusted)),
    ctx.adapter.issueList({ state: 'closed', limit: 100 }),
    ctx.adapter.prList({ state: 'closed', limit: 100 }),
    Promise.all(
      ctx.claimLabels.map((label) => ctx.adapter.issueList({ state: 'closed', labels: [label], limit: ISSUE_LIMIT })),
    ),
  ]);

  // Read before the first write: with an unreadable decisions file nothing says which pull requests wait on the owner.
  const { held } = prHolds(ctx.queue ?? {}, readDecisions(campaignDir, true), prs, ctx.config, { loops: campaignLoops(campaignDir, ctx.queue ?? {}), lane: ctx.lane });
  const now = opts.now ?? Date.now();

  const stale = findStaleOwnClaims({
    issues,
    prs,
    queue: ctx.queue,
    lane: ctx.lane,
    leaseHours: ctx.leaseHours,
    now: opts.now ?? Date.now(),
    peerClaims: ctx.peers,
    peersUnreadable: ctx.peersUnreadable,
    trusted: ctx.trusted,
  });

  const releaseReport = await executeStaleClaimReleases(ctx.adapter, stale.release, { dryRun });
  for (const r of releaseReport.released) {
    actions.push(`${dryRun ? 'would release' : 'released'} #${r.issue} (${r.label})`);
  }
  for (const f of releaseReport.failed) actions.push(`failed release #${f.issue}: ${f.error}`);

  let closedCount = 0;
  let closeFailedCount = 0;
  const closedNumbers = new Set<number>();
  if (proposals) {
    const closeReport = await applyCloseProposals(ctx.adapter, proposals, {
      queue: ctx.queue,
      peerClaims: ctx.peers,
      trusted: ctx.trusted,
      dryRun,
    });
    appendCloseActions(actions, closeReport, dryRun);
    closedCount = closeReport.closed.length;
    closeFailedCount = closeReport.failed.length;
    for (const c of closeReport.closed) closedNumbers.add(c.number);
  }

  const labelPlan = planCategoryLabels(issues, appMap, scope, new Set([...closedNumbers, ...waitingIssues(issues, ctx)]));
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

  // Feeds `PlanStateLabelsInput.skip`. A closed issue only ever loses its claim label in that plan,
  // which no earlier pass removes, so it is not skipped.
  const openNumbers = new Set(issues.map((i) => i.number));
  const touched = new Set<number>([
    ...releasedSet,
    ...closedNumbers,
    ...phaseCleanup.cleared.filter((c) => c.type === 'issue' && openNumbers.has(c.number)).map((c) => c.number),
  ]);
  const closedWithClaim = closedByClaimLabel
    .flat()
    .filter((i) => i.state !== 'OPEN' && i.labels.some((l) => ctx.claimLabels.includes(l.name)));
  const stateIssues = [...new Map([...closedWithClaim, ...issues].map((i) => [i.number, i])).values()];
  const statePlan = planStateLabels({
    issues: stateIssues,
    skip: touched,
    prs,
    queue: ctx.queue,
    claimLabels: ctx.claimLabels,
    lane: ctx.lane,
    leaseHours: ctx.leaseHours,
    now: opts.now ?? Date.now(),
    peerClaims: ctx.peers,
    peersUnreadable: ctx.peersUnreadable,
    trusted: ctx.trusted,
    issueLimit: ISSUE_LIMIT,
    prLimit: MERGED_PR_LIMIT,
  });
  const stateReport = await executeStateLabelPlan(ctx.adapter, statePlan.changes, {
    dryRun,
    cap: STATE_LABEL_WRITE_CAP,
  });
  const describeChange = (c: { add: string[]; remove: string[] }): string =>
    [...c.add.map((l) => `+${l}`), ...c.remove.map((l) => `-${l}`)].join(' ');
  for (const c of stateReport.applied) {
    actions.push(`${dryRun ? 'would repair' : 'repaired'} state labels on #${c.issue}: ${describeChange(c)}`);
  }
  for (const c of stateReport.deferred) actions.push(`deferred state labels on #${c.issue}: ${describeChange(c)}`);
  for (const f of stateReport.failed) actions.push(`failed state labels on #${f.issue}: ${f.error}`);
  const stateHeld = statePlan.abortedReason ? [] : statePlan.held;
  for (const h of stateHeld) actions.push(`held state labels on #${h.issue}: ${h.reason}`);
  const claimLabelsUnset =
    ctx.claimLabels.length === 0
      ? issues.filter((i) => i.labels.some((l) => l.name.startsWith(LANE_LABEL_PREFIX))).length
      : 0;

  const view: PrView = { issues: ctx.queue?.issues ?? {}, held, now, lane: ctx.lane };
  const superseded = prs.filter((p) => isSupersededAndQuiet(p, view));
  let supersededFailed = 0;
  let supersededClosed = 0;
  for (const p of superseded) {
    const by = supersededBy(p, view.issues, ctx.lane) as number;
    try {
      if (!dryRun) {
        if (typeof ctx.adapter.prClose !== 'function') throw new Error('forge adapter does not support prClose');
        await ctx.adapter.prClose(p.number);
        await ctx.adapter.prComment(p.number, supersededPrBody(by));
      }
      supersededClosed += 1;
      actions.push(`${dryRun ? 'would close' : 'closed'} agent PR #${p.number}, superseded by #${by} (${p.headRefName}, branch kept)`);
    } catch (error) {
      supersededFailed += 1;
      actions.push(`failed superseded agent PR #${p.number}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const stalePrReport = await executeStaleAgentPrHygiene(ctx.adapter, prs, {
    now,
    approvedLabels: readOwnerApprovedLabels(ctx.config),
    lane: ctx.lane,
    dryRun,
    keep: (p) => held.has(p.number) || superseded.includes(p) || liveEntriesOf(p, view.issues).length > 0,
  });
  for (const w of stalePrReport.warned) {
    actions.push(`${dryRun ? 'would warn' : 'warned'} stale agent PR #${w.pr} (${w.headRefName}, ${w.inactiveDays}d inactive)`);
  }
  for (const c of stalePrReport.closed) {
    actions.push(`${dryRun ? 'would close' : 'closed'} stale agent PR #${c.pr} (${c.headRefName}, branch kept)`);
  }
  for (const f of stalePrReport.failed) {
    actions.push(`failed stale agent PR #${f.pr} (${f.kind}): ${f.error}`);
  }

  const failedCount =
    releaseReport.failed.length +
    closeFailedCount +
    labelFailed +
    phaseCleanup.failed.length +
    stateReport.failed.length +
    stalePrReport.failed.length +
    supersededFailed;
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
      stateLabels: stateReport.applied.length,
      stateDeferred: stateReport.deferred.length,
      stateCap: STATE_LABEL_WRITE_CAP,
      stateHeld: stateHeld.length,
      stateAbortedReason: statePlan.abortedReason,
      claimLabelsUnset,
      stalePrsWarned: stalePrReport.warned.length,
      stalePrsClosed: stalePrReport.closed.length,
      supersededPrsClosed: supersededClosed,
    }),
  };
}

export { UsageError };

/** Validates and parses CLI arguments for `backlog-hygiene.ts`; throws `UsageError` on invalid usage. */
export function parseHygieneCli(argv: string[]): {
  command: 'run' | 'detect' | 'close';
  campaignDir: string;
  opts: RunOptions;
} {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'dry-run', 'proposals-file', 'lane']);
  if (unknown.length) throw new UsageError(`Unknown flag(s): ${unknown.join(', ')}`);
  if (command !== 'run' && command !== 'detect' && command !== 'close') {
    throw new UsageError('');
  }
  const dryRun = booleanFlag(flags, 'dry-run', (message) => {
    throw new UsageError(message);
  });
  const campaignDir = resolveCampaignDir(flags['campaign-dir']);
  const proposalsFlag = flags['proposals-file'];
  if (proposalsFlag !== undefined && (typeof proposalsFlag !== 'string' || !proposalsFlag.trim())) {
    throw new UsageError('--proposals-file needs a value');
  }
  if (command === 'close' && proposalsFlag === undefined) {
    throw new UsageError('close requires --proposals-file <json>');
  }
  return {
    command,
    campaignDir,
    opts: {
      dryRun,
      lane: typeof flags.lane === 'string' ? flags.lane : undefined,
      proposalsFile: typeof proposalsFlag === 'string' ? proposalsFlag : undefined,
    },
  };
}

async function main(): Promise<void> {
  try {
    const { command, campaignDir, opts } = parseHygieneCli(process.argv.slice(2));
    if (command === 'detect') {
      console.log(JSON.stringify(await runDetect(campaignDir, opts), null, 2));
      return;
    }
    const result =
      command === 'close'
        ? await runClose(campaignDir, opts.proposalsFile as string, opts)
        : await runHygiene(campaignDir, opts);
    for (const line of result.actions) console.log(line);
    console.log(result.reportLine);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UsageError) {
      console.error(message ? `${message}\n${USAGE}` : USAGE);
      process.exit(2);
    }
    console.error(`backlog-hygiene: ${message}`);
    process.exit(1);
  }
}

if (import.meta.main) await main();
