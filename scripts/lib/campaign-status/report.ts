import { summarizeAgentWait, type AgentWaitReading } from '../agent-wait.ts';
import type { WorkerContextRecord } from '../worker-context-report.ts';
import { readScope } from '../../forge-scope.ts';
import { issueWebUrl, prWebUrl, repoWebUrl } from '../forge-detection.ts';
import { readLaneConfig } from '../lane.ts';
import { isManualTriage } from '../worker-json/constants.ts';
import { escapeRegExp } from '../check-common.ts';
import { issuesPerPr, type IssuesPerPr } from './issues-per-pr.ts';
import { DESIGN_NEXT_STEP } from '../concept-approval.ts';
import { ACCEPTANCE_WAIT, classifyBlocked, CLASS_PREVIEW, DEFAULT_OWNER_GATE_LABEL, groupBlockedRows, ownerGateLabelOf, waitReason, type WaitReason } from './blocked-classes.ts';
import type { DecisionJournal } from '../decision-journal.ts';
import { capDecisionRows, decisionCountsByIssue, toDecisionRows } from './decision-rows.ts';
import { buildBoard, buildMoves, buildStreams, stageCounts } from './board.ts';
import { checkpointSection, checkpointWorkers, computeQueueHealth, sortOpenFindings } from './dashboard.ts';
import { buildBlockers, buildConfigRows, buildHeadline, buildLinks } from './overview.ts';
import { NOT_PROBED } from './budget.ts';
import { workerCapOf } from '../run-context.ts';
import { formatScopeLabel } from './scope-label.ts';
import { conceptApprovalRows } from './concept-rows.ts';
import { buildRunPanel, pendingRows, type DocCarryRead, type DocLifecycleRead, type PendingRead } from './run-state.ts';
import type { ParallelInput } from './parallel-rows.ts';
import { buildInitiativeReport } from './initiatives.ts';
import { buildSecurityLookup, redactFindingSummary, redactItemNotes, type SecurityLookup } from './security-text.ts';
import { reconcileMerged } from './merged.ts';
import { COUNT_LIMIT, type OpenIssueRead } from './forge.ts';
import { computePrSizingEscapeRate } from './pr-sizing-escape.ts';
import { readScopeEntries } from './record.ts';
import { computeStatusAlerts, isStateStale, newestStateWrite, stateAgeHours, statusPageEnabled, type CorruptStateFile } from './staleness.ts';
import { computeStatusCounts, groupIssuesByPhase, isSameRepoKey, QUEUE_STATUSES } from './queue.ts';
import type {
  BlockedClass,
  BudgetPanel,
  BlockedGroup,
  CheckpointMeta,
  ConfigSummaryInput,
  ForgeCounts,
  IssueRow,
  LedgerJson,
  MergedPr,
  PrSignal,
  QueueIssue,
  QueueJson,
  ReadyToMergeItem,
  StatusItem,
  StatusReport,
  StatusState,
} from './types.ts';

// Re-exported: callers import these from here.
export { classifyBlocked, CLASS_PREVIEW };

export type StatusReportInput = {
  config: ConfigSummaryInput & { repo?: string; forge?: string; catchup?: unknown };
  queue: QueueJson;
  /** `queue` with answered owner holds applied (`withAnsweredHolds`), for the Roadmap row; absent ⇒ `queue`. */
  heldQueue?: QueueJson;
  ledger: LedgerJson;
  checkpoint: CheckpointMeta;
  checkpointBody?: string;
  forge: ForgeCounts;
  paceLine: string | null;
  hostNotes: string[];
  generatedAt: string;
  /** Forge host from the origin remote; only Gitea needs it. Absent ⇒ GitHub links. */
  forgeWeb?: { forge: string; host: string | null };
  /** Whether `.blackhole/status-artifact.json` exists with a valid url, whether this host publishes one, and any corrupt state files. Absent ⇒ no never-published alert. */
  publish?: { artifactPublished: boolean; publishExpected: boolean; corruptFiles?: CorruptStateFile[]; notSynced?: boolean };
  /** The read-time decision journal (`buildDecisionJournal`); absent ⇒ none recorded. */
  decisionJournal?: DecisionJournal;
  /** Keep security-sensitive free text (pending questions, owner and blocked notes, finding summaries); off by default. */
  includeSecurityText?: boolean;
  /** Per-PR forge signals; absent or null ⇒ the forge was not read (`--no-gh`), and the page says "not checked". */
  prSignals?: Record<number, PrSignal> | null;
  /** The forge's merged PRs; absent or null ⇒ not read, and no PR is counted as merged on the forge's word. */
  mergedPrs?: MergedPr[] | null;
  /** Issues closed per merged pull request (`issuesPerPr`); absent ⇒ not read. */
  issuesPerPr?: IssuesPerPr;
  /** The open issues as read; absent, null or `ok: false` ⇒ not read, and no owner item is dropped on the forge's word. */
  openIssues?: OpenIssueRead | null;
  /** The plugin's own version, shown in the config rows. */
  pluginVersion?: string | null;
  /** Advisory release-tag line from `.blackhole/plugin-update.json` (`detail`). */
  pluginUpdateDetail?: string | null;
  /** The usage-budget panel (`readBudgetPanel`); absent ⇒ not probed. */
  budget?: BudgetPanel;
  /** `run-context.json` as read, or null when absent or unreadable. */
  runContext?: unknown;
  /** `pending-decisions.json` as read; absent ⇒ none parked. */
  pending?: PendingRead;
  /** Doc carry totals as read; absent or null ⇒ docs governance off. */
  docCarry?: DocCarryRead;
  /** Docs lifecycle counts and open archive task; absent or null ⇒ docs governance off or `documentation/` absent. */
  docLifecycle?: DocLifecycleRead;
  /** The last scale decision, the shared slots and the lane; absent ⇒ not read. */
  parallel?: ParallelInput;
  /** The recorded worker-context report; absent or null ⇒ none recorded. */
  workerContext?: WorkerContextRecord | null;
  /** The recorded CI waits; absent or null ⇒ no readable record. */
  agentWait?: AgentWaitReading[] | null;
};

// Owner-clearable `awaiting-*` gates from queue-dag.md § Field rules (`notes`).
const OWNER_GATE_STEPS: Record<string, string> = {
  'awaiting-user-clarification': 'Owner: answer the clarification question',
  [ACCEPTANCE_WAIT]: 'Owner: accept the issue on the forge as its note says, or close it',
  'awaiting-plan-approval': 'Owner: approve the plan',
  'awaiting-design-approval': 'Owner: approve the design',
  'awaiting-ruling-recheck': 'Owner: re-confirm the product ruling',
  'awaiting-audit-pr': 'Owner: merge the audit draft PR, or close the audit issue to refuse it',
  'merge-order-cycle': 'Owner: pick the merge-order edge to break',
  'awaiting-owner-on-return': 'Owner: answer the parked decision — run /blackhole decide',
};
export const ADDRESSES_OWNER = /^\s*owner:|needs-owner/i;

/**
 * Drops owner items the forge already resolved: their PR merged, their issue closed, or the
 * owner-gate label they wait on (`ownerGateLabel`, default `needs-owner`) is gone. Each rule
 * applies only when its forge read succeeded, so a failed or skipped read keeps the item ("not
 * read" is never "gone"). A read that filled the forge's page limit may be truncated, so "absent
 * from the open list" is not evidence of closure then.
 */
export function dropStaleOwnerItems<T extends { issue: number; pr: number | null; notes: string | null; waits_on?: string }>(
  items: T[],
  forge: { mergedPrs?: MergedPr[] | null; openIssues?: OpenIssueRead | null },
  ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL,
): T[] {
  const merged = forge.mergedPrs ? new Set(forge.mergedPrs.map((p) => p.number)) : null;
  const complete = forge.openIssues?.ok && forge.openIssues.issues.length < COUNT_LIMIT;
  const open = forge.openIssues?.ok ? new Map(forge.openIssues.issues.map((i) => [i.number, i])) : null;
  const label = ownerGateLabel?.trim() || null;
  const labelLower = label?.toLowerCase() ?? null;
  const labelInNotes = label ? new RegExp(`(?<![A-Za-z0-9_/-])${escapeRegExp(label)}(?![A-Za-z0-9_/-])`, 'i') : null;
  return items.filter((item) => {
    if (merged && item.pr != null && merged.has(item.pr)) return false;
    if (!open) return true;
    const live = open.get(item.issue);
    if (!live) return !complete;
    if (!labelLower) return true;
    const waitsOnLabel = item.waits_on?.toLowerCase() === labelLower || (labelInNotes?.test(item.notes ?? '') ?? false);
    return !(waitsOnLabel && !live.labels.some((l) => l.name.toLowerCase() === labelLower));
  });
}

function classifyBlockedRows(blocked: IssueRow[], issues: Record<string, QueueIssue>, lane: string | null, ownerGateLabel: string | null | undefined, withhold: SecurityLookup | null): BlockedClass[] {
  return groupBlockedRows(blocked, issues, lane, ownerGateLabel).map(({ kind, label, rows }) => {
    const items = rows.map((row) => toItem(row, waitReason(row.issue, issues, ownerGateLabel)));
    // Attention reads the raw notes; only the emitted text is withheld.
    const attention = kind !== 'another_lane' && items.some((i) => ADDRESSES_OWNER.test(i.notes ?? ''));
    return { class: kind, label, count: items.length, attention, issues: items.map((i) => redactItemNotes(i, withhold)) };
  });
}

function blockedStep(issue: QueueIssue, reason: WaitReason): string {
  if (reason.waitsOn === 'blocked-escalated') return 'Owner: decide on the escalated blocker';
  const answered = Object.values(DESIGN_NEXT_STEP).find((step) => reason.waitsOn === 'awaiting-design-approval' && issue.notes?.endsWith(step));
  if (answered) return answered;
  if (reason.owner) return OWNER_GATE_STEPS[reason.waitsOn] ?? `Owner: clear ${reason.waitsOn}`;
  if (reason.waitsOn === 'dependency') return `Wait for #${(issue.depends_on ?? []).join(', #')}`;
  if (reason.waitsOn === 'merge-conflict') return 'Resolve the merge conflict';
  if (reason.waitsOn === 'overlap') return 'Wait for the overlapping issue to merge';
  return 'Unblock';
}

function activeStep(issue: QueueIssue): string {
  const pr = issue.pr != null ? `PR #${issue.pr}` : null;
  if (issue.status === 'ready') return 'Start when a worker slot frees';
  switch (issue.phase) {
    case 'handle':
      return 'Handle: route and clarify';
    case 'plan':
      return 'Plan: write the plan';
    case 'implement':
      return pr ? `Implement: update ${pr}` : 'Implement: open the PR';
    case 'review': {
      const iteration = issue.review_iteration ? ` (review iteration ${issue.review_iteration})` : '';
      return `Review${pr ? ` ${pr}` : ''}${iteration}`;
    }
    default:
      return issue.phase ?? '—';
  }
}

function toItem({ num, issue }: IssueRow, reason?: WaitReason): StatusItem {
  return {
    issue: num,
    title: issue.title ?? '',
    phase: issue.phase ?? null,
    status: issue.status ?? null,
    pr: issue.pr ?? null,
    notes: issue.notes ?? null,
    next_step: reason ? blockedStep(issue, reason) : activeStep(issue),
  };
}

function groupBlocked(blocked: IssueRow[], issues: Record<string, QueueIssue>, ownerGateLabel?: string | null): BlockedGroup[] {
  const groups = new Map<string, BlockedGroup>();
  for (const row of blocked) {
    const reason = waitReason(row.issue, issues, ownerGateLabel);
    const group = groups.get(reason.waitsOn) ?? { waits_on: reason.waitsOn, owner: reason.owner, count: 0, issues: [] };
    group.issues.push(toItem(row, reason));
    group.count += 1;
    groups.set(reason.waitsOn, group);
  }
  // Owner groups first — they are what the owner can act on — then alphabetical, for stable output.
  return [...groups.values()].sort(
    (a, b) => Number(b.owner) - Number(a.owner) || a.waits_on.localeCompare(b.waits_on),
  );
}

// leave-open delivery marker, phase-loop.md § Merge protocol: written only after isLgtm, no conflict
// and CI green, on a PR that stays open for the owner. Offline by design — no forge call here.
const DELIVERED_PREFIX = 'delivered-at-LGTM';

// The hold marker of the low-risk merge gate (merge-risk.md, written by phase-loop.md § Merge
// protocol step 4): the PR reached LGTM with green CI and the campaign will not merge it itself.
// Like DELIVERED_PREFIX it means "the next move is the owner's", so both feed the same list.
const HELD_NOTE = /^needs-chef(?::\s*(.*))?$/s;

/** The categories a `needs-chef` note names, `''` for a bare marker, `null` when the note is not a hold. */
function heldFor(notes: string): string | null {
  const match = HELD_NOTE.exec(notes);
  return match ? (match[1] ?? '').trim() : null;
}

function readyToMerge(
  issues: Record<string, QueueIssue>,
  repo: string | undefined,
  forge: string,
  host: string | null,
): ReadyToMergeItem[] {
  const items: ReadyToMergeItem[] = [];
  for (const [key, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(key) || issue.status !== 'in-flight' || issue.pr == null) continue;
    const notes = (issue.notes ?? '').trim();
    const held = heldFor(notes);
    if (held === null && !notes.startsWith(DELIVERED_PREFIX)) continue;
    const item = { ...toItem({ num: Number(key), issue }), pr_url: prWebUrl(forge, host, repo ?? '', issue.pr) || null };
    items.push(held === null ? item : { ...item, held_for: held });
  }
  return items.sort((a, b) => a.issue - b.issue);
}

/** The line under a PR delivered at LGTM: what the owner can rely on before merging. */
export const READY_TO_MERGE_DETAIL = 'LGTM · CI green · no conflict — review and merge';

/** The line under a PR that waits on the owner: why a held PR is held, else READY_TO_MERGE_DETAIL. */
export function readyToMergeDetail(item: ReadyToMergeItem): string {
  if (item.held_for === undefined) return READY_TO_MERGE_DETAIL;
  return `Held for your decision${item.held_for ? ` (${item.held_for})` : ''} — review and merge`;
}

/** In-flight and in-review issues, minus PRs already delivered at LGTM (those wait on the owner). */
export function inProgressItems(r: Pick<StatusReport, 'in_flight' | 'in_review' | 'ready_to_merge'>): StatusItem[] {
  const delivered = new Set(r.ready_to_merge.map((i) => i.issue));
  return [...r.in_flight, ...r.in_review].filter((i) => !delivered.has(i.issue));
}

const UNTRACKED_PR_STEP = 'No queue entry names this PR: add one at the next sync, or close the PR';

/**
 * The "Waiting on something else" rows of the page: the blocked classes, then one row for entries with an
 * unknown status and one for open PRs no entry names, each only when non-empty. Both renderers read this.
 */
export function elseClasses(r: Pick<StatusReport, 'blocked_classes' | 'unclassified' | 'untracked_prs'>): BlockedClass[] {
  const untracked: StatusItem[] = (r.untracked_prs ?? []).map((p) => ({
    issue: p.pr, title: p.title, phase: null, status: null, pr: p.pr, notes: null, next_step: UNTRACKED_PR_STEP,
  }));
  const extra: BlockedClass[] = [
    { class: 'unclassified', label: 'Unknown queue status', count: r.unclassified.length, attention: true, issues: r.unclassified },
    { class: 'untracked_pr', label: 'Open PR with no queue entry', count: untracked.length, attention: false, issues: untracked },
  ];
  return [...r.blocked_classes, ...extra.filter((c) => c.count > 0)];
}

/** Plain-text campaign name for page titles and headers: the repo, else the issue filter. */
export function campaignName(report: Pick<StatusReport, 'campaign'>): string {
  const { repo, scope } = report.campaign;
  if (repo) return repo;
  return formatScopeLabel(scope);
}

/** What the owner has to do for an owner item: its note without the gate token, else the generic next step. */
export function ownerDetail(item: StatusItem): string {
  const note = (item.notes ?? '').replace(/^\s*(awaiting-[\w-]+|blocked-escalated):?\s*/, '').trim();
  return note || item.next_step;
}

const sectionLines = (body: string | undefined, heading: string): string[] =>
  (checkpointSection(body, heading) ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

const RECENTLY_DONE_CAP = 5;

/** The next action when nothing waits on the owner. A finished campaign goes stale by itself, so `done` comes before `stale`. */
function unattendedAction(underlying: StatusState['underlying'], stale: boolean, readyCount: number): string {
  if (underlying === 'done') return 'Nothing — no issue is active.';
  if (stale) return 'Check that the campaign still runs. If it stopped, continue it with /blackhole run.';
  if (underlying === 'running') return 'Nothing — the campaign is running on its own.';
  return readyCount > 0
    ? 'Check that the campaign runs: work is ready and nothing is in flight. Start or continue it with /blackhole run.'
    : 'Look at what the open issues wait for: none can start on its own.';
}

type StateInput = {
  generatedAt: string;
  checkpointRefreshedAt: string | null;
  queueRefreshedAt: string | null;
  activeWorkers: string[];
  working: StatusItem[];
  waitingOnOwner: StatusItem[];
  readyToMerge: ReadyToMergeItem[];
  readyCount: number;
  activeCount: number;
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function computeState(i: StateInput): StatusState {
  const lastActivity = newestStateWrite(i.checkpointRefreshedAt, i.queueRefreshedAt);
  const ageHours = stateAgeHours(lastActivity, i.generatedAt);
  let underlying: StatusState['underlying'];
  let reason: string;
  if (i.activeCount === 0) {
    underlying = 'done';
    reason = 'no active issue';
  } else if (i.activeWorkers.length > 0) {
    underlying = 'running';
    reason = `${plural(i.activeWorkers.length, 'worker', 'workers')} active`;
  } else if (i.working.length > 0) {
    underlying = 'running';
    reason = `${plural(i.working.length, 'issue', 'issues')} in flight`;
  } else if (i.waitingOnOwner.length > 0 || i.readyToMerge.length > 0) {
    underlying = 'waiting_on_you';
    reason = `${i.waitingOnOwner.length + new Set(i.readyToMerge.map((r) => r.pr)).size} waiting on you`;
  } else {
    underlying = 'idle';
    reason = i.readyCount > 0 ? 'nothing in flight, work is ready to start' : 'nothing runnable';
  }

  const stale = isStateStale(ageHours);
  const nextAction = i.waitingOnOwner[0]
    ? `${ownerDetail(i.waitingOnOwner[0])} (#${i.waitingOnOwner[0].issue})`
    : i.readyToMerge[0]
      ? `Review and merge PR #${i.readyToMerge[0].pr} (#${i.readyToMerge[0].issue})`
      : unattendedAction(underlying, stale, i.readyCount);
  return {
    kind: stale ? 'stale' : underlying,
    underlying,
    reason: stale
      ? ageHours === null
        ? 'state has no write time, so what follows may be out of date'
        : `state last written ${ageHours}h ago, so what follows may be out of date`
      : reason,
    last_activity_at: lastActivity,
    stale_hours: ageHours,
    next_action: nextAction,
  };
}

// Newest first by PR number, then issue number: queue entries carry no merge timestamp.
function recentlyDone(done: IssueRow[]): StatusItem[] {
  return [...done]
    .sort((a, b) => (b.issue.pr ?? 0) - (a.issue.pr ?? 0) || b.num - a.num)
    .slice(0, RECENTLY_DONE_CAP)
    .map((r) => toItem(r));
}

const unclassifiedStep = (issue: QueueIssue): string =>
  `Fix the queue entry: status ${issue.status == null ? 'is missing' : `"${issue.status}" is not one of`} ${QUEUE_STATUSES.join(', ')}`;

// Reads only the PR list the forge counts already fetched: offline it is absent and this is null.
function untrackedPrs(issues: Record<string, QueueIssue>, forge: ForgeCounts): StatusReport['untracked_prs'] {
  if (!forge.ok || !forge.openPrList) return null;
  const tracked = new Set(Object.values(issues).map((i) => i.pr).filter((pr): pr is number => pr != null));
  return forge.openPrList
    .filter((p) => !tracked.has(p.number))
    .sort((a, b) => a.number - b.number)
    .map((p) => ({ pr: p.number, title: p.title }));
}

/** Builds the `bun run status --json` report from already-loaded state. Pure: no I/O. */
export function buildStatusReport(input: StatusReportInput): StatusReport {
  const { config, queue, ledger, checkpoint, checkpointBody, forge } = input;
  const journal = input.decisionJournal ?? { records: [], skipped: 0 };
  // The forge sync writes merged and landed PRs into the queue; the merged list only adds the PRs no entry names.
  const reconciled = reconcileMerged(queue.issues ?? {}, input.mergedPrs ?? null, queue.campaign_started_at ?? null, readScope(config));
  const issues = reconciled.issues;
  const findings = ledger.findings ?? [];
  const { inFlight, blocked, ready, done, unclassified } = groupIssuesByPhase(issues);
  const counts = computeStatusCounts(issues, findings);
  const scope = readScope(config);
  const ownerGateLabel = ownerGateLabelOf(config);
  const withhold = input.includeSecurityText ? null : buildSecurityLookup(queue, ledger);
  const hide = <T extends { issue: number; notes: string | null }>(items: T[]): T[] => items.map((i) => redactItemNotes(i, withhold));
  const blockedGroups = groupBlocked(blocked, issues, ownerGateLabel);
  const forgeKind = input.forgeWeb?.forge ?? config.forge ?? 'github';
  const forgeHost = input.forgeWeb?.host ?? null;
  const readyItems = readyToMerge(issues, config.repo, forgeKind, forgeHost);
  const deliveredIssues = new Set(readyItems.map((r) => r.issue));
  const working = hide(inFlight.filter((r) => !deliveredIssues.has(r.num)).map((r) => toItem(r)));
  // Stale-drop reads the raw notes (`needs-owner` / custom label); the notes are withheld afterwards.
  const waitingOnOwner = hide(
    dropStaleOwnerItems(
      blockedGroups.filter((g) => g.owner).flatMap((g) => g.issues.map((item) => ({ ...item, waits_on: g.waits_on }))),
      { mergedPrs: input.mergedPrs, openIssues: input.openIssues },
      ownerGateLabel,
    ).map(({ waits_on: _, ...item }) => item),
  ).map((item) => ({
    ...item,
    pr_url: item.pr != null ? prWebUrl(forgeKind, forgeHost, config.repo ?? '', item.pr) || null : null,
  }));

  const blockedClasses = classifyBlockedRows(blocked, issues, readLaneConfig(config).lane, ownerGateLabel, withhold);
  const unclassifiedItems = hide(unclassified.map((r) => ({ ...toItem(r), next_step: unclassifiedStep(r.issue) })));
  const untracked = untrackedPrs(issues, forge);
  const scopeEntries = readScopeEntries(config);
  const forgeChecked = forge.ok && input.prSignals != null;
  const decisionRows = capDecisionRows(toDecisionRows(journal));
  const board = buildBoard({
    issues,
    readyToMerge: readyItems,
    ownerItems: waitingOnOwner.map((i) => ({ ...i, detail: ownerDetail(i) })),
    mergeConflicts: new Set(blockedClasses.filter((c) => c.class === 'merge_conflict').flatMap((c) => c.issues.map((i) => i.issue))),
    untrackedPrs: untracked,
    mergedPrs: reconciled.mergedOnly,
    scope: scopeEntries,
    signals: forgeChecked ? (input.prSignals ?? null) : null,
    streams: config.status_page?.streams,
    prUrl: (n) => prWebUrl(forgeKind, forgeHost, config.repo ?? '', n),
    issueUrl: (n) => issueWebUrl(forgeKind, forgeHost, config.repo ?? '', n),
    decisionCounts: decisionCountsByIssue(decisionRows),
    withhold,
  });
  const moves = buildMoves(board, new Set(readyItems.map((i) => i.issue)));
  const boardCounts = stageCounts(board, moves.length);
  const elseRows = elseClasses({ blocked_classes: blockedClasses, unclassified: unclassifiedItems, untracked_prs: untracked });
  const topBlocked = [...blockedClasses].filter((c) => c.class !== 'another_lane').sort((a, b) => b.count - a.count)[0] ?? null;

  return {
    schema_version: 1,
    generated_at: input.generatedAt,
    campaign: {
      repo: config.repo ?? null,
      scope: { milestone: scope.milestone ?? null, labels: scope.labels ?? [] },
      started_at: queue.campaign_started_at ?? null,
      queue_refreshed_at: queue.refreshed_at ?? null,
    },
    state: computeState({
      generatedAt: input.generatedAt,
      checkpointRefreshedAt: checkpoint.refreshed_at ?? null,
      queueRefreshedAt: queue.refreshed_at ?? null,
      activeWorkers: checkpointWorkers(checkpointBody),
      working,
      waitingOnOwner,
      readyToMerge: readyItems,
      readyCount: ready.length,
      activeCount: counts.queue.active,
    }),
    alerts: computeStatusAlerts({
      checkpointRefreshedAt: checkpoint.refreshed_at,
      queueRefreshedAt: queue.refreshed_at,
      nowIso: input.generatedAt,
      statusPageEnabled: statusPageEnabled(config),
      artifactPublished: input.publish?.artifactPublished ?? false,
      publishExpected: input.publish?.publishExpected ?? false,
      corruptFiles: input.publish?.corruptFiles,
      notSynced: input.publish?.notSynced,
    }),
    checkpoint: {
      turn: checkpoint.orchestrator_turn_id ?? null,
      refreshed_at: checkpoint.refreshed_at ?? null,
      last_completed_phase: checkpoint.last_completed_phase ?? null,
      notes: sectionLines(checkpointBody, 'Notes'),
      active_workers: checkpointWorkers(checkpointBody),
    },
    forge,
    counts,
    queue_health: computeQueueHealth({
      forgeOk: forge.ok,
      blockedCount: counts.queue.blocked,
      inFlightCount: counts.queue.in_flight,
    }),
    ready_to_merge: hide(readyItems),
    waiting_on_owner: waitingOnOwner,
    in_flight: hide(inFlight.filter((r) => r.issue.phase !== 'review').map((r) => toItem(r))),
    in_review: hide(inFlight.filter((r) => r.issue.phase === 'review').map((r) => toItem(r))),
    blocked: blockedGroups.map((g) => ({ ...g, issues: hide(g.issues) })),
    blocked_classes: blockedClasses,
    ready: hide(ready.map((r) => toItem(r))),
    unclassified: unclassifiedItems,
    untracked_prs: untracked,
    recently_done: hide(recentlyDone(done)),
    ledger_open: sortOpenFindings(findings).map((f) => ({
      id: f.id ?? null,
      vcode: f.vcode ?? null,
      severity: f.severity ?? null,
      summary: redactFindingSummary(f, withhold),
      issue_ref: f.issue_ref ?? null,
    })),
    ledger_manual_triage: findings.filter(isManualTriage).length,
    host: { pace: input.paceLine, notes: input.hostNotes },
    scope_record: { recorded: scopeEntries.length > 0, entries: scopeEntries },
    decisions: decisionRows,
    decisions_skipped: journal.skipped,
    headline: buildHeadline(checkpointBody, boardCounts, topBlocked && topBlocked.count > 0 ? topBlocked : null),
    blockers: buildBlockers(checkpointBody, board, elseRows, forgeChecked),
    forge_checked: forgeChecked,
    board,
    stage_counts: boardCounts,
    moves,
    streams: buildStreams(board),
    links: buildLinks(repoWebUrl(forgeKind, forgeHost, config.repo ?? ''), forgeKind, config.status_page),
    config_rows: buildConfigRows(config, input.pluginVersion ?? null, input.heldQueue ?? queue, input.pluginUpdateDetail ?? null, workerCapOf(input.runContext)),
    budget: input.budget ?? NOT_PROBED,
    run: buildRunPanel({
      config: config as Record<string, unknown>,
      runContext: input.runContext ?? null,
      pending: input.pending ?? [],
      docCarry: input.docCarry,
      docLifecycle: input.docLifecycle,
      parallel: input.parallel ? { queue, read: input.parallel } : undefined,
    }),
    concept_approvals: conceptApprovalRows(input.pending ?? [], {
      titleOf: (n) => issues[String(n)]?.title ?? '',
      issueUrl: (n) => issueWebUrl(forgeKind, forgeHost, config.repo ?? '', n),
    }),
    pending_decisions: pendingRows(input.pending ?? [], withhold),
    worker_context: input.workerContext ?? null,
    agent_wait: input.agentWait ? summarizeAgentWait(input.agentWait, input.generatedAt) : null,
    initiatives: buildInitiativeReport(queue),
    issues_per_pr: input.issuesPerPr ?? issuesPerPr(null, 0),
    pr_sizing_escape: computePrSizingEscapeRate(queue, ledger, input.mergedPrs ?? null, queue.campaign_started_at ?? null),
  };
}
