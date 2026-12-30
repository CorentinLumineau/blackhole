import { DONE_STATUSES, isSameRepoKey } from './campaign-status/queue.ts';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { candidatesOf } from './initiative-design.ts';
import { isLaneNote } from './forge-sync.ts';
import { LANE_LABEL_PREFIX } from './lane.ts';
import { finishedAs, isMilestoneOpen, movedAway } from './wave-group.ts';

// What the forge sync repairs each turn (ADR-139 § Invariants I3 and I6): an entry whose worker is lost, a milestone or
// an initiative whose recorded status no longer follows from its issues. Pure: the clock and every observation come in.

type Issues = Record<string, QueueIssue>;
type Initiatives = Record<string, Initiative>;

/** A worker with no sign of life for this long is lost. */
export const WORKER_LEASE_MS = 2 * 60 * 60_000;
/** The same, once the process that started the worker is known to be gone: a subagent does not outlive its session. */
export const GONE_OWNER_LEASE_MS = 10 * 60_000;

export type RepairView = {
  now: string;
  /** When a worktree of this host last changed for the issue, in epoch ms; null when none shows a time. */
  activityAt: (issue: number) => number | null;
  /** Whether the session that was running at `at` on this campaign dir is proven gone (`ownerGoneAt`). */
  ownerGone?: (at: number) => boolean;
  /** Whether another holder of a shared queue holds, or may hold, the issue: its worker runs where this host sees no sign of it, so no sign here frees it. */
  heldElsewhere?: (issue: number) => boolean;
  /** When the pull request last changed on the forge. */
  prUpdatedAt?: (pr: number) => string | null | undefined;
};

/** A worker that was lost: `status` is what its entry has now. */
export type Orphan = { issue: number; role: string | null; status: string; idle_minutes: number };
export type RepairResult<T> = { issues: Record<string, T>; orphans: Orphan[]; unproven: number[] };

/**
 * Frees each entry whose worker shows no sign of life: its stamp goes, and one with no pull request returns to `ready`.
 * Phase, branch, worktree and pull request stay, so the next worker continues. The signs are the stamp, the worktree and the
 * pull request; the session's heartbeat is none, since a session outlives a worker it lost. A grouped entry follows its lead.
 * `unproven` lists `in-flight` entries with no stamp, no pull request and no worktree: nothing says when they last moved.
 */
export function repairOrphans<T extends QueueIssue>(issues: Record<string, T>, view: RepairView): RepairResult<T> {
  const now = Date.parse(view.now);
  const out = { ...issues };
  const orphans: Orphan[] = [];
  const unproven: number[] = [];
  for (const [key, entry] of Object.entries(issues)) {
    if (!isSameRepoKey(key) || DONE_STATUSES.includes(entry.status ?? '')) continue;
    const isBare = !entry.dispatch && entry.status === 'in-flight' && typeof entry.pr !== 'number';
    if (!entry.dispatch && !isBare) continue;
    const lead = String(entry.group_lead ?? key);
    const stamp = entry.dispatch ?? issues[lead]?.dispatch;
    const times = [stamp && Date.parse(stamp.at), view.activityAt(Number(key)), lead === key ? null : view.activityAt(Number(lead)), typeof entry.pr === 'number' ? Date.parse(view.prUpdatedAt?.(entry.pr) ?? '') : null];
    const signs = times.filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
    if (!signs.length) {
      unproven.push(Number(key));
      continue;
    }
    const idle = now - Math.max(...signs);
    const isGone = stamp !== undefined && view.ownerGone?.(Date.parse(stamp.at)) === true;
    if (idle < (isGone ? GONE_OWNER_LEASE_MS : WORKER_LEASE_MS) || view.heldElsewhere?.(Number(key))) continue;
    const { dispatch: _stamp, ...rest } = entry;
    const status = entry.status === 'in-flight' && typeof entry.pr !== 'number' ? 'ready' : (entry.status ?? 'ready');
    out[key] = { ...rest, status } as T;
    orphans.push({ issue: Number(key), role: stamp?.role ?? null, status, idle_minutes: Math.round(idle / 60_000) });
  }
  return { issues: out, orphans, unproven };
}

export type MilestoneMove = { initiative: string; milestone: string; status: 'merged' | 'closed' | 'pending' };
export type SettleResult = {
  initiatives: Initiatives;
  moved: MilestoneMove[];
  /** Initiatives that became `done`. */
  finished: string[];
  /** Perpetual initiatives with no open milestone while issues are free to plan: they need a new design. */
  replan: string[];
};

/** The issues of milestone `milestone` with a worker, a review or an open pull request. */
export const workedIssues = (id: string, milestone: string, members: number[], issues: Issues): number[] =>
  members.filter((n) => {
    const e = issues[String(n)];
    if (!e || DONE_STATUSES.includes(e.status ?? '') || movedAway(e, id, milestone)) return false;
    return e.status === 'in-flight' || e.dispatch !== undefined || typeof e.pr === 'number';
  });

/** Whether nothing of this campaign holds a milestone any more: no issue of it is worked on, and none carries a claim label of its own. */
const isAbandoned = (id: string, m: Initiative['milestones'][number], issues: Issues): boolean =>
  !workedIssues(id, m.id, m.issues, issues).length &&
  !m.issues.some((n) => {
    const e = issues[String(n)];
    return e !== undefined && !movedAway(e, id, m.id) && !(e.status === 'blocked' && isLaneNote(e.notes)) && e.labels?.some((l) => l.startsWith(LANE_LABEL_PREFIX));
  });

/**
 * Gives milestone `milestone` back: the issues nobody works on lose their claim fields and the milestone is `pending`, or ends
 * when none is left. One with a worker or an open pull request keeps both (`kept`), and so does the milestone. Pure.
 */
export function releaseMilestone(issues: Issues, initiatives: Initiatives, id: string, milestone: string): { issues: Issues; initiatives: Initiatives; released: number[]; kept: number[] } {
  const claimed = Object.keys(issues).filter((n) => issues[n].initiative === id && issues[n].milestone_id === milestone).map(Number);
  const kept = workedIssues(id, milestone, claimed, issues);
  const released = claimed.filter((n) => !kept.includes(n));
  const nextIssues = { ...issues };
  for (const n of released) {
    const { initiative: _initiative, milestone_id: _milestone, ...free } = issues[String(n)];
    if (!DONE_STATUSES.includes(free.status ?? '')) nextIssues[String(n)] = free;
  }
  const next = structuredClone(initiatives);
  const m = next[id]?.milestones.find((x) => x.id === milestone);
  if (m && m.status === 'in-flight' && !kept.length) m.status = finishedAs(id, m, issues) ?? 'pending';
  return { issues: nextIssues, initiatives: next, released, kept };
}

/**
 * Writes the status that follows from the issues: a milestone with none left is `merged` or `closed`, an `in-flight` one
 * nothing holds any more is `pending` again, and an active initiative with no open milestone is `done`, unless it is perpetual
 * or `keeps` says other work of it goes on. A perpetual one asks for a new design once an issue is free (`candidatesOf`, read
 * from `judged` when given so answered owner holds and paused initiatives keep it quiet without altering `issues`). A drain
 * milestone ends by its own condition (`settleDrains`); a paused initiative stays paused, since only its owner decides what
 * comes next.
 */
export function settleInitiatives(
  initiatives: Initiatives,
  issues: Issues,
  keeps: (id: string) => boolean = () => false,
  holdLabels: readonly string[] = [],
  judged: Issues = issues,
): SettleResult {
  const next = structuredClone(initiatives);
  const out: SettleResult = { initiatives: next, moved: [], finished: [], replan: [] };
  for (const [id, ini] of Object.entries(next)) {
    if (ini.status !== 'active' && ini.status !== 'paused') continue;
    for (const m of ini.milestones) {
      if (!isMilestoneOpen(m) || m.drain) continue;
      const status = finishedAs(id, m, issues) ?? (m.status === 'in-flight' && isAbandoned(id, m, issues) ? 'pending' : null);
      if (!status) continue;
      m.status = status;
      out.moved.push({ initiative: id, milestone: m.id, status });
    }
    if (ini.status !== 'active' || ini.milestones.some(isMilestoneOpen)) continue;
    if (ini.perpetual) {
      if (candidatesOf(judged, new Set(), holdLabels).candidates.length) out.replan.push(id);
    } else if (!keeps(id)) {
      ini.status = 'done';
      out.finished.push(id);
    }
  }
  return out;
}
