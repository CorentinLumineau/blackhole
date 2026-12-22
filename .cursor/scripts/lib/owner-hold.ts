import type { OwnerDecision, QueueIssue, QueueJson } from './campaign-status/types.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import { loopIssueTitle } from './improvement-loop/next.ts';
import type { Loop } from './improvement-loop/read-loops.ts';
import { drainStep } from './pareto-order.ts';
import { droppedSets } from './wave-group.ts';

const HOLD_ANSWER = /^hold\b/i;

/**
 * An in-memory view of the queue in which every entry an answered owner decision still holds carries
 * an `awaiting-user:` note, the token `drainStep` already reads as an owner gate. A decision ref binds
 * the entry keyed by that number and the entry whose `pr` equals it; the latest decision naming either
 * wins, so a later non-hold answer releases it. Done entries are never overlaid, and the queue file is
 * never written: the note exists only on the returned copies.
 */
export function applyAnsweredHolds(issues: Record<string, QueueIssue>, decisions: OwnerDecision[]): Record<string, QueueIssue> {
  const latest = new Map<number, number>();
  decisions.forEach((d, at) => d.refs?.forEach((ref) => latest.set(ref, at)));
  const holdOf = (...refs: number[]): OwnerDecision | undefined => {
    const d = decisions[Math.max(...refs.map((ref) => latest.get(ref) ?? -1))];
    return d && typeof d.answer === 'string' && HOLD_ANSWER.test(d.answer.trim()) ? d : undefined;
  };
  const out: Record<string, QueueIssue> = {};
  for (const [key, issue] of Object.entries(issues)) {
    const d = DONE_STATUSES.includes(issue.status ?? '') ? undefined : holdOf(Number(key), ...(typeof issue.pr === 'number' ? [issue.pr] : []));
    if (!d) {
      out[key] = issue;
      continue;
    }
    const note = `awaiting-user: ${d.id ?? 'owner decision'} hold`;
    out[key] = { ...issue, notes: issue.notes ? `${issue.notes}; ${note}` : note };
  }
  return out;
}

/**
 * An in-memory view in which the issues of a paused initiative carry an `awaiting-user:` note, the token `drainStep`
 * reads as an owner gate. The issue of a paused initiative's loop is one of them, though no milestone may list it yet.
 * A merge needs no worker, so an issue whose next step is a merge action keeps it.
 */
export function holdPaused(issues: Record<string, QueueIssue>, initiatives: QueueJson['initiatives'], loops: Loop[] = []): Record<string, QueueIssue> {
  const pausedBy = new Map<string, string>();
  const loopTitles = new Map(loops.filter((l) => initiatives?.[l.manifest.initiative.id]?.status === 'paused').map((l) => [loopIssueTitle(l.manifest.id), l.manifest.initiative.id]));
  for (const [id, ini] of Object.entries(initiatives ?? {})) {
    if (ini.status !== 'paused') continue;
    for (const m of ini.milestones) {
      const { permanent } = droppedSets(m.dropped);
      for (const n of m.issues) if (!permanent.has(n)) pausedBy.set(String(n), id);
    }
  }
  if (!pausedBy.size && !loopTitles.size) return issues;
  return Object.fromEntries(
    Object.entries(issues).map(([key, issue]) => {
      const id = pausedBy.get(key) ?? loopTitles.get(issue.title ?? '');
      const free = id === undefined || (issue.initiative !== undefined && issue.initiative !== id) || DONE_STATUSES.includes(issue.status ?? '') || drainStep(issue)?.kind === 'action';
      if (free) return [key, issue];
      const note = `awaiting-user: initiative ${id} paused`;
      return [key, { ...issue, notes: issue.notes ? `${issue.notes}; ${note}` : note }];
    }),
  );
}

/** The queue as a reader of the drain order takes it, in place of the raw file: answered owner holds and paused initiatives applied. */
export const withAnsweredHolds = (queue: QueueJson, decisions: OwnerDecision[], loops: Loop[] = []): QueueJson => ({
  ...queue,
  issues: holdPaused(applyAnsweredHolds(queue.issues ?? {}, decisions), queue.initiatives, loops),
});
