import { describe, expect, spyOn, test } from 'bun:test';
import * as gtCli from './gt-cli.ts';
import { parseFoldMarker, prLandingFromRow, prRowFetcher, readPrHeadRef, readPrHeadSha, readPrLanding } from './pr-landing.ts';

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

  test('a throwing fetcher is null, never open, and its error goes to stderr', () => {
    const stderr = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(
        readPrLanding('github', 'o/r', 7, () => {
          throw new Error('network down');
        }),
      ).toBeNull();
      expect(stderr.mock.calls).toEqual([['PR #7 of o/r not read: network down']]);
    } finally {
      stderr.mockRestore();
    }
  });

  test('a forge with no reader is null', () => {
    expect(readPrLanding('gitlab' as never, 'o/r', 7, () => ({ state: 'open' }))).toBeNull();
  });
});

describe('prRowFetcher', () => {
  test.each([
    ['a repo beside a campaign repo with a host is on that host', 'team/lib', 'git.corp.test/team/app', 'git.corp.test/team/lib'],
    ['a sub-path stays part of the host', 'team/lib', 'corp.test/git/team/app', 'corp.test/git/team/lib'],
    ['a repo that names its host keeps it', 'other.test/team/lib', 'git.corp.test/team/app', 'other.test/team/lib'],
    ['with no host anywhere the checkout decides', 'team/lib', 'team/app', 'team/lib'],
  ])('%s', (_label, repo, campaignRepo, named) => {
    const spy = spyOn(gtCli, 'runGtApiJson').mockReturnValue({ data: { state: 'open' }, headers: '' });
    try {
      prRowFetcher('/work', campaignRepo)('gitea', repo, 4);
      expect(spy.mock.calls).toEqual([['GET', 'repos/team/lib/pulls/4', undefined, { repo: named, checkout: '/work' }]]);
    } finally {
      spy.mockRestore();
    }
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

describe('parseFoldMarker', () => {
  test('accepts only the Folded-Into trailer on its own line', () => {
    expect(parseFoldMarker('Folded-Into: #99')).toBe(99);
    expect(parseFoldMarker('Summary\n\nFolded-Into: #99\n')).toBe(99);
    expect(parseFoldMarker('Summary\r\nFolded-Into:#7\r\nmore')).toBe(7);
  });

  test('prose mentions, French variants, quoted lines and malformed numbers are not markers', () => {
    expect(parseFoldMarker('This was folded into #99 by hand')).toBeNull();
    expect(parseFoldMarker('Delivered via PR #88')).toBeNull();
    expect(parseFoldMarker('livrée via #104')).toBeNull();
    expect(parseFoldMarker('see Folded-Into: #99 for details')).toBeNull();
    expect(parseFoldMarker('> Folded-Into: #99')).toBeNull();
    expect(parseFoldMarker('Folded-Into: #0')).toBeNull();
    expect(parseFoldMarker('Folded-Into: #12abc')).toBeNull();
    expect(parseFoldMarker(null)).toBeNull();
    expect(parseFoldMarker('')).toBeNull();
  });
});

describe('prLandingFromRow fold classification', () => {
  const closed = { state: 'closed', merged: false, body: 'Summary\n\nFolded-Into: #99' };
  const FOLDED = { state: 'folded-into', mergedAt: null, mergeCommitSha: null, foldedIntoPr: 99 };
  const CLOSED = { state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null };

  test('folded-into needs a resolvable top PR that is open or merged', () => {
    expect(prLandingFromRow(closed, () => ({ state: 'open' }))).toEqual(FOLDED);
    expect(prLandingFromRow(closed, () => ({ state: 'closed', merged: true }))).toEqual(FOLDED);
  });

  test('a closed-unmerged, unreadable or absent top PR keeps the parent closed-unmerged', () => {
    expect(prLandingFromRow(closed, () => ({ state: 'closed', merged: false }))).toEqual(CLOSED);
    expect(prLandingFromRow(closed, () => null)).toEqual(CLOSED);
    expect(prLandingFromRow(closed, () => ({}))).toEqual(CLOSED);
    expect(prLandingFromRow(closed)).toEqual(CLOSED);
  });

  test('a prose mention in an abandoned PR is closed-unmerged and never asks for the top PR', () => {
    let asked = false;
    const prose = { state: 'closed', merged: false, body: 'Abandoned; folded into #99 and delivered via #99' };
    expect(
      prLandingFromRow(prose, () => {
        asked = true;
        return { state: 'open' };
      }),
    ).toEqual(CLOSED);
    expect(asked).toBe(false);
  });

  test('readPrLanding resolves the top PR through the same fetcher and rejects a self-reference', () => {
    const fetch = (_f: unknown, _r: string, pr: number) => (pr === 5 ? { state: 'closed', merged: false, body: 'Folded-Into: #99' } : pr === 99 ? { state: 'open' } : null);
    expect(readPrLanding('github', 'o/r', 5, fetch as never)).toEqual(FOLDED);
    const selfRef = () => ({ state: 'closed', merged: false, body: 'Folded-Into: #5' });
    expect(readPrLanding('github', 'o/r', 5, selfRef as never)).toEqual(CLOSED);
    const topGone = (_f: unknown, _r: string, pr: number) => (pr === 5 ? { state: 'closed', merged: false, body: 'Folded-Into: #99' } : null);
    expect(readPrLanding('github', 'o/r', 5, topGone as never)).toEqual(CLOSED);
  });
});
