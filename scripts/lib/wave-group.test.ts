import { describe, expect, test } from 'bun:test';
import type { QueueIssue } from './campaign-status/types.ts';
import { PR_SIZING_DEFAULTS, type PrSizing } from './pr-sizing.ts';
import { proposeGroups } from './wave-group.ts';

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

  test('a pair below join_threshold does not join', () => {
    const issues = { '1': issue({ touch_paths: undefined, epic_parent: undefined, milestone: 'M' }), '2': issue({ touch_paths: undefined, epic_parent: undefined, milestone: 'M' }) };
    expect(proposeGroups(issues, sizing(), [1, 2]).map((g) => g.members)).toEqual([[1], [2]]);
  });
});
