import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parseLocalBranches,
  parseLsRemoteHeads,
  parseWorktreeList,
  safeRealpath,
  sweepMergedBranches,
  type GitRun,
  defaultGit,
  type GitRunner,
  type PrReads,
} from './merged-branch-cleanup.ts';
import type { ForgePr } from './forge-adapter/types.ts';

const HEAD_SHA = '1111111111111111111111111111111111111111';
const OTHER_SHA = '2222222222222222222222222222222222222222';

const ok = (stdout = ''): GitRun => ({ ok: true, code: 0, stdout, stderr: '' });
const fail = (stderr = 'git error', code = 1): GitRun => ({ ok: false, code, stdout: '', stderr });

const makePr = (overrides: Partial<ForgePr>): ForgePr => ({
  number: 100,
  title: 'Test PR',
  body: 'Closes #10',
  headRefName: 'antigravity/issue-10',
  headRefOid: HEAD_SHA,
  baseRefName: 'main',
  state: 'MERGED',
  mergedAt: '2026-12-01T10:00:00Z',
  ...overrides,
});

const makeAdapter = (openPrs: ForgePr[], closedPrs: ForgePr[]): PrReads => ({
  prList: async () => openPrs,
  closedPrsOf: async () => ({ prs: closedPrs, truncated: false }),
});

describe('parsers', () => {
  test('parseWorktreeList parses main and linked worktrees', () => {
    const raw = [
      'worktree /repo',
      'HEAD aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'branch refs/heads/main',
      '',
      'worktree /wt/wt-10',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/antigravity/issue-10',
      '',
    ].join('\n');
    expect(parseWorktreeList(raw)).toEqual([
      { path: '/repo', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', branch: 'main' },
      { path: '/wt/wt-10', head: '1111111111111111111111111111111111111111', branch: 'antigravity/issue-10' },
    ]);
  });

  test('parseLocalBranches parses for-each-ref lines', () => {
    const raw = `main|${OTHER_SHA}\nantigravity/issue-10|${HEAD_SHA}\n`;
    expect(parseLocalBranches(raw)).toEqual([
      { branch: 'main', sha: OTHER_SHA },
      { branch: 'antigravity/issue-10', sha: HEAD_SHA },
    ]);
  });

  test('parseLsRemoteHeads parses ls-remote --heads lines into branch -> sha map', () => {
    const raw = `${HEAD_SHA}\trefs/heads/antigravity/issue-10\n${OTHER_SHA}\trefs/heads/antigravity/issue-11\n`;
    expect(parseLsRemoteHeads(raw)).toEqual(
      new Map([
        ['antigravity/issue-10', HEAD_SHA],
        ['antigravity/issue-11', OTHER_SHA],
      ]),
    );
    expect(parseLsRemoteHeads('')).toEqual(new Map());
  });
});

describe('sweepMergedBranches', () => {
  test('cleans worktree, local branch, and remote branch for a merged PR', async () => {
    const calls: Array<{ cwd: string; args: string[] }> = [];
    const git: GitRunner = (cwd, args) => {
      calls.push({ cwd, args });
      if (args[0] === 'for-each-ref') return ok(`main|${OTHER_SHA}\nantigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok('worktree /repo\nbranch refs/heads/main\n\nworktree /wt/wt-10\nbranch refs/heads/antigravity/issue-10\n');
      }
      if (args.includes('status')) return ok('');
      if (args[0] === 'rev-parse') return ok(HEAD_SHA);
      if (args[0] === 'worktree' && args[1] === 'remove') return ok('');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') return ok(`${HEAD_SHA}\trefs/heads/antigravity/issue-10\n`);
      if (args[0] === 'push' && args[2] === '--delete') return ok('');
      return fail(`unexpected: ${args.join(' ')}`);
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      callerCwd: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({})]),
      git,
      realpath: (p) => p,
    });

    expect(report.cleaned).toBe(1);
    expect(report.failed).toBe(0);
    expect(report.results[0]).toMatchObject({
      branch: 'antigravity/issue-10',
      pr: 100,
      status: 'cleaned',
      worktree: { path: '/wt/wt-10', outcome: 'removed' },
      local: { outcome: 'deleted' },
      remote: { outcome: 'deleted' },
    });
    expect(calls.some((c) => c.args.includes('--force'))).toBe(false);
  });

  test('skips branch when an open PR still targets it', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      return fail('should not mutate');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([makePr({ state: 'OPEN', mergedAt: null })], [makePr({ number: 99 })]),
      git,
      realpath: (p) => p,
    });

    expect(report.skipped).toBe(1);
    expect(report.results[0]).toMatchObject({
      branch: 'antigravity/issue-10',
      status: 'skipped',
      local: { outcome: 'skipped', reason: 'open-pr' },
    });
    expect(calls.some((a) => a[0] === 'branch' || a[0] === 'push')).toBe(false);
  });

  test('skips closed-unmerged PR (out of scope)', async () => {
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      return fail('should not mutate');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ state: 'CLOSED', mergedAt: null })]),
      git,
      realpath: (p) => p,
    });

    expect(report.skipped).toBe(1);
    expect(report.results[0]).toMatchObject({
      status: 'skipped',
      local: { outcome: 'skipped', reason: 'closed-unmerged' },
    });
  });

  test('refuses dirty worktree and preserves local branch', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok('worktree /repo\nbranch refs/heads/main\n\nworktree /wt/wt-10\nbranch refs/heads/antigravity/issue-10\n');
      }
      if (args.includes('status')) return ok(args.includes('--ignored') ? '' : ' M scripts/foo.ts\n');
      if (args[0] === 'ls-remote') return ok('');
      return fail('unexpected');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      callerCwd: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({})]),
      git,
      realpath: (p) => p,
    });

    expect(report.results[0]).toMatchObject({
      status: 'skipped',
      worktree: { path: '/wt/wt-10', outcome: 'refused', reason: 'dirty-worktree' },
      local: { outcome: 'skipped', reason: 'worktree-refused:dirty-worktree' },
      remote: { outcome: 'already-absent' },
    });
    expect(calls.some((a) => a[0] === 'worktree' && a[1] === 'remove')).toBe(false);
    expect(calls.some((a) => a[0] === 'branch')).toBe(false);
  });

  test('never removes main worktree or caller cwd worktree', async () => {
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') {
        return ok(`antigravity/issue-10|${HEAD_SHA}\nantigravity/issue-11|${HEAD_SHA}\n`);
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          'worktree /repo\nbranch refs/heads/antigravity/issue-10\n\n' +
            'worktree /wt/wt-11\nbranch refs/heads/antigravity/issue-11\n',
        );
      }
      if (args[0] === 'ls-remote') return ok('');
      return fail('should not remove');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      callerCwd: '/wt/wt-11/scripts',
      lane: 'antigravity',
      adapter: makeAdapter(
        [],
        [makePr({ number: 100, headRefName: 'antigravity/issue-10' }), makePr({ number: 101, headRefName: 'antigravity/issue-11' })],
      ),
      git,
      realpath: (p) => p,
    });

    expect(report.results[0].worktree).toMatchObject({ path: '/repo', outcome: 'refused', reason: 'main-worktree' });
    expect(report.results[1].worktree).toMatchObject({ path: '/wt/wt-11', outcome: 'refused', reason: 'caller-cwd' });
  });

  test('refuses a locked worktree on a merged branch and keeps its local branch', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok('worktree /repo\nbranch refs/heads/main\n\nworktree /wt/wt-10\nbranch refs/heads/antigravity/issue-10\nlocked claimed by a session\n');
      }
      if (args[0] === 'ls-remote') return ok('');
      return fail('a locked worktree must not reach any further git call');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      callerCwd: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({})]),
      git,
      realpath: (p) => p,
    });

    expect(report.results[0].worktree).toMatchObject({ path: '/wt/wt-10', outcome: 'refused', reason: 'locked' });
    expect(report.results[0].local).toMatchObject({ outcome: 'skipped', reason: 'worktree-refused:locked' });
    expect(calls.some((a) => a[0] === 'worktree' && a[1] === 'remove')).toBe(false);
    expect(calls.some((a) => a[0] === 'branch')).toBe(false);
  });

  test('parseWorktreeList marks a locked worktree, with or without a reason', () => {
    const raw = 'worktree /a\nlocked\n\nworktree /b\nlocked in use\n\nworktree /c\n';
    expect(parseWorktreeList(raw).map((w) => w.locked)).toEqual([true, true, undefined]);
  });

  test('keeps local branch when local tip differs from merged PR head SHA', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${OTHER_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'ls-remote') return ok('');
      return fail('unexpected');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefOid: HEAD_SHA })]),
      git,
      realpath: (p) => p,
    });

    expect(report.results[0]).toMatchObject({
      status: 'skipped',
      local: { outcome: 'refused', reason: 'local-tip-mismatch' },
      remote: { outcome: 'already-absent' },
    });
    expect(calls.some((a) => a[0] === 'branch')).toBe(false);
  });

  test('skips remote delete when an open stacked child uses the branch as base', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      return fail('unexpected');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter(
        [makePr({ number: 200, headRefName: 'antigravity/issue-20', baseRefName: 'antigravity/issue-10', state: 'OPEN', mergedAt: null })],
        [makePr({})],
      ),
      git,
      realpath: (p) => p,
    });

    expect(report.results[0]).toMatchObject({
      status: 'cleaned',
      local: { outcome: 'deleted' },
      remote: { outcome: 'skipped', reason: 'stacked-child-base' },
    });
    expect(calls.some((a) => a[0] === 'push')).toBe(false);
  });

  test('treats refused remote branch delete as reported and non-fatal', async () => {
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') return ok(`${HEAD_SHA}\trefs/heads/antigravity/issue-10\n`);
      if (args[0] === 'push' && args[2] === '--delete') return fail('remote: permission denied');
      return fail('unexpected');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({})]),
      git,
      realpath: (p) => p,
    });

    expect(report.results[0]).toMatchObject({
      status: 'partial',
      local: { outcome: 'deleted' },
      remote: { outcome: 'failed', reason: 'remote: permission denied' },
    });
    expect(report.errors).toEqual(['antigravity/issue-10 remote delete: remote: permission denied']);
  });

  test('dry-run reports planned removals without mutating git', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok('worktree /repo\nbranch refs/heads/main\n\nworktree /wt/wt-10\nbranch refs/heads/antigravity/issue-10\n');
      }
      if (args.includes('status')) return ok('');
      if (args[0] === 'rev-parse') return ok(HEAD_SHA);
      if (args[0] === 'ls-remote') return ok(`${HEAD_SHA}\trefs/heads/antigravity/issue-10\n`);
      return fail('dry-run must not mutate');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      callerCwd: '/repo',
      lane: 'antigravity',
      dryRun: true,
      adapter: makeAdapter([], [makePr({})]),
      git,
      realpath: (p) => p,
    });

    expect(report.dryRun).toBe(true);
    expect(report.results[0]).toMatchObject({
      status: 'dry-run',
      worktree: { path: '/wt/wt-10', outcome: 'would-remove' },
      local: { outcome: 'would-delete' },
      remote: { outcome: 'would-delete' },
    });
    expect(calls.some((a) => a[0] === 'branch' || a[0] === 'push' || (a[0] === 'worktree' && a[1] === 'remove'))).toBe(false);
  });

  test('sweeps only branches matching the configured lane via isCampaignWorkerBranch', async () => {
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') {
        return ok(`blackhole/issue-10|${HEAD_SHA}\nantigravity/issue-10|${HEAD_SHA}\nfeat/other|${HEAD_SHA}\n`);
      }
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') return ok('');
      return fail('unexpected');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefName: 'antigravity/issue-10' }), makePr({ number: 102, headRefName: 'blackhole/issue-10' })]),
      git,
      realpath: (p) => p,
    });

    expect(report.swept).toBe(1);
    expect(report.results.map((r) => r.branch)).toEqual(['antigravity/issue-10']);
  });

  test('skips forge PR reads completely when no local campaign worker branch exists', async () => {
    let prListCalls = 0;
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') return ok(`main|${HEAD_SHA}\nfeat/other|${HEAD_SHA}\n`);
      return fail(`unexpected: ${args.join(' ')}`);
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: {
        prList: async () => {
          prListCalls++;
          return [];
        },
        closedPrsOf: async () => {
          prListCalls++;
          return { prs: [], truncated: false };
        },
      },
      git,
      realpath: (p) => p,
    });

    expect(prListCalls).toBe(0);
    expect(report).toMatchObject({ swept: 0, cleaned: 0, skipped: 0, failed: 0, results: [], errors: [] });
  });

  test('skips remote delete with open-list-truncated when the open list stays full at the max limit', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      return fail('unexpected');
    };
    const adapter: PrReads = {
      prList: async (filter) =>
        Array.from({ length: filter?.limit ?? 0 }, (_, i) =>
          makePr({ number: 1000 + i, headRefName: `feature/x-${i}`, state: 'OPEN', mergedAt: null }),
        ),
      closedPrsOf: async () => ({ prs: [makePr({})], truncated: false }),
    };

    const report = await sweepMergedBranches({ repoRoot: '/repo', lane: 'antigravity', adapter, git, realpath: (p) => p });

    expect(report.results[0].remote).toMatchObject({ outcome: 'skipped', reason: 'open-list-truncated' });
    expect(calls.some((a) => a[0] === 'push')).toBe(false);
  });

  test('re-reads with a larger limit so an open stacked child past the first 100 is seen', async () => {
    const limits: number[] = [];
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      return fail('unexpected');
    };
    const child = makePr({ number: 200, headRefName: 'antigravity/issue-20', baseRefName: 'antigravity/issue-10', state: 'OPEN', mergedAt: null });
    const adapter: PrReads = {
      prList: async (filter) => {
        limits.push(filter?.limit ?? 0);
        const filler = Array.from({ length: 100 }, (_, i) =>
          makePr({ number: 1000 + i, headRefName: `feature/x-${i}`, state: 'OPEN', mergedAt: null }),
        );
        return filter?.limit === 100 ? filler : [...filler, child];
      },
      closedPrsOf: async () => ({ prs: [makePr({})], truncated: false }),
    };

    const report = await sweepMergedBranches({ repoRoot: '/repo', lane: 'antigravity', adapter, git, realpath: (p) => p });

    expect(limits).toEqual([100, 400]);
    expect(report.results[0].remote).toMatchObject({ outcome: 'skipped', reason: 'stacked-child-base' });
  });

  test('keeps the remote branch when its tip moved past the merged PR head (remote-tip-mismatch)', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') return ok(`${OTHER_SHA}\trefs/heads/antigravity/issue-10\n`);
      return fail('unexpected');
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({})]),
      git,
      realpath: (p) => p,
    });

    expect(report.results[0].remote).toMatchObject({ outcome: 'refused', reason: 'remote-tip-mismatch' });
    expect(calls.some((a) => a[0] === 'push')).toBe(false);
  });

  test('asks for the closed pull requests of the candidate branches only, once', async () => {
    const asked: string[][] = [];
    const states: unknown[] = [];
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\nantigravity/issue-11|${HEAD_SHA}\nfeat/other|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      return ok('');
    };
    const adapter: PrReads = {
      prList: async (filter) => (states.push(filter?.state), []),
      closedPrsOf: async (branches) => (asked.push([...branches]), { prs: [makePr({})], truncated: false }),
    };

    await sweepMergedBranches({ repoRoot: '/repo', lane: 'antigravity', adapter, git, realpath: (p) => p });

    expect(asked).toEqual([['antigravity/issue-10', 'antigravity/issue-11']]);
    expect(states).toEqual(['open']);
  });

  test.each([
    ['no pull request', []],
    ['only an unmerged one', [makePr({ state: 'CLOSED', mergedAt: null })]],
  ])('a branch with %s in a cut closed list is reported as undecided, not as unmerged', async (_name, prs) => {
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      return fail('unexpected');
    };
    const adapter: PrReads = { prList: async () => [], closedPrsOf: async () => ({ prs, truncated: true }) };

    const report = await sweepMergedBranches({ repoRoot: '/repo', lane: 'antigravity', adapter, git, realpath: (p) => p });

    expect(report.results[0]).toMatchObject({ status: 'skipped', local: { outcome: 'skipped', reason: 'closed-list-truncated' } });
  });

  test('a throwing prList deletes nothing and rejects', async () => {
    const calls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      return fail('unexpected');
    };
    const adapter: PrReads = {
      prList: async () => {
        throw new Error('forge down');
      },
      closedPrsOf: async () => ({ prs: [makePr({})], truncated: false }),
    };

    await expect(
      sweepMergedBranches({ repoRoot: '/repo', lane: 'antigravity', adapter, git, realpath: (p) => p }),
    ).rejects.toThrow('forge down');
    expect(calls.some((a) => a[0] === 'push' || (a[0] === 'branch' && a[1] === '-D'))).toBe(false);
  });

  test('batches git ls-remote into a single call across multiple merged branches', async () => {
    const lsRemoteCalls: string[][] = [];
    const pushDeletes: string[] = [];
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') {
        return ok(
          `antigravity/issue-10|${HEAD_SHA}\nantigravity/issue-11|${HEAD_SHA}\nantigravity/issue-12|${HEAD_SHA}\n`,
        );
      }
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') {
        lsRemoteCalls.push(args);
        return ok(
          `${HEAD_SHA}\trefs/heads/antigravity/issue-10\n` +
            `${HEAD_SHA}\trefs/heads/antigravity/issue-11\n` +
            `${HEAD_SHA}\trefs/heads/antigravity/issue-12\n`,
        );
      }
      if (args[0] === 'push' && args[2] === '--delete') {
        pushDeletes.push(args[3]);
        return ok('');
      }
      return fail(`unexpected: ${args.join(' ')}`);
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter(
        [],
        [
          makePr({ number: 100, headRefName: 'antigravity/issue-10' }),
          makePr({ number: 101, headRefName: 'antigravity/issue-11' }),
          makePr({ number: 102, headRefName: 'antigravity/issue-12' }),
        ],
      ),
      git,
      realpath: (p) => p,
    });

    expect(lsRemoteCalls).toEqual([
      [
        'ls-remote',
        '--heads',
        'origin',
        'refs/heads/antigravity/issue-10',
        'refs/heads/antigravity/issue-11',
        'refs/heads/antigravity/issue-12',
      ],
    ]);
    expect(pushDeletes).toEqual([
      'refs/heads/antigravity/issue-10',
      'refs/heads/antigravity/issue-11',
      'refs/heads/antigravity/issue-12',
    ]);
    expect(report.cleaned).toBe(3);
    expect(report.failed).toBe(0);
    expect(report.results.map((r) => r.remote.outcome)).toEqual(['deleted', 'deleted', 'deleted']);
  });

  test('handles mixed remote states (matching, already-absent, tip-moved) in one batched ls-remote', async () => {
    const lsRemoteCalls: string[][] = [];
    const pushDeletes: string[] = [];
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') {
        return ok(
          `antigravity/issue-10|${HEAD_SHA}\nantigravity/issue-11|${HEAD_SHA}\nantigravity/issue-12|${HEAD_SHA}\n`,
        );
      }
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') {
        lsRemoteCalls.push(args);
        // issue-10 matches, issue-11 is absent from stdout, issue-12 has moved to OTHER_SHA
        return ok(
          `${HEAD_SHA}\trefs/heads/antigravity/issue-10\n` + `${OTHER_SHA}\trefs/heads/antigravity/issue-12\n`,
        );
      }
      if (args[0] === 'push' && args[2] === '--delete') {
        pushDeletes.push(args[3]);
        return ok('');
      }
      return fail(`unexpected: ${args.join(' ')}`);
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter(
        [],
        [
          makePr({ number: 100, headRefName: 'antigravity/issue-10' }),
          makePr({ number: 101, headRefName: 'antigravity/issue-11' }),
          makePr({ number: 102, headRefName: 'antigravity/issue-12' }),
        ],
      ),
      git,
      realpath: (p) => p,
    });

    expect(lsRemoteCalls.length).toBe(1);
    expect(pushDeletes).toEqual(['refs/heads/antigravity/issue-10']);
    expect(report.results[0]).toMatchObject({
      branch: 'antigravity/issue-10',
      status: 'cleaned',
      remote: { outcome: 'deleted' },
    });
    expect(report.results[1]).toMatchObject({
      branch: 'antigravity/issue-11',
      status: 'cleaned',
      remote: { outcome: 'already-absent' },
    });
    expect(report.results[2]).toMatchObject({
      branch: 'antigravity/issue-12',
      status: 'partial',
      local: { outcome: 'deleted' },
      remote: { outcome: 'refused', reason: 'remote-tip-mismatch' },
    });
  });

  test('propagates batched ls-remote failure cleanly to all eligible branches with a single git call', async () => {
    const lsRemoteCalls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') return ok(`antigravity/issue-10|${HEAD_SHA}\nantigravity/issue-11|${HEAD_SHA}\n`);
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') {
        lsRemoteCalls.push(args);
        return fail('fatal: could not read from remote repository');
      }
      return fail(`unexpected: ${args.join(' ')}`);
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter(
        [],
        [
          makePr({ number: 100, headRefName: 'antigravity/issue-10' }),
          makePr({ number: 101, headRefName: 'antigravity/issue-11' }),
        ],
      ),
      git,
      realpath: (p) => p,
    });

    expect(lsRemoteCalls.length).toBe(1);
    expect(report.failed).toBe(2);
    expect(report.results.map((r) => ({ branch: r.branch, status: r.status, remote: r.remote }))).toEqual([
      {
        branch: 'antigravity/issue-10',
        status: 'partial',
        remote: { outcome: 'failed', reason: 'fatal: could not read from remote repository' },
      },
      {
        branch: 'antigravity/issue-11',
        status: 'partial',
        remote: { outcome: 'failed', reason: 'fatal: could not read from remote repository' },
      },
    ]);
    expect(report.errors).toEqual([
      'antigravity/issue-10 remote delete: fatal: could not read from remote repository',
      'antigravity/issue-11 remote delete: fatal: could not read from remote repository',
    ]);
  });

  test('pre-indexes open/closed PRs, preserves latest-merged tie-breaking, and omits ineligible branches from ls-remote', async () => {
    const lsRemoteCalls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') {
        return ok(
          `antigravity/issue-10|${OTHER_SHA}\n` +
            `antigravity/issue-11|${HEAD_SHA}\n` +
            `antigravity/issue-12|${HEAD_SHA}\n` +
            `antigravity/issue-13|${HEAD_SHA}\n`,
        );
      }
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') {
        lsRemoteCalls.push(args);
        return ok(`${OTHER_SHA}\trefs/heads/antigravity/issue-10\n`);
      }
      if (args[0] === 'push' && args[2] === '--delete') return ok('');
      return fail(`unexpected: ${args.join(' ')}`);
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter(
        [
          makePr({ number: 201, headRefName: 'antigravity/issue-11', baseRefName: 'main', state: 'OPEN', mergedAt: null }),
          makePr({ number: 202, headRefName: 'antigravity/issue-99', baseRefName: 'antigravity/issue-12', state: 'OPEN', mergedAt: null }),
        ],
        [
          // issue-10 has three merged PRs: same latest mergedAt tie-broken by highest PR number (105 > 104)
          makePr({ number: 103, headRefName: 'antigravity/issue-10', headRefOid: HEAD_SHA, mergedAt: '2026-12-01T09:00:00Z' }),
          makePr({ number: 104, headRefName: 'antigravity/issue-10', headRefOid: HEAD_SHA, mergedAt: '2026-12-02T10:00:00Z' }),
          makePr({ number: 105, headRefName: 'antigravity/issue-10', headRefOid: OTHER_SHA, mergedAt: '2026-12-02T10:00:00Z' }),
          makePr({ number: 112, headRefName: 'antigravity/issue-12', headRefOid: HEAD_SHA }),
          makePr({ number: 113, headRefName: 'antigravity/issue-13', state: 'CLOSED', mergedAt: null }),
        ],
      ),
      git,
      realpath: (p) => p,
    });

    expect(lsRemoteCalls).toEqual([['ls-remote', '--heads', 'origin', 'refs/heads/antigravity/issue-10']]);
    expect(report.results[0]).toMatchObject({
      branch: 'antigravity/issue-10',
      pr: 105,
      status: 'cleaned',
      local: { outcome: 'deleted' },
      remote: { outcome: 'deleted' },
    });
    expect(report.results[1]).toMatchObject({
      branch: 'antigravity/issue-11',
      pr: 201,
      status: 'skipped',
      remote: { outcome: 'skipped', reason: 'open-pr' },
    });
    expect(report.results[2]).toMatchObject({
      branch: 'antigravity/issue-12',
      pr: 112,
      status: 'cleaned',
      local: { outcome: 'deleted' },
      remote: { outcome: 'skipped', reason: 'stacked-child-base' },
    });
    expect(report.results[3]).toMatchObject({
      branch: 'antigravity/issue-13',
      pr: 113,
      status: 'skipped',
      remote: { outcome: 'skipped', reason: 'closed-unmerged' },
    });
  });

  test('chunks large eligible branch lists to avoid overly long ls-remote command lines', async () => {
    const count = 105;
    const branches = Array.from({ length: count }, (_, i) => `antigravity/issue-${i + 1}`);
    const lsRemoteCalls: string[][] = [];
    const git: GitRunner = (_cwd, args) => {
      if (args[0] === 'for-each-ref') return ok(branches.map((b) => `${b}|${HEAD_SHA}`).join('\n') + '\n');
      if (args[0] === 'worktree' && args[1] === 'list') return ok('worktree /repo\nbranch refs/heads/main\n');
      if (args[0] === 'branch' && args[1] === '-D') return ok('');
      if (args[0] === 'ls-remote') {
        lsRemoteCalls.push(args);
        const refs = args.slice(3);
        return ok(refs.map((r) => `${HEAD_SHA}\t${r}`).join('\n') + '\n');
      }
      if (args[0] === 'push' && args[2] === '--delete') return ok('');
      return fail(`unexpected: ${args.join(' ')}`);
    };

    const report = await sweepMergedBranches({
      repoRoot: '/repo',
      lane: 'antigravity',
      adapter: makeAdapter(
        [],
        branches.map((b, i) => makePr({ number: 500 + i, headRefName: b })),
      ),
      git,
      realpath: (p) => p,
    });

    expect(lsRemoteCalls.length).toBe(2);
    expect(lsRemoteCalls[0].slice(3).length).toBe(100);
    expect(lsRemoteCalls[1].slice(3).length).toBe(5);
    expect(report.cleaned).toBe(count);
    expect(report.failed).toBe(0);
  });
});

describe('sweepMergedBranches against real throwaway git repos', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd, encoding: 'utf8' },
    );
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };

  const setup = () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'mbc-')));
    dirs.push(root);
    const origin = path.join(root, 'origin.git');
    const repo = path.join(root, 'repo');
    git(root, 'init', '--bare', '-b', 'main', origin);
    git(root, 'clone', origin, repo);
    writeFileSync(path.join(repo, 'a.txt'), 'a');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'push', 'origin', 'main:main');
    git(repo, 'checkout', '-b', 'antigravity/issue-10');
    writeFileSync(path.join(repo, 'b.txt'), 'b');
    git(repo, 'add', 'b.txt');
    git(repo, 'commit', '-m', 'work');
    git(repo, 'push', 'origin', 'antigravity/issue-10:antigravity/issue-10');
    const prHead = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', 'main');
    return { root, origin, repo, prHead };
  };

  const hasRef = (cwd: string, ref: string): boolean =>
    spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd }).status === 0;

  test('safeRealpath resolves symlinks and falls back to path.resolve for missing paths', () => {
    const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'mbc-rp-')));
    dirs.push(tmp);
    const target = path.join(tmp, 'target.txt');
    const link = path.join(tmp, 'link.txt');
    writeFileSync(target, 'hi');
    symlinkSync(target, link);

    expect(safeRealpath(link)).toBe(target);
    const missing = path.join(tmp, 'does-not-exist', '..', 'ghost');
    expect(safeRealpath(missing)).toBe(path.resolve(missing));
  });

  test('tip mismatch keeps the local branch commit and its extra work', async () => {
    const { repo, origin, prHead } = setup();
    git(repo, 'checkout', 'antigravity/issue-10');
    writeFileSync(path.join(repo, 'c.txt'), 'c');
    git(repo, 'add', 'c.txt');
    git(repo, 'commit', '-m', 'post-merge local work');
    const localTip = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', 'main');

    const report = await sweepMergedBranches({
      repoRoot: repo,
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefOid: prHead })]),
      git: defaultGit,
    });

    expect(report.results[0].local).toMatchObject({ outcome: 'refused', reason: 'local-tip-mismatch' });
    expect(git(repo, 'rev-parse', 'refs/heads/antigravity/issue-10')).toBe(localTip);
    expect(hasRef(origin, 'refs/heads/antigravity/issue-10')).toBe(false);
  });

  test('a commit pushed after the remote tips were read survives the sweep', async () => {
    const { root, repo, origin, prHead } = setup();
    const other = path.join(root, 'other');
    git(root, 'clone', '-b', 'antigravity/issue-10', origin, other);
    git(other, 'commit', '--allow-empty', '-m', 'pushed during the sweep');
    const lateTip = git(other, 'rev-parse', 'HEAD');
    const racing: GitRunner = (cwd, args) => {
      const run = defaultGit(cwd, args);
      if (args[0] === 'ls-remote') git(other, 'push', 'origin', 'HEAD:refs/heads/antigravity/issue-10');
      return run;
    };

    const report = await sweepMergedBranches({
      repoRoot: repo,
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefOid: prHead })]),
      git: racing,
    });

    expect(git(origin, 'rev-parse', 'refs/heads/antigravity/issue-10')).toBe(lateTip);
    expect(report.results[0].remote).toEqual({ outcome: 'refused', reason: 'remote-tip-mismatch' });
    expect(report.errors).toEqual([]);
  });

  test('a remote branch deleted after the remote tips were read is already absent', async () => {
    const { repo, origin, prHead } = setup();
    let reads = 0;
    const racing: GitRunner = (cwd, args) => {
      const run = defaultGit(cwd, args);
      if (args[0] === 'ls-remote' && reads++ === 0) git(origin, 'update-ref', '-d', 'refs/heads/antigravity/issue-10');
      return run;
    };

    const report = await sweepMergedBranches({
      repoRoot: repo,
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefOid: prHead })]),
      git: racing,
    });

    expect(report.results[0]).toMatchObject({ status: 'cleaned', remote: { outcome: 'already-absent' } });
    expect(report.errors).toEqual([]);
  });

  test('a refused delete whose second read fails is a failure with the reason of the read', async () => {
    const { repo, origin, prHead } = setup();
    let reads = 0;
    const racing: GitRunner = (cwd, args) => {
      if (args[0] === 'ls-remote' && reads++ > 0) return { ok: false, code: 128, stdout: '', stderr: 'fatal: could not read from remote\n' };
      const run = defaultGit(cwd, args);
      if (args[0] === 'ls-remote') git(origin, 'update-ref', '-d', 'refs/heads/antigravity/issue-10');
      return run;
    };

    const report = await sweepMergedBranches({
      repoRoot: repo,
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefOid: prHead })]),
      git: racing,
    });

    expect(report.results[0].remote).toEqual({ outcome: 'failed', reason: 'fatal: could not read from remote' });
    expect(report.failed).toBe(1);
  });

  test('dirty worktree survives with its branch and untracked file', async () => {
    const { root, repo, prHead } = setup();
    const wt = path.join(root, 'wt-10');
    git(repo, 'worktree', 'add', wt, 'antigravity/issue-10');
    writeFileSync(path.join(wt, 'scratch.txt'), 'unsaved');

    const report = await sweepMergedBranches({
      repoRoot: repo,
      callerCwd: repo,
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefOid: prHead })]),
      git: defaultGit,
    });

    expect(report.results[0].worktree).toMatchObject({ outcome: 'refused', reason: 'dirty-worktree' });
    expect(existsSync(path.join(wt, 'scratch.txt'))).toBe(true);
    expect(git(repo, 'rev-parse', 'refs/heads/antigravity/issue-10')).toBe(prHead);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(wt);
  });

  test('clean merged branch is removed locally and on the remote', async () => {
    const { root, repo, origin, prHead } = setup();
    const wt = path.join(root, 'wt-10');
    git(repo, 'worktree', 'add', wt, 'antigravity/issue-10');

    const report = await sweepMergedBranches({
      repoRoot: repo,
      callerCwd: repo,
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefOid: prHead })]),
      git: defaultGit,
    });

    expect(report.results[0].status).toBe('cleaned');
    expect(existsSync(wt)).toBe(false);
    expect(hasRef(repo, 'refs/heads/antigravity/issue-10')).toBe(false);
    expect(hasRef(origin, 'refs/heads/antigravity/issue-10')).toBe(false);
    expect(hasRef(repo, 'refs/heads/main')).toBe(true);
  });

  test('a worktree behind the merged PR head is removed while its branch is kept', async () => {
    const { root, repo } = setup();
    git(repo, 'checkout', '-b', 'antigravity/issue-11');
    writeFileSync(path.join(repo, 'one.txt'), '1');
    git(repo, 'add', 'one.txt');
    git(repo, 'commit', '-m', 'one');
    const behind = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(path.join(repo, 'two.txt'), '2');
    git(repo, 'add', 'two.txt');
    git(repo, 'commit', '-m', 'two');
    const prHead = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'reset', '--hard', behind);
    git(repo, 'checkout', 'main');
    const wt = path.join(root, 'wt-11');
    git(repo, 'worktree', 'add', wt, 'antigravity/issue-11');

    const report = await sweepMergedBranches({
      repoRoot: repo,
      callerCwd: repo,
      lane: 'antigravity',
      adapter: makeAdapter([], [makePr({ headRefName: 'antigravity/issue-11', headRefOid: prHead })]),
      git: defaultGit,
    });

    const entry = report.results.find((r) => r.branch === 'antigravity/issue-11');
    expect(entry?.worktree).toMatchObject({ outcome: 'removed' });
    expect(entry?.local).toMatchObject({ outcome: 'refused', reason: 'local-tip-mismatch' });
    expect(existsSync(wt)).toBe(false);
    expect(git(repo, 'rev-parse', 'refs/heads/antigravity/issue-11')).toBe(behind);
  });

  test('sweeps multiple merged branches with one real git ls-remote call', async () => {
    const { repo, origin, prHead: prHead10 } = setup();
    // Create issue-11 (pushed, then already deleted on remote)
    git(repo, 'checkout', '-b', 'antigravity/issue-11');
    writeFileSync(path.join(repo, 'c.txt'), 'c');
    git(repo, 'add', 'c.txt');
    git(repo, 'commit', '-m', 'work 11');
    const prHead11 = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', 'main');
    // Create issue-12 (pushed to remote and matches merged PR)
    git(repo, 'checkout', '-b', 'antigravity/issue-12');
    writeFileSync(path.join(repo, 'd.txt'), 'd');
    git(repo, 'add', 'd.txt');
    git(repo, 'commit', '-m', 'work 12');
    git(repo, 'push', 'origin', 'antigravity/issue-12:antigravity/issue-12');
    const prHead12 = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', 'main');

    const lsRemoteCalls: string[][] = [];
    const countingGit: GitRunner = (cwd, args) => {
      if (args[0] === 'ls-remote') lsRemoteCalls.push(args);
      return defaultGit(cwd, args);
    };

    const report = await sweepMergedBranches({
      repoRoot: repo,
      callerCwd: repo,
      lane: 'antigravity',
      adapter: makeAdapter(
        [],
        [
          makePr({ number: 100, headRefName: 'antigravity/issue-10', headRefOid: prHead10 }),
          makePr({ number: 101, headRefName: 'antigravity/issue-11', headRefOid: prHead11 }),
          makePr({ number: 102, headRefName: 'antigravity/issue-12', headRefOid: prHead12 }),
        ],
      ),
      git: countingGit,
    });

    expect(lsRemoteCalls.length).toBe(1);
    expect(report.cleaned).toBe(3);
    expect(report.failed).toBe(0);
    expect(report.results.find((r) => r.branch === 'antigravity/issue-10')?.remote).toEqual({ outcome: 'deleted' });
    expect(report.results.find((r) => r.branch === 'antigravity/issue-11')?.remote).toEqual({ outcome: 'already-absent' });
    expect(report.results.find((r) => r.branch === 'antigravity/issue-12')?.remote).toEqual({ outcome: 'deleted' });
    expect(hasRef(origin, 'refs/heads/antigravity/issue-10')).toBe(false);
    expect(hasRef(origin, 'refs/heads/antigravity/issue-12')).toBe(false);
    expect(hasRef(repo, 'refs/heads/antigravity/issue-10')).toBe(false);
    expect(hasRef(repo, 'refs/heads/antigravity/issue-11')).toBe(false);
    expect(hasRef(repo, 'refs/heads/antigravity/issue-12')).toBe(false);
  });
});
