import { describe, expect, test } from 'bun:test';
import type { CiWatch, QueueIssue } from './campaign-status/types.ts';
import { drainVerdict, nextCiWatch, planCiDrain, readCiMode, STUCK_AFTER_MS, watchedPrs, withoutCiWatch, type CiRead } from './ci-watch.ts';
import type { ForgeCheck } from './forge-adapter/types.ts';
import { drainStep } from './pareto-order.ts';

const T0 = '2026-12-24T10:00:00.000Z';
const T1 = '2026-12-24T10:30:00.000Z';
const watch = (state: CiWatch['state'], extra: Partial<CiWatch> = {}): CiWatch => ({ pr: 10, head: 'aaa', state, awaiting_since: T0, settled_at: state === 'awaiting-ci' ? null : T0, ...extra });
const pr = (extra: QueueIssue = {}): QueueIssue => ({ status: 'in-flight', phase: 'review', pr: 10, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: T0 }, ...extra });
const read = (verdict: CiRead['verdict'], extra: Partial<CiRead> = {}): CiRead => ({ head: 'aaa', verdict, failing: verdict === 'red' ? ['unit'] : [], pending: verdict === 'pending' ? ['unit'] : [], ...extra });

describe('readCiMode', () => {
  test('blocking unless async is asked for', () => {
    expect([{}, { pipeline: {} }, { pipeline: { ci_mode: 'blocking' } }, { pipeline: { ci_mode: 'async' } }].map(readCiMode)).toEqual(['blocking', 'blocking', 'blocking', 'async']);
  });
  test.each([
    [{ pipeline: 'async' }, 'pipeline: expected an object'],
    [{ pipeline: null }, 'pipeline: expected an object'],
    [{ pipeline: { ci_mode: 'fast' } }, 'pipeline.ci_mode: expected "blocking" or "async"'],
    [{ pipeline: { mode: 'async' } }, 'pipeline.mode: unknown key'],
  ])('%j is refused', (config, message) => {
    expect(() => readCiMode(config)).toThrow(message);
  });
});

describe('nextCiWatch', () => {
  test.each([
    ['a pull request just opened waits', undefined, 'pending', watch('awaiting-ci', { awaiting_since: T1 })],
    ['still pending changes nothing', watch('awaiting-ci'), 'pending', watch('awaiting-ci')],
    ['awaiting-ci -> ready', watch('awaiting-ci'), 'green', watch('ready', { settled_at: T1 })],
    ['awaiting-ci -> needs-fix', watch('awaiting-ci'), 'red', watch('needs-fix', { settled_at: T1 })],
    ['a rerun of a red head waits again from now', watch('needs-fix'), 'pending', watch('awaiting-ci', { awaiting_since: T1 })],
    ['a rerun that turned green between two reads', watch('needs-fix'), 'green', watch('ready', { settled_at: T1 })],
  ] as Array<[string, CiWatch | undefined, CiRead['verdict'], CiWatch]>)('%s', (_, prev, verdict, want) => {
    expect(nextCiWatch(prev, { pr: 10, head: 'aaa', verdict }, T1)).toEqual(want);
  });

  test.each(['ready', 'needs-fix', 'awaiting-ci'] as const)('a new head forgets that the old one was %s', (state) => {
    expect(nextCiWatch(watch(state), { pr: 10, head: 'bbb', verdict: 'pending' }, T1)).toEqual({ pr: 10, head: 'bbb', state: 'awaiting-ci', awaiting_since: T1, settled_at: null });
  });
});

describe('nextCiWatch stuck', () => {
  const later = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
  const pending = (prev: CiWatch | undefined, ms: number, head = 'aaa') => nextCiWatch(prev, { pr: 10, head, verdict: 'pending' }, later(ms));

  test('a head that waits past the limit keeps stuck, one just under it does not', () => {
    expect(pending(watch('awaiting-ci'), STUCK_AFTER_MS - 1).stuck).toBeUndefined();
    expect(pending(watch('awaiting-ci'), STUCK_AFTER_MS)).toEqual(watch('awaiting-ci', { stuck: true }));
  });
  test('stuck stays on while the head is still waiting', () => {
    expect(pending(watch('awaiting-ci', { stuck: true }), STUCK_AFTER_MS * 2)).toEqual(watch('awaiting-ci', { stuck: true }));
  });
  test('a green result clears stuck', () => {
    expect(nextCiWatch(watch('awaiting-ci', { stuck: true }), { pr: 10, head: 'aaa', verdict: 'green' }, later(STUCK_AFTER_MS))).toEqual(watch('ready', { settled_at: later(STUCK_AFTER_MS) }));
  });
  test('a red result clears stuck', () => {
    expect(nextCiWatch(watch('awaiting-ci', { stuck: true }), { pr: 10, head: 'aaa', verdict: 'red' }, later(STUCK_AFTER_MS)).stuck).toBeUndefined();
  });
  test('a push starts a new wait without stuck', () => {
    expect(pending(watch('awaiting-ci', { stuck: true }), STUCK_AFTER_MS, 'bbb')).toEqual({ pr: 10, head: 'bbb', state: 'awaiting-ci', awaiting_since: later(STUCK_AFTER_MS), settled_at: null });
  });
});

describe('drainVerdict', () => {
  const check = (name: string, conclusion: ForgeCheck['conclusion'], status: ForgeCheck['status'] = 'COMPLETED', extra: Partial<ForgeCheck> = {}): ForgeCheck => ({ name, status, conclusion, ...extra });
  const gate = { gateWorkflows: ['owner-gate'], requiredChecks: ['unit', 'owner-gate'] };
  test('an owner gate that refused is no broken build', () => {
    expect(drainVerdict([check('unit', 'SUCCESS'), check('owner-gate', 'FAILURE')], gate).verdict).toBe('green');
  });
  test('a failing build stays red beside it, and a gate still running keeps the head waiting', () => {
    expect(drainVerdict([check('unit', 'FAILURE'), check('owner-gate', 'FAILURE')], gate)).toMatchObject({ verdict: 'red', failing: ['unit'] });
    expect(drainVerdict([check('unit', 'SUCCESS'), check('owner-gate', null, 'IN_PROGRESS')], gate).verdict).toBe('pending');
  });
  test('an active gate rerun after an earlier failure keeps the head pending', () => {
    const failed = check('owner-gate', 'FAILURE', 'COMPLETED', { runId: 10 });
    const running = check('owner-gate', null, 'IN_PROGRESS', { runId: 20 });
    expect(drainVerdict([check('unit', 'SUCCESS'), failed, running], gate)).toMatchObject({ verdict: 'pending', pending: ['owner-gate'], failing: [] });

    const superseded = check('owner-gate', 'FAILURE', 'COMPLETED', { producer: 'owner-gate:pull_request:10', suiteId: 1, runId: 10 });
    const replacement = check('owner-gate', null, 'IN_PROGRESS', { producer: 'owner-gate:pull_request:10', suiteId: 2, runId: 20 });
    expect(drainVerdict([check('unit', 'SUCCESS'), superseded, replacement], gate)).toMatchObject({ verdict: 'pending', pending: ['owner-gate'], failing: [] });
  });
  test('a queued or succeeded gate rerun after an earlier failure is pending then green', () => {
    const failed = check('owner-gate', 'FAILURE', 'COMPLETED', { runId: 10 });
    const queued = check('owner-gate', null, 'QUEUED', { runId: 20 });
    const passed = check('owner-gate', 'SUCCESS', 'COMPLETED', { runId: 20 });
    expect(drainVerdict([check('unit', 'SUCCESS'), failed, queued], gate)).toMatchObject({ verdict: 'pending', pending: ['owner-gate'], failing: [] });
    expect(drainVerdict([check('unit', 'SUCCESS'), failed, passed], gate)).toMatchObject({ verdict: 'green', pending: [], failing: [] });
  });
  test('no check at all is pending, never green', () => {
    expect(drainVerdict([], {}).verdict).toBe('pending');
  });
});

describe('watchedPrs', () => {
  test('own open pull requests once each, with every issue they close', () => {
    const issues = {
      '1': pr(),
      '2': pr(),
      '3': pr({ pr: 11, dispatch: { receipt_id: 'r', role: 'reviewer', step: 'review', at: T0 } }),
      '4': pr({ pr: 12, status: 'merged' }),
      '5': pr({ pr: 13, status: 'blocked', notes: 'another lane: codex' }),
      '6': pr({ pr: 14, kind: 'audit' }),
      '7': pr({ pr: 15, pr_facts: { state: 'merged', verdict: null, mergeable: null, read_at: T0 } }),
      '8': { status: 'ready' },
    } as Record<string, QueueIssue>;
    expect([...watchedPrs(issues)]).toEqual([[10, [1, 2]], [11, [3]]]);
  });

  test('skips cross-repo keys and only maps numeric same-repo keys', () => {
    const issues = {
      '1': pr(),
      'blackhole#1162': pr({ pr: 10 }),
      'other/repo#42': pr({ pr: 99 }),
    } as Record<string, QueueIssue>;
    expect([...watchedPrs(issues)]).toEqual([[10, [1]]]);
  });
});

describe('planCiDrain', () => {
  const plan = (issues: Record<string, QueueIssue>, reads: Array<[number, CiRead]>, extra: object = {}) => planCiDrain({ queue: { issues }, reads: new Map(reads), now: T1, ...extra });

  test('a pull request goes awaiting-ci, ready, merged, and the planner follows it', () => {
    const opened = plan({ '1': pr() }, [[10, read('pending')]]).queue.issues!;
    expect(drainStep(opened['1'])).toEqual({ kind: 'held', reason: 'awaiting-ci', weight: null });
    const green = plan(opened, [[10, read('green')]]).queue.issues!;
    expect(drainStep(green['1'])).toMatchObject({ kind: 'action', action: 'merge-gate' });
    const landed = plan({ '1': { ...green['1'], status: 'merged' } }, []);
    expect(landed.queue.issues!['1'].ci_watch).toEqual(watch('merged', { awaiting_since: T1, settled_at: T1 }));
    expect(plan(landed.queue.issues!, []).written).toBe(false);
  });

  test('a red pull request goes to a fix round, and the fixing push waits for CI again', () => {
    const red = plan({ '1': pr({ ci_watch: watch('awaiting-ci') }) }, [[10, read('red')]]);
    expect(red.rows[0]).toMatchObject({ state: 'needs-fix', failing: ['unit'] });
    expect(drainStep(red.queue.issues!['1'])).toMatchObject({ kind: 'worker', step: 'ci-fix' });
    const pushed = plan(red.queue.issues!, [[10, read('pending', { head: 'bbb' })]]).queue.issues!;
    expect(pushed['1'].ci_watch).toMatchObject({ head: 'bbb', state: 'awaiting-ci', awaiting_since: T1 });
  });

  test('every issue of a lot gets the same watch, one that joined later included', () => {
    const { queue, rows } = plan({ '1': pr({ ci_watch: watch('awaiting-ci') }), '2': pr() }, [[10, read('pending')]]);
    expect([queue.issues!['1'].ci_watch, queue.issues!['2'].ci_watch]).toEqual([watch('awaiting-ci'), watch('awaiting-ci')]);
    expect(rows.map((r) => r.issues)).toEqual([[1, 2]]);
    expect(plan(queue.issues!, [[10, read('pending')]]).written).toBe(false);
  });

  test('a pull request that could not be read keeps its state', () => {
    const issues = { '1': pr({ ci_watch: watch('needs-fix') }) };
    expect(plan(issues, [])).toMatchObject({ written: false, rows: [], queue: { issues } });
  });

  test('names the units started while the head waited, and not its own', () => {
    const waves = [
      { at: '2026-12-24T09:59:00.000Z', units: ['r#7'] },
      { at: '2026-12-24T10:05:00.000Z', units: ['r#8', 'r#1'] },
      { at: '2026-12-24T10:31:00.000Z', units: ['r#9'] },
    ];
    expect(plan({ '1': pr({ ci_watch: watch('awaiting-ci') }) }, [[10, read('green')]], { waves }).rows[0].started_meanwhile).toEqual(['r#8']);
  });

  test('a head that waits past the limit is reported stuck, one just under it is not', () => {
    const at = (ms: number) => plan({ '1': pr({ ci_watch: watch('awaiting-ci') }) }, [[10, read('pending')]], { now: new Date(Date.parse(T0) + ms).toISOString() }).rows[0].stuck;
    expect([at(STUCK_AFTER_MS - 1), at(STUCK_AFTER_MS)]).toEqual([undefined, true]);
  });

  test('stuck is written to the queue, holds the head for the owner, and a green result lets it merge', () => {
    const now = new Date(Date.parse(T0) + STUCK_AFTER_MS).toISOString();
    const stuck = plan({ '1': pr({ ci_watch: watch('awaiting-ci') }) }, [[10, read('pending')]], { now });
    expect(stuck.queue.issues!['1'].ci_watch).toEqual(watch('awaiting-ci', { stuck: true }));
    expect(drainStep(stuck.queue.issues!['1'])).toEqual({ kind: 'held', reason: 'owner', weight: null });
    const green = plan(stuck.queue.issues!, [[10, read('green')]], { now });
    expect(green.queue.issues!['1'].ci_watch?.stuck).toBeUndefined();
    expect(drainStep(green.queue.issues!['1'])).toMatchObject({ kind: 'action', action: 'merge-gate' });
    const pushed = plan(stuck.queue.issues!, [[10, read('pending', { head: 'bbb' })]], { now });
    expect(pushed.queue.issues!['1'].ci_watch?.stuck).toBeUndefined();
    expect(drainStep(pushed.queue.issues!['1'])).toEqual({ kind: 'held', reason: 'awaiting-ci', weight: null });
  });

  test('does not throw and leaves cross-repo entries untouched for in-flight and merged cross-repo keys', () => {
    const crossInFlight = pr({ pr: 10 });
    const crossMerged = pr({ pr: 20, status: 'merged', ci_watch: watch('ready', { pr: 20 }) });
    const issues = {
      '1': pr({ pr: 10 }),
      'blackhole#1162': crossInFlight,
      'blackhole#1163': crossMerged,
    } as Record<string, QueueIssue>;
    const result = plan(issues, [[10, read('green')]]);
    expect(result.written).toBe(true);
    expect(result.rows.map((r) => r.issues)).toEqual([[1]]);
    expect(result.queue.issues!['1'].ci_watch).toEqual(watch('ready', { awaiting_since: T1, settled_at: T1 }));
    expect(result.queue.issues!['blackhole#1162']).toEqual(crossInFlight);
    expect(result.queue.issues!['blackhole#1163']).toEqual(crossMerged);
  });
});

test('withoutCiWatch leaves the rest of the entry and its input alone', () => {
  const issues = { '1': pr({ ci_watch: watch('awaiting-ci') }), '2': pr() };
  expect(withoutCiWatch(issues)).toEqual({ '1': pr(), '2': pr() });
  expect(issues['1'].ci_watch).toBeDefined();
});
