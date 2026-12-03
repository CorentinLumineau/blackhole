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
    prList: async (filter?: { state?: 'open' | 'closed' | 'all' }) => (filter?.state === 'open' ? openPrs : closedPrs),
  }) as unknown as ForgeAdapter;

type Fixture = { tmp: string; repo: string; wt: string; campaignDir: string; tipSha: string; git: (cwd: string, args: string[]) => string };

const makeFixture = (): Fixture => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merged-cleanup-cli-'));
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

  test('a throwing forge adapter is a fatal error: exit code 1, not usage code 2', async () => {
    const f = makeFixture();
    const throwingAdapter = {
      forge: 'github',
      repo: 'owner/repo',
      prList: async () => {
        throw new Error('forge unavailable');
      },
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
