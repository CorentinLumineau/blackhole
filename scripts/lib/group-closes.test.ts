import { describe, expect, test } from 'bun:test';
import { closesMismatch, namedIssues } from './group-closes.ts';

describe('namedIssues', () => {
  test('reads closing keywords and Part of, deduplicated and sorted', () => {
    expect(namedIssues('feat: a\n\nFixes #9\nPart of #3\ncloses: #9\nRefs #4')).toEqual([3, 9]);
  });
});

describe('closesMismatch', () => {
  test('equal sets pass', () => {
    expect(closesMismatch([2, 1], ['a\n\nCloses #1', 'b\n\nCloses #2'])).toBeNull();
  });

  test('no commit naming an issue is skipped', () => {
    expect(closesMismatch([1, 2], ['feat: a', 'feat: b'])).toBeNull();
  });

  test('names the missing and the extra issue', () => {
    expect(closesMismatch([1, 2], ['Closes #1', 'Closes #3'])).toBe(
      'PR body Closes {#1 #2} differs from the issues its commits name {#1 #3}: missing {#3}, extra {#2}.',
    );
  });

  test('a single-issue PR is never checked, whatever its commits mention', () => {
    expect(closesMismatch([7], ['feat: a\n\nPart of #9', 'fixes #3'])).toBeNull();
  });

  test('a group body still fails on a mismatch', () => {
    expect(closesMismatch([7, 8], ['Closes #7\n\nPart of #9'])).toBe(
      'PR body Closes {#7 #8} differs from the issues its commits name {#7 #9}: missing {#9}, extra {#8}.',
    );
  });
});
