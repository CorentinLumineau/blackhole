import { issueMatchesScope, readScope } from '../forge-scope.ts';
import { ownerGateLabelOf,waitReason } from './campaign-status/blocked-classes.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { Initiative, InitiativeMilestone, OwnerDecision, PrDrain, QueueIssue, QueueJson } from './campaign-status/types.ts';
import type { ForgePr } from './forge-adapter/types.ts';
import type { Loop } from './improvement-loop/read-loops.ts';
import { isClaimStale } from './lane.ts';
import { hasNeedsChefLabel } from './merge-gate/merge-risk.ts';
import { isAgentPr, readOwnerApprovedLabels } from './open-pr-cap.ts';
import { answeredHolds, withAnsweredHolds } from './owner-hold.ts';
import { drainStep, reviewVerdict } from './pareto-order.ts';
import { isMilestoneOpen, openParents } from './wave-group.ts';

// A drain milestone finishes open pull requests before the milestones that depend on it start. It ends on its exit
// condition, never on its issues: no listed pull request is open, and with `stale_hours` no agent pull request has been
// without activity for longer. A pull request that waits on the owner never blocks: no worker could move it, and the
// work that lifts the hold may be in a milestone behind the drain.

type Initiatives = Record<string, Initiative>;

const FIELDS = ['prs', 'stale_hours'];
const FILE_FIELDS = ['id', 'issues', 'touch_paths', 'drain'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumberList = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.every((n) => Number.isInteger(n) && n > 0) && new Set(v).size === v.length;

/** Why `raw` is not an exit condition, or null. */
export function drainError(raw: unknown): string | null {
  if (!isObject(raw)) return 'drain is not an object';
  const keys = Object.keys(raw);
  if (!keys.length) return `drain is empty; it holds ${FIELDS.join(', ')}`;
  const unknown = keys.find((k) => !FIELDS.includes(k));
  if (unknown) return `drain has unknown field ${JSON.stringify(unknown)}; valid fields: ${FIELDS.join(', ')}`;
  if (raw.prs !== undefined && !isNumberList(raw.prs)) return 'drain prs is not a non-empty list of distinct pull request numbers';
  const hours = raw.stale_hours;
  if (hours !== undefined && !(typeof hours === 'number' && Number.isFinite(hours) && hours > 0)) return 'drain stale_hours is not a positive number';
  return null;
}

/** Why `raw` is not the content of a `--drain` file, or null. Ids are `D<number>`, so they never meet a designed `M<number>`. */
export function drainMilestonesError(raw: unknown): string | null {
  if (!Array.isArray(raw) || !raw.length) return 'the drain file is not a non-empty list of milestones';
  const seen = new Set<string>();
  for (const m of raw as unknown[]) {
    if (!isObject(m)) return 'a drain milestone is not an object';
    const { id } = m;
    if (typeof id !== 'string' || !/^D\d+$/.test(id)) return `drain milestone id ${JSON.stringify(id)} is not D<number>`;
    if (seen.has(id)) return `drain milestone id ${JSON.stringify(id)} is there twice`;
    seen.add(id);
    const unknown = Object.keys(m).find((k) => !FILE_FIELDS.includes(k));
    if (unknown) return `drain milestone ${id} has unknown field ${JSON.stringify(unknown)}; valid fields: ${FILE_FIELDS.join(', ')}`;
    if (!isNumberList(m.issues)) return `drain milestone ${id} has no issues: a non-empty list of distinct issue numbers`;
    const bad = drainError(m.drain);
    if (bad) return `drain milestone ${id} ${bad}`;
  }
  return null;
}

/** The milestones a checked `--drain` file adds. */
export const drainMilestones = (file: Array<Pick<InitiativeMilestone, 'id' | 'issues' | 'touch_paths' | 'drain'>>): InitiativeMilestone[] =>
  file.map(({ id, issues, touch_paths, drain }) => ({ id, issues, ...(touch_paths ? { touch_paths } : {}), depends_on: [], pr: null, status: 'pending', drain }));

/** Ids of the drain milestones that are not over: what every newly designed milestone depends on. */
export const openDrainIds = (milestones: InitiativeMilestone[]): string[] => milestones.filter((m) => m.drain && isMilestoneOpen(m)).map((m) => m.id);

/** What one forge sync knows about the open pull requests. */
export type DrainView = {
  /** Every open pull request of the repo, its times read through `withoutStaleNotices`: one that is not listed is merged or closed. */
  open: ForgePr[];
  /** Waiting on the owner, or on something that has to merge first and cannot move either. */
  held: ReadonlySet<number>;
  /** With a worker running on it. */
  running: ReadonlySet<number>;
  now: string;
  lane?: string | null;
};

/**
 * The open pull requests no worker can move, and the ones a worker is on. The owner's holds come from the queue as every
 * reader of the drain order takes it (`withAnsweredHolds`) and from the pull requests themselves, since one with no live
 * entry, or one another lane holds, can wait on the owner too. A hold then reaches each pull request that merges after it:
 * a stack child, and one whose `merge_after` names a held one or an issue with no pull request yet, whose work may be
 * behind the drain. An approved one of a gated batch is held too while an issue in scope is not approved (`merge-gate.md` § 1).
 */
export function prHolds(
  queue: QueueJson,
  decisions: OwnerDecision[],
  open: ForgePr[],
  config: Parameters<typeof readScope>[0] & { decisions?: unknown; merge_mode?: string },
  { loops = [], lane }: { loops?: Loop[]; lane?: string | null } = {},
): Pick<DrainView, 'held' | 'running'> {
  const issues = withAnsweredHolds(queue, decisions, loops).issues ?? {};
  const live = Object.entries(issues).flatMap(([key, issue]) => (typeof issue.pr === 'number' ? [{ n: Number(key), pr: issue.pr, issue, step: drainStep(issue) }] : []));
  const running = new Set(live.filter(({ issue, step }) => issue.dispatch && step?.kind === 'held' && step.reason === 'running').map(({ pr }) => pr));
  const waitsOnOwner = ({ issue, step }: (typeof live)[number]): boolean =>
    step !== null && ((step.kind === 'held' && (step.reason === 'owner' || step.reason === 'owner-merge')) || (issue.status === 'blocked' && waitReason(issue, issues, null).owner) || issue.merge_hold === true);
  const held = new Set(live.filter(waitsOnOwner).map(({ pr }) => pr));
  const pending = ownerGateLabelOf(config);
  const approved = readOwnerApprovedLabels(config);
  const holdOf = answeredHolds(decisions);
  for (const p of open) {
    const gated = p.labels?.includes(pending) && !p.labels.some((l) => approved.has(l));
    const links = live.filter(({ pr }) => pr === p.number);
    const isAnsweredHold = links.length ? links.some(({ n }) => holdOf(n, p.number)) : holdOf(p.number) !== undefined;
    if (gated || hasNeedsChefLabel(p.labels) || isAnsweredHold) held.add(p.number);
  }

  const openNumbers = new Set(open.map((p) => p.number));
  // Only an agent branch is a stack parent: a fork's `main`, or a promotion from an integration branch, shares its name with a base and holds nothing on it.
  const parentOf = new Map(open.map((p) => [p.number, open.find((q) => q.number !== p.number && isAgentPr(q, { lane }) && q.headRefName === p.baseRefName)?.number]));
  const isStuck = (n: number | null | undefined): boolean => typeof n === 'number' && openNumbers.has(n) && held.has(n);
  const isHeldBack = (p: ForgePr): boolean =>
    isStuck(parentOf.get(p.number)) ||
    live.some(({ pr, issue, step }) => {
      if (pr !== p.number || step === null) return false;
      const before = (issue.merge_after ?? []).map((n) => issues[String(n)]).filter((dep) => dep && !DONE_STATUSES.includes(dep.status ?? ''));
      return isStuck(issue.stacked_on_pr ?? issues[String(issue.stacked_on)]?.pr) || before.some((dep) => typeof dep.pr !== 'number' || held.has(dep.pr));
    });
  const spread = (canHold: (p: ForgePr) => boolean): void => {
    for (let size = -1; size !== held.size; ) {
      size = held.size;
      for (const p of open) if (canHold(p) && isHeldBack(p)) held.add(p.number);
    }
  };
  spread(() => true);

  // A batch hold leaves reviews and fix rounds possible, so it reaches only what has no step of its own left before its parent merges.
  const approvedPrs = new Set(live.filter(({ issue }) => reviewVerdict(issue) === 'LGTM').map(({ pr }) => pr));
  const isOnlyWaiting = (p: ForgePr): boolean => live.every(({ pr, step }) => pr !== p.number || step === null || (step.kind === 'held' && step.reason === 'foreign' && approvedPrs.has(pr)));
  const isApproved = (i: QueueIssue): boolean => reviewVerdict(i) === 'LGTM' || (typeof i.pr === 'number' && approvedPrs.has(i.pr));
  const scope = readScope(config);
  const inScope = (i: QueueIssue): boolean => issueMatchesScope({ milestone: i.milestone ? { title: i.milestone } : null, labels: (i.labels ?? []).map((name) => ({ name })) }, scope);
  const isBatchWaiting = config.merge_mode === 'gated-batch' && Object.values(issues).some((i) => !DONE_STATUSES.includes(i.status ?? '') && inScope(i) && !isApproved(i));
  if (isBatchWaiting) {
    for (const { pr, step } of live) if (step?.kind === 'action' && step.action === 'merge-gate') held.add(pr);
    spread(isOnlyWaiting);
  }
  return { held, running };
}

/** The pull requests that keep `drain` open, in ascending order. */
function blocking(drain: PrDrain, { open, held, running, now, lane }: DrainView): number[] {
  const isStale = (p: ForgePr, hours: number): boolean =>
    isAgentPr(p, { lane }) && !running.has(p.number) && ((!p.updatedAt && !p.createdAt) || isClaimStale({ updatedAt: p.updatedAt, activityAt: p.createdAt, now: Date.parse(now), leaseHours: hours }));
  return open
    .filter((p) => !held.has(p.number) && (drain.prs?.includes(p.number) || (drain.stale_hours !== undefined && isStale(p, drain.stale_hours))))
    .map((p) => p.number)
    .sort((a, b) => a - b);
}

export type DrainReport = { initiative: string; milestone: string; open: number[] };

/** The initiatives with each drain milestone whose exit condition holds `closed`, and what the others still wait for. Pure. */
export function settleDrains(initiatives: Initiatives, view: DrainView, issues: Record<string, QueueIssue> = {}): { initiatives: Initiatives; drains: DrainReport[] } {
  const next = structuredClone(initiatives);
  const drains: DrainReport[] = [];
  for (const [id, ini] of Object.entries(next)) {
    if (ini.status !== 'active') continue;
    for (const m of ini.milestones) {
      if (!m.drain || !isMilestoneOpen(m) || openParents(id, ini, m, issues).length) continue;
      const open = blocking(m.drain, view);
      if (!open.length) m.status = 'closed';
      drains.push({ initiative: id, milestone: m.id, open });
    }
  }
  return { initiatives: next, drains };
}
