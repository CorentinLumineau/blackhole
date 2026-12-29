import { describe, expect, test } from 'bun:test';
import { formatMergeNextItem, mergeNextOrder, trunkFixIssues } from './merge-next.ts';

describe('mergeNextOrder', () => {
  test.each<[string, object, string]>([
    ['depends_on names it and landed_deps lists it', { depends_on: [3], landed_deps: [3] }, 'none'],
    ['depends_on names it and landed_deps does not', { depends_on: [3] }, 'waits on #3 (depends on, not in queue)'],
    ['landed_deps lists only another dependency', { depends_on: [3, 4], landed_deps: [4] }, 'waits on #3 (depends on, not in queue)'],
    ['merge_after names it', { merge_after: [3], landed_deps: [3] }, 'waits on #3 (merges after, not in queue)'],
    ['depends_on and merge_after both name it', { depends_on: [3], landed_deps: [3], merge_after: [3] }, 'waits on #3 (merges after, not in queue)'],
  ])('an issue outside the queue, %s', (_name, entry, blocker) => {
    expect(mergeNextOrder({ '7': { status: 'in-flight', pr: 70, ...entry } }, []).items).toEqual([{ issue: 7, pr: 70, kind: 'parent', blocker }]);
  });

  test('landed_deps counts for its own issue only when one PR closes several', () => {
    const issues = { '7': { status: 'in-flight', pr: 70, depends_on: [3], landed_deps: [3] }, '8': { status: 'in-flight', pr: 70, depends_on: [3] } };
    expect(mergeNextOrder(issues, []).items.map((i) => i.blocker)).toEqual(['waits on #3 (depends on, not in queue)']);
  });

  test('a queued dependency with an open PR stays an edge, whatever landed_deps says', () => {
    const issues = { '3': { status: 'in-flight', pr: 30 }, '7': { status: 'in-flight', pr: 70, depends_on: [3], landed_deps: [3] } };
    expect(mergeNextOrder(issues, []).items.map((i) => [i.issue, i.blocker])).toEqual([[3, 'none'], [7, 'waits on #3 (depends on)']]);
  });

  test('mixed forest: CI-fix PRs first, then parents, then children, each with a named blocker', () => {
    const issues = {
      '1': { status: 'in-flight', pr: 101 },
      '2': { status: 'in-flight', pr: 102, stacked_on: 1 },
      '3': { status: 'in-flight', pr: 103, stacked_on_pr: 102 },
      '4': { status: 'in-flight', pr: 104 },
      '5': { status: 'in-flight', pr: 105, depends_on: [4] },
      '6': { status: 'in-flight', pr: 106 },
      '7': { status: 'merged', pr: 107 },
      '8': { status: 'in-flight', pr: 108, stacked_on: 7 },
      '9': { status: 'ready' },
    };
    const { items, cycles } = mergeNextOrder(issues, [6]);
    expect(cycles).toEqual([]);
    expect(items.map((i) => [i.issue, i.kind])).toEqual([
      [6, 'ci-fix'],
      [1, 'parent'],
      [4, 'parent'],
      [8, 'parent'],
      [2, 'child'],
      [5, 'child'],
      [3, 'child'],
    ]);
    const blocker = (n: number) => items.find((i) => i.issue === n)!.blocker;
    expect(blocker(6)).toBe('none — CI fix, merge first');
    expect(blocker(1)).toBe('after CI fix #6');
    expect(blocker(2)).toBe('waits on #1 (stacked on)');
    expect(blocker(3)).toBe('waits on #2 (stacked on)');
    expect(blocker(5)).toBe('waits on #4 (depends on)');
    expect(items.find((i) => i.issue === 3)!.pr).toBe(103);
  });

  test('no CI fix: a root has no blocker; a blocked status and an unmerged non-PR dependency are named', () => {
    const issues = {
      '1': { status: 'in-flight', pr: 11 },
      '2': { status: 'blocked', pr: 12, notes: 'owner gate' },
      '3': { status: 'in-flight', pr: 13, depends_on: [9, 10, 11] },
      '9': { status: 'in-flight' },
      '10': { status: 'merged' },
    };
    const { items } = mergeNextOrder(issues, []);
    expect(items.map((i) => [i.issue, i.blocker])).toEqual([
      [1, 'none'],
      [2, 'blocked: owner gate'],
      [3, 'waits on #9 (depends on, no PR yet); waits on #11 (depends on, not in queue)'],
    ]);
  });

  test('a stack cycle is reported once and never looped; its descendants still get an order', () => {
    const issues = {
      '1': { status: 'in-flight', pr: 11, stacked_on: 2 },
      '2': { status: 'in-flight', pr: 12, stacked_on: 1 },
      '3': { status: 'in-flight', pr: 13, stacked_on: 2 },
      '4': { status: 'in-flight', pr: 14 },
    };
    const { items, cycles } = mergeNextOrder(issues, []);
    expect(cycles).toEqual([[1, 2]]);
    expect(items.map((i) => i.issue)).toEqual([4, 3]);
    expect(items.find((i) => i.issue === 3)!.blocker).toBe('waits on #2 (stacked on)');
  });

  test('a self-stacked issue is a cycle', () => {
    expect(mergeNextOrder({ '5': { status: 'in-flight', pr: 55, stacked_on: 5 } }, []).cycles).toEqual([[5]]);
  });

  test('a CI fix stacked on another PR still waits for its parent', () => {
    const issues = {
      '1': { status: 'in-flight', pr: 11 },
      '2': { status: 'in-flight', pr: 12, stacked_on: 1 },
    };
    const { items } = mergeNextOrder(issues, [2]);
    expect(items.map((i) => [i.issue, i.kind, i.blocker])).toEqual([
      [1, 'parent', 'none'],
      [2, 'ci-fix', 'waits on #1 (stacked on)'],
    ]);
  });
});

describe('trunkFixIssues', () => {
  test('collects the base-fix issue each waiting-on-trunk-fix note names, once, ascending', () => {
    const issues = {
      '1': { status: 'blocked', pr: 11, notes: 'waiting-on-trunk-fix #9' },
      '2': { status: 'blocked', pr: 12, notes: 'overlap with #3; waiting-on-trunk-fix #9' },
      '3': { status: 'blocked', pr: 13, notes: 'waiting-on-trunk-fix #4' },
      '4': { status: 'in-flight', pr: 14 },
      '5': { status: 'blocked', pr: 15, notes: 'waiting-on-trunk-fix' },
      '6': { status: 'blocked', pr: 16, notes: 'overlap with #9' },
      '9': { status: 'in-flight', pr: 19 },
    };
    expect(trunkFixIssues(issues)).toEqual([4, 9]);
  });
});

describe('mergeNextOrder — trunk red', () => {
  test('the base-fix PR merges first and is named as the blocker of every PR waiting on it', () => {
    const issues = {
      '1': { status: 'blocked', pr: 11, notes: 'waiting-on-trunk-fix #7' },
      '2': { status: 'blocked', pr: 12, notes: 'waiting-on-trunk-fix #7' },
      '3': { status: 'in-flight', pr: 13 },
      '7': { status: 'in-flight', pr: 17 },
    };
    const { items } = mergeNextOrder(issues, trunkFixIssues(issues));
    expect(items.map((i) => [i.issue, i.kind, i.blocker])).toEqual([
      [7, 'ci-fix', 'none — CI fix, merge first'],
      [3, 'parent', 'after CI fix #7'],
      [1, 'child', 'waits on #7 (trunk fix)'],
      [2, 'child', 'waits on #7 (trunk fix)'],
    ]);
  });

  test('once the base fix has merged, a child still parked shows its blocked note', () => {
    const issues = {
      '1': { status: 'blocked', pr: 11, notes: 'waiting-on-trunk-fix #7' },
      '7': { status: 'merged', pr: 17 },
    };
    const { items } = mergeNextOrder(issues, trunkFixIssues(issues));
    expect(items.map((i) => [i.issue, i.kind, i.blocker])).toEqual([[1, 'parent', 'blocked: waiting-on-trunk-fix #7']]);
  });
});

describe('formatMergeNextItem', () => {
  test('names the issue, its PR and the blocker', () => {
    expect(formatMergeNextItem({ issue: 2, pr: 12, kind: 'child', blocker: 'waits on #1 (stacked on)' })).toBe(
      '#2 (PR #12) — waits on #1 (stacked on)',
    );
  });
});

describe('mergeNextOrder merge holds (#2937)', () => {
  test('#2937 merge_after orders the list and is named; merge_hold is named', () => {
    const issues = {
      '1': { status: 'in-flight', pr: 11, merge_after: [2] },
      '2': { status: 'in-flight', pr: 12 },
      '3': { status: 'in-flight', pr: 13, merge_hold: true },
      '4': { status: 'in-flight', pr: 14, merge_after: [5, 6, 7], depends_on: [5] },
      '5': { status: 'in-flight' },
      '6': { status: 'closed' },
    };
    const { items, cycles } = mergeNextOrder(issues, []);
    expect(cycles).toEqual([]);
    expect(items.map((i) => [i.issue, i.blocker])).toEqual([
      [2, 'none'],
      [3, 'merge_hold'],
      [4, 'waits on #5 (depends on, no PR yet); waits on #7 (merges after, not in queue)'],
      [1, 'waits on #2 (merges after)'],
    ]);
  });
});

describe('one pull request that closes several issues', () => {
  const shared = (extra = {}) => ({ status: 'in-flight', pr: 50, ...extra });

  test('is listed once with its issues, and never waits on itself', () => {
    const { items, cycles } = mergeNextOrder({ '1': shared(), '2': shared({ depends_on: [1] }), '3': shared({ stacked_on: 2 }) }, []);
    expect(cycles).toEqual([]);
    expect(items.map(formatMergeNextItem)).toEqual(['#1, #2, #3 (PR #50) — none']);
  });

  test('keeps what any of its issues waits on, once', () => {
    const issues = {
      '1': shared(),
      '2': shared({ depends_on: [4, 7], merge_hold: true }),
      '3': shared({ depends_on: [5, 7] }),
      '4': { status: 'in-flight', pr: 60 },
      '5': { status: 'in-flight', pr: 60 },
      '6': { status: 'in-flight', pr: 70, depends_on: [3] },
    };
    const { items } = mergeNextOrder(issues, []);
    expect(items.map(formatMergeNextItem)).toEqual([
      '#4, #5 (PR #60) — none',
      '#1, #2, #3 (PR #50) — merge_hold; waits on #4 (depends on); waits on #7 (depends on, not in queue)',
      '#6 (PR #70) — waits on #1 (depends on)',
    ]);
  });

  test('a trunk fix stands for its pull request', () => {
    expect(mergeNextOrder({ '1': shared(), '2': shared(), '3': { status: 'in-flight', pr: 60 } }, [2]).items.map(formatMergeNextItem)).toEqual([
      '#2, #1 (PR #50) — none — CI fix, merge first',
      '#3 (PR #60) — after CI fix #2',
    ]);
  });

  test('maps multiple CI-fix issues on one PR to its lead node so parents and unrelated PRs get accurate blockers', () => {
    const issues = {
      '1': { status: 'in-flight', pr: 11 },
      '2': { status: 'in-flight', pr: 12, stacked_on: 1 },
      '3': { status: 'in-flight', pr: 12, stacked_on: 1 },
      '4': { status: 'in-flight', pr: 13 },
    };
    const { items } = mergeNextOrder(issues, [2, 3]);
    expect(items.map((i) => [i.issue, i.also, i.kind, i.blocker])).toEqual([
      [1, undefined, 'parent', 'none'],
      [2, [3], 'ci-fix', 'waits on #1 (stacked on)'],
      [4, undefined, 'parent', 'after CI fix #2'],
    ]);
  });
});
