import { ownerGateLabelOf, waitReason } from './campaign-status/blocked-classes.ts';
import type { Initiative, InitiativeMilestone, OwnerDecision, PrDrain, QueueIssue } from './campaign-status/types.ts';
import type { ForgePr } from './forge-adapter/types.ts';
import { isClaimStale } from './lane.ts';
import { isAgentPr, readOwnerApprovedLabels } from './open-pr-cap.ts';
import { answeredHolds } from './owner-hold.ts';
import { drainStep } from './pareto-order.ts';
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
  ownerHeld: ReadonlySet<number>;
  /** With a worker running on it. */
  running: ReadonlySet<number>;
  now: string;
  lane?: string | null;
};

/** The pull requests that wait on the owner and the ones a worker is on, from the queue, the answered decisions and the gate labels. */
export function prHolds(issues: Record<string, QueueIssue>, decisions: OwnerDecision[], open: ForgePr[], config: { decisions?: unknown }): Pick<DrainView, 'ownerHeld' | 'running'> {
  const ownerHeld = new Set<number>();
  const running = new Set<number>();
  const linked = new Map<number, number[]>();
  for (const [key, issue] of Object.entries(issues)) {
    if (typeof issue.pr !== 'number') continue;
    linked.set(issue.pr, [...(linked.get(issue.pr) ?? []), Number(key)]);
    const step = drainStep(issue);
    if (!step) continue;
    const reason = step.kind === 'held' ? step.reason : null;
    if (reason === 'running') running.add(issue.pr);
    else if (reason === 'owner' || reason === 'owner-merge' || waitReason(issue, issues, null).owner) ownerHeld.add(issue.pr);
  }
  const pending = ownerGateLabelOf(config);
  const approved = readOwnerApprovedLabels(config);
  const holdOf = answeredHolds(decisions);
  for (const p of open) {
    const gated = p.labels?.includes(pending) && !p.labels.some((l) => approved.has(l));
    // Read per pull request, not per queue entry: one with no live entry, or one another lane holds, can wait on the owner too.
    if (gated || holdOf(p.number, ...(linked.get(p.number) ?? []))) ownerHeld.add(p.number);
  }
  return { ownerHeld, running };
}

/** The pull requests that keep `drain` open, in ascending order. */
function blocking(drain: PrDrain, { open, ownerHeld, running, now, lane }: DrainView): number[] {
  const isStale = (p: ForgePr, hours: number): boolean =>
    isAgentPr(p, { lane }) && !running.has(p.number) && ((!p.updatedAt && !p.createdAt) || isClaimStale({ updatedAt: p.updatedAt, activityAt: p.createdAt, now: Date.parse(now), leaseHours: hours }));
  return open
    .filter((p) => !ownerHeld.has(p.number) && (drain.prs?.includes(p.number) || (drain.stale_hours !== undefined && isStale(p, drain.stale_hours))))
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
