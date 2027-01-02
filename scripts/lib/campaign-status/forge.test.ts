import { describe, expect, spyOn, test } from 'bun:test';
import type { ForgeIssue } from '../forge-adapter/types.ts';
import { fakeForge, prRow } from './forge-fake.ts';
import { crossRepoBlockersOf, fetchForgeCounts, fetchMergedPrs, MERGED_PR_LIMIT, readOpenIssues, WINDOW_PR_LIMIT } from './forge.ts';

const NOW = Date.parse('2026-12-23T12:00:00Z');

const issue = (number: number, milestone: string | null = null): ForgeIssue => ({
  number,
  title: `issue ${number}`,
  body: '',
  labels: [],
  milestone: milestone ? { title: milestone } : null,
  state: 'OPEN',
});

describe('fetchForgeCounts, through the forge adapter', () => {
  test('a Gitea forge is counted by its own adapter, not by gh', async () => {
    const forge = fakeForge({ forge: 'gitea', issues: [issue(1), issue(2)], prs: { open: [prRow(10), prRow(11)] } });
    expect(await fetchForgeCounts({}, forge)).toEqual({
      openIssues: 2,
      openPrs: 2,
      openPrList: [
        { number: 10, title: 'PR 10' },
        { number: 11, title: 'PR 11' },
      ],
      ok: true,
    });
  });

  test('the milestone scope is applied to the adapter rows', async () => {
    const forge = fakeForge({ issues: [issue(1, 'v1'), issue(2, 'v2')], prs: { open: [] } });
    expect((await fetchForgeCounts({ milestone: 'v1' }, forge)).openIssues).toBe(1);
  });

  test('an unreachable forge is ok:false with its message, never a clean zero', async () => {
    expect(await fetchForgeCounts({}, fakeForge({ prs: { open: [] } }))).toMatchObject({ ok: false, openIssues: 0, openPrs: 0 });
    const prFails = await fetchForgeCounts({}, fakeForge({ issues: [issue(1), issue(2)] }));
    expect(prFails).toMatchObject({ ok: false, openIssues: 2, openPrs: 0 });
    expect(prFails.error).toContain('prList');
  });
});

describe('fetchMergedPrs', () => {
  test('keeps the merged PRs of the forge with their merge time, and drops open and closed-unmerged ones', async () => {
    const forge = fakeForge({
      prs: {
        all: [
          prRow(30, { title: 'feat(a): one', state: 'MERGED', mergedAt: '2026-11-12T08:00:00Z' }),
          prRow(31, { state: 'CLOSED' }),
          prRow(32),
          prRow(33, { title: 'fix(b): two', state: 'MERGED', mergedAt: '2026-11-13T07:00:00Z' }),
        ],
      },
    });
    expect(await fetchMergedPrs(forge, NOW)).toEqual({
      prs: [
        { number: 30, title: 'feat(a): one', mergedAt: '2026-11-12T08:00:00Z', closes: [], labels: undefined },
        { number: 33, title: 'fix(b): two', mergedAt: '2026-11-13T07:00:00Z', closes: [], labels: undefined },
      ],
      cut_at: null,
    });
    expect(forge.calls).toEqual([`prList:all:${MERGED_PR_LIMIT}`]);
  });

  test('carries the issues a PR body closes and the labels the forge reports', async () => {
    const forge = fakeForge({
      prs: { all: [prRow(40, { state: 'MERGED', mergedAt: '2026-11-12T08:00:00Z', body: 'Closes #7', labels: ['campaign'] })] },
    });
    expect(await fetchMergedPrs(forge, NOW)).toEqual({ prs: [{ number: 40, title: 'PR 40', mergedAt: '2026-11-12T08:00:00Z', closes: [7], labels: ['campaign'] }], cut_at: null });
  });

  test('a list at its limit reaches back to the oldest opening in it, merged or not', async () => {
    const rows = Array.from({ length: WINDOW_PR_LIMIT }, (_, i) => prRow(i + 1, { state: 'MERGED', createdAt: '2026-12-20T08:00:00Z', mergedAt: '2026-12-22T08:00:00Z' }));
    rows[5] = prRow(6, { createdAt: '2026-12-18T08:00:00Z' });
    rows[9] = prRow(10, { state: 'MERGED', createdAt: '2026-12-19T08:00:00Z', mergedAt: '2026-12-19T09:00:00Z' });
    const cutAt = async (all: typeof rows) => (await fetchMergedPrs(fakeForge({ prs: { all } }), NOW))?.cut_at;
    expect(await cutAt(rows)).toBe('2026-12-18T08:00:00Z');
    expect(await cutAt(rows.slice(1))).toBeNull();
    expect(await cutAt(rows.map((r) => ({ ...r, createdAt: undefined })))).toBe('2026-12-19T09:00:00Z');
    expect(Date.parse((await cutAt(rows.map((r) => ({ ...r, createdAt: undefined, mergedAt: null })))) ?? '')).toBeGreaterThan(Date.parse('2026-12-22T08:00:00Z'));
  });

  test('treats empty or unparseable createdAt as absent and falls back to mergedAt', async () => {
    const base = () =>
      Array.from({ length: WINDOW_PR_LIMIT }, (_, i) =>
        prRow(i + 1, { state: 'MERGED', createdAt: '2026-12-20T08:00:00Z', mergedAt: '2026-12-22T08:00:00Z' }),
      );

    const withEmpty = base();
    withEmpty[0] = prRow(1, { state: 'MERGED', createdAt: '', mergedAt: '2026-12-19T08:00:00Z' });
    expect((await fetchMergedPrs(fakeForge({ prs: { all: withEmpty } }), NOW))?.cut_at).toBe('2026-12-19T08:00:00Z');

    const withInvalid = base();
    withInvalid[0] = prRow(1, { state: 'MERGED', createdAt: 'not-a-date', mergedAt: '2026-12-18T08:00:00Z' });
    expect((await fetchMergedPrs(fakeForge({ prs: { all: withInvalid } }), NOW))?.cut_at).toBe('2026-12-18T08:00:00Z');

    const withEmptyUnmerged = base();
    withEmptyUnmerged[0] = prRow(1, { createdAt: '', mergedAt: null });
    withEmptyUnmerged[1] = prRow(2, { state: 'MERGED', createdAt: '2026-12-19T08:00:00Z', mergedAt: '2026-12-19T09:00:00Z' });
    expect((await fetchMergedPrs(fakeForge({ prs: { all: withEmptyUnmerged } }), NOW))?.cut_at).toBe('2026-12-19T08:00:00Z');

    // When a truncated first page has an empty createdAt inside the window, fetchMergedPrs must still widen to WINDOW_PR_LIMIT.
    const truncated = withEmpty.slice(0, MERGED_PR_LIMIT + 50);
    const forge = fakeForge({ prs: { all: truncated } });
    expect(await fetchMergedPrs(forge, NOW)).toMatchObject({ prs: { length: MERGED_PR_LIMIT + 50 }, cut_at: null });
    expect(forge.calls).toEqual([`prList:all:${MERGED_PR_LIMIT}`, `prList:all:${WINDOW_PR_LIMIT}`]);
  });

  test('selects the earliest timestamp chronologically across timezone offsets and fractional seconds', async () => {
    const base = () =>
      Array.from({ length: WINDOW_PR_LIMIT }, (_, i) =>
        prRow(i + 1, { state: 'MERGED', createdAt: '2026-12-20T08:00:00Z', mergedAt: '2026-12-22T08:00:00Z' }),
      );

    // 2026-12-17T01:00:00+02:00 equals 2026-12-16T23:00:00Z, which is earlier than 2026-12-17T00:30:00Z (and before windowStart).
    const offsets = base();
    offsets[0] = prRow(1, { state: 'MERGED', createdAt: '2026-12-17T00:30:00Z', mergedAt: '2026-12-22T08:00:00Z' });
    offsets[1] = prRow(2, { state: 'MERGED', createdAt: '2026-12-17T01:00:00+02:00', mergedAt: '2026-12-22T08:00:00Z' });
    const offsetForge = fakeForge({ prs: { all: offsets } });
    expect((await fetchMergedPrs(offsetForge, NOW))?.cut_at).toBe('2026-12-17T01:00:00+02:00');
    expect(offsetForge.calls).toEqual([`prList:all:${MERGED_PR_LIMIT}`]);

    // 2026-12-17T00:00:00Z is earlier than 2026-12-17T00:00:00.500Z even though '.' sorts before 'Z'.
    const fractional = base();
    fractional[0] = prRow(1, { state: 'MERGED', createdAt: '2026-12-17T00:00:00.500Z', mergedAt: '2026-12-22T08:00:00Z' });
    fractional[1] = prRow(2, { state: 'MERGED', createdAt: '2026-12-17T00:00:00Z', mergedAt: '2026-12-22T08:00:00Z' });
    const fractionalForge = fakeForge({ prs: { all: fractional } });
    expect((await fetchMergedPrs(fractionalForge, NOW))?.cut_at).toBe('2026-12-17T00:00:00Z');
    expect(fractionalForge.calls).toEqual([`prList:all:${MERGED_PR_LIMIT}`]);
  });

  test('falls back to injected now when no PR carries a parseable timestamp', async () => {
    const pastNow = Date.parse('2025-06-15T10:30:00.000Z');
    const missing = Array.from({ length: WINDOW_PR_LIMIT }, (_, i) => prRow(i + 1, { createdAt: undefined, mergedAt: null }));
    expect((await fetchMergedPrs(fakeForge({ prs: { all: missing } }), pastNow))?.cut_at).toBe('2025-06-15T10:30:00.000Z');
    const unreadable = Array.from({ length: WINDOW_PR_LIMIT }, (_, i) =>
      prRow(i + 1, { createdAt: i % 2 === 0 ? '' : 'not-a-date', mergedAt: null }),
    );
    expect((await fetchMergedPrs(fakeForge({ prs: { all: unreadable } }), pastNow))?.cut_at).toBe('2025-06-15T10:30:00.000Z');
  });

  test('reads further back when the first pages stop inside the seven days, and no further otherwise', async () => {
    const busy = (days: number) =>
      Array.from({ length: 700 }, (_, i) => {
        const at = new Date(NOW - (i / 700) * days * 86_400_000).toISOString();
        return prRow(1000 - i, { state: 'MERGED', createdAt: at, mergedAt: at });
      });
    const inside = fakeForge({ prs: { all: busy(7) } });
    expect(await fetchMergedPrs(inside, NOW)).toMatchObject({ prs: { length: 700 }, cut_at: null });
    expect(inside.calls).toEqual([`prList:all:${MERGED_PR_LIMIT}`, `prList:all:${WINDOW_PR_LIMIT}`]);
    const before = fakeForge({ prs: { all: busy(30) } });
    expect((await fetchMergedPrs(before, NOW))?.prs).toHaveLength(MERGED_PR_LIMIT);
    expect(before.calls).toEqual([`prList:all:${MERGED_PR_LIMIT}`]);
  });

  test('the first pages stand, cut, when the longer read fails', async () => {
    const at = new Date(NOW - 3_600_000).toISOString();
    const forge = fakeForge({ prs: { all: Array.from({ length: 400 }, (_, i) => prRow(400 - i, { state: 'MERGED', createdAt: at, mergedAt: at })) } });
    const { prList } = forge;
    forge.prList = async (query) => {
      if (query?.limit === WINDOW_PR_LIMIT) throw new Error('HTTP 502');
      return prList(query);
    };
    const stderr = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await fetchMergedPrs(forge, NOW)).toMatchObject({ prs: { length: MERGED_PR_LIMIT }, cut_at: at });
      expect(stderr.mock.calls).toEqual([[`status: only the newest ${MERGED_PR_LIMIT} PRs read: HTTP 502`]]);
    } finally {
      stderr.mockRestore();
    }
  });

  test('a failed read is null ("not read"), never an empty list', async () => {
    const forge = fakeForge();
    forge.prList = async () => {
      throw new Error('HTTP 502\ncheck your connection');
    };
    const stderr = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await fetchMergedPrs(forge, NOW)).toBeNull();
      expect(stderr.mock.calls).toEqual([['status: merged PRs not read, the report leaves them out: HTTP 502 check your connection']]);
    } finally {
      stderr.mockRestore();
    }
  });
});

describe('a forge failure message', () => {
  test('is the forge\'s own text, and a JSON parse failure is named without a forge', async () => {
    const parse = fakeForge({ issues: [issue(1)] });
    parse.prList = async () => {
      throw new SyntaxError('Unexpected token < in JSON at position 0');
    };
    const out = await fetchForgeCounts({}, parse);
    expect(out.error).toBe('the forge answered with invalid JSON');
    expect(out.error).not.toContain('gh');
  });
});

describe('one open-issue read per status run', () => {
  const withBody = (number: number, body: string): ForgeIssue => ({ ...issue(number), body });

  test('fetchForgeCounts and crossRepoBlockersOf share the rows readOpenIssues fetched once', async () => {
    const forge = fakeForge({
      issues: [withBody(1, 'Depends on acme/workflows#185'), withBody(2, 'Depends on acme/workflows#186'), withBody(3, 'Depends on #1')],
      prs: { open: [] },
    });
    const open = await readOpenIssues(forge);
    expect((await fetchForgeCounts({}, forge, open)).openIssues).toBe(3);
    const read = (_repo: string, n: number) => (n === 185 ? null : { state: 'open' as const, mergedAt: null, mergeCommitSha: null });
    expect(crossRepoBlockersOf(open, new Set([1, 3]), read)).toEqual([
      { issue: 1, dep: { repo: 'acme/workflows', number: 185 }, state: 'unreadable' },
    ]);
    expect(forge.calls.filter((c) => c === 'issueList')).toEqual(['issueList']);
  });

  test('a dependency on a project in a nested GitLab group is a blocker', async () => {
    const forge = fakeForge({ issues: [withBody(1, 'Depends on group/sub/app#5')], prs: { open: [] } });
    const open = await readOpenIssues(forge);
    expect(crossRepoBlockersOf(open, new Set([1]), () => null, new Map(), 'gitlab')).toEqual([
      { issue: 1, dep: { repo: 'group/sub/app', number: 5 }, state: 'unreadable' },
    ]);
  });

  test('an issue-list failure is ok:false for the counts and null blockers, never an empty list', async () => {
    const forge = fakeForge({ prs: { open: [] } });
    const open = await readOpenIssues(forge);
    expect(await fetchForgeCounts({}, forge, open)).toMatchObject({ ok: false, openIssues: 0, openPrs: 0 });
    expect(crossRepoBlockersOf(open, new Set([1]), () => null)).toBeNull();
    expect(forge.calls).toEqual(['issueList']);
  });
});
