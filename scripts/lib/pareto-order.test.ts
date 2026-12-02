import { describe, expect, test } from 'bun:test';
import type { QueueIssue } from './campaign-status/types.ts';
import { needsDrain, orderIssues, orderReady, selectBatch, unscoredIn, waveOf } from './pareto-order.ts';

const p = (gain: number, effort: number) => ({ gain, effort, priority: gain * (11 - effort) });
const ready = (extra: QueueIssue = {}): QueueIssue => ({ status: 'ready', ...extra });
// priority 48 = (8,5); 70 = (10,4) = (7,1), so #2, #3 and #5 tie on priority and differ on effort.
const fixture = (): Record<string, QueueIssue> => ({
  '1': ready({ pareto: p(8, 5) }),
  '2': ready({ pareto: p(10, 4) }),
  '3': ready({ pareto: p(7, 1) }),
  '4': ready(),
  '5': ready({ pareto: p(7, 1) }),
  '6': ready({ pareto: p(10, 1), depends_on: [1] }),
});

describe('waveOf', () => {
  test('no deps is wave 0; an unmet dep adds a wave; a merged or closed dep does not', () => {
    const issues = {
      '1': { status: 'in-flight' },
      '2': ready({ depends_on: [1] }),
      '3': ready({ depends_on: [2] }),
      '4': { status: 'merged' },
      '5': ready({ depends_on: [4] }),
      '6': ready({ depends_on: [1, 3] }),
    } as Record<string, QueueIssue>;
    const { waves, cycles } = waveOf(issues);
    expect(waves).toEqual({ 1: 0, 2: 1, 3: 2, 4: 0, 5: 0, 6: 3 });
    expect(cycles).toEqual([]);
  });
  test('a cycle terminates with a stable wave and is reported', () => {
    const issues = { '1': ready({ depends_on: [2] }), '2': ready({ depends_on: [1] }) } as Record<string, QueueIssue>;
    const first = waveOf(issues);
    expect(first.cycles).toEqual([1]); // the issue where the cycle closes
    expect(waveOf(issues).waves).toEqual(first.waves);
  });
});

describe('orderReady', () => {
  test('wave, then priority desc, then effort asc, then issue number; unscored last in its wave', () => {
    // 70s: #2 effort 4, #3 and #5 effort 1 -> effort asc puts 3,5 before 2; number asc breaks 3 vs 5.
    expect(orderReady(fixture())).toEqual([3, 5, 2, 1, 4, 6]);
  });
  test('in-flight and blocked issues without an open PR stay out', () => {
    const issues = { ...fixture(), '3': { status: 'in-flight', pareto: p(10, 1) }, '5': { status: 'blocked' } } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1, 4, 6]);
  });
  test('the stored priority is the key, not the label', () => {
    const issues = {
      '1': ready({ labels: ['pareto:P1'], pareto: p(2, 9) }),
      '2': ready({ labels: ['pareto:P4'], pareto: { gain: 9, effort: 1, priority: 90 } }),
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1]);
  });
});

describe('selectBatch', () => {
  test('takes from the lowest wave only', () => {
    expect(selectBatch(fixture(), 2)).toEqual([3, 5]);
    expect(selectBatch(fixture(), 10)).toEqual([3, 5, 2, 1, 4]);
  });
  test('user_queue_order wins over Pareto, within the current wave', () => {
    expect(selectBatch(fixture(), 3, [2, 6])).toEqual([2, 3, 5]);
  });
  test('unpinned issues follow stored priority, not key order or number', () => {
    const issues = { '1': ready({ pareto: p(2, 9) }), '9': ready({ pareto: p(9, 1) }) } as Record<string, QueueIssue>;
    expect(selectBatch(issues, 1)).toEqual([9]);
    expect(selectBatch(issues, 2, [])).toEqual([9, 1]);
  });
  test('an empty user_queue_order gives exactly the Pareto order', () => {
    expect(selectBatch(fixture(), 10, [])).toEqual(orderReady(fixture()).filter((n) => n !== 6));
  });
  test('a pinned low-priority issue ranks first in its wave', () => {
    expect(selectBatch(fixture(), 2, [4])).toEqual([4, 3]);
  });
  test('a pin in a later wave does not leapfrog a lower-wave issue', () => {
    expect(selectBatch(fixture(), 1, [6])).toEqual([3]);
  });
  test('empty and non-positive limits', () => {
    expect(selectBatch({}, 4)).toEqual([]);
    expect(selectBatch(fixture(), 0)).toEqual([]);
  });
});

describe('orderIssues', () => {
  test('a pin moves an issue to the front of its own wave, never over a lower wave', () => {
    const all = () => true;
    expect(orderIssues(fixture(), all, [4, 6])).toEqual([4, 3, 5, 2, 1, 6]);
    expect(orderIssues(fixture(), all, [6])).toEqual([3, 5, 2, 1, 4, 6]);
  });
  test('pins order pinned issues by their position in user_queue_order', () => {
    expect(orderIssues(fixture(), (i) => i.status === 'ready', [5, 3]).slice(0, 2)).toEqual([5, 3]);
  });
  test('the include predicate selects the issues, whatever their status', () => {
    const issues = { '1': { status: 'blocked', pareto: p(1, 1) }, '2': { status: 'merged' } } as Record<string, QueueIssue>;
    expect(orderIssues(issues, (i) => i.status !== 'merged')).toEqual([1]);
  });
});

describe('needsDrain', () => {
  test('a numeric pr that is not done and not a delivered/foreign/owner-gate note needs work', () => {
    expect(needsDrain({ status: 'in-flight', phase: 'review', pr: 10 })).toBe(true);
    expect(needsDrain({ status: 'in-flight', phase: 'implement', pr: 11 })).toBe(true);
    expect(needsDrain({ status: 'blocked', pr: 12, notes: 'merge-conflict-semantic:a.ts' })).toBe(true);
    expect(needsDrain({ status: 'ready' })).toBe(false);
    expect(needsDrain({ status: 'in-flight' })).toBe(false);
    expect(needsDrain({ status: 'merged', pr: 13 })).toBe(false);
    expect(needsDrain({ status: 'closed', pr: 14 })).toBe(false);
    expect(needsDrain({ status: 'in-flight', pr: 15, notes: 'delivered-at-LGTM (leave-open) — awaiting human merge' })).toBe(false);
    expect(needsDrain({ status: 'in-flight', pr: 16, notes: 'needs-chef: workflows' })).toBe(false);
    expect(needsDrain({ status: 'blocked', pr: 17, notes: 'another lane: in-progress:antigravity' })).toBe(false);
    expect(needsDrain({ status: 'blocked', pr: 18, notes: 'open PR: renovate/foo' })).toBe(false);
    expect(needsDrain({ status: 'blocked', pr: 19, notes: 'another session: abc' })).toBe(false);
    expect(needsDrain({ status: 'blocked', pr: 20, notes: 'awaiting-user-clarification' })).toBe(false);
    expect(needsDrain({ status: 'blocked', pr: 21, notes: 'waiting-on-trunk-fix #9' })).toBe(false);
    expect(needsDrain({ status: 'blocked', pr: 22, notes: 'awaiting-plan-approval' })).toBe(false);
    expect(needsDrain({ status: 'blocked', pr: 23, notes: 'awaiting-plan' })).toBe(false);
  });

  test('a linked PR that landed while the issue stays open is never drained or selected', () => {
    const landed = { status: 'blocked', phase: 'review', pr: 5825, notes: 'linked-pr-landed #5825' } as QueueIssue;
    expect(needsDrain(landed)).toBe(false);
    const issues = { '42': landed, '43': { status: 'ready', phase: 'handle' } } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([43]);
    expect(selectBatch(issues, 4)).toEqual([43]);
  });

  test('foreign and delivered notes match only at the start; owner-gate tokens match as a substring', () => {
    expect(needsDrain({ status: 'blocked', pr: 24, notes: 'overlap with #9; another lane: later' })).toBe(true);
    expect(needsDrain({ status: 'in-flight', pr: 25, notes: 'review then needs-chef' })).toBe(true);
    expect(needsDrain({ status: 'blocked', pr: 26, notes: 'open PR without colon' })).toBe(true);
    expect(needsDrain({ status: 'blocked', pr: 27, notes: 'blocked; awaiting-plan later' })).toBe(false);
  });
});

describe('drain-first', () => {
  const fresh = ready({ pareto: p(10, 1) }); // priority 100
  test.each([
    ['BLOCK', { status: 'in-flight', phase: 'implement', pr: 40, pareto: p(2, 9) }],
    ['DIRTY', { status: 'blocked', pr: 41, notes: 'merge-conflict-semantic:a.ts', pareto: p(2, 9) }],
    ['red CI / review pending', { status: 'in-flight', phase: 'review', pr: 42, pareto: p(2, 9) }],
  ] as const)('%s open PR ranks before a higher-Pareto ready issue', (_kind, drain) => {
    const issues = { '1': drain, '2': fresh } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([1, 2]);
    expect(selectBatch(issues, 1)).toEqual([1]);
    expect(selectBatch(issues, 2)).toEqual([1, 2]);
  });

  test('a pin on a new ready issue does not leapfrog a drain PR', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'review', pr: 50, pareto: p(2, 9) },
      '2': fresh,
    } as Record<string, QueueIssue>;
    expect(selectBatch(issues, 2, [2])).toEqual([1, 2]);
  });

  test('a drain PR in a later wave does not leapfrog a wave-0 ready issue', () => {
    const issues = {
      '1': fresh,
      '2': { status: 'in-flight', phase: 'review', pr: 60, pareto: p(2, 9), depends_on: [1] },
    } as Record<string, QueueIssue>;
    expect(selectBatch(issues, 1)).toEqual([1]);
    expect(orderReady(issues)).toEqual([1, 2]);
  });

  test('delivered-at-LGTM and foreign-lane PRs are not selected over new ready issues', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'review', pr: 70, notes: 'delivered-at-LGTM (leave-open)', pareto: p(2, 9) },
      '2': { status: 'blocked', pr: 71, notes: 'another lane: in-progress:antigravity', pareto: p(2, 9) },
      '3': fresh,
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([3]);
    expect(selectBatch(issues, 2)).toEqual([3]);
  });

  test('two drain PRs follow Pareto, then a pin, inside the drain group; drain-only queues still select', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'review', pr: 80, pareto: p(2, 9) },
      '2': { status: 'blocked', pr: 81, notes: 'merge-conflict-semantic:a.ts', pareto: p(8, 3) },
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1]);
    expect(selectBatch(issues, 2)).toEqual([2, 1]);
    expect(selectBatch(issues, 2, [1])).toEqual([1, 2]);
  });
});

describe('unscoredIn', () => {
  test('lists the batch members with no stored score', () => {
    const issues = { '1': { status: 'ready', pareto: { gain: 8, effort: 5, priority: 48 } }, '2': { status: 'ready' }, '3': { status: 'ready' } } as never;
    expect(unscoredIn(issues, [1, 2, 3])).toEqual([2, 3]);
    expect(unscoredIn(issues, [1])).toEqual([]);
  });
});
