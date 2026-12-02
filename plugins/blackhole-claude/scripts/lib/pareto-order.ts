import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';

// Wave computation and batch order of `queue-dag.md` Steps 4-5, as a pure function over the queue's
// issues: wave asc, drain (own open PR that still needs work) before new ready, stored Pareto
// priority desc, effort asc, oldest (issue number asc; forge numbers grow with creation time). The
// priority is the one the forge sync stored, never recomputed here.

type Issues = Record<string, QueueIssue>;

const isDone = (i: QueueIssue | undefined): boolean => DONE_STATUSES.includes(i?.status ?? '');

// Notes that mean this open PR is not ours to drain: already delivered, held for the owner, held by
// another lane/session, or gated on the owner / a trunk fix (`queue-dag.md` Steps 2 and 5).
const FOREIGN_HOLD = /^(?:another lane|open PR|another session):/;
const DELIVERED = /^(?:delivered-at-LGTM|needs-chef)/;
const OWNER_GATE = /awaiting-user|awaiting-plan|waiting-on-trunk-fix|linked-pr-landed/;

/**
 * An own open PR that still needs review, a BLOCK fix, a rebase, or a CI fix. Queue.json has no CI
 * or mergeability fields: a numeric `pr` that is not done and not a delivered/foreign/owner-gate
 * note is the drain set. `delivered-at-LGTM` is written only after LGTM, green CI, and no conflict.
 */
export function needsDrain(issue: QueueIssue): boolean {
  if (typeof issue.pr !== 'number') return false;
  if (DONE_STATUSES.includes(issue.status ?? '')) return false;
  const notes = issue.notes ?? '';
  return !FOREIGN_HOLD.test(notes) && !DELIVERED.test(notes) && !OWNER_GATE.test(notes);
}

const isCandidate = (issue: QueueIssue): boolean => issue.status === 'ready' || needsDrain(issue);

/**
 * Wave 0: no unmet dependency. Wave N: 1 + the highest wave of an unmet dependency. A dependency is
 * met when it is merged or closed; one the queue does not list counts as unmet at wave 0. An issue
 * on a dependency cycle takes wave 0 for the edge that closes the cycle, and is reported in `cycles`.
 */
export function waveOf(issues: Issues): { waves: Record<number, number>; cycles: number[] } {
  const waves: Record<number, number> = {};
  const cycles = new Set<number>();
  const visiting = new Set<number>();
  const visit = (n: number): number => {
    if (waves[n] !== undefined) return waves[n];
    if (visiting.has(n)) {
      cycles.add(n);
      return -1;
    }
    visiting.add(n);
    let wave = 0;
    for (const dep of issues[String(n)]?.depends_on ?? []) {
      if (isDone(issues[String(dep)])) continue;
      wave = Math.max(wave, visit(dep) + 1);
    }
    visiting.delete(n);
    waves[n] = wave;
    return wave;
  };
  for (const key of Object.keys(issues).map(Number).sort((a, b) => a - b)) visit(key);
  return { waves, cycles: [...cycles].sort((a, b) => a - b) };
}

/**
 * The issue numbers `include` accepts, in selection order: wave, drain (own open PR that still
 * needs work) before any new ready issue, owner pin (`userQueueOrder` position, unpinned last),
 * stored priority desc, effort asc, oldest. A pin moves an issue to the front of its drain/ready
 * group in its own wave only; it never lifts an issue over an unmet dependency or over a drain PR.
 */
export function orderIssues(issues: Issues, include: (issue: QueueIssue) => boolean, userQueueOrder: number[] = []): number[] {
  const { waves } = waveOf(issues);
  const rank = (n: number) => {
    const issue = issues[String(n)];
    const pareto = issue.pareto;
    const pin = userQueueOrder.indexOf(n);
    return {
      wave: waves[n],
      drain: needsDrain(issue) ? 0 : 1,
      pin: pin === -1 ? Number.POSITIVE_INFINITY : pin,
      priority: pareto?.priority ?? -1,
      effort: pareto?.effort ?? Number.POSITIVE_INFINITY,
    };
  };
  return Object.entries(issues)
    .filter(([, i]) => include(i))
    .map(([n]) => Number(n))
    .sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      return x.wave - y.wave || x.drain - y.drain || x.pin - y.pin || y.priority - x.priority || x.effort - y.effort || a - b;
    });
}

/** Ready issues and own open PRs that still need work, in selection order. */
export const orderReady = (issues: Issues, userQueueOrder: number[] = []): number[] =>
  orderIssues(issues, isCandidate, userQueueOrder);

/**
 * Up to `limit` issues from the current (lowest) wave: drain first, then new ready, then
 * `userQueueOrder`, then the Pareto order (`queue-dag.md` Step 5).
 */
export function selectBatch(issues: Issues, limit: number, userQueueOrder: number[] = []): number[] {
  const ordered = orderReady(issues, userQueueOrder);
  if (ordered.length === 0 || limit <= 0) return [];
  const { waves } = waveOf(issues);
  const current = waves[ordered[0]];
  return ordered.filter((n) => waves[n] === current).slice(0, limit);
}

/** The issues of `batch` that carry no stored score: `pareto-order.ts --require-scored` fails on them. */
export const unscoredIn = (issues: Issues, batch: number[]): number[] => batch.filter((n) => !issues[String(n)]?.pareto);
