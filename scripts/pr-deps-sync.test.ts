import { describe, expect, test } from 'bun:test';
import { bodyOnlyNotice, skippedNotice } from './pr-deps-sync.ts';

describe('bodyOnlyNotice', () => {
  test('names every issue whose forge has no native dependency feature', () => {
    expect(bodyOnlyNotice([{ issue: 4, native: false }, { issue: 7, native: true }, { issue: 9, native: false }])).toBe(
      'no native dependency feature (HTTP 404/410) for #4, #9: their edges are PR-body lines',
    );
  });

  test('says nothing when every row is native', () => {
    expect(bodyOnlyNotice([{ issue: 4, native: true }])).toBeNull();
    expect(bodyOnlyNotice([])).toBeNull();
  });
});

describe('bodyOnlyNotice for issues with no PR yet', () => {
  test('names a pre-PR issue apart: its edges are not mirrored, not PR-body lines', () => {
    expect(bodyOnlyNotice([{ issue: 4, native: false, pr: 104 }, { issue: 6, native: false, pr: null }])).toBe(
      'no native dependency feature (HTTP 404/410) for #4: their edges are PR-body lines; no native dependency feature (HTTP 404/410) for #6: no PR yet, so their edges are not mirrored',
    );
  });
});

describe('skippedNotice', () => {
  test('one line per skipped row, naming the kind, the issue and the reason', () => {
    expect(
      skippedNotice([
        { kind: 'pre-pr-dependency', issue: 6, reason: 'unsupported: gitlab has no pre-PR native edge' },
        { kind: 'sub-issues', reason: 'unsupported: gitea has no native sub-issues' },
      ]),
    ).toBe('skipped pre-pr-dependency #6: unsupported: gitlab has no pre-PR native edge\nskipped sub-issues: unsupported: gitea has no native sub-issues');
  });

  test('is null when nothing was skipped', () => {
    expect(skippedNotice([])).toBeNull();
  });
});
