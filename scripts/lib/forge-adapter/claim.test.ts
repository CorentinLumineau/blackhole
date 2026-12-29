import { describe, expect, test } from 'bun:test';
import { claimIssue, latestClosingPrActivity, readClosingPrActivity, recentIssueBranch, releaseIssue, type ClaimOps, type ClaimSnapshot } from './claim.ts';
import type { ForgePr } from './types.ts';

const NOW = Date.parse('2026-11-17T12:00:00Z');
const ago = (h: number): string => new Date(NOW - h * 3_600_000).toISOString();
const lease = { leaseHours: 24, now: NOW };

const fake = (snaps: ClaimSnapshot[], prActivity: string | null = null) => {
  const calls: string[] = [];
  const unassignCurrent: string[][] = [];
  let reads = 0;
  const ops: ClaimOps = {
    read: async () => snaps[Math.min(reads++, snaps.length - 1)],
    prActivity: async () => prActivity,
    ensureLabel: async (l) => void calls.push(`ensure ${l}`),
    labelAdd: async (_i, l) => void calls.push(`add ${l}`),
    labelRemove: async (_i, l) => void calls.push(`remove ${l}`),
    assign: async (_i, u) => void calls.push(`assign ${u}`),
    unassign: async (_i, u, current) => {
      calls.push(`unassign ${u}`);
      unassignCurrent.push(current);
    },
  };
  return { ops, calls, unassignCurrent, reads: () => reads };
};
const snap = (labels: string[], extra: Partial<ClaimSnapshot> = {}): ClaimSnapshot => ({ state: 'OPEN', labels, assignees: [], updatedAt: ago(1), ...extra });

describe('claimIssue', () => {
  test('claims an unclaimed issue and reads back once', async () => {
    const f = fake([snap([])]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'CLAIMED' });
    expect(f.calls).toEqual(['ensure in-progress:acct-a', 'add in-progress:acct-a', 'assign me']);
    expect(f.reads()).toBe(2);
  });
  test('already labelled and assigned writes nothing', async () => {
    const f = fake([snap(['in-progress:acct-a'], { assignees: ['me'] })]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'ALREADY-OWN' });
    expect(f.calls).toEqual([]);
  });
  test('labelled but not assigned only assigns', async () => {
    const f = fake([snap(['in-progress:acct-a'])]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'CLAIMED' });
    expect(f.calls).toEqual(['assign me']);
  });
  test('empty user skips assignment, returns ALREADY-OWN when labelled, and skips unassign on race rollback', async () => {
    const freshClaim = fake([snap([])]);
    expect(await claimIssue(freshClaim.ops, 1, 'acct-a', '', lease)).toEqual({ verdict: 'CLAIMED' });
    expect(freshClaim.calls).toEqual(['ensure in-progress:acct-a', 'add in-progress:acct-a']);

    const owned = fake([snap(['in-progress:acct-a'])]);
    expect(await claimIssue(owned.ops, 1, 'acct-a', '', lease)).toEqual({ verdict: 'ALREADY-OWN' });
    expect(owned.calls).toEqual([]);

    const lost = fake([snap([]), snap(['in-progress:acct-a', 'in-progress:acct-z'])]);
    expect(await claimIssue(lost.ops, 1, 'acct-z', '', lease)).toEqual({ verdict: 'HELD', held_by: 'acct-a' });
    expect(lost.calls).toEqual(['ensure in-progress:acct-z', 'add in-progress:acct-z', 'remove in-progress:acct-z']);
  });
  test('a hold label is HELD with no write, unless the issue is closed or no hold label is given', async () => {
    const holding = { ...lease, guard: { holdLabels: ['wait'] } };
    const held = fake([snap(['wait'])]);
    expect(await claimIssue(held.ops, 1, 'acct-a', 'me', holding)).toEqual({ verdict: 'HELD', held_by: 'label:wait' });
    expect(held.calls).toEqual([]);
    expect(await claimIssue(fake([snap(['wait'], { state: 'CLOSED' })]).ops, 1, 'acct-a', 'me', holding)).toEqual({ verdict: 'CLOSED' });
    expect(await claimIssue(fake([snap(['wait'])]).ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'CLAIMED' });
  });
  test('a live foreign claim is HELD with no write', async () => {
    const f = fake([snap(['in-progress:acct-b'], { updatedAt: ago(2) })]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'HELD', held_by: 'acct-b' });
    expect(f.calls).toEqual([]);
  });
  test('a stale foreign claim is reclaimed', async () => {
    const f = fake([snap(['in-progress:acct-b'], { updatedAt: ago(30) }), snap(['in-progress:acct-a'])]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'RECLAIMED' });
    expect(f.calls).toEqual(['ensure in-progress:acct-a', 'remove in-progress:acct-b', 'add in-progress:acct-a', 'assign me']);
  });
  test('recent PR activity keeps a stale-looking claim held', async () => {
    const f = fake([snap(['in-progress:acct-b'], { updatedAt: ago(30) })], ago(1));
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'HELD', held_by: 'acct-b' });
  });
  test('agent labels never lease', async () => {
    const f = fake([snap(['agent:cursor'], { updatedAt: ago(30) })]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'HELD', held_by: 'cursor' });
  });
  test('a closed issue writes nothing', async () => {
    const f = fake([snap([], { state: 'CLOSED' })]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'CLOSED' });
    expect(f.calls).toEqual([]);
  });
  test('an unclaimed issue with an open linked PR is HELD', async () => {
    const f = fake([snap([])], ago(1));
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'HELD', held_by: 'open-pr' });
    expect(f.calls).toEqual([]);
  });
  test('an already-owned claim with an open PR that is not the entry\'s own is HELD', async () => {
    const f = fake([snap(['in-progress:acct-a'], { assignees: ['me'] })], ago(1));
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'HELD', held_by: 'open-pr' });
    expect(f.calls).toEqual([]);
  });
  test('an already-owned claim with an open PR stays ALREADY-OWN when the entry owns that PR', async () => {
    const f = fake([snap(['in-progress:acct-a'], { assignees: ['me'] })], ago(1));
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', { ...lease, guard: { hasOwnPr: true } })).toEqual({ verdict: 'ALREADY-OWN' });
    expect(f.calls).toEqual([]);
  });
  test('an absent updatedAt on a foreign claim reads as live', async () => {
    const f = fake([snap(['in-progress:acct-b'], { updatedAt: null })]);
    expect((await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).verdict).toBe('HELD');
  });
  test('a race is settled by lane order: the greater lane rolls back', async () => {
    const rival = snap(['in-progress:acct-b', 'in-progress:acct-z'], { assignees: ['me'] });
    const z = fake([snap([]), rival]);
    expect(await claimIssue(z.ops, 1, 'acct-z', 'me', lease)).toEqual({ verdict: 'HELD', held_by: 'acct-b' });
    expect(z.calls).toContain('remove in-progress:acct-z');
    expect(z.calls).toContain('unassign me');
    const a = fake([snap([]), snap(['in-progress:acct-b', 'in-progress:acct-a'])]);
    expect(await claimIssue(a.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'CLAIMED' });
  });

  test('3-lane race picks the lexicographically smallest rival regardless of label order', async () => {
    const after = snap(['in-progress:gemini', 'in-progress:claude', 'in-progress:cursor'], { assignees: ['winner', 'me'] });
    const f = fake([snap([]), after]);
    expect(await claimIssue(f.ops, 1, 'cursor', 'me', lease)).toEqual({ verdict: 'HELD', held_by: 'claude' });
    expect(f.calls).toContain('remove in-progress:cursor');
    expect(f.calls).toContain('unassign me');
  });

  test('losing-lane rollback passes after.assignees to unassign and skips unassign when user is absent', async () => {
    const withBoth = fake([snap([]), snap(['in-progress:acct-a', 'in-progress:acct-z'], { assignees: ['winner', 'loser'] })]);
    expect(await claimIssue(withBoth.ops, 1, 'acct-z', 'loser', lease)).toEqual({ verdict: 'HELD', held_by: 'acct-a' });
    expect(withBoth.unassignCurrent).toEqual([['winner', 'loser']]);

    const overwritten = fake([snap([]), snap(['in-progress:acct-a', 'in-progress:acct-z'], { assignees: ['winner'] })]);
    expect(await claimIssue(overwritten.ops, 1, 'acct-z', 'loser', lease)).toEqual({ verdict: 'HELD', held_by: 'acct-a' });
    expect(overwritten.calls).toContain('remove in-progress:acct-z');
    expect(overwritten.calls).not.toContain('unassign loser');
    expect(overwritten.unassignCurrent).toEqual([]);
  });

  test('ignores phase:* labels when checking foreign claims', async () => {
    const f = fake([snap(['ready', 'phase:handle', 'phase:plan']), snap(['ready', 'phase:plan', 'in-progress:acct-a'])]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', lease)).toEqual({ verdict: 'CLAIMED' });
    expect(f.calls).toEqual(['ensure in-progress:acct-a', 'add in-progress:acct-a', 'assign me']);
  });
});

describe('releaseIssue', () => {
  test('removes the own label and unassigns the user', async () => {
    const f = fake([snap(['in-progress:acct-a'], { assignees: ['me', 'other'] })]);
    expect(await releaseIssue(f.ops, 1, 'acct-a', 'me')).toEqual({ verdict: 'RELEASED' });
    expect(f.calls).toEqual(['remove in-progress:acct-a', 'unassign me']);
  });
  test('without the own label it touches nothing', async () => {
    const f = fake([snap(['in-progress:acct-b'])]);
    expect(await releaseIssue(f.ops, 1, 'acct-a', 'me')).toEqual({ verdict: 'NOT-HELD' });
    expect(f.calls).toEqual([]);
  });
});

describe('latestClosingPrActivity', () => {
  const pr = (n: number, body: string, updatedAt: string | undefined, state: 'OPEN' | 'MERGED' = 'OPEN') => ({ number: n, title: 't', body, headRefName: 'x', state, mergedAt: null, updatedAt });
  test('takes the latest open closing PR', () => {
    expect(latestClosingPrActivity([pr(1, 'Closes #5', ago(5)), pr(2, 'Fixes #5', ago(2)), pr(3, 'Closes #6', ago(1)), pr(4, 'Closes #5', ago(0), 'MERGED')], 5)).toBe(ago(2));
    expect(latestClosingPrActivity([], 5)).toBeNull();
  });

  const fork = (n: number, updatedAt: string, facts: Partial<ForgePr> = {}): ForgePr => ({ ...pr(n, 'Closes #5', updatedAt), headRepoIsFork: true, author: { login: 'someone' }, ...facts });

  test('a fork PR of an author who is not trusted, or not known, holds nothing', () => {
    expect(latestClosingPrActivity([fork(1, ago(1), { authorAssociation: 'NONE' }), fork(2, ago(1)), pr(3, 'Closes #5', ago(3))], 5)).toBe(ago(3));
    expect(latestClosingPrActivity([fork(1, ago(1), { authorAssociation: 'MEMBER' })], 5)).toBe(ago(1));
    expect(latestClosingPrActivity([fork(1, ago(1), { author: { login: 'helper[bot]' } })], 5, new Set(['helper[bot]']))).toBe(ago(1));
  });

  test('where the rows state no association, it is read for the fork PRs that close the issue alone', async () => {
    const asked: string[] = [];
    const lookup = (association: string) => async ({ login }: { login: string }) => (asked.push(login), association);
    const prs = [fork(1, ago(1)), pr(2, 'Closes #5', ago(4)), fork(3, ago(0), { body: 'Closes #6', author: { login: 'other' } })];
    expect(await readClosingPrActivity(prs, 5, lookup('NONE'))).toBe(ago(4));
    expect(await readClosingPrActivity(prs, 5, lookup('COLLABORATOR'))).toBe(ago(1));
    expect(asked).toEqual(['someone', 'someone']);
    expect(await readClosingPrActivity(prs, 5, async () => Promise.reject(new Error('HTTP 500')))).toBe(ago(4));
  });
});

describe('claimIssue guard', () => {
  const probe = { ...lease, guard: { probeOnly: true } };
  test('probe only: a clear snapshot answers CLEAR and writes nothing, with the lane never read', async () => {
    const f = fake([snap([])]);
    expect(await claimIssue(f.ops, 1, '', '', probe)).toEqual({ verdict: 'CLEAR' });
    expect(f.calls).toEqual([]);
    expect(f.reads()).toBe(1);
  });
  test('probe only: another lane\'s live claim, the legacy pair excepted, is HELD', async () => {
    expect(await claimIssue(fake([snap(['in-progress:acct-b'])]).ops, 1, '', '', probe)).toEqual({ verdict: 'HELD', held_by: 'acct-b' });
    expect(await claimIssue(fake([snap(['in-progress:claude'])]).ops, 1, '', '', probe)).toEqual({ verdict: 'CLEAR' });
  });
  test('probe only with guard.ownLanes: those lanes alone are own, so a legacy-pair label is HELD', async () => {
    const cursor = { ...lease, guard: { probeOnly: true, ownLanes: ['cursor'] } };
    expect(await claimIssue(fake([snap(['in-progress:claude'])]).ops, 1, '', '', cursor)).toEqual({ verdict: 'HELD', held_by: 'claude' });
    expect(await claimIssue(fake([snap(['agent:blackhole'])]).ops, 1, '', '', cursor)).toEqual({ verdict: 'HELD', held_by: 'blackhole' });
    expect(await claimIssue(fake([snap(['in-progress:cursor'])]).ops, 1, '', '', cursor)).toEqual({ verdict: 'CLEAR' });
  });
  test('probe only: an open linked PR is HELD', async () => {
    const f = fake([snap([])], ago(1));
    expect(await claimIssue(f.ops, 1, '', '', probe)).toEqual({ verdict: 'HELD', held_by: 'open-pr' });
    expect(f.calls).toEqual([]);
  });
  test('a recent issue branch is HELD, with and without a lane, and writes nothing', async () => {
    const guard = { branches: [{ ref: 'origin/cursor/issue-1-x', committedAt: ago(2) }] };
    const f = fake([snap([])]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', { ...lease, guard })).toEqual({ verdict: 'HELD', held_by: 'branch:cursor/issue-1-x' });
    expect(await claimIssue(fake([snap([])]).ops, 1, '', '', { ...lease, guard: { ...guard, probeOnly: true } })).toEqual({ verdict: 'HELD', held_by: 'branch:cursor/issue-1-x' });
    expect(f.calls).toEqual([]);
  });
  test('guard.ownLanes treats extra lanes agent:* and in-progress:* labels as own, including across the race read-back', async () => {
    const agentSnap = snap(['agent:claude']);
    const afterAgent = snap(['agent:claude', 'in-progress:initiative'], { assignees: ['me'] });
    const f1 = fake([agentSnap, afterAgent]);
    expect(await claimIssue(f1.ops, 1, 'initiative', 'me', { ...lease, guard: { ownLanes: ['claude'] } })).toEqual({ verdict: 'CLAIMED' });
    expect(f1.calls).toEqual(['ensure in-progress:initiative', 'add in-progress:initiative', 'assign me']);

    const inProgSnap = snap(['in-progress:claude']);
    const afterInProg = snap(['in-progress:claude', 'in-progress:initiative'], { assignees: ['me'] });
    const f2 = fake([inProgSnap, afterInProg]);
    expect(await claimIssue(f2.ops, 1, 'initiative', 'me', { ...lease, guard: { ownLanes: ['claude'] } })).toEqual({ verdict: 'CLAIMED' });
    expect(f2.calls).toEqual(['ensure in-progress:initiative', 'add in-progress:initiative', 'assign me']);

    const foreign = fake([snap(['agent:cursor'])]);
    expect(await claimIssue(foreign.ops, 1, 'initiative', 'me', { ...lease, guard: { ownLanes: ['claude'] } })).toEqual({ verdict: 'HELD', held_by: 'cursor' });
    expect(foreign.calls).toEqual([]);
  });
});

describe('claimIssue: the entry owns the PR', () => {
  const branches = [{ ref: 'origin/acct-a/issue-1', committedAt: ago(1) }, { ref: 'origin/cursor/issue-1', committedAt: ago(1) }];
  test('an own PR with a released worktree is not held on its own branch', async () => {
    const f = fake([snap(['in-progress:acct-a'], { assignees: ['me'] })]);
    expect(await claimIssue(f.ops, 1, 'acct-a', 'me', { ...lease, guard: { hasOwnPr: true, branches, ownBranch: null } })).toEqual({ verdict: 'ALREADY-OWN' });
  });
  test('an adopted entry skips the label and branch legs, with and without a lane', async () => {
    const guard = { hasOwnPr: true, adopted: true, branches };
    const lane = fake([snap(['agent:cursor', 'in-progress:cursor'])]);
    expect(await claimIssue(lane.ops, 1, 'acct-a', 'me', { ...lease, guard })).toEqual({ verdict: 'CLAIMED' });
    expect(await claimIssue(fake([snap(['agent:cursor'])]).ops, 1, '', '', { ...lease, guard: { ...guard, probeOnly: true } })).toEqual({ verdict: 'CLEAR' });
  });
  test('an adopted entry succeeds when lane > adoptedLane, but rolls back for a new smaller concurrent rival', async () => {
    const guard = { hasOwnPr: true, adopted: true, branches };
    const adopted = fake([snap(['in-progress:claude']), snap(['in-progress:claude', 'in-progress:cursor'], { assignees: ['me'] })]);
    expect(await claimIssue(adopted.ops, 1, 'cursor', 'me', { ...lease, guard })).toEqual({ verdict: 'CLAIMED' });
    expect(adopted.calls).toEqual(['ensure in-progress:cursor', 'add in-progress:cursor', 'assign me']);

    const raced = fake([
      snap(['in-progress:claude']),
      snap(['in-progress:claude', 'in-progress:antigravity', 'in-progress:cursor'], { assignees: ['rival', 'me'] }),
    ]);
    expect(await claimIssue(raced.ops, 1, 'cursor', 'me', { ...lease, guard })).toEqual({ verdict: 'HELD', held_by: 'antigravity' });
    expect(raced.calls).toContain('remove in-progress:cursor');
    expect(raced.unassignCurrent).toEqual([['rival', 'me']]);
  });
  test('an adopted entry on a closed issue is still CLOSED', async () => {
    expect(await claimIssue(fake([snap([], { state: 'CLOSED' })]).ops, 1, '', '', { ...lease, guard: { adopted: true, probeOnly: true } })).toEqual({ verdict: 'CLOSED' });
  });
});

describe('recentIssueBranch', () => {
  const o = { now: NOW, leaseHours: 24, ownBranch: null };
  const b = (ref: string, committedAt: string) => ({ ref, committedAt });
  test('holds an issue branch inside the lease, slug or not', () => {
    expect(recentIssueBranch([b('origin/blackhole/issue-12-foo', ago(1))], 12, o)).toBe('blackhole/issue-12-foo');
    expect(recentIssueBranch([b('origin/cursor/issue-12', ago(1))], 12, o)).toBe('cursor/issue-12');
  });
  test('issue-123 is not issue 12; non-issue refs, other issues and outside-lease refs are ignored', () => {
    expect(recentIssueBranch([b('origin/blackhole/issue-123', ago(1)), b('origin/main', ago(1)), b('origin/HEAD', ago(1)), b('origin/x/issue-12', ago(30))], 12, o)).toBeNull();
  });
  test('the own branch is ignored', () => {
    expect(recentIssueBranch([b('origin/blackhole/issue-12', ago(1))], 12, { ...o, ownBranch: 'blackhole/issue-12' })).toBeNull();
  });
  test('an unparseable or future committer date reads as recent', () => {
    expect(recentIssueBranch([b('origin/a/issue-12', 'garbage')], 12, o)).toBe('a/issue-12');
    expect(recentIssueBranch([b('origin/a/issue-12', new Date(NOW + 3_600_000).toISOString())], 12, o)).toBe('a/issue-12');
  });
});
