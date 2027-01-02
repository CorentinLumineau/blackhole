import { describe, expect, test } from 'bun:test';
import { validateStateWrite } from './state-write-guard.ts';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { PR_SIZING_DEFAULTS, sizingForInitiative, type PrSizing } from './pr-sizing.ts';
import { applyMilestoneDrops, droppedSets, groupBySurface, milestoneUnits, openParents, proposeGroups } from './wave-group.ts';

const sizing = (over: Partial<PrSizing> = {}): PrSizing => ({ ...PR_SIZING_DEFAULTS, ...over });
const issue = (extra: QueueIssue = {}): QueueIssue => ({ status: 'ready', ac_count: 2, size: 'size:s', epic_parent: 10, touch_paths: ['scripts/lib/**'], ...extra });

describe('groupBySurface', () => {
  const milestone = sizingForInitiative(PR_SIZING_DEFAULTS, null);
  const alike = (count: number, extra: QueueIssue): Record<string, QueueIssue> => Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, { status: 'ready', ac_count: 2, size: 'xs', ...extra }]));
  const groups = (issues: Record<string, QueueIssue>, defaults: string[] = []) => groupBySurface(issues, milestone, Object.keys(issues).map(Number), { defaultTouchPaths: defaults });
  const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  test('an issue that links two groups makes them one', () => {
    const [a, b] = Object.values(alike(2, {}));
    expect(groups({ '1': { ...a, touch_paths: ['a/x.ts'] }, '2': { ...b, touch_paths: ['a/y.ts'] }, '3': { ...a, touch_paths: ['a/x.ts', 'a/y.ts'] } })).toEqual([[1, 2, 3]]);
  });

  test('a shared area label joins issues with disjoint paths, another label does not', () => {
    const [a, b] = Object.values(alike(2, {}));
    const pair = (label: string) => groups({ '1': { ...a, labels: [label], touch_paths: ['a/x.ts'] }, '2': { ...b, labels: [label], touch_paths: ['b/y.ts'] } });
    expect(pair('area:claim')).toEqual([[1, 2]]);
    expect(pair('area/claim')).toEqual([[1, 2]]);
    expect(pair('kind/bug')).toEqual([[1], [2]]);
  });

  test('the line budget ends a milestone, not the number of issues; an unlabelled issue counts as m', () => {
    const one = { touch_paths: ['a/x.ts'] };
    expect(groups(alike(25, one))).toEqual([range(1, 20), range(21, 25)]);
    expect(groups(alike(4, { ...one, size: undefined }))).toEqual([[1, 2, 3], [4]]);
  });

  test('default, broad and missing paths are no shared surface, even with one forge milestone', () => {
    for (const touch_paths of [['lib/core/**'], ['src/**'], []]) {
      expect(groups(alike(2, { milestone: 'v1', touch_paths }), ['lib/core/**'])).toEqual([[1], [2]]);
    }
  });

  test('a dependency inside one forge milestone joins issues with disjoint paths', () => {
    const [a, b] = Object.values(alike(2, { milestone: 'v1' }));
    const pair = (depends_on: number[]) => groups({ '1': { ...a, touch_paths: ['a/x.ts'] }, '2': { ...b, touch_paths: ['b/y.ts'], depends_on } });
    expect(pair([1])).toEqual([[1, 2]]);
    expect(pair([])).toEqual([[1], [2]]);
  });

  test('two issues do not join when a third one between them would make their milestone wait on itself', () => {
    const at = (path: string, ...depends_on: number[]): QueueIssue => ({ status: 'ready', ac_count: 2, size: 'xs', touch_paths: [path], depends_on });
    expect(groups({ '1': at('a/x.ts'), '2': at('b/y.ts', 1), '3': at('a/x.ts', 2) })).toEqual([[1], [2], [3]]);
    expect(groups({ '1': at('a/x.ts'), '2': at('a/x.ts', 1), '3': at('a/x.ts', 2) })).toEqual([[1, 2, 3]]);
  });

  test('a fixed group keeps its members and comes first: it takes what belongs to it, and two of them never merge', () => {
    const [a] = Object.values(alike(1, {}));
    const issues = { '5': { ...a, touch_paths: ['a/x.ts'] }, '6': { ...a, touch_paths: ['a/y.ts'] }, '1': { ...a, touch_paths: ['a/x.ts', 'a/y.ts'] }, '2': { ...a, touch_paths: ['c/z.ts'] } };
    const fixed = [5, 6].map((n) => ({ members: [n], open: true, after: [] }));
    expect(groupBySurface(issues, milestone, [1, 2], { fixed })).toEqual([[5, 1], [6], [2]]);
    expect(groupBySurface(issues, milestone, [1, 2], { fixed: fixed.map((g) => ({ ...g, open: false })) })).toEqual([[5], [6], [1], [2]]);
  });

  test('a member left out of the budgets takes no room', () => {
    const issues = alike(3, { touch_paths: ['a/x.ts'] });
    const group = { members: [1, 2], open: true, after: [] };
    const two = { ...milestone, max_issues: 2 };
    expect(groupBySurface(issues, two, [3], { fixed: [group] })).toEqual([[1, 2], [3]]);
    expect(groupBySurface(issues, two, [3], { fixed: [{ ...group, uncounted: new Set([2]) }] })).toEqual([[1, 2, 3]]);
  });

  describe('a topic join', () => {
    const limit = { ...milestone, topic_issues: 3 };
    const apart = (count: number, extra: QueueIssue = {}) => Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, { status: 'ready', ac_count: 2, size: 'xs', touch_paths: [`d${i}/f.ts`], ...extra } as QueueIssue]));
    const join = (issues: Record<string, QueueIssue>, candidates: number[], fixed: Parameters<typeof groupBySurface>[3], over: Partial<PrSizing> = {}) =>
      groupBySurface(issues, { ...limit, max_domains: 99, ...over }, candidates, { ...fixed, topicOf: () => 't' });

    test('gives a fixed group no issue it refuses, and counts no member left out of its budgets', () => {
      const group = { members: [1, 2], open: true, after: [] };
      const two = { topic_issues: 2 };
      expect(join(apart(3), [3], { fixed: [group] }, two)).toEqual([[1, 2], [3]]);
      expect(join(apart(3), [3], { fixed: [{ ...group, uncounted: new Set([2]) }] }, two)).toEqual([[1, 2, 3]]);
      expect(join(apart(3), [3], { fixed: [{ ...group, refuses: new Set([3]) }] })).toEqual([[1, 2], [3]]);
    });

    test('keeps an issue with unknown paths alone once solo_paths is set', () => {
      expect(join(apart(2, { touch_paths: [] }), [1, 2], {})).toEqual([[1, 2]]);
      expect(join(apart(2, { touch_paths: [] }), [1, 2], {}, { solo_paths: ['db/**'] })).toEqual([[1], [2]]);
    });
  });

  test('an issue that needs a pull request of its own neither joins nor links', () => {
    const issues = alike(3, { touch_paths: ['a/x.ts'] });
    issues['1'].migration_slot = true;
    expect(groups(issues)).toEqual([[1], [2, 3]]);
  });
});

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

  describe('small issues that name the same file', () => {
    const small = (extra: QueueIssue = {}): QueueIssue => issue({ epic_parent: undefined, size: 's', touch_paths: ['scripts/lib/a.ts'], ...extra });
    const members = (a: QueueIssue, b: QueueIssue, over: Partial<PrSizing> = {}) => proposeGroups({ '1': a, '2': b }, sizing(over), [1, 2]).map((g) => g.members);

    test('join without a shared epic', () => {
      expect(members(small(), small({ size: 'size:xs', touch_paths: ['src/b.md', 'scripts/lib/a.ts'] }))).toEqual([[1, 2]]);
    });

    test.each<[string, QueueIssue, QueueIssue]>([
      ['only the same pattern, as two issues on the default paths do', small({ touch_paths: ['scripts/**'] }), small({ touch_paths: ['scripts/**'] })],
      ['only the same directory', small({ touch_paths: ['scripts/lib'] }), small({ touch_paths: ['scripts/lib'] })],
      ['two files of one directory', small(), small({ touch_paths: ['scripts/lib/b.ts'] })],
      ['the same file, one of them with no size', small(), small({ size: undefined })],
    ])('do not when they name %s', (_name, a, b) => {
      expect(members(a, b)).toEqual([[1], [2]]);
    });

    test('do not join on a file that is only the default path', () => {
      const groups = (defaultTouchPaths?: string[]) => proposeGroups({ '1': small(), '2': small() }, sizing(), [1, 2], { defaultTouchPaths }).map((g) => g.members);
      expect(groups()).toEqual([[1, 2]]);
      expect(groups(['scripts/lib/a.ts'])).toEqual([[1], [2]]);
    });

    test('stay inside the budgets', () => {
      expect(members(small({ ac_count: 8 }), small({ ac_count: 8 }))).toEqual([[1], [2]]);
    });
  });

  describe('work that stays alone, whatever it shares', () => {
    const members = (other: QueueIssue, over: Partial<PrSizing> = {}, opts = {}) => proposeGroups({ '1': issue(), '2': issue(other), '3': issue() }, sizing(over), [1, 2, 3], opts).map((g) => g.members);

    test.each<[string, QueueIssue]>([
      ['a route that asks for a security review', { route: { security_review_required: true } } as QueueIssue],
      ['a wait on the owner', { notes: 'awaiting-user: PD-9' }],
      ['an escalation', { status: 'blocked', notes: 'blocked-escalated:Permanent:x' }],
      ['size m', { size: 'size:m' }],
      ['size M in capitals', { size: 'M' }],
      ['size xl', { size: 'xl' }],
    ])('%s', (_name, extra) => {
      expect(members(extra)).toEqual([[1, 3], [2]]);
    });

    test('the owner label alone does not count: it outlives a park', () => {
      expect(members({ labels: ['needs-owner'] })).toEqual([[1, 2, 3]]);
    });

    test('a size above s joins when the caller groups by a chosen topic; the other rules still hold', () => {
      expect(members({ size: 'size:m' }, {}, { anySize: true })).toEqual([[1, 2, 3]]);
      expect(members({ route: { security_review_required: true } } as QueueIssue, {}, { anySize: true })).toEqual([[1, 3], [2]]);
    });

    test('a path of solo_paths, and an issue that names no path once solo_paths is set', () => {
      const zones = { solo_paths: ['db/**'] };
      expect(members({ touch_paths: ['scripts/lib/**', 'db/users.ts'] }, zones)).toEqual([[1, 3], [2]]);
      expect(members({ touch_paths: undefined }, zones)).toEqual([[1, 3], [2]]);
      expect(members({ touch_paths: undefined })).toEqual([[1, 2, 3]]);
    });

    test('an issue still on a default path, once solo_paths is set', () => {
      const defaults = { defaultTouchPaths: ['src/**'] };
      expect(members({ touch_paths: ['src/**'] }, { solo_paths: ['db/**'] }, defaults)).toEqual([[1, 3], [2]]);
      expect(members({ touch_paths: ['src/**'] }, {}, defaults)).toEqual([[1, 2, 3]]);
    });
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
