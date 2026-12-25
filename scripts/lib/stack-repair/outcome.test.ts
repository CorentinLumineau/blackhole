import { describe, expect, test } from 'bun:test';
import type { ReplayResult, RestackResult } from '../stack-merge.ts';
import { dispatchMergeOutcome, formatRefusedOutcome, formatUnsupportedOutcome } from './outcome.ts';

describe('dispatchMergeOutcome', () => {
  test('dispatches every RestackResult variant to its typed handler', () => {
    const cases: Array<[RestackResult, string]> = [
      [{ status: 'conflict', conflicts: ['a.ts', 'b.ts'] }, 'conflict:a.ts,b.ts'],
      [{ status: 'unsupported', reason: 'old git' }, 'unsupported:old git'],
      [{ status: 'refused', code: 'unowned', reason: 'not ours' }, 'refused:unowned:not ours'],
      [{ status: 'merged', sha: 'deadbeef', pushed: true }, 'merged:deadbeef'],
      [{ status: 'up-to-date' }, 'up-to-date'],
    ];

    for (const [input, expected] of cases) {
      const actual = dispatchMergeOutcome(input, {
        conflict: (r) => `conflict:${r.conflicts.join(',')}`,
        unsupported: (r) => `unsupported:${r.reason}`,
        refused: (r) => `refused:${r.code}:${r.reason}`,
        merged: (r) => `merged:${r.sha}`,
        'up-to-date': () => 'up-to-date',
      });
      expect(actual).toBe(expected);
    }
  });

  test('dispatches ReplayResult merged variant with full ReplayResult fields', () => {
    const merged: ReplayResult = {
      status: 'merged',
      sha: 'abc123',
      parents: ['p1', 'p2'],
      expectedFiles: 2,
      observedFiles: 2,
      reviewCarry: true,
      pushed: true,
    };
    const out = dispatchMergeOutcome(merged, {
      conflict: () => 'conflict',
      unsupported: () => 'unsupported',
      refused: () => 'refused',
      merged: (r) => `${r.sha}:carry=${r.reviewCarry}`,
      'up-to-date': () => 'up-to-date',
    });
    expect(out).toBe('abc123:carry=true');
  });

  test('fails closed by throwing on an unexpected runtime status instead of falling through', () => {
    const unknown = { status: 'skipped' } as unknown as RestackResult;
    expect(() =>
      dispatchMergeOutcome(unknown, {
        conflict: () => false,
        unsupported: () => false,
        refused: () => false,
        merged: () => true,
        'up-to-date': () => true,
      }),
    ).toThrow('Unexpected merge outcome status: skipped');
  });
});

describe('formatters', () => {
  test('formatUnsupportedOutcome and formatRefusedOutcome emit exact CLI strings', () => {
    expect(formatUnsupportedOutcome(42, 'git too old')).toBe('#42: git too old');
    expect(formatRefusedOutcome(7, 'restack', 'push-rejected', 'non-ff')).toBe(
      '#7: restack refused (push-rejected): non-ff',
    );
    expect(formatRefusedOutcome(8, 'replay', 'unowned', 'foreign branch')).toBe(
      '#8: replay refused (unowned): foreign branch',
    );
  });
});
