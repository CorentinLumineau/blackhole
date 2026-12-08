import { describe, expect, test } from 'bun:test';
import { prLandingFromRow, readPrHeadRef, readPrHeadSha, readPrLanding } from './pr-landing.ts';

describe('readPrHeadSha', () => {
  const SHA = 'c'.repeat(40);

  test('reads head.sha off a merged row on either forge', () => {
    expect(readPrHeadSha('github', 'o/r', 7, () => ({ state: 'closed', merged: true, head: { sha: SHA } }))).toBe(SHA);
    expect(readPrHeadSha('gitea', 'o/r', 7, () => ({ state: 'closed', merged_at: '2026-01-02T03:04:05Z', head: { sha: SHA } }))).toBe(SHA);
  });

  test('a missing, short or non-string sha is null, as is a throwing fetcher or a forge with no reader', () => {
    expect(readPrHeadSha('github', 'o/r', 7, () => ({ state: 'closed' }))).toBeNull();
    expect(readPrHeadSha('github', 'o/r', 7, () => ({ head: { sha: 'abc' } }))).toBeNull();
    expect(readPrHeadSha('github', 'o/r', 7, () => null)).toBeNull();
    expect(
      readPrHeadSha('github', 'o/r', 7, () => {
        throw new Error('network down');
      }),
    ).toBeNull();
    expect(readPrHeadSha('gitlab' as never, 'o/r', 7, () => ({ head: { sha: SHA } }))).toBeNull();
  });
});

describe('prLandingFromRow', () => {
  test('a GitHub squash-merged row is merged and carries the merge commit', () => {
    expect(
      prLandingFromRow({ state: 'closed', merged: true, merged_at: '2026-01-02T03:04:05Z', merge_commit_sha: 'abc123' }),
    ).toEqual({ state: 'merged', mergedAt: '2026-01-02T03:04:05Z', mergeCommitSha: 'abc123' });
  });

  test('a Gitea row with only merged_at set is merged', () => {
    expect(prLandingFromRow({ state: 'closed', merged_at: '2026-01-02T03:04:05Z' })).toEqual({
      state: 'merged',
      mergedAt: '2026-01-02T03:04:05Z',
      mergeCommitSha: null,
    });
  });

  test('closed with no merge evidence is closed-unmerged', () => {
    expect(prLandingFromRow({ state: 'closed', merged: false, merged_at: null })).toEqual({
      state: 'closed-unmerged',
      mergedAt: null,
      mergeCommitSha: null,
    });
  });

  test('an open row is open', () => {
    expect(prLandingFromRow({ state: 'open', merged: false })).toEqual({ state: 'open', mergedAt: null, mergeCommitSha: null });
  });

  test('a state that is neither open nor closed, with no merge evidence, is unreadable', () => {
    expect(prLandingFromRow({ state: 'draft' })).toBeNull();
    expect(prLandingFromRow({ state: 'weird', merged: false })).toBeNull();
  });

  test('a row with no state is unreadable (null), never open', () => {
    expect(prLandingFromRow({})).toBeNull();
    expect(prLandingFromRow(null)).toBeNull();
  });
});

describe('readPrLanding', () => {
  test('reads the row through the injected fetcher', () => {
    const landing = readPrLanding('github', 'o/r', 7, () => ({ state: 'closed', merged: true }));
    expect(landing?.state).toBe('merged');
  });

  test('a throwing fetcher is null, never open', () => {
    expect(
      readPrLanding('github', 'o/r', 7, () => {
        throw new Error('network down');
      }),
    ).toBeNull();
  });

  test('a forge with no reader is null', () => {
    expect(readPrLanding('gitlab' as never, 'o/r', 7, () => ({ state: 'open' }))).toBeNull();
  });
});

describe('readPrHeadRef', () => {
  test('reads head.ref off a GitHub or Gitea PR row', () => {
    expect(
      readPrHeadRef('github', 'o/r', 2067, () => ({ state: 'open', head: { ref: 'antigravity/issue-2065', sha: 'a'.repeat(40) } })),
    ).toBe('antigravity/issue-2065');
    expect(
      readPrHeadRef('gitea', 'o/r', 2068, () => ({
        state: 'closed',
        merged_at: '2026-01-02T03:04:05Z',
        head: { ref: 'cursor/issue-2066' },
      })),
    ).toBe('cursor/issue-2066');
  });

  test('returns null for missing, empty, whitespace, dash-leading, or unreadable refs', () => {
    for (const row of [
      { state: 'open' },
      { head: {} },
      { head: { ref: null } },
      { head: { ref: '' } },
      { head: { ref: '   ' } },
      { head: { ref: 'bad ref' } },
      { head: { ref: '-oFoo' } },
      { head: { ref: '--upload-pack=x' } },
      { head: { ref: 123 as never } },
      null,
    ]) {
      expect(readPrHeadRef('github', 'o/r', 7, () => row)).toBeNull();
    }
    expect(
      readPrHeadRef('github', 'o/r', 7, () => {
        throw new Error('network down');
      }),
    ).toBeNull();
    expect(readPrHeadRef('gitlab' as never, 'o/r', 7, () => ({ head: { ref: 'antigravity/issue-7' } }))).toBeNull();
  });
});
