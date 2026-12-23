import { describe, expect, test } from 'bun:test';
import { validateStateWrite } from './state-write-guard.ts';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { PR_SIZING_DEFAULTS, type PrSizing } from './pr-sizing.ts';
import { applyMilestoneDrops, droppedSets, milestoneUnits, openParents, proposeGroups } from './wave-group.ts';

const sizing = (over: Partial<PrSizing> = {}): PrSizing => ({ ...PR_SIZING_DEFAULTS, ...over });
const issue = (extra: QueueIssue = {}): QueueIssue => ({ status: 'ready', ac_count: 2, size: 'size:s', epic_parent: 10, touch_paths: ['scripts/lib/**'], ...extra });

describe('proposeGroups', () => {
  test('two issues sharing an epic and touch paths form one group led by the lowest number', () => {
    const issues = { '5': issue(), '3': issue() };
    expect(proposeGroups(issues, sizing(), [5, 3])).toEqual([{ lead: 3, members: [3, 5], score: 70 }]);
  });

  test('unrelated issues stay singletons with score 0', () => {
    const issues = { '1': issue(), '2': issue({ epic_parent: 99, touch_paths: ['src/**'] }) };
    expect(proposeGroups(issues, sizing(), [1, 2])).toEqual([
      { lead: 1, members: [1], score: 0 },
      { lead: 2, members: [2], score: 0 },
    ]);
  });

  test('an issue with ac_count 0 or absent is a singleton whatever its score', () => {
    const issues = { '1': issue(), '2': issue({ ac_count: 0 }), '3': issue({ ac_count: undefined }) };
    expect(proposeGroups(issues, sizing(), [1, 2, 3]).map((g) => g.members)).toEqual([[1], [2], [3]]);
  });

  test('an issue demoted from an over-budget group is never grouped again', () => {
    const issues = { '1': issue(), '2': issue({ group_demoted: true }), '3': issue() };
    expect(proposeGroups(issues, sizing(), [1, 2, 3]).map((g) => g.members)).toEqual([[1, 3], [2]]);
  });

  test('a set larger than max_issues splits at the cap', () => {
    const issues = Object.fromEntries([1, 2, 3, 4].map((n) => [String(n), issue()]));
    expect(proposeGroups(issues, sizing({ max_issues: 3 }), [1, 2, 3, 4]).map((g) => g.members)).toEqual([[1, 2, 3], [4]]);
  });

  test('max_criteria and max_loc keep a member out of the group', () => {
    const issues = { '1': issue({ ac_count: 8 }), '2': issue({ ac_count: 8 }) };
    expect(proposeGroups(issues, sizing({ max_criteria: 12 }), [1, 2]).map((g) => g.members)).toEqual([[1], [2]]);
    const big = { '1': issue({ size: 'size:l' }), '2': issue({ size: 'size:l' }) };
    expect(proposeGroups(big, sizing({ max_loc: 600 }), [1, 2]).map((g) => g.members)).toEqual([[1], [2]]);
  });

  test('max_domains keeps a member that adds a fourth domain out of the group', () => {
    const issues = {
      '1': issue({ touch_paths: ['a/x', 'b/x', 'c/x'] }),
      '2': issue({ touch_paths: ['a/y', 'd/y'] }),
    };
    expect(proposeGroups(issues, sizing({ max_domains: 3 }), [1, 2]).map((g) => g.members)).toEqual([[1], [2]]);
  });

  test('max_files splits a group once combined distinct touch_paths exceed the cap', () => {
    const paths = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `scripts/${prefix}-${i + 1}.ts`);
    const issues = {
      '1': issue({ touch_paths: paths('a', 5) }),
      '2': issue({ touch_paths: paths('b', 5) }),
      '3': issue({ touch_paths: paths('c', 5) }),
    };
    expect(proposeGroups(issues, sizing({ max_files: 12 }), [1, 2, 3]).map((g) => g.members)).toEqual([[1, 2], [3]]);

    const overlapping = {
      '1': issue({ touch_paths: paths('shared', 6) }),
      '2': issue({ touch_paths: [...paths('shared', 4), ...paths('b', 3)] }),
      '3': issue({ touch_paths: [...paths('shared', 4), ...paths('c', 3)] }),
    };
    expect(proposeGroups(overlapping, sizing({ max_files: 12 }), [1, 2, 3]).map((g) => g.members)).toEqual([[1, 2, 3]]);
  });

  test('an issue with migration_slot true stays a singleton regardless of order or score', () => {
    const issues = {
      '1': issue({ migration_slot: true }),
      '2': issue(),
      '3': issue({ migration_slot: true }),
      '4': issue(),
    };
    expect(proposeGroups(issues, sizing(), [1, 2, 3, 4]).map((g) => g.members)).toEqual([[1], [2, 4], [3]]);
  });

  test('a pair below join_threshold does not join', () => {
    const issues = { '1': issue({ touch_paths: undefined, epic_parent: undefined, milestone: 'M' }), '2': issue({ touch_paths: undefined, epic_parent: undefined, milestone: 'M' }) };
    expect(proposeGroups(issues, sizing(), [1, 2]).map((g) => g.members)).toEqual([[1], [2]]);
  });
});

describe('milestoneUnits', () => {
  const probe = {
    done: (i: QueueIssue) => i.status === 'merged' || i.status === 'closed',
    foreign: (i: QueueIssue) => (i.notes ?? '').startsWith('another lane:'),
    candidate: (i: QueueIssue) => i.status === 'ready',
  };
  const ini = (over: Partial<Initiative> = {}, deps?: string[]): Record<string, Initiative> => ({
    a: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [3, 4], status: 'pending', ...(deps ? { depends_on: deps } : {}) }, { id: 'M0', issues: [], status: 'merged' }, { id: 'M2', issues: [], status: 'in-flight' }], ...over },
  });
  const issues = { '3': issue(), '4': issue() };

  test('an eligible milestone yields its candidates; M0 and a merged dependency do not block', () => {
    expect(milestoneUnits(issues, ini({}, ['M0']), probe)).toEqual([{ initiative: 'a', milestone: 'M1', candidates: [3, 4], drops: [] }]);
  });

  test.each([
    ['an initiative that is not active', ini({ status: 'proposed' })],
    ['a dependency that is not merged', ini({}, ['M2'])],
    ['a milestone that is merged', ini({ milestones: [{ id: 'M1', issues: [3, 4], status: 'merged' }] })],
    ['a milestone that is closed', ini({ milestones: [{ id: 'M1', issues: [3, 4], status: 'closed' }] })],
  ])('%s yields nothing', (_, section) => {
    expect(milestoneUnits(issues, section, probe)).toEqual([]);
  });

  test('closed, foreign and moved issues are drops; an absent issue and a recorded drop are not', () => {
    const q = {
      '3': { status: 'merged' },
      '4': issue({ notes: 'another lane: x' }),
      '5': issue({ initiative: 'b', milestone_id: 'Z' }),
      '6': issue({ initiative: 'a', milestone_id: 'M1' }),
      '8': { status: 'merged' },
    } as Record<string, QueueIssue>;
    const section = ini({ milestones: [{ id: 'M1', issues: [3, 4, 5, 6, 7, 8], status: 'in-flight', dropped: [{ issue: 8, reason: 'closed', at: 't' }] }] });
    expect(milestoneUnits(q, section, probe)).toEqual([
      { initiative: 'a', milestone: 'M1', candidates: [6], drops: [{ issue: 3, reason: 'closed' }, { issue: 4, reason: 'claimed-elsewhere' }, { issue: 5, reason: 'moved' }] },
    ]);
  });

  test('a prior claimed-elsewhere issue is re-evaluated when freed or done, without re-emitting while still foreign', () => {
    const section = ini({ milestones: [{ id: 'M1', issues: [3], status: 'pending', dropped: [{ issue: 3, reason: 'claimed-elsewhere', at: 'T1' }] }] });
    expect(milestoneUnits({ '3': issue({ notes: 'another lane: x' }) }, section, probe)).toEqual([]);
    expect(milestoneUnits({ '3': issue() }, section, probe)).toEqual([{ initiative: 'a', milestone: 'M1', candidates: [3], drops: [] }]);
    expect(milestoneUnits({ '3': { status: 'merged' } as QueueIssue }, section, probe)).toEqual([{ initiative: 'a', milestone: 'M1', candidates: [], drops: [{ issue: 3, reason: 'closed' }] }]);
  });
});

describe('applyMilestoneDrops', () => {
  const section = (): Record<string, Initiative> => ({ a: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [3, 4], status: 'pending' }] } });
  const drop = (n: number) => ({ initiative: 'a', milestone: 'M1', issue: n, reason: 'closed' as const });

  test('appends {issue, reason, at}, never edits issues, and is idempotent', () => {
    const once = applyMilestoneDrops(section(), [drop(3)], 'T1');
    expect(once.a.milestones[0]).toEqual({ id: 'M1', issues: [3, 4], status: 'pending', dropped: [{ issue: 3, reason: 'closed', at: 'T1' }] });
    expect(applyMilestoneDrops(once, [drop(3)], 'T2')).toEqual(once);
  });

  test('closes a milestone when no listed issue is left, and leaves the input untouched', () => {
    const input = section();
    const out = applyMilestoneDrops(input, [drop(3), drop(4)], 'T1');
    expect(out.a.milestones[0].status).toBe('closed');
    expect(out.a.status).toBe('active');
    expect(input.a.milestones[0].dropped).toBeUndefined();
  });

  test('ends as merged when one of its issues merged', () => {
    const issues = { '3': { status: 'merged' } as QueueIssue, '4': { status: 'closed' } as QueueIssue };
    expect(applyMilestoneDrops(section(), [drop(3), drop(4)], 'T1', issues).a.milestones[0].status).toBe('merged');
  });

  test('keeps a milestone pending when every remaining issue was dropped only for claimed-elsewhere', () => {
    const single: Record<string, Initiative> = { a: { topic: 't', status: 'active', milestones: [{ id: 'M3', issues: [42], status: 'pending' }] } };
    const heldSingle = applyMilestoneDrops(single, [{ initiative: 'a', milestone: 'M3', issue: 42, reason: 'claimed-elsewhere' }], 'T1');
    expect(heldSingle.a.milestones[0]).toEqual({ id: 'M3', issues: [42], status: 'pending', dropped: [{ issue: 42, reason: 'claimed-elsewhere', at: 'T1' }] });

    const mixed = applyMilestoneDrops(section(), [drop(3), { initiative: 'a', milestone: 'M1', issue: 4, reason: 'claimed-elsewhere' }], 'T1');
    expect(mixed.a.milestones[0].status).toBe('pending');

    const laterClosed = applyMilestoneDrops(mixed, [drop(4)], 'T2');
    expect(laterClosed.a.milestones[0]).toEqual({
      id: 'M1',
      issues: [3, 4],
      status: 'closed',
      dropped: [{ issue: 3, reason: 'closed', at: 'T1' }, { issue: 4, reason: 'closed', at: 'T2' }],
    });
  });

  test('closes a milestone when issues are dropped permanently via closed and moved', () => {
    const out = applyMilestoneDrops(section(), [drop(3), { initiative: 'a', milestone: 'M1', issue: 4, reason: 'moved' }], 'T1');
    expect(out.a.milestones[0].status).toBe('closed');
  });

  test('a drain milestone is over by its status alone: neither its drops nor its done issues open the milestones behind it', () => {
    const drained: Record<string, Initiative> = { a: { topic: 't', status: 'active', milestones: [{ id: 'D1', issues: [3], status: 'pending', drain: { prs: [30] } }, { id: 'M1', issues: [4], status: 'pending', depends_on: ['D1'] }] } };
    const out = applyMilestoneDrops(drained, [{ ...drop(3), milestone: 'D1' }], 'T1');
    const [d1, m1] = out.a.milestones;
    expect(d1.status).toBe('pending');
    const issues = { '3': { status: 'merged' } as QueueIssue };
    expect(openParents('a', out.a, m1, issues)).toEqual(['D1']);
    expect(openParents('a', { ...out.a, milestones: [{ ...d1, status: 'closed' }, m1] }, m1, issues)).toEqual([]);
  });

  test('the written queue passes the state write guard', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-group-'));
    try {
      const tmp = path.join(dir, 'queue.json.tmp');
      const queue = { issues: { '3': { status: 'merged', initiative: 'a', milestone_id: 'M1' }, '4': { status: 'ready' } }, initiatives: applyMilestoneDrops(section(), [drop(3)], 'T1') };
      fs.writeFileSync(tmp, JSON.stringify(queue));
      expect(validateStateWrite({ tmpPath: tmp, livePath: null, entityKey: 'issues' })).toEqual({ ok: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('droppedSets', () => {
  test('separates transient claimed-elsewhere drops from permanent ones', () => {
    const { permanent, held } = droppedSets([{ issue: 1, reason: 'closed' }, { issue: 2, reason: 'claimed-elsewhere' }, { issue: 3, reason: 'moved' }]);
    expect([...permanent]).toEqual([1, 3]);
    expect([...held]).toEqual([2]);
  });
  test('an absent log yields empty sets', () => {
    const { permanent, held } = droppedSets(undefined);
    expect(permanent.size + held.size).toBe(0);
  });
});
