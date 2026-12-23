import type { OwnerDecision, QueueIssue, QueueJson } from './campaign-status/types.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { Loop } from './improvement-loop/read-loops.ts';
import { initiativeMembers } from './initiative-members.ts';
import { drainStep } from './pareto-order.ts';

const HOLD_ANSWER = /^hold\b/i;

export const isHold = (d: { answer?: unknown }): boolean => typeof d.answer === 'string' && HOLD_ANSWER.test(d.answer.trim());

/** Looks up the answered decision that holds an issue or pull request, given its numbers: the latest decision naming one of them wins, so a later non-hold answer releases it. */
export function answeredHolds(decisions: OwnerDecision[]): (...refs: number[]) => OwnerDecision | undefined {
  const latest = new Map<number, number>();
  decisions.forEach((d, at) => d.refs?.forEach((ref) => latest.set(ref, at)));
  return (...refs) => {
    const d = decisions[Math.max(...refs.map((ref) => latest.get(ref) ?? -1))];
    return d && isHold(d) ? d : undefined;
  };
}

/**
 * An in-memory view of the queue in which every entry an answered owner decision still holds carries
 * an `awaiting-user:` note, the token `drainStep` already reads as an owner gate. A decision ref binds
 * the entry keyed by that number and the entry whose `pr` equals it (`answeredHolds`). Done entries are
 * never overlaid, and the queue file is never written: the note exists only on the returned copies.
 */
export function applyAnsweredHolds(issues: Record<string, QueueIssue>, decisions: OwnerDecision[]): Record<string, QueueIssue> {
  const holdOf = answeredHolds(decisions);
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
 * reads as an owner gate. A merge needs no worker, so an issue whose next step is a merge action keeps it.
 */
export function holdPaused(issues: Record<string, QueueIssue>, initiatives: QueueJson['initiatives'], loops: Loop[] = []): Record<string, QueueIssue> {
  if (!Object.values(initiatives ?? {}).some((i) => i.status === 'paused')) return issues;
  const members = initiativeMembers(issues, initiatives, loops);
  return Object.fromEntries(
    Object.entries(issues).map(([key, issue]) => {
      const id = members.get(key);
      const free = id === undefined || initiatives?.[id]?.status !== 'paused' || DONE_STATUSES.includes(issue.status ?? '') || drainStep(issue)?.kind === 'action';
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
