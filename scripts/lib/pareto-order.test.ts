import { describe, expect, test } from 'bun:test';
import type { QueueIssue } from './campaign-status/types.ts';
import { checkBatch, drainStep, heldOf, orderIssues, orderReady, readyHold, selectBatch, unscoredIn, waveOf, type DrainStep } from './pareto-order.ts';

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

const openPr = (extra: QueueIssue = {}): QueueIssue => ({ status: 'in-flight', phase: 'review', pr: 10, ...extra });
const facts = (verdict: string | null, mergeable: boolean | null = true, state: 'open' | 'merged' | 'closed-unmerged' | 'unknown' = 'open') =>
  ({ pr_facts: { state, verdict, mergeable, read_at: '2026-12-02T00:00:00.000Z' } }) as QueueIssue;
const worker = (step: string, weight: 'light' | 'heavy'): DrainStep => ({ kind: 'worker', step, weight }) as DrainStep;
const action = (name: string): DrainStep => ({ kind: 'action', action: name, weight: 'light' }) as DrainStep;
const held = (reason: string): DrainStep => ({ kind: 'held', reason, weight: null }) as DrainStep;

describe('drainStep', () => {
  test.each([
    ['1 stamped', openPr({ dispatch: { receipt_id: 'r', role: 'implementer', step: 'fix-round', at: 't' }, ...facts('LGTM') }), held('running')],
    ['2 another lane', openPr({ status: 'blocked', notes: 'another lane: in-progress:antigravity' }), held('foreign')],
    ['2 open PR', openPr({ status: 'blocked', notes: 'open PR: renovate/foo' }), held('foreign')],
    ['2 another session', openPr({ status: 'blocked', notes: 'another session: abc' }), held('foreign')],
    ['3 awaiting-user', openPr({ status: 'blocked', notes: 'awaiting-user-clarification' }), held('owner')],
    ['3 awaiting-plan', openPr({ status: 'blocked', notes: 'awaiting-plan-approval' }), held('owner')],
    ['3 linked-pr-landed', openPr({ status: 'blocked', notes: 'linked-pr-landed #10' }), held('owner')],
    ['4 trunk fix', openPr({ status: 'blocked', notes: 'waiting-on-trunk-fix #9' }), held('trunk-fix')],
    ['5 delivered', openPr({ notes: 'delivered-at-LGTM (leave-open) — awaiting human merge', ...facts('LGTM') }), held('owner-merge')],
    ['5 needs-chef', openPr({ notes: 'needs-chef: workflows' }), held('owner-merge')],
    ['6 merged state', openPr(facts('LGTM', true, 'merged')), held('pr-state-unknown')],
    ['6 unknown state', openPr(facts(null, null, 'unknown')), held('pr-state-unknown')],
    ['7 no verdict', openPr(facts(null)), worker('review', 'light')],
    ['7 unknown verdict', openPr(facts('PENDING')), worker('review', 'light')],
    ['8 needs changes', openPr(facts('NEEDS_CHANGES')), worker('fix-round', 'heavy')],
    ['8 critical', openPr(facts('CRITICAL_ISSUES')), worker('fix-round', 'heavy')],
    ['9 ci-red', openPr({ notes: 'ci-red', ...facts('LGTM') }), worker('ci-fix', 'heavy')],
    ['10 conflicting', openPr(facts('LGTM', false)), worker('rebase', 'heavy')],
    ['10 restack', openPr({ notes: 'restack', ...facts('LGTM') }), worker('rebase', 'heavy')],
    ['10 semantic conflict', openPr({ status: 'blocked', notes: 'merge-conflict-semantic:a.ts', ...facts('LGTM') }), worker('rebase', 'heavy')],
    ['11 artifact', openPr({ notes: 'artifact-unpromoted', ...facts('LGTM') }), worker('promote-artifact', 'light')],
    ['12 label', openPr({ notes: 'label-missing', ...facts('LGTM') }), action('fix-metadata')],
    ['13 clean', openPr(facts('LGTM')), action('merge-gate')],
    ['13 mergeable unread is not clean but is not a conflict', openPr(facts('LGTM', null)), action('merge-gate')],
  ] as Array<[string, QueueIssue, DrainStep]>)('row %s', (_row, issue, expected) => {
    expect(drainStep(issue)).toEqual(expected);
  });

  test('an unstamped in-flight PR at phase review with no pr_facts reads as review', () => {
    expect(drainStep({ status: 'in-flight', phase: 'review', pr: 12 })).toEqual(worker('review', 'light'));
  });

  test('a stamped entry with no PR is held running; a done entry or one with neither PR nor stamp is not drain work', () => {
    expect(drainStep({ status: 'in-flight', dispatch: { receipt_id: 'r', role: 'planner', step: 'plan', at: 't' } })).toEqual(held('running'));
    expect(drainStep({ status: 'merged', pr: 13 })).toBeNull();
    expect(drainStep({ status: 'closed', pr: 14 })).toBeNull();
    expect(drainStep({ status: 'ready' })).toBeNull();
    expect(drainStep({ status: 'in-flight' })).toBeNull();
  });

  test('foreign and delivered notes match only at the start; owner-gate tokens match as a substring', () => {
    expect(drainStep({ status: 'blocked', pr: 24, notes: 'overlap with #9; another lane: later' })).toEqual(worker('review', 'light'));
    expect(drainStep({ status: 'in-flight', pr: 25, notes: 'review then needs-chef' })).toEqual(worker('review', 'light'));
    expect(drainStep({ status: 'blocked', pr: 26, notes: 'open PR without colon' })).toEqual(worker('review', 'light'));
    expect(drainStep({ status: 'blocked', pr: 27, notes: 'blocked; awaiting-plan later' })).toEqual(held('owner'));
  });

  test('a linked PR that landed while the issue stays open is held and never selected', () => {
    const landed = { status: 'blocked', phase: 'review', pr: 5825, notes: 'linked-pr-landed #5825' } as QueueIssue;
    const issues = { '42': landed, '43': { status: 'ready', phase: 'handle' } } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([43]);
    expect(selectBatch(issues, 4)).toEqual([43]);
    expect(heldOf(issues)).toEqual([{ issue: 42, reason: 'owner' }]);
  });
});

describe('readyHold', () => {
  test('names the gate that holds a ready entry, null when none does', () => {
    expect(readyHold(ready({ notes: 'awaiting-user-clarification' }))).toBe('owner');
    expect(readyHold(ready({ notes: 'another lane: in-progress:x' }))).toBe('foreign');
    expect(readyHold(ready({ notes: 'waiting-on-trunk-fix #4' }))).toBe('trunk-fix');
    expect(readyHold(ready({ notes: 'overlap with #9' }))).toBeNull();
    expect(readyHold(ready())).toBeNull();
  });
});

describe('heldOf', () => {
  test('lists held drain entries and held ready entries by issue number with their reason', () => {
    const issues = {
      '3': ready({ notes: 'awaiting-user-clarification' }),
      '7': openPr({ dispatch: { receipt_id: 'r', role: 'implementer', step: 'review', at: 't' } }),
      '5': openPr({ notes: 'delivered-at-LGTM (leave-open)', ...facts('LGTM') }),
      '6': openPr(facts('LGTM')),
      '8': ready(),
    } as Record<string, QueueIssue>;
    expect(heldOf(issues)).toEqual([
      { issue: 3, reason: 'owner' },
      { issue: 5, reason: 'owner-merge' },
      { issue: 7, reason: 'running' },
    ]);
  });
});

describe('ready entries behind a gate', () => {
  test('a ready entry with an owner note is neither ordered nor selected, and is listed as held', () => {
    const issues = { '1': ready({ notes: 'awaiting-user-clarification', pareto: p(10, 1) }), '2': ready({ pareto: p(2, 9) }) } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2]);
    expect(selectBatch(issues, 4)).toEqual([2]);
    expect(heldOf(issues)).toEqual([{ issue: 1, reason: 'owner' }]);
  });
});

describe('merge actions', () => {
  test('an LGTM PR is a merge-gate action that takes no batch slot', () => {
    const issues = { '1': openPr(facts('LGTM')), '2': ready({ pareto: p(5, 5) }) } as Record<string, QueueIssue>;
    expect(drainStep(issues['1'])).toEqual(action('merge-gate'));
    expect(orderReady(issues)).toEqual([1, 2]);
    expect(selectBatch(issues, 4)).toEqual([2]);
  });

  test('actions follow the merge order: a stacked parent before its higher-Pareto child', () => {
    const issues = {
      '1': openPr({ pr: 11, stacked_on: 2, pareto: p(10, 1), ...facts('LGTM') }),
      '2': openPr({ pr: 12, pareto: p(2, 9), ...facts('LGTM') }),
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1]);
  });
});

describe('dependency hold', () => {
  test('a ready issue behind an unmet dependency is not selected even when wave 0 is empty', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'implement' },
      '2': ready({ depends_on: [1], pareto: p(10, 1) }),
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2]);
    expect(selectBatch(issues, 4)).toEqual([]);
  });

  test('a merged dependency releases the issue', () => {
    const issues = { '1': { status: 'merged' }, '2': ready({ depends_on: [1] }) } as Record<string, QueueIssue>;
    expect(selectBatch(issues, 4)).toEqual([2]);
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

  test('a wave-1 drain PR ranks before a wave-0 new issue and takes a batch slot', () => {
    const issues = {
      '1': fresh,
      '2': { status: 'in-flight', phase: 'review', pr: 60, pareto: p(2, 9), depends_on: [3] },
      '3': { status: 'in-flight', phase: 'implement' },
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([2, 1]);
    expect(selectBatch(issues, 2)).toEqual([2, 1]);
    expect(selectBatch(issues, 1)).toEqual([2]);
  });

  test('delivered-at-LGTM and foreign-lane PRs are not selected over new ready issues', () => {
    const issues = {
      '1': { status: 'in-flight', phase: 'review', pr: 70, notes: 'delivered-at-LGTM (leave-open)', pareto: p(2, 9) },
      '2': { status: 'blocked', pr: 71, notes: 'another lane: in-progress:antigravity', pareto: p(2, 9) },
      '3': fresh,
    } as Record<string, QueueIssue>;
    expect(orderReady(issues)).toEqual([3]);
    expect(selectBatch(issues, 2)).toEqual([3]);
    expect(heldOf(issues)).toEqual([{ issue: 1, reason: 'owner-merge' }, { issue: 2, reason: 'foreign' }]);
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

describe('checkBatch', () => {
  const open = (verdict: string, extra: object = {}) => ({ status: 'in-flight', pr: 9, pr_facts: { state: 'open', verdict, mergeable: true }, ...extra });
  const issues = (drain: object) => ({ '1': { status: 'ready' }, '2': { status: 'ready' }, '5': drain }) as never;

  test('refuses a new issue while a spawnable drain item is left out, naming both', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES')), [1, 2])).toEqual({ ok: false, offenders: [1, 2], skipped: [5] });
  });
  test('accepts a batch that includes the drain item, or one with no spawnable drain item', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES')), [5, 1]).ok).toBe(true);
    expect(checkBatch(issues(open('LGTM')), [1]).ok).toBe(true);
  });
  test('light-only: a heavy drain step does not count, a light one does', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES')), [1], true).ok).toBe(true);
    expect(checkBatch(issues({ status: 'in-flight', pr: 9 }), [1], true)).toEqual({ ok: false, offenders: [1], skipped: [5] });
  });
  test('an entry whose PR merged or closed is not a drain item after sync', () => {
    expect(checkBatch(issues(open('NEEDS_CHANGES', { pr_facts: { state: 'merged', verdict: 'NEEDS_CHANGES' } })), [1]).ok).toBe(true);
    expect(checkBatch(issues({ status: 'merged', pr: 9 }), [1]).ok).toBe(true);
  });
});
