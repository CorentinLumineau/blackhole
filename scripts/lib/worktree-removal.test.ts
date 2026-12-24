import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ForgePr } from './forge-adapter/types.ts';
import {
  defaultGit,
  parseWorktreeList,
  safeRealpath,
  type GitRun,
  type GitRunner,
} from './merged-branch-cleanup.ts';
import {
  assessWorktreeRemoval,
  isCampaignWorktreePath,
  sweepStaleWorktrees,
  WORKTREE_ACTIVITY_GRACE_MS,
  type PrLists,
  type RemovalContext,
  type RemovalTarget,
  type SweepStaleWorktreesOptions,
} from './worktree-removal.ts';

const HEAD = '1111111111111111111111111111111111111111';
const OTHER = '2222222222222222222222222222222222222222';
const TREE = '3333333333333333333333333333333333333333';
const NOW = 1_800_000_000_000;

const ok = (stdout = ''): GitRun => ({ ok: true, code: 0, stdout, stderr: '' });
const fail = (stderr = 'git error', code = 1): GitRun => ({ ok: false, code, stdout: '', stderr });

/** First git subcommand, past leading global options such as `--no-optional-locks`. */
const subcommand = (args: string[]): string => args.find((a) => !a.startsWith('-')) ?? '';

type Answer = (args: string[]) => GitRun | undefined;

/** A recording fake git: `answer` overrides the defaults, which describe a clean, fully pushed worktree. */
const fakeGit = (answer: Answer = () => undefined): { git: GitRunner; calls: string[][] } => {
  const calls: string[][] = [];
  const git: GitRunner = (_cwd, args) => {
    calls.push(args);
    const custom = answer(args);
    if (custom) return custom;
    const sub = subcommand(args);
    if (sub === 'status') return ok('');
    if (sub === 'rev-parse' && args.includes('--absolute-git-dir')) return ok('/gitdir\n');
    if (sub === 'rev-parse') return ok(`${HEAD}\n`);
    if (sub === 'rev-list') return ok('');
    return fail(`unexpected: ${args.join(' ')}`);
  };
  return { git, calls };
};

const makeCtx = (git: GitRunner, over: Partial<RemovalContext> = {}): RemovalContext => ({
  git,
  realpath: (p) => p,
  realMain: '/main',
  realCwd: '/elsewhere',
  registered: ['/main', '/scratch/wt-10'],
  remote: 'origin',
  targetBranch: 'main',
  peerClaims: {},
  peersUnreadable: false,
  ...over,
});

const target: RemovalTarget = { path: '/scratch/wt-10', branch: 'blackhole/issue-10' };

const verdictOf = (answer: Answer, over: Partial<RemovalContext> = {}, wt: RemovalTarget = target) => {
  const { git, calls } = fakeGit(answer);
  return { verdict: assessWorktreeRemoval(wt, makeCtx(git, over)), calls };
};

const isStatus = (args: string[], ignored: boolean): boolean => subcommand(args) === 'status' && args.includes('--ignored') === ignored;

describe('assessWorktreeRemoval refusals', () => {
  test('a clean, fully pushed worktree is removable', () => {
    expect(verdictOf(() => undefined).verdict).toEqual({ ok: true });
  });

  test('main-worktree: refuses by realpath, not by the string that was passed', () => {
    const { verdict } = verdictOf(() => undefined, { realpath: (p) => (p === '/scratch/link' ? '/main' : p) }, { path: '/scratch/link' });
    expect(verdict).toEqual({ ok: false, reason: 'main-worktree' });
  });

  test('caller-cwd: refuses a worktree that contains the caller cwd', () => {
    expect(verdictOf(() => undefined, { realCwd: '/scratch/wt-10/scripts' }).verdict).toEqual({ ok: false, reason: 'caller-cwd' });
  });

  test('locked: refuses a locked worktree before running any git command', () => {
    const { verdict, calls } = verdictOf(() => undefined, {}, { ...target, locked: true });
    expect(verdict).toEqual({ ok: false, reason: 'locked' });
    expect(calls).toEqual([]);
  });

  test('contains-worktree: refuses a worktree that holds another registered worktree', () => {
    const registered = ['/main', '/scratch/wt-10', '/scratch/wt-10/.blackhole/.tmp/wt-11'];
    expect(verdictOf(() => undefined, { registered }).verdict).toEqual({ ok: false, reason: 'contains-worktree' });
  });

  test('contains-worktree: a sibling whose name merely starts with the same prefix does not count', () => {
    const registered = ['/main', '/scratch/wt-10', '/scratch/wt-100'];
    expect(verdictOf(() => undefined, { registered }).verdict).toEqual({ ok: true });
  });

  test('ignored-campaign-state: refuses when real campaign state is present although plain status is clean', () => {
    const { verdict } = verdictOf((args) => (isStatus(args, true) ? ok('!! .blackhole/queue.json\n') : undefined));
    expect(verdict).toEqual({ ok: false, reason: 'ignored-campaign-state' });
  });

  test('ignored-campaign-state: the check names only state paths, so .blackhole/.tmp scratch never counts', () => {
    const { calls } = verdictOf(() => undefined);
    const probe = calls.find((a) => isStatus(a, true)) as string[];
    expect(probe.slice(probe.indexOf('--') + 1)).toEqual([
      '.blackhole/queue.json',
      '.blackhole/findings-ledger.json',
      '.blackhole/plans',
      '.blackhole/staged',
    ]);
  });

  test('active-claim: refuses an issue a live peer session claims', () => {
    expect(verdictOf(() => undefined, { peerClaims: { '10': 'peer-session' } }).verdict).toEqual({ ok: false, reason: 'active-claim' });
  });

  test('active-claim: refuses an issue this campaign itself claims', () => {
    expect(verdictOf(() => undefined, { ownClaims: new Set([10]) }).verdict).toEqual({ ok: false, reason: 'active-claim' });
  });

  test('active-claim: the issue is also read from the branch when the directory name carries none', () => {
    const wt = { path: '/scratch/wt-scratchpad', branch: 'blackhole/issue-10' };
    const verdict = verdictOf(() => undefined, { registered: ['/main', wt.path], peerClaims: { '10': 'peer' } }, wt).verdict;
    expect(verdict).toEqual({ ok: false, reason: 'active-claim' });
  });

  test('active-claim: a claim on another issue does not block', () => {
    expect(verdictOf(() => undefined, { peerClaims: { '11': 'peer' }, ownClaims: new Set([12]) }).verdict).toEqual({ ok: true });
  });

  test('peers-unreadable: refuses while the peer registry cannot be read', () => {
    expect(verdictOf(() => undefined, { peersUnreadable: true }).verdict).toEqual({ ok: false, reason: 'peers-unreadable' });
  });

  test('recent-activity: refuses a worktree whose git files changed inside the grace window', () => {
    const ctx = { graceMs: WORKTREE_ACTIVITY_GRACE_MS, nowMs: NOW, mtimeMs: () => NOW - 60_000 };
    expect(verdictOf(() => undefined, ctx).verdict).toEqual({ ok: false, reason: 'recent-activity' });
  });

  test('recent-activity: an idle worktree passes, and the newest of the three files decides', () => {
    const mtimes: Record<string, number> = { '/gitdir/HEAD': NOW - 5 * 3_600_000, '/gitdir/index': NOW - 4 * 3_600_000, '/gitdir/logs/HEAD': NOW - 3 * 3_600_000 };
    const idle = { graceMs: WORKTREE_ACTIVITY_GRACE_MS, nowMs: NOW, mtimeMs: (p: string) => mtimes[p] ?? null };
    expect(verdictOf(() => undefined, idle).verdict).toEqual({ ok: true });
    const oneFresh = { ...idle, mtimeMs: (p: string) => (p === '/gitdir/logs/HEAD' ? NOW - 1000 : (mtimes[p] ?? null)) };
    expect(verdictOf(() => undefined, oneFresh).verdict).toEqual({ ok: false, reason: 'recent-activity' });
  });

  test('recent-activity: the grace is under one hour and is skipped when not requested', () => {
    expect(WORKTREE_ACTIVITY_GRACE_MS).toBeLessThan(3_600_000);
    const { calls } = verdictOf(() => undefined);
    expect(calls.some((a) => a.includes('--absolute-git-dir'))).toBe(false);
  });

  test('recent-activity: an unreadable git dir fails closed', () => {
    const answer: Answer = (args) => (args.includes('--absolute-git-dir') ? fail() : undefined);
    expect(verdictOf(answer, { graceMs: 1000, nowMs: NOW }).verdict).toEqual({ ok: false, reason: 'status-failed' });
  });

  test('status-failed: an unreadable status refuses', () => {
    const { verdict } = verdictOf((args) => (isStatus(args, false) ? fail() : undefined));
    expect(verdict).toEqual({ ok: false, reason: 'status-failed' });
  });

  test('dirty-worktree: refuses tracked modifications', () => {
    const { verdict } = verdictOf((args) => (isStatus(args, false) ? ok(' M scripts/a.ts\n') : undefined));
    expect(verdict).toEqual({ ok: false, reason: 'dirty-worktree' });
  });

  test('dirty-worktree: refuses untracked files', () => {
    const { verdict } = verdictOf((args) => (isStatus(args, false) ? ok('?? notes.txt\n') : undefined));
    expect(verdict).toEqual({ ok: false, reason: 'dirty-worktree' });
  });
});

describe('assessWorktreeRemoval proof that nothing is unpushed', () => {
  const unpushedRefs: Answer = (args) => (subcommand(args) === 'rev-list' ? ok(`${HEAD}\n`) : undefined);

  test('unpushed-commits: refuses when no proof holds and every proof answered no', () => {
    const answer: Answer = (args) => unpushedRefs(args) ?? (subcommand(args) === 'merge-tree' ? fail('CONFLICT', 1) : undefined);
    expect(verdictOf(answer).verdict).toEqual({ ok: false, reason: 'unpushed-commits' });
  });

  test('unpushed-commits: a merge that would change the target tree is not a squash merge', () => {
    const answer: Answer = (args) => {
      if (subcommand(args) === 'rev-list') return ok(`${HEAD}\n`);
      if (subcommand(args) === 'merge-tree') return ok(`${OTHER}\n`);
      if (args.includes('origin/main^{tree}')) return ok(`${TREE}\n`);
      return undefined;
    };
    expect(verdictOf(answer).verdict).toEqual({ ok: false, reason: 'unpushed-commits' });
  });

  test('unpushed-unproven: refuses when a proof errors and none holds', () => {
    const answer: Answer = (args) => {
      if (subcommand(args) === 'rev-list') return fail('bad revision');
      if (subcommand(args) === 'merge-tree') return fail('usage: git merge-tree', 129);
      return undefined;
    };
    expect(verdictOf(answer).verdict).toEqual({ ok: false, reason: 'unpushed-unproven' });
  });

  test('unpushed-unproven: an unreadable HEAD refuses', () => {
    const answer: Answer = (args) => (subcommand(args) === 'rev-parse' && !args.includes('--absolute-git-dir') ? fail() : undefined);
    expect(verdictOf(answer).verdict).toEqual({ ok: false, reason: 'unpushed-unproven' });
  });

  test('P1: commits reachable from the remote refs prove nothing is unpushed', () => {
    expect(verdictOf(() => undefined).calls.some((a) => subcommand(a) === 'rev-list' && a.includes('--remotes=origin'))).toBe(true);
  });

  test('P2: HEAD equal to a merged PR head proves it without asking the remote refs', () => {
    const { verdict, calls } = verdictOf(unpushedRefs, {}, { ...target, mergedHeads: [HEAD.toUpperCase()] });
    expect(verdict).toEqual({ ok: true });
    expect(calls.some((a) => subcommand(a) === 'rev-list')).toBe(false);
  });

  test('P2: a merged PR head that differs from HEAD proves nothing', () => {
    expect(verdictOf(unpushedRefs, {}, { ...target, mergedHeads: [OTHER] }).verdict).toEqual({ ok: false, reason: 'unpushed-commits' });
  });

  test('P2b: HEAD an ancestor of a merged PR head proves it without asking the remote refs', () => {
    const answer: Answer = (args) => {
      if (subcommand(args) === 'merge-base') return ok('');
      return unpushedRefs(args);
    };
    const { verdict, calls } = verdictOf(answer, {}, { ...target, mergedHeads: [OTHER] });
    expect(verdict).toEqual({ ok: true });
    expect(calls.find((a) => subcommand(a) === 'merge-base')).toEqual(['merge-base', '--is-ancestor', 'HEAD', OTHER]);
    expect(calls.some((a) => subcommand(a) === 'rev-list')).toBe(false);
  });

  test('P2b: an ancestor check answering no or erroring proves nothing', () => {
    for (const res of [fail('', 1), fail('bad object', 128)]) {
      const answer: Answer = (args) => (subcommand(args) === 'merge-base' ? res : unpushedRefs(args));
      const { verdict } = verdictOf(answer, {}, { ...target, mergedHeads: [OTHER] });
      expect(verdict).toEqual({ ok: false, reason: 'unpushed-commits' });
    }
  });

  test('P3: a merge into the target that yields the target tree proves a squash merge', () => {
    const answer: Answer = (args) => {
      if (subcommand(args) === 'rev-list') return ok(`${HEAD}\n`);
      if (subcommand(args) === 'merge-tree') return ok(`${TREE}\n`);
      if (args.includes('origin/main^{tree}')) return ok(`${TREE}\n`);
      return undefined;
    };
    expect(verdictOf(answer).verdict).toEqual({ ok: true });
  });

  test('the guard issues only read-only git subcommands', () => {
    const answer: Answer = (args) => {
      if (subcommand(args) === 'rev-list') return ok(`${HEAD}\n`);
      if (subcommand(args) === 'merge-tree') return ok(`${TREE}\n`);
      if (args.includes('origin/main^{tree}')) return ok(`${TREE}\n`);
      return undefined;
    };
    const withBase: Answer = (args) => (subcommand(args) === 'merge-base' ? fail('', 1) : answer(args));
    const { verdict, calls } = verdictOf(withBase, { graceMs: 1000, nowMs: NOW, mtimeMs: () => NOW - 10_000_000 }, { ...target, mergedHeads: [OTHER] });
    expect(verdict).toEqual({ ok: true });
    const used = new Set(calls.map(subcommand));
    for (const sub of ['status', 'rev-parse', 'rev-list', 'merge-tree', 'merge-base']) expect(used.has(sub)).toBe(true);
    const readOnly = new Set(['status', 'rev-list', 'rev-parse', 'merge-tree', 'merge-base', 'for-each-ref']);
    expect([...used].filter((s) => !readOnly.has(s))).toEqual([]);
    expect(calls.filter((a) => subcommand(a) === 'status').every((a) => a.includes('--no-optional-locks'))).toBe(true);
  });
});

describe('isCampaignWorktreePath', () => {
  test('needs a wt- basename directly under an allowed parent', () => {
    expect(isCampaignWorktreePath('/scratch/wt-1', ['/scratch'])).toBe(true);
    expect(isCampaignWorktreePath('/scratch/session-1', ['/scratch'])).toBe(false);
    expect(isCampaignWorktreePath('/scratch/deep/wt-1', ['/scratch'])).toBe(false);
    expect(isCampaignWorktreePath('/other/wt-1', ['/scratch'])).toBe(false);
  });
});

const makePr = (over: Partial<ForgePr>): ForgePr => ({
  number: 1,
  title: 't',
  body: '',
  headRefName: 'blackhole/issue-10',
  headRefOid: HEAD,
  baseRefName: 'main',
  state: 'MERGED',
  mergedAt: '2026-12-01T10:00:00Z',
  ...over,
});

const lists = (closed: ForgePr[] = [], open: ForgePr[] = [], openTruncated = false): PrLists => ({ open, closed, openTruncated, closedTruncated: false });

const porcelain = (rows: Array<{ path: string; branch?: string; locked?: boolean }>): ReturnType<typeof parseWorktreeList> =>
  parseWorktreeList(
    rows.map((r) => `worktree ${r.path}\nHEAD ${HEAD}\n${r.branch ? `branch refs/heads/${r.branch}` : 'detached'}${r.locked ? '\nlocked' : ''}\n`).join('\n'),
  );

const staleOpts = (over: Partial<SweepStaleWorktreesOptions> & { git: GitRunner }): SweepStaleWorktreesOptions => ({
  repoRoot: '/repo',
  worktrees: porcelain([{ path: '/repo', branch: 'main' }]),
  worktreeRoot: '/scratch',
  prLists: async () => lists(),
  realpath: (p) => p,
  callerCwd: '/elsewhere',
  lane: null,
  remote: 'origin',
  targetBranch: 'main',
  dryRun: false,
  peerClaims: {},
  peersUnreadable: false,
  ownClaims: new Set(),
  graceMs: WORKTREE_ACTIVITY_GRACE_MS,
  nowMs: NOW,
  mtimeMs: () => NOW - 10_000_000,
  ...over,
});

/** Branch listing for the fake pass: `[gone]` marks a branch whose upstream was deleted. */
const refAnswers = (heads: Record<string, string>, remotes: string[] = []): Answer => (args) => {
  if (subcommand(args) !== 'for-each-ref') return undefined;
  if (args.some((a) => a.endsWith('refs/heads/'))) return ok(Object.entries(heads).map(([b, t]) => `${b}\t${t}`).join('\n'));
  return ok(remotes.map((r) => `refs/remotes/origin/${r}\t`).join('\n'));
};

const withWorktreeCommands = (inner: Answer): Answer => (args) => {
  if (subcommand(args) === 'worktree') return ok('');
  return inner(args);
};

describe('sweepStaleWorktrees selection (fake git)', () => {
  const rows = (...r: Array<{ path: string; branch?: string; locked?: boolean }>) => porcelain([{ path: '/repo', branch: 'main' }, ...r]);

  test('out-of-scope: a session worktree is never visited, even on a gone own-lane branch', async () => {
    let loads = 0;
    const { git, calls } = fakeGit(refAnswers({ 'blackhole/issue-4': '[gone]' }));
    const report = await sweepStaleWorktrees(
      staleOpts({ git, worktrees: rows({ path: '/repo/.claude/worktrees/s1', branch: 'blackhole/issue-4' }), prLists: async () => (loads++, lists()) }),
    );
    expect(report.results).toEqual([
      { path: '/repo/.claude/worktrees/s1', branch: 'blackhole/issue-4', signal: null, outcome: 'skipped', reason: 'out-of-scope' },
    ]);
    expect(loads).toBe(0);
    expect(calls).toEqual([]);
  });

  test('out-of-scope: a symlinked wt-* whose realpath leaves the scratch root is refused as out of scope', async () => {
    const { git } = fakeGit(refAnswers({ 'blackhole/issue-4': '[gone]' }));
    const realpath = (p: string) => (p === '/scratch/wt-4' ? '/home/user/precious' : p);
    const report = await sweepStaleWorktrees(
      staleOpts({ git, realpath, worktrees: rows({ path: '/scratch/wt-4', branch: 'blackhole/issue-4' }) }),
    );
    expect(report.results[0]).toMatchObject({ outcome: 'skipped', reason: 'out-of-scope' });
  });

  test('a wt-* under a registered worktree .blackhole/.tmp is in scope', async () => {
    const { git } = fakeGit(withWorktreeCommands(refAnswers({ 'blackhole/issue-7': '[gone]' })));
    const nested = '/repo/.claude/worktrees/s1/.blackhole/.tmp/wt-7';
    const report = await sweepStaleWorktrees(
      staleOpts({
        git,
        dryRun: true,
        worktrees: rows({ path: '/repo/.claude/worktrees/s1', branch: 'blackhole/issue-3' }, { path: nested, branch: 'blackhole/issue-7' }),
      }),
    );
    expect(report.results.find((r) => r.path === nested)).toMatchObject({ outcome: 'would-remove', signal: 'gone' });
    expect(report.results.find((r) => r.path.endsWith('/s1'))).toMatchObject({ reason: 'out-of-scope' });
  });

  const ancestorOfTarget = (code: number): Answer => (args) => {
    if (subcommand(args) !== 'merge-base') return undefined;
    return code === 0 ? ok('') : fail('', code);
  };

  test('detached: HEAD reachable from the target is removable, with no PR lists loaded', async () => {
    let loads = 0;
    const { git, calls } = fakeGit(withWorktreeCommands(ancestorOfTarget(0)));
    const report = await sweepStaleWorktrees(
      staleOpts({ git, dryRun: true, worktrees: rows({ path: '/scratch/wt-9' }), prLists: async () => (loads++, lists()) }),
    );
    expect(report.results[0]).toMatchObject({ path: '/scratch/wt-9', branch: null, signal: 'detached', outcome: 'would-remove' });
    expect(calls).toContainEqual(['merge-base', '--is-ancestor', 'HEAD', 'origin/main']);
    expect(loads).toBe(0);
  });

  test('detached-head: HEAD not reachable from the target, or an unreadable check, is skipped', async () => {
    for (const code of [1, 128]) {
      const { git } = fakeGit(refAnswers({}), );
      const guarded: GitRunner = (cwd, args) => (subcommand(args) === 'merge-base' ? ancestorOfTarget(code)(args)! : git(cwd, args));
      const report = await sweepStaleWorktrees(staleOpts({ git: guarded, worktrees: rows({ path: '/scratch/wt-9' }) }));
      expect(report.results[0]).toMatchObject({ branch: null, signal: null, outcome: 'skipped', reason: 'detached-head' });
    }
  });

  test('protected-branch: main, release/* and hotfix/* are skipped', async () => {
    const { git } = fakeGit(refAnswers({}));
    const report = await sweepStaleWorktrees(
      staleOpts({
        git,
        worktrees: rows(
          { path: '/scratch/wt-1', branch: 'main' },
          { path: '/scratch/wt-2', branch: 'release/1.0' },
          { path: '/scratch/wt-3', branch: 'hotfix/x' },
        ),
      }),
    );
    expect(report.results.map((r) => r.reason)).toEqual(['protected-branch', 'protected-branch', 'protected-branch']);
  });

  test('other-lane: a branch of another lane or without a lane prefix is skipped', async () => {
    const { git } = fakeGit(refAnswers({}));
    const report = await sweepStaleWorktrees(
      staleOpts({
        git,
        lane: 'blackhole',
        worktrees: rows({ path: '/scratch/wt-1', branch: 'claude/issue-1' }, { path: '/scratch/wt-2', branch: 'feature' }),
      }),
    );
    expect(report.results.map((r) => r.reason)).toEqual(['other-lane', 'other-lane']);
  });

  test('not-stale: an own-lane branch with no merged PR and a live upstream is kept', async () => {
    const { git } = fakeGit(refAnswers({ 'blackhole/issue-5': '' }, ['blackhole/issue-5']));
    const report = await sweepStaleWorktrees(staleOpts({ git, worktrees: rows({ path: '/scratch/wt-5', branch: 'blackhole/issue-5' }) }));
    expect(report.results[0]).toMatchObject({ outcome: 'skipped', reason: 'not-stale', signal: null });
  });

  test('own-lane branches that are not issue-N branches are eligible', async () => {
    const { git } = fakeGit(withWorktreeCommands(refAnswers({ 'blackhole/checkpoint-t199': '[gone]' })));
    const report = await sweepStaleWorktrees(
      staleOpts({ git, dryRun: true, worktrees: rows({ path: '/scratch/wt-t199', branch: 'blackhole/checkpoint-t199' }) }),
    );
    expect(report.results[0]).toMatchObject({ outcome: 'would-remove', signal: 'gone' });
  });

  test('open-pr: a branch with an open PR is skipped even when merged before', async () => {
    const { git } = fakeGit(refAnswers({ 'blackhole/issue-10': '' }));
    const report = await sweepStaleWorktrees(
      staleOpts({
        git,
        worktrees: rows({ path: '/scratch/wt-10', branch: 'blackhole/issue-10' }),
        prLists: async () => lists([makePr({})], [makePr({ state: 'OPEN', mergedAt: null })]),
      }),
    );
    expect(report.results[0]).toMatchObject({ outcome: 'skipped', reason: 'open-pr', signal: 'merged' });
  });

  test('open-list-truncated: an incomplete open list cannot prove there is no open PR', async () => {
    const { git } = fakeGit(refAnswers({ 'blackhole/issue-10': '' }));
    const report = await sweepStaleWorktrees(
      staleOpts({ git, worktrees: rows({ path: '/scratch/wt-10', branch: 'blackhole/issue-10' }), prLists: async () => lists([makePr({})], [], true) }),
    );
    expect(report.results[0]).toMatchObject({ outcome: 'skipped', reason: 'open-list-truncated' });
  });

  test('signal gone: a closed PR whose remote ref is absent', async () => {
    const { git } = fakeGit(withWorktreeCommands(refAnswers({ 'blackhole/issue-10': '' })));
    const report = await sweepStaleWorktrees(
      staleOpts({
        git,
        dryRun: true,
        worktrees: rows({ path: '/scratch/wt-10', branch: 'blackhole/issue-10' }),
        prLists: async () => lists([makePr({ state: 'CLOSED', mergedAt: null })]),
      }),
    );
    expect(report.results[0]).toMatchObject({ outcome: 'would-remove', signal: 'gone' });
  });

  test('a branch without a PR in a cut closed list is undecided, not "not-stale"', async () => {
    const { git } = fakeGit(withWorktreeCommands(refAnswers({ 'blackhole/issue-10': '' })));
    const asked: string[][] = [];
    const report = await sweepStaleWorktrees(
      staleOpts({
        git,
        worktrees: rows({ path: '/scratch/wt-10', branch: 'blackhole/issue-10' }),
        prLists: async (branches) => (asked.push([...branches]), { ...lists(), closedTruncated: true }),
      }),
    );
    expect(asked).toEqual([['blackhole/issue-10']]);
    expect(report.results[0]).toMatchObject({ outcome: 'skipped', reason: 'closed-list-truncated' });
  });

  test('signal gone: a closed PR whose remote ref still exists is not stale', async () => {
    const { git } = fakeGit(refAnswers({ 'blackhole/issue-10': '' }, ['blackhole/issue-10']));
    const report = await sweepStaleWorktrees(
      staleOpts({
        git,
        worktrees: rows({ path: '/scratch/wt-10', branch: 'blackhole/issue-10' }),
        prLists: async () => lists([makePr({ state: 'CLOSED', mergedAt: null })]),
      }),
    );
    expect(report.results[0]).toMatchObject({ outcome: 'skipped', reason: 'not-stale' });
  });

  test('locked: a locked stale worktree is refused and its removal is never attempted', async () => {
    const { git, calls } = fakeGit(withWorktreeCommands(refAnswers({ 'blackhole/issue-10': '[gone]' })));
    const report = await sweepStaleWorktrees(staleOpts({ git, worktrees: rows({ path: '/scratch/wt-10', branch: 'blackhole/issue-10', locked: true }) }));
    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'locked' });
    expect(report.refused).toBe(1);
    expect(calls.some((a) => subcommand(a) === 'worktree')).toBe(false);
  });

  test('active-claim: an own queue claim keeps the worktree', async () => {
    const { git } = fakeGit(withWorktreeCommands(refAnswers({ 'blackhole/issue-10': '[gone]' })));
    const report = await sweepStaleWorktrees(
      staleOpts({ git, ownClaims: new Set([10]), worktrees: rows({ path: '/scratch/wt-10', branch: 'blackhole/issue-10' }) }),
    );
    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'active-claim' });
  });
});

describe('sweepStaleWorktrees action (fake git)', () => {
  const one = (extra: Partial<SweepStaleWorktreesOptions> = {}) => {
    const harness = fakeGit(withWorktreeCommands(refAnswers({ 'blackhole/issue-10': '[gone]' })));
    const opts = staleOpts({
      git: harness.git,
      worktrees: porcelain([{ path: '/repo', branch: 'main' }, { path: '/scratch/wt-10', branch: 'blackhole/issue-10' }]),
      ...extra,
    });
    return { harness, opts };
  };

  test('dry-run plans the removal and issues no worktree command', async () => {
    const { harness, opts } = one({ dryRun: true });
    const report = await sweepStaleWorktrees(opts);
    expect(report.results[0].outcome).toBe('would-remove');
    expect(report.removed).toBe(0);
    expect(harness.calls.some((a) => subcommand(a) === 'worktree')).toBe(false);
  });

  test('a live sweep removes with a literal path, then prunes once, and never touches a branch or forces', async () => {
    const { harness, opts } = one();
    const report = await sweepStaleWorktrees(opts);
    expect(report).toMatchObject({ swept: 1, removed: 1, refused: 0 });
    expect(harness.calls.filter((a) => subcommand(a) === 'worktree')).toEqual([['worktree', 'remove', '/scratch/wt-10'], ['worktree', 'prune']]);
    expect(harness.calls.some((a) => subcommand(a) === 'branch' || subcommand(a) === 'push' || a.includes('--force') || a.includes('--delete'))).toBe(false);
  });

  test('a failed removal is reported with git stderr and does not stop the pass', async () => {
    const harness = fakeGit((args) => {
      if (args[0] === 'worktree' && args[1] === 'remove') return fail('contains modified or untracked files');
      return withWorktreeCommands(refAnswers({ 'blackhole/issue-10': '[gone]' }))(args);
    });
    const report = await sweepStaleWorktrees(
      staleOpts({ git: harness.git, worktrees: porcelain([{ path: '/repo', branch: 'main' }, { path: '/scratch/wt-10', branch: 'blackhole/issue-10' }]) }),
    );
    expect(report.results[0]).toMatchObject({ outcome: 'failed', reason: 'remove-failed', detail: 'contains modified or untracked files' });
    expect(report.removed).toBe(0);
  });

  test('every removal is assessed before the first one is executed', async () => {
    const order: string[] = [];
    const answers = withWorktreeCommands(refAnswers({ 'blackhole/issue-10': '[gone]', 'blackhole/issue-11': '[gone]' }));
    const harness = fakeGit((args) => {
      order.push(subcommand(args) === 'worktree' ? `worktree-${args[1]}` : subcommand(args));
      return answers(args);
    });
    await sweepStaleWorktrees(
      staleOpts({
        git: harness.git,
        worktrees: porcelain([
          { path: '/repo', branch: 'main' },
          { path: '/scratch/wt-10', branch: 'blackhole/issue-10' },
          { path: '/scratch/wt-11', branch: 'blackhole/issue-11' },
        ]),
      }),
    );
    const firstRemove = order.indexOf('worktree-remove');
    expect(order.lastIndexOf('rev-list')).toBeLessThan(firstRemove);
    expect(order.filter((o) => o === 'worktree-remove')).toHaveLength(2);
  });
});

describe('sweepStaleWorktrees against real throwaway git repos', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };

  const setup = () => {
    const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'wt-removal-')));
    dirs.push(tmp);
    const origin = path.join(tmp, 'origin.git');
    const repo = path.join(tmp, 'repo');
    const scratch = path.join(tmp, 'scratch');
    git(tmp, 'init', '--bare', '--quiet', '-b', 'main', origin);
    git(tmp, 'init', '--quiet', '-b', 'main', repo);
    writeFileSync(path.join(repo, '.gitignore'), '.blackhole/\n');
    writeFileSync(path.join(repo, 'a.txt'), 'a');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '--quiet', 'origin', 'main');
    mkdirSync(scratch);
    return { tmp, origin, repo, scratch };
  };
  type Fx = ReturnType<typeof setup>;

  const addWorktree = (dir: string, repo: string, branch: string): string => {
    git(repo, 'worktree', 'add', '--no-track', '--quiet', '-b', branch, dir, 'main');
    return dir;
  };
  const commitIn = (wt: string, file: string, content: string): string => {
    writeFileSync(path.join(wt, file), content);
    git(wt, 'add', file);
    git(wt, 'commit', '--quiet', '-m', `add ${file}`);
    return git(wt, 'rev-parse', 'HEAD');
  };
  const head = (cwd: string): string => git(cwd, 'rev-parse', 'HEAD');
  const hasBranch = (repo: string, branch: string): boolean => git(repo, 'branch', '--list', branch) !== '';

  const sweep = (fx: Fx, prs: PrLists, over: Partial<SweepStaleWorktreesOptions> = {}) =>
    sweepStaleWorktrees({
      repoRoot: fx.repo,
      worktrees: parseWorktreeList(git(fx.repo, 'worktree', 'list', '--porcelain')),
      worktreeRoot: fx.scratch,
      prLists: async () => prs,
      git: defaultGit,
      realpath: safeRealpath,
      callerCwd: fx.tmp,
      lane: null,
      remote: 'origin',
      targetBranch: 'main',
      dryRun: false,
      peerClaims: {},
      peersUnreadable: false,
      ownClaims: new Set(),
      nowMs: Date.now() + 2 * 3_600_000,
      ...over,
    });

  test('refuses a worktree with a local commit on no remote ref: the directory and HEAD survive', async () => {
    const fx = setup();
    const wt = addWorktree(path.join(fx.scratch, 'wt-1'), fx.repo, 'blackhole/issue-1');
    const tip = commitIn(wt, 'work.txt', 'unpushed work');
    const mergedEarlier = makePr({ headRefName: 'blackhole/issue-1', headRefOid: head(fx.repo) });

    const report = await sweep(fx, lists([mergedEarlier]));

    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'unpushed-commits', signal: 'merged' });
    expect(existsSync(wt)).toBe(true);
    expect(head(wt)).toBe(tip);
    expect(existsSync(path.join(wt, 'work.txt'))).toBe(true);
  });

  test.each([
    ['work.txt', 'dirty-worktree'],
    ['.blackhole/queue.json', 'ignored-campaign-state'],
  ])('sees an untracked %s although git is set to hide untracked files', async (file, reason) => {
    const fx = setup();
    git(fx.repo, 'config', 'status.showUntrackedFiles', 'no');
    const wt = makeGone(fx, 5);
    mkdirSync(path.dirname(path.join(wt, file)), { recursive: true });
    writeFileSync(path.join(wt, file), '{}');

    const report = await sweep(fx, lists());

    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason });
    expect(existsSync(path.join(wt, file))).toBe(true);
  });

  test('removes a squash-merged branch whose commits are on no remote, and keeps the branch', async () => {
    const fx = setup();
    const wt = addWorktree(path.join(fx.scratch, 'wt-2'), fx.repo, 'blackhole/issue-2');
    commitIn(wt, 'b.txt', 'b');
    writeFileSync(path.join(fx.repo, 'b.txt'), 'b');
    git(fx.repo, 'add', 'b.txt');
    git(fx.repo, 'commit', '--quiet', '-m', 'squash of issue 2');
    git(fx.repo, 'push', '--quiet', 'origin', 'main');
    const staleHead = makePr({ headRefName: 'blackhole/issue-2', headRefOid: OTHER });

    const report = await sweep(fx, lists([staleHead]));

    expect(report.results[0]).toMatchObject({ outcome: 'removed', signal: 'merged' });
    expect(existsSync(wt)).toBe(false);
    expect(hasBranch(fx.repo, 'blackhole/issue-2')).toBe(true);
  });

  const makeGone = (fx: Fx, n: number): string => {
    const branch = `blackhole/issue-${n}`;
    const wt = addWorktree(path.join(fx.scratch, `wt-${n}`), fx.repo, branch);
    commitIn(wt, 'c.txt', 'c');
    git(wt, 'push', '--quiet', '-u', 'origin', branch);
    git(wt, 'push', '--quiet', 'origin', `${branch}:main`);
    git(fx.repo, 'push', '--quiet', 'origin', '--delete', branch);
    git(fx.repo, 'fetch', '--quiet', '--prune', 'origin');
    return wt;
  };

  test('removes a gone-upstream branch whose commits are reachable from origin/main', async () => {
    const fx = setup();
    const wt = makeGone(fx, 3);
    const report = await sweep(fx, lists());
    expect(report.results[0]).toMatchObject({ outcome: 'removed', signal: 'gone' });
    expect(existsSync(wt)).toBe(false);
    expect(hasBranch(fx.repo, 'blackhole/issue-3')).toBe(true);
  });

  test('--dry-run leaves every path on disk, and a second dry run after a live sweep is empty', async () => {
    const fx = setup();
    const wt = makeGone(fx, 3);

    const planned = await sweep(fx, lists(), { dryRun: true });
    expect(planned.results[0].outcome).toBe('would-remove');
    expect(existsSync(wt)).toBe(true);

    await sweep(fx, lists());
    expect(existsSync(wt)).toBe(false);
    const again = await sweep(fx, lists(), { dryRun: true });
    expect(again.results.filter((r) => r.outcome === 'would-remove')).toEqual([]);
  });

  test('a session-style worktree on a gone own-lane branch survives as out-of-scope', async () => {
    const fx = setup();
    const session = addWorktree(path.join(fx.repo, '.claude', 'worktrees', 's1'), fx.repo, 'blackhole/issue-4');
    const report = await sweep(fx, lists([makePr({ headRefName: 'blackhole/issue-4', headRefOid: head(session) })]));
    expect(report.results.find((r) => r.path === session)).toMatchObject({ outcome: 'skipped', reason: 'out-of-scope' });
    expect(existsSync(session)).toBe(true);
  });

  test('a wt-* nested under a session worktree is removed while the session worktree survives', async () => {
    const fx = setup();
    const session = addWorktree(path.join(fx.repo, '.claude', 'worktrees', 's1'), fx.repo, 'blackhole/issue-4');
    mkdirSync(path.join(session, '.blackhole', '.tmp'), { recursive: true });
    const nested = addWorktree(path.join(session, '.blackhole', '.tmp', 'wt-7'), fx.repo, 'blackhole/issue-7');

    const report = await sweep(fx, lists([makePr({ headRefName: 'blackhole/issue-7', headRefOid: head(nested) })]));

    expect(report.results.find((r) => r.path === nested)).toMatchObject({ outcome: 'removed' });
    expect(existsSync(nested)).toBe(false);
    expect(existsSync(session)).toBe(true);
  });

  const addDetached = (fx: Fx, n: number): string => {
    const wt = path.join(fx.scratch, `wt-${n}`);
    git(fx.repo, 'worktree', 'add', '--detach', '--quiet', wt, 'main');
    return wt;
  };

  test('detached: a detached wt-* at the pushed target commit is removed', async () => {
    const fx = setup();
    const wt = addDetached(fx, 9);
    const report = await sweep(fx, lists());
    expect(report.results[0]).toMatchObject({ outcome: 'removed', signal: 'detached', branch: null });
    expect(existsSync(wt)).toBe(false);
  });

  test('detached-head: a detached wt-* holding an unpushed commit survives', async () => {
    const fx = setup();
    const wt = addDetached(fx, 9);
    const tip = commitIn(wt, 'work.txt', 'unpushed');
    const report = await sweep(fx, lists());
    expect(report.results[0]).toMatchObject({ outcome: 'skipped', reason: 'detached-head' });
    expect(head(wt)).toBe(tip);
  });

  test('detached: every removal guard still applies to a detached wt-*', async () => {
    const fx = setup();
    const dirty = addDetached(fx, 9);
    writeFileSync(path.join(dirty, 'notes.txt'), 'unsaved');
    const claimed = addDetached(fx, 12);
    const outside = path.join(fx.tmp, 'wt-14');
    git(fx.repo, 'worktree', 'add', '--detach', '--quiet', outside, 'main');

    const report = await sweep(fx, lists(), { peerClaims: { '12': 'peer-session' } });

    const by = (p: string) => report.results.find((r) => r.path === p);
    expect(by(dirty)).toMatchObject({ outcome: 'refused', reason: 'dirty-worktree' });
    expect(by(claimed)).toMatchObject({ outcome: 'refused', reason: 'active-claim' });
    expect(by(outside)).toMatchObject({ outcome: 'skipped', reason: 'out-of-scope' });
    for (const p of [dirty, claimed, outside]) expect(existsSync(p)).toBe(true);
  });

  /** A worktree branch with commits c1 and c2 on no remote, reset back to c1, while main holds a conflicting b.txt. */
  const makeBehindMergedHead = (fx: Fx, n: number): { wt: string; behind: string; prHead: string } => {
    const wt = addWorktree(path.join(fx.scratch, `wt-${n}`), fx.repo, `blackhole/issue-${n}`);
    const behind = commitIn(wt, 'b.txt', 'one');
    const prHead = commitIn(wt, 'c.txt', 'two');
    git(wt, 'reset', '--hard', behind);
    writeFileSync(path.join(fx.repo, 'b.txt'), 'squashed differently');
    git(fx.repo, 'add', 'b.txt');
    git(fx.repo, 'commit', '--quiet', '-m', 'squash then later edit');
    git(fx.repo, 'push', '--quiet', 'origin', 'main');
    return { wt, behind, prHead };
  };

  test('forge-merged: HEAD behind the merged PR head, remote branch deleted, main edited after the squash, is removed and the branch kept', async () => {
    const fx = setup();
    const { wt, prHead } = makeBehindMergedHead(fx, 21);
    const report = await sweep(fx, lists([makePr({ headRefName: 'blackhole/issue-21', headRefOid: prHead })]));
    expect(report.results[0]).toMatchObject({ outcome: 'removed', signal: 'merged' });
    expect(existsSync(wt)).toBe(false);
    expect(hasBranch(fx.repo, 'blackhole/issue-21')).toBe(true);
  });

  test('forge-merged: one commit beyond the merged PR head is still refused as unpushed-commits', async () => {
    const fx = setup();
    const { wt, prHead } = makeBehindMergedHead(fx, 22);
    git(wt, 'reset', '--hard', prHead);
    const tip = commitIn(wt, 'post.txt', 'after the push');
    const report = await sweep(fx, lists([makePr({ headRefName: 'blackhole/issue-22', headRefOid: prHead })]));
    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'unpushed-commits' });
    expect(head(wt)).toBe(tip);
  });

  test('ignored-campaign-state: gitignored queue state is never deleted by a removal', async () => {
    const fx = setup();
    const wt = addWorktree(path.join(fx.scratch, 'wt-5'), fx.repo, 'blackhole/issue-5');
    mkdirSync(path.join(wt, '.blackhole'));
    writeFileSync(path.join(wt, '.blackhole', 'queue.json'), '{"issues":{}}');
    expect(git(wt, 'status', '--porcelain')).toBe('');

    const report = await sweep(fx, lists([makePr({ headRefName: 'blackhole/issue-5', headRefOid: head(wt) })]));

    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'ignored-campaign-state' });
    expect(existsSync(path.join(wt, '.blackhole', 'queue.json'))).toBe(true);
  });

  test('locked: a locked worktree survives', async () => {
    const fx = setup();
    const wt = addWorktree(path.join(fx.scratch, 'wt-6'), fx.repo, 'blackhole/issue-6');
    git(fx.repo, 'worktree', 'lock', wt);
    const report = await sweep(fx, lists([makePr({ headRefName: 'blackhole/issue-6', headRefOid: head(wt) })]));
    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'locked' });
    expect(existsSync(wt)).toBe(true);
  });

  test('dirty-worktree: an untracked file keeps a merged worktree', async () => {
    const fx = setup();
    const wt = addWorktree(path.join(fx.scratch, 'wt-8'), fx.repo, 'blackhole/issue-8');
    writeFileSync(path.join(wt, 'notes.txt'), 'unsaved');
    const report = await sweep(fx, lists([makePr({ headRefName: 'blackhole/issue-8', headRefOid: head(wt) })]));
    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'dirty-worktree' });
    expect(existsSync(path.join(wt, 'notes.txt'))).toBe(true);
  });

  test('recent-activity: a just-touched worktree is kept until the grace has passed', async () => {
    const fx = setup();
    const wt = addWorktree(path.join(fx.scratch, 'wt-11'), fx.repo, 'blackhole/issue-11');
    const merged = lists([makePr({ headRefName: 'blackhole/issue-11', headRefOid: head(wt) })]);
    const report = await sweep(fx, merged, { nowMs: Date.now() });
    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'recent-activity' });
    expect(existsSync(wt)).toBe(true);
  });

  test('active-claim: a peer-claimed issue keeps its worktree', async () => {
    const fx = setup();
    const wt = addWorktree(path.join(fx.scratch, 'wt-12'), fx.repo, 'blackhole/issue-12');
    const merged = lists([makePr({ headRefName: 'blackhole/issue-12', headRefOid: head(wt) })]);
    const report = await sweep(fx, merged, { peerClaims: { '12': 'peer-session' } });
    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'active-claim' });
    expect(existsSync(wt)).toBe(true);
  });

  test('caller-cwd: the worktree holding the caller cwd survives', async () => {
    const fx = setup();
    const wt = addWorktree(path.join(fx.scratch, 'wt-13'), fx.repo, 'blackhole/issue-13');
    const merged = lists([makePr({ headRefName: 'blackhole/issue-13', headRefOid: head(wt) })]);
    const report = await sweep(fx, merged, { callerCwd: wt });
    expect(report.results[0]).toMatchObject({ outcome: 'refused', reason: 'caller-cwd' });
    expect(existsSync(wt)).toBe(true);
  });
});
