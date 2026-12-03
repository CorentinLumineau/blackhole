import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { mergeNextOrder, trunkFixIssues } from './merge-next.ts';
import type { DrainAction, DrainWorkerStep } from './wave-shape.ts';

export type { DrainAction, DrainWorkerStep } from './wave-shape.ts';

// Batch order of `queue-dag.md` Steps 4-5, as a pure function over the queue's issues:
// drain -> wave -> pin -> priority -> effort -> number. Drain work (an own open PR that still needs
// a step) outranks every new issue whatever its wave; merge actions come first, in `mergeNextOrder`
// order. The priority is the one the forge sync stored, never recomputed here.

type Issues = Record<string, QueueIssue>;

const isDone = (i: QueueIssue | undefined): boolean => DONE_STATUSES.includes(i?.status ?? '');

// Notes that decide who may act on an open PR (`queue-dag.md` § notes, the closed token list).
const FOREIGN_HOLD = /^(?:another lane|open PR|another session):/;
const DELIVERED = /^(?:delivered-at-LGTM|needs-chef)/;
const OWNER_GATE = /awaiting-user|awaiting-plan|linked-pr-landed/;
const TRUNK_GATE = /waiting-on-trunk-fix/;
const CI_RED = /\bci-red\b/;
const REBASE = /\brestack\b|merge-conflict-semantic/;
const ARTIFACT_UNPROMOTED = /\bartifact-unpromoted\b/;
const LABEL_MISSING = /\blabel-missing\b/;

export type HeldReason = 'running' | 'owner-merge' | 'owner' | 'trunk-fix' | 'foreign' | 'pr-state-unknown';
export type DrainStep =
  | { kind: 'worker'; step: DrainWorkerStep; weight: 'light' | 'heavy' }
  | { kind: 'action'; action: DrainAction; weight: 'light' }
  | { kind: 'held'; reason: HeldReason; weight: null };

const worker = (step: DrainWorkerStep, weight: 'light' | 'heavy'): DrainStep => ({ kind: 'worker', step, weight });
const held = (reason: HeldReason): DrainStep => ({ kind: 'held', reason, weight: null });

/**
 * What an open own PR needs next, from its notes and `pr_facts`; first match wins. Null when the
 * entry is done or has neither a PR nor a live `dispatch` stamp. An absent `pr_facts` reads as an
 * open PR with no verdict. `mergeable: null` is never clean: only an explicit false asks for a rebase.
 */
export function drainStep(issue: QueueIssue): DrainStep | null {
  if (isDone(issue) || (typeof issue.pr !== 'number' && !issue.dispatch)) return null;
  const notes = issue.notes ?? '';
  if (issue.dispatch) return held('running');
  if (FOREIGN_HOLD.test(notes)) return held('foreign');
  if (OWNER_GATE.test(notes)) return held('owner');
  if (TRUNK_GATE.test(notes)) return held('trunk-fix');
  if (DELIVERED.test(notes)) return held('owner-merge');
  if (issue.pr_facts && issue.pr_facts.state !== 'open') return held('pr-state-unknown');
  const verdict = issue.pr_facts?.verdict ?? null;
  if (verdict !== 'LGTM' && verdict !== 'NEEDS_CHANGES' && verdict !== 'CRITICAL_ISSUES') return worker('review', 'light');
  if (verdict !== 'LGTM') return worker('fix-round', 'heavy');
  if (CI_RED.test(notes)) return worker('ci-fix', 'heavy');
  if (issue.pr_facts?.mergeable === false || REBASE.test(notes)) return worker('rebase', 'heavy');
  if (ARTIFACT_UNPROMOTED.test(notes)) return worker('promote-artifact', 'light');
  if (LABEL_MISSING.test(notes)) return { kind: 'action', action: 'fix-metadata', weight: 'light' };
  return { kind: 'action', action: 'merge-gate', weight: 'light' };
}

/** Why a `ready` entry with no PR is not dispatched; null when it is free to take. */
export function readyHold(issue: QueueIssue): 'owner' | 'foreign' | 'trunk-fix' | null {
  const notes = issue.notes ?? '';
  if (FOREIGN_HOLD.test(notes)) return 'foreign';
  if (OWNER_GATE.test(notes)) return 'owner';
  if (TRUNK_GATE.test(notes)) return 'trunk-fix';
  return null;
}

/** The entries held back, by issue number, with the reason: a held drain entry, or a held `ready` one. */
export function heldOf(issues: Issues): Array<{ issue: number; reason: HeldReason }> {
  const out: Array<{ issue: number; reason: HeldReason }> = [];
  for (const [key, issue] of Object.entries(issues)) {
    const step = drainStep(issue);
    const reason = step ? (step.kind === 'held' ? step.reason : null) : issue.status === 'ready' ? readyHold(issue) : null;
    if (reason) out.push({ issue: Number(key), reason });
  }
  return out.sort((a, b) => a.issue - b.issue);
}

/** Spawnable or runnable now: an action, a worker step, or a `ready` entry nothing holds. */
const isCandidate = (issue: QueueIssue): boolean => {
  const step = drainStep(issue);
  return step ? step.kind !== 'held' : issue.status === 'ready' && readyHold(issue) === null;
};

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
 * The issue numbers `include` accepts, in selection order: group (merge actions in `mergeNextOrder`
 * order, then worker steps, then everything else), wave (drain work is wave 0), owner pin
 * (`userQueueOrder` position, unpinned last), stored priority desc, effort asc, oldest. A pin moves
 * an issue to the front of its group in its own wave only; it never lifts an issue over a drain
 * step or an unmet dependency.
 */
export function orderIssues(issues: Issues, include: (issue: QueueIssue) => boolean, userQueueOrder: number[] = []): number[] {
  const { waves } = waveOf(issues);
  const merge = mergeNextOrder(issues, trunkFixIssues(issues)).items.map((m) => m.issue);
  const rank = (n: number) => {
    const issue = issues[String(n)];
    const step = drainStep(issue);
    const pareto = issue.pareto;
    const pin = userQueueOrder.indexOf(n);
    const at = merge.indexOf(n);
    return {
      group: step?.kind === 'action' ? 0 : step?.kind === 'worker' ? 1 : 2,
      merge: step?.kind === 'action' && at !== -1 ? at : Number.POSITIVE_INFINITY,
      wave: step ? 0 : waves[n],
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
      return x.group - y.group || x.merge - y.merge || x.wave - y.wave || x.pin - y.pin || y.priority - x.priority || x.effort - y.effort || a - b;
    });
}

/** Merge actions, own open PRs that need a worker, and `ready` issues nothing holds, in selection order. */
export const orderReady = (issues: Issues, userQueueOrder: number[] = []): number[] =>
  orderIssues(issues, isCandidate, userQueueOrder);

/**
 * Up to `limit` spawnable issues in `orderReady` order: worker steps, then new `ready` issues whose
 * dependencies are all merged or closed. Merge actions run in the orchestrator and take no slot.
 */
export function selectBatch(issues: Issues, limit: number, userQueueOrder: number[] = []): number[] {
  if (limit <= 0) return [];
  const spawnable = (n: number): boolean => {
    const issue = issues[String(n)];
    const step = drainStep(issue);
    if (step) return step.kind === 'worker';
    return (issue.depends_on ?? []).every((d) => isDone(issues[String(d)]));
  };
  return orderReady(issues, userQueueOrder).filter(spawnable).slice(0, limit);
}

/** The issues of `batch` that carry no stored score: `pareto-order.ts --require-scored` fails on them. */
export const unscoredIn = (issues: Issues, batch: number[]): number[] => batch.filter((n) => !issues[String(n)]?.pareto);

/**
 * Drain-first check of a proposed spawn batch: the new issues it holds (`offenders`) while an own
 * open PR that needs a worker is left out (`skipped`). `lightOnly` is the resource-gate `defer`
 * case, where only light worker steps count as spawnable. `ok` is false only when both are non-empty.
 */
export function checkBatch(
  issues: Issues,
  batch: number[],
  lightOnly = false,
): { ok: boolean; offenders: number[]; skipped: number[] } {
  const inBatch = new Set(batch);
  const offenders = batch.filter((n) => !drainStep(issues[String(n)] ?? {}));
  const skipped = orderReady(issues).filter((n) => {
    const step = drainStep(issues[String(n)]);
    return step?.kind === 'worker' && (!lightOnly || step.weight === 'light') && !inBatch.has(n);
  });
  return { ok: !(offenders.length && skipped.length), offenders, skipped };
}
