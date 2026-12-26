import { describe, expect, test } from 'bun:test';
import * as fakeForge from './fake-forge.ts';
import {
  FIXED_TIME,
  ISSUE_ROW_KEYS,
  PR_ROW_KEYS,
  UNSCRIPTED_STATUS,
  followHeads,
  isOpenPr,
  issueRow,
  labelNames,
  markPrMerged,
  nextNumber,
  notFound,
  ok,
  page,
  prRow,
  shaOf,
  wantedState,
  type ForgeState,
} from './fake-forge-state.ts';

const baseState = (): ForgeState => ({
  repo: 'acme/widgets',
  issues: [
    { number: 1, title: 'Open issue', labels: ['bug', { name: 'p1' }] },
    { number: 2, title: 'Closed issue', state: 'closed' },
  ],
  prs: [
    { number: 5, title: 'Open PR', body: 'Closes #1', head: { ref: 'feat/1', sha: 'a'.repeat(40), repo: { full_name: 'acme/widgets' } } },
    { number: 6, title: 'Merged PR', state: 'closed', merged_at: FIXED_TIME },
  ],
});

describe('fake-forge-state', () => {
  test('issueRow and prRow populate deterministic defaults and body padding', () => {
    const issue = issueRow({ number: 1, title: 'Hello', body: 'hi', body_pad_bytes: 4, labels: ['a'] });
    expect(Object.keys(issue).sort()).toEqual([...ISSUE_ROW_KEYS].sort());
    expect(issue.body).toBe('hi\nxxxx');
    expect(issue.labels).toEqual([{ name: 'a' }]);

    const pr = prRow({ number: 9, title: 'PR', body_pad_bytes: 3 }, 'acme/widgets');
    expect(Object.keys(pr).sort()).toEqual([...PR_ROW_KEYS].sort());
    expect(pr.body).toBe('xxx');
    expect(pr.head.sha).toBe(shaOf('pr-9'));
    expect(pr.base.ref).toBe('main');
  });

  test('isOpenPr distinguishes open from closed and merged PRs', () => {
    expect(isOpenPr({ number: 1, title: 'A' })).toBe(true);
    expect(isOpenPr({ number: 2, title: 'B', state: 'closed' })).toBe(false);
    expect(isOpenPr({ number: 3, title: 'C', state: 'open', merged_at: FIXED_TIME })).toBe(false);
  });

  test('page, wantedState, nextNumber, labelNames, ok, and notFound handle edge cases', () => {
    expect(page([1, 2, 3, 4, 5], new URLSearchParams({ per_page: '2', page: '2' }))).toEqual([3, 4]);
    expect(wantedState(new URLSearchParams(), 'open')).toBe(true);
    expect(wantedState(new URLSearchParams(), 'closed')).toBe(false);
    expect(wantedState(new URLSearchParams({ state: 'all' }), 'closed')).toBe(true);
    expect(nextNumber(baseState())).toBe(7);
    expect(nextNumber({ repo: 'a/b', issues: [], prs: [] })).toBe(1);
    expect(labelNames({ labels: ['one', { name: 'two' }] })).toEqual(['one', 'two']);

    const state = baseState();
    expect(ok(state, { ok: true })).toEqual({ state, status: 0, stdout: '{"ok":true}\n', stderr: '', write: undefined });
    expect(notFound(state)).toEqual({ state, status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });
  });

  test('markPrMerged closes referenced issues only when targeting main and records base_sha_at_merge', () => {
    const mergedMain = markPrMerged(baseState(), 0, 'b'.repeat(40));
    expect(mergedMain.issues[0].state).toBe('closed');
    expect(mergedMain.prs[0]).toMatchObject({ state: 'closed', merged_at: FIXED_TIME, base_sha_at_merge: 'b'.repeat(40) });

    const stacked: ForgeState = {
      ...baseState(),
      prs: [{ number: 5, title: 'Stacked', body: 'Closes #1', base: { ref: 'feat/parent', repo: { full_name: 'acme/widgets' } } }],
    };
    const mergedStack = markPrMerged(stacked, 0);
    expect(mergedStack.issues[0].state).toBeUndefined();
    expect(mergedStack.prs[0].base_sha_at_merge).toBeUndefined();
  });

  test('followHeads returns same state reference when no open PR head moved, and updates moved open PRs only', () => {
    const state = baseState();
    expect(followHeads(state, {})).toBe(state);
    expect(followHeads(state, { headSha: () => 'a'.repeat(40) })).toBe(state);

    const moved = followHeads(state, { headSha: (ref) => (ref === 'feat/1' ? 'c'.repeat(40) : 'd'.repeat(40)) });
    expect(moved).not.toBe(state);
    expect(moved.prs[0].head?.sha).toBe('c'.repeat(40));
    expect(moved.prs[1].head).toBeUndefined();
  });

  test('fake-forge.ts re-exports all public symbols cleanly', () => {
    expect(fakeForge.ISSUE_ROW_KEYS).toBe(ISSUE_ROW_KEYS);
    expect(fakeForge.PR_ROW_KEYS).toBe(PR_ROW_KEYS);
    expect(fakeForge.UNSCRIPTED_STATUS).toBe(UNSCRIPTED_STATUS);
    expect(fakeForge.issueRow).toBe(issueRow);
    expect(fakeForge.prRow).toBe(prRow);
    expect(fakeForge.isOpenPr).toBe(isOpenPr);
    expect(typeof fakeForge.forgeCallKind).toBe('function');
    expect(typeof fakeForge.handle).toBe('function');
  });
});
