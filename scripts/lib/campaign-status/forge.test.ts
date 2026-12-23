import { describe, expect, spyOn, test } from 'bun:test';
import type { ForgeIssue } from '../forge-adapter/types.ts';
import { fakeForge, prRow } from './forge-fake.ts';
import { crossRepoBlockersOf, fetchForgeCounts, fetchMergedPrs, MERGED_PR_LIMIT, readOpenIssues } from './forge.ts';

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
    expect(await fetchMergedPrs(forge)).toEqual({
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
    expect(await fetchMergedPrs(forge)).toEqual({ prs: [{ number: 40, title: 'PR 40', mergedAt: '2026-11-12T08:00:00Z', closes: [7], labels: ['campaign'] }], cut_at: null });
  });

  test('a failed read is null ("not read"), never an empty list', async () => {
    const forge = fakeForge();
    forge.prList = async () => {
      throw new Error('HTTP 502\ncheck your connection');
    };
    const stderr = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await fetchMergedPrs(forge)).toBeNull();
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

  test('an issue-list failure is ok:false for the counts and null blockers, never an empty list', async () => {
    const forge = fakeForge({ prs: { open: [] } });
    const open = await readOpenIssues(forge);
    expect(await fetchForgeCounts({}, forge, open)).toMatchObject({ ok: false, openIssues: 0, openPrs: 0 });
    expect(crossRepoBlockersOf(open, new Set([1]), () => null)).toBeNull();
    expect(forge.calls).toEqual(['issueList']);
  });
});
