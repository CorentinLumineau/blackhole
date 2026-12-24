import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { runMergedBranchCleanup, UsageError } from './merged-branch-cleanup.ts';
import { runClaimCli } from './lib/claim-cli.ts';
import type { ForgeAdapter, ForgePr } from './lib/forge-adapter/types.ts';

const HEAD_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const makePr = (overrides: Partial<ForgePr>): ForgePr => ({
  number: 55,
  title: 'Merged PR',
  body: 'Closes #55',
  headRefName: 'blackhole/issue-55',
  headRefOid: HEAD_SHA,
  baseRefName: 'main',
  state: 'MERGED',
  mergedAt: '2026-12-01T10:00:00Z',
  ...overrides,
});

const stubAdapter = (openPrs: ForgePr[], closedPrs: ForgePr[]): ForgeAdapter =>
  ({
    forge: 'github',
    repo: 'owner/repo',
    prList: async () => openPrs,
    closedPrsOf: async () => ({ prs: closedPrs, truncated: false }),
  }) as unknown as ForgeAdapter;

type Fixture = { tmp: string; repo: string; wt: string; campaignDir: string; tipSha: string; git: (cwd: string, args: string[]) => string };

const makeFixture = (): Fixture => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'merged-cleanup-cli-')));
  const bare = path.join(tmp, 'remote.git');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'wt-55');
  const git = (cwd: string, args: string[]) => {
    const res = spawnSync('git', args, { cwd, encoding: 'utf-8' });
    if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
    return res.stdout.trim();
  };
  git(tmp, ['init', '--bare', bare]);
  git(tmp, ['init', '-b', 'main', repo]);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'init']);
  git(repo, ['remote', 'add', 'origin', bare]);
  git(repo, ['push', 'origin', 'main']);
  git(repo, ['worktree', 'add', '--no-track', '-b', 'blackhole/issue-55', wt, 'main']);
  fs.writeFileSync(path.join(wt, 'work.txt'), 'done\n');
  git(wt, ['add', 'work.txt']);
  git(wt, ['commit', '-m', 'feat: work']);
  const tipSha = git(wt, ['rev-parse', 'HEAD']);
  git(wt, ['push', 'origin', 'blackhole/issue-55:refs/heads/blackhole/issue-55']);
  const campaignDir = path.join(repo, '.blackhole');
  fs.mkdirSync(campaignDir, { recursive: true });
  fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'owner/repo', forge: 'github' }));
  return { tmp, repo, wt, campaignDir, tipSha, git };
};

describe('merged-branch-cleanup CLI', () => {
  test('rejects unknown flags and invalid lane names with UsageError', async () => {
    await expect(runMergedBranchCleanup(['--bogus'], { adapter: stubAdapter([], []) })).rejects.toThrow(UsageError);
    await expect(runMergedBranchCleanup(['--lane', 'INVALID LANE!'], { adapter: stubAdapter([], []) })).rejects.toThrow(UsageError);
    await expect(runMergedBranchCleanup(['--campaign-dir'], { adapter: stubAdapter([], []) })).rejects.toThrow(UsageError);
  });

  test('executes end-to-end against a real git repo + worktree + bare remote', async () => {
    const f = makeFixture();
    try {
      const report = await runMergedBranchCleanup(
        ['--campaign-dir', f.campaignDir, '--repo-root', f.repo],
        { adapter: stubAdapter([], [makePr({ headRefOid: f.tipSha })]) },
      );

      expect(report.cleaned).toBe(1);
      expect(report.failed).toBe(0);
      expect(report.dryRun).toBe(false);
      expect(fs.existsSync(f.wt)).toBe(false);
      expect(f.git(f.repo, ['branch', '--list', 'blackhole/issue-55'])).toBe('');
      expect(f.git(f.repo, ['ls-remote', '--heads', 'origin', 'refs/heads/blackhole/issue-55'])).toBe('');
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('--dry-run reports without removing anything', async () => {
    const f = makeFixture();
    try {
      const report = await runMergedBranchCleanup(
        ['--campaign-dir', f.campaignDir, '--repo-root', f.repo, '--dry-run'],
        { adapter: stubAdapter([], [makePr({ headRefOid: f.tipSha })]) },
      );

      expect(report.dryRun).toBe(true);
      expect(fs.existsSync(f.wt)).toBe(true);
      expect(f.git(f.repo, ['branch', '--list', 'blackhole/issue-55'])).toContain('blackhole/issue-55');
      expect(f.git(f.repo, ['ls-remote', '--heads', 'origin', 'refs/heads/blackhole/issue-55'])).toContain(f.tipSha);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('--dry-run with a stray value is a usage error and never runs the sweep live', async () => {
    const f = makeFixture();
    try {
      await expect(
        runMergedBranchCleanup(
          ['--campaign-dir', f.campaignDir, '--repo-root', f.repo, '--dry-run', 'true'],
          { adapter: stubAdapter([], [makePr({ headRefOid: f.tipSha })]) },
        ),
      ).rejects.toThrow(UsageError);
      expect(fs.existsSync(f.wt)).toBe(true);
      expect(f.git(f.repo, ['branch', '--list', 'blackhole/issue-55'])).toContain('blackhole/issue-55');
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('--lane scopes the sweep to that lane and echoes it in the report', async () => {
    const f = makeFixture();
    try {
      const report = await runMergedBranchCleanup(
        ['--campaign-dir', f.campaignDir, '--repo-root', f.repo, '--lane', 'other'],
        { adapter: stubAdapter([], [makePr({ headRefOid: f.tipSha })]) },
      );

      expect(report.lane).toBe('other');
      expect(report.swept).toBe(0);
      expect(fs.existsSync(f.wt)).toBe(true);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('sweeps a detached wt-* reachable from the target; --dry-run leaves it on disk', async () => {
    const f = makeFixture();
    try {
      const scratch = path.join(f.tmp, 'scratch');
      fs.writeFileSync(path.join(f.campaignDir, 'config.json'), JSON.stringify({ repo: 'owner/repo', forge: 'github', scratchpad_dir: scratch }));
      const detached = path.join(scratch, 'wt-9');
      f.git(f.repo, ['worktree', 'add', '--detach', detached, 'main']);
      const gitDir = f.git(detached, ['rev-parse', '--absolute-git-dir']);
      const old = new Date(Date.now() - 3 * 3_600_000);
      for (const file of ['HEAD', 'index', 'logs/HEAD']) fs.utimesSync(path.join(gitDir, file), old, old);
      const argv = ['--campaign-dir', f.campaignDir, '--repo-root', f.repo, '--lane', 'other'];

      const planned = await runMergedBranchCleanup([...argv, '--dry-run'], { adapter: stubAdapter([], []) });
      expect(planned.stale_worktrees?.results.find((r) => r.path === detached)).toEqual({ path: detached, branch: null, signal: 'detached', outcome: 'would-remove' });
      expect(fs.existsSync(detached)).toBe(true);

      const live = await runMergedBranchCleanup(argv, { adapter: stubAdapter([], []) });
      expect(live.stale_worktrees?.results.find((r) => r.path === detached)).toMatchObject({ signal: 'detached', outcome: 'removed' });
      expect(fs.existsSync(detached)).toBe(false);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('a throwing forge adapter is a fatal error: exit code 1, not usage code 2', async () => {
    const f = makeFixture();
    const throwingAdapter = {
      forge: 'github',
      repo: 'owner/repo',
      prList: async () => {
        throw new Error('forge unavailable');
      },
      closedPrsOf: async () => ({ prs: [], truncated: false }),
    } as unknown as ForgeAdapter;
    const realExit = process.exit;
    const realError = console.error;
    // The real process.exit never returns; the mock records only the first code per CLI run.
    let current: number[] = [];
    process.exit = ((code?: number) => {
      current.push(code ?? 0);
    }) as typeof process.exit;
    const codes: number[] = [];
    console.error = () => {};
    try {
      await runClaimCli('merged-branch-cleanup', 'usage', async () => {
        await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo], { adapter: throwingAdapter });
      });
      codes.push(current[0]);
      current = [];
      await runClaimCli('merged-branch-cleanup', 'usage', async () => {
        await runMergedBranchCleanup(['--bogus']);
      });
      codes.push(current[0]);
    } finally {
      process.exit = realExit;
      console.error = realError;
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
    expect(codes).toEqual([1, 2]);
  });
});

const countingAdapter = (openPrs: ForgePr[], closedPrs: ForgePr[]): { adapter: ForgeAdapter; calls: () => number } => {
  let calls = 0;
  const adapter = {
    forge: 'github',
    repo: 'owner/repo',
    prList: async () => {
      calls += 1;
      return openPrs;
    },
    closedPrsOf: async () => {
      calls += 1;
      return { prs: closedPrs, truncated: false };
    },
  } as unknown as ForgeAdapter;
  return { adapter, calls: () => calls };
};

/** The sweep spares a worktree touched within the last half hour, so age the three files it reads. */
const ageWorktree = (repo: string, name: string): void => {
  const old = new Date(Date.now() - 3 * 3_600_000);
  for (const file of ['HEAD', 'index', path.join('logs', 'HEAD')]) {
    const target = path.join(repo, '.git', 'worktrees', name, file);
    if (fs.existsSync(target)) fs.utimesSync(target, old, old);
  }
};

type StaleFixture = Fixture & { scratch: string; staleWt: string; staleBranch: string };

/** A fixture whose scratch root holds `wt-t1` on an own-lane branch that is not an `issue-N` branch. */
const makeStaleFixture = (): StaleFixture => {
  const f = makeFixture();
  const scratch = path.join(f.tmp, 'scratch');
  fs.mkdirSync(scratch);
  fs.writeFileSync(path.join(f.campaignDir, 'config.json'), JSON.stringify({ repo: 'owner/repo', forge: 'github', scratchpad_dir: scratch }));
  const staleBranch = 'blackhole/checkpoint-t1';
  const staleWt = path.join(scratch, 'wt-t1');
  f.git(f.repo, ['worktree', 'add', '--no-track', '-b', staleBranch, staleWt, 'main']);
  ageWorktree(f.repo, 'wt-t1');
  return { ...f, scratch, staleWt, staleBranch };
};

describe('merged-branch-cleanup CLI stale worktree pass', () => {
  const mergedStale = (f: StaleFixture): ForgePr =>
    makePr({ number: 70, headRefName: f.staleBranch, headRefOid: f.git(f.staleWt, ['rev-parse', 'HEAD']) });

  test('removes a clean worktree on a merged own-lane branch and keeps its branch', async () => {
    const f = makeStaleFixture();
    try {
      const counting = countingAdapter([], [mergedStale(f)]);
      const report = await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo], { adapter: counting.adapter });

      expect(report.stale_worktrees?.results.find((r) => r.path === f.staleWt)).toMatchObject({ outcome: 'removed', signal: 'merged' });
      expect(fs.existsSync(f.staleWt)).toBe(false);
      expect(f.git(f.repo, ['branch', '--list', f.staleBranch])).toContain(f.staleBranch);
      expect(fs.existsSync(f.wt)).toBe(true);
      expect(report.failed).toBe(0);
      expect(counting.calls()).toBe(2);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('--dry-run plans the removal and leaves every path on disk', async () => {
    const f = makeStaleFixture();
    try {
      const report = await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo, '--dry-run'], {
        adapter: stubAdapter([], [mergedStale(f)]),
      });

      expect(report.stale_worktrees?.results.find((r) => r.path === f.staleWt)).toMatchObject({ outcome: 'would-remove' });
      expect(report.stale_worktrees?.results.some((r) => r.outcome === 'removed')).toBe(false);
      expect(fs.existsSync(f.staleWt)).toBe(true);
      expect(fs.existsSync(f.wt)).toBe(true);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('refuses a dirty stale worktree and reports why', async () => {
    const f = makeStaleFixture();
    try {
      fs.writeFileSync(path.join(f.staleWt, 'unsaved.txt'), 'work in progress');
      const report = await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo], {
        adapter: stubAdapter([], [mergedStale(f)]),
      });

      expect(report.stale_worktrees?.results.find((r) => r.path === f.staleWt)).toMatchObject({ outcome: 'refused', reason: 'dirty-worktree' });
      expect(report.stale_worktrees?.refused).toBe(1);
      expect(fs.existsSync(path.join(f.staleWt, 'unsaved.txt'))).toBe(true);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('keeps a worktree whose issue this campaign still claims in queue.json', async () => {
    const f = makeStaleFixture();
    try {
      const claimed = path.join(f.scratch, 'wt-80');
      f.git(f.repo, ['worktree', 'add', '--no-track', '-b', 'blackhole/scratch-80', claimed, 'main']);
      ageWorktree(f.repo, 'wt-80');
      fs.writeFileSync(path.join(f.campaignDir, 'queue.json'), JSON.stringify({ issues: { '80': { status: 'in-flight', phase: 'implement' } } }));
      const pr = makePr({ number: 71, headRefName: 'blackhole/scratch-80', headRefOid: f.git(claimed, ['rev-parse', 'HEAD']) });

      const report = await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo], {
        adapter: stubAdapter([], [pr]),
      });

      expect(report.stale_worktrees?.results.find((r) => r.path === claimed)).toMatchObject({ outcome: 'refused', reason: 'active-claim' });
      expect(fs.existsSync(claimed)).toBe(true);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('loads the PR lists exactly twice when both passes have candidates, and never when neither does', async () => {
    const f = makeStaleFixture();
    try {
      const both = countingAdapter([], []);
      await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo, '--dry-run'], { adapter: both.adapter });
      expect(both.calls()).toBe(2);

      const none = countingAdapter([], []);
      await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo, '--dry-run', '--lane', 'other'], { adapter: none.adapter });
      expect(none.calls()).toBe(0);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('--branch scopes the run to the branch pass and skips the stale pass', async () => {
    const f = makeStaleFixture();
    try {
      const report = await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo, '--branch', 'blackhole/issue-55'], {
        adapter: stubAdapter([], [mergedStale(f)]),
      });

      expect(report.stale_worktrees).toBeUndefined();
      expect(fs.existsSync(f.staleWt)).toBe(true);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });

  test('an unreadable queue.json skips the stale pass, reports it, and removes nothing', async () => {
    const f = makeStaleFixture();
    try {
      fs.writeFileSync(path.join(f.campaignDir, 'queue.json'), '{not json');
      const report = await runMergedBranchCleanup(['--campaign-dir', f.campaignDir, '--repo-root', f.repo], {
        adapter: stubAdapter([], [mergedStale(f)]),
      });

      expect(report.stale_worktrees).toBeUndefined();
      expect(report.errors.some((e) => e.startsWith('stale worktree pass skipped'))).toBe(true);
      expect(fs.existsSync(f.staleWt)).toBe(true);
    } finally {
      fs.rmSync(f.tmp, { recursive: true, force: true });
    }
  });
});
