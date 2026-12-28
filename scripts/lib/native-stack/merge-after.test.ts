import { describe, expect, test } from 'bun:test';
import * as barrel from '../native-stack.ts';
import { mapStackMergeAfter, mergeAfterFromStackNative } from './merge-after.ts';

describe('native-stack/merge-after barrel re-export parity', () => {
  test('barrel re-exports identical merge-after runtime functions', () => {
    expect(barrel.mapStackMergeAfter).toBe(mapStackMergeAfter);
    expect(barrel.mergeAfterFromStackNative).toBe(mergeAfterFromStackNative);
  });
});

describe('mapStackMergeAfter', () => {
  test('ignores self-referencing stacked_on and sorts numerically', () => {
    expect(mapStackMergeAfter({ issue: 10, stacked_on: 10, merge_after: [20, 3] })).toEqual([3, 20]);
    expect(mapStackMergeAfter({ issue: 10, stacked_on: 5 })).toEqual([5]);
  });

  test('filters issues satisfied via opts.foldedIssues iterable and opts.issues folded_into', () => {
    expect(
      mapStackMergeAfter(
        { issue: 15, stacked_on: 14, merge_after: [11, 12, 13], folded_issues: [11] },
        {
          foldedIssues: new Set([12]),
          topPr: 200,
          issues: {
            '13': { folded_into: 200 },
            '14': { folded_into: 201 },
            'not-a-num': { folded_into: 200 },
          },
        },
      ),
    ).toEqual([14]);
  });
});

describe('mergeAfterFromStackNative', () => {
  test('marks created and extended as native_applied true and manual as false', () => {
    const row = { issue: 20, stacked_on: 19, merge_after: [18] };
    expect(mergeAfterFromStackNative(row, 'created')).toEqual({ merge_after: [18, 19], native_applied: true });
    expect(mergeAfterFromStackNative(row, 'extended')).toEqual({ merge_after: [18, 19], native_applied: true });
    expect(mergeAfterFromStackNative(row, 'manual')).toEqual({ merge_after: [18, 19], native_applied: false });
  });
});
