import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { runMergedBranchCleanup, UsageError } from './merged-branch-cleanup.ts';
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

describe('merged-branch-cleanup CLI', () => {
  test('rejects unknown flags and invalid lane names with UsageError', async () => {
    await expect(runMergedBranchCleanup(['--bogus'], { adapter: stubAdapter([], []) })).rejects.toThrow(UsageError);
    await expect(runMergedBranchCleanup(['--lane', 'INVALID LANE!'], { adapter: stubAdapter([], []) })).rejects.toThrow(UsageError);
    await expect(runMergedBranchCleanup(['--campaign-dir'], { adapter: stubAdapter([], []) })).rejects.toThrow(UsageError);
  });

  test('executes end-to-end against a real git repo + worktree + bare remote', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merged-cleanup-cli-'));
    try {
      const bare = path.join(tmp, 'remote.git');
      const repo = path.join(tmp, 'repo');
      const wt = path.join(tmp, 'wt-55');
      const run = (cwd: string, args: string[]) => {
        const res = spawnSync('git', args, { cwd, encoding: 'utf-8' });
        if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
        return res.stdout.trim();
      };

      run(tmp, ['init', '--bare', bare]);
      run(tmp, ['init', '-b', 'main', repo]);
      run(repo, ['config', 'user.email', 'test@example.com']);
      run(repo, ['config', 'user.name', 'Test']);
      fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
      run(repo, ['add', 'README.md']);
      run(repo, ['commit', '-m', 'init']);
      run(repo, ['remote', 'add', 'origin', bare]);
      run(repo, ['push', 'origin', 'main']);

      run(repo, ['worktree', 'add', '--no-track', '-b', 'blackhole/issue-55', wt, 'main']);
      fs.writeFileSync(path.join(wt, 'work.txt'), 'done\n');
      run(wt, ['add', 'work.txt']);
      run(wt, ['commit', '-m', 'feat: work']);
      const tipSha = run(wt, ['rev-parse', 'HEAD']);
      run(wt, ['push', 'origin', 'blackhole/issue-55:refs/heads/blackhole/issue-55']);

      const campaignDir = path.join(repo, '.blackhole');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'owner/repo', forge: 'github' }));

      const report = await runMergedBranchCleanup(
        ['--campaign-dir', campaignDir, '--repo-root', repo],
        { adapter: stubAdapter([], [makePr({ headRefOid: tipSha })]) },
      );

      expect(report.cleaned).toBe(1);
      expect(report.failed).toBe(0);
      expect(fs.existsSync(wt)).toBe(false);
      expect(run(repo, ['branch', '--list', 'blackhole/issue-55'])).toBe('');
      expect(run(repo, ['ls-remote', '--heads', 'origin', 'refs/heads/blackhole/issue-55'])).toBe('');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
