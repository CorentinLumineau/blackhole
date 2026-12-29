import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as ghCli from '../forge-adapter/cli.ts';
import type { GitRunner } from '../stack-merge.ts';
import { runGit, withTempDir } from '../test-fixtures.ts';
import type { StackedChild } from './plan.ts';
import { handleRestackOutcome, restack, restoreBaseAfterPushRejected } from './restack-cmd.ts';

const gitCommitFlags = ['-c', 'user.name=campaign', '-c', 'user.email=campaign@example.invalid', '-c', 'commit.gpgsign=false'];

const sampleChild: StackedChild = {
  issue: 2,
  pr: 42,
  branch: 'blackhole/issue-2',
  parentTipSha: 'a'.repeat(40),
};

describe('restoreBaseAfterPushRejected', () => {
  test('is a no-op when previousBase already equals parentBranch', () => {
    const errs: string[] = [];
    const spy = spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m));
    try {
      restoreBaseAfterPushRejected(sampleChild, 'p', 'p', 'o/r', 'github', '/repo', '/repo/.blackhole');
      expect(errs).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test('reports guidance when previousBase was null or cannot be restored', () => {
    const errs: string[] = [];
    const spies = [
      spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
      spyOn(ghCli, 'runGhApi').mockReturnValue({ status: 1, stdout: '', stderr: 'HTTP 422', error: null }),
    ];
    try {
      restoreBaseAfterPushRejected(sampleChild, 'p', null, 'o/r', 'github', '/repo', '/repo/.blackhole');
      expect(errs.join('\n')).toContain('could not be read');

      errs.length = 0;
      restoreBaseAfterPushRejected(sampleChild, 'p', 'main', 'o/r', 'github', '/repo', '/repo/.blackhole');
      expect(errs.join('\n')).toContain('set it to main by hand');
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  test('reads run-context.json from campaignDir rather than worktree when restoring base', () => {
    withTempDir('restack-restore-guard-', (dir) => {
      const campaignDir = path.join(dir, 'campaign', '.blackhole');
      const worktree = path.join(dir, 'child-worktree');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'run-context.json'), JSON.stringify({ stack_api: { status: 'available', reason: null } }));

      const ghCalls: string[] = [];
      const errs: string[] = [];
      const spies = [
        spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
        spyOn(ghCli, 'runGhApi').mockImplementation((method: string, endpoint: string) => {
          ghCalls.push(`${method} ${endpoint.split('?')[0]}`);
          if (endpoint.includes('/stacks')) {
            return {
              status: 0,
              stdout: JSON.stringify([{ number: 9, open: true, base: { ref: 'main' }, pull_requests: [{ number: 42, state: 'open', head: { ref: 'blackhole/issue-2', sha: 'b'.repeat(40) } }] }]),
              stderr: '',
              error: null,
            };
          }
          return { status: 0, stdout: JSON.stringify({ number: 42, base: { ref: 'main' } }), stderr: '', error: null };
        }),
      ];
      try {
        restoreBaseAfterPushRejected(sampleChild, 'p', 'main', 'o/r', 'github', worktree, campaignDir);
        expect(ghCalls).toEqual(['GET repos/o/r/stacks']);
        expect(errs.join('\n')).toContain('native stack #9');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });
});

describe('handleRestackOutcome', () => {
  const noopGit: GitRunner = () => ({ ok: true, code: 0, stdout: '', stderr: '' });

  test('handles conflict, unsupported, refused, merged, and up-to-date statuses', () => {
    const logs: string[] = [];
    const errs: string[] = [];
    const spies = [
      spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
      spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
    ];
    let retargetCalls = 0;
    const baseCtx = {
      child: sampleChild,
      parentBranch: 'p',
      previousBase: 'main',
      repoSlug: 'o/r',
      forge: 'github' as const,
      repoRoot: '/repo',
      campaignDir: '/repo/.blackhole',
      git: noopGit,
      retarget: () => {
        retargetCalls++;
        return true;
      },
    };
    try {
      expect(handleRestackOutcome({ status: 'conflict', conflicts: ['a.ts'] }, baseCtx)).toBe(false);
      expect(retargetCalls).toBe(1);
      expect(errs.join('\n')).toContain('restack conflict in: a.ts');

      expect(handleRestackOutcome({ status: 'unsupported', reason: 'old git' }, baseCtx)).toBe(false);
      expect(handleRestackOutcome({ status: 'refused', code: 'unowned', reason: 'not ours' }, baseCtx)).toBe(false);
      expect(handleRestackOutcome({ status: 'merged', sha: 'deadbeef', pushed: true }, baseCtx)).toBe(true);
      expect(logs.join('\n')).toContain('restacked onto p with deadbeef');

      expect(handleRestackOutcome({ status: 'up-to-date' }, baseCtx)).toBe(true);
      expect(retargetCalls).toBe(2);
      expect(handleRestackOutcome({ status: 'up-to-date' }, { ...baseCtx, retarget: () => false })).toBe(false);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe('restack', () => {
  test('handles dry-run, absent queue issue, and child without PR', () => {
    withTempDir('restack-cmd-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '1': { status: 'in-flight', pr: 10 },
            '2': { status: 'ready', pr: 20 },
            '3': { status: 'ready', pr: null },
          },
        }),
      );
      const spies = [
        spyOn(console, 'log').mockImplementation(() => {}),
        spyOn(console, 'error').mockImplementation(() => {}),
      ];
      try {
        expect(
          restack({ queue: queuePath, 'repo-root': dir, 'repo-slug': 'o/r', 'child-issue': '2', 'parent-issue': '1' }),
        ).toBe(0);
        expect(
          restack({ queue: queuePath, 'repo-root': dir, 'repo-slug': 'o/r', 'child-issue': '99', 'parent-issue': '1' }),
        ).toBe(1);
        expect(
          restack({ queue: queuePath, 'repo-root': dir, 'repo-slug': 'o/r', 'child-issue': '3', 'parent-issue': '1' }),
        ).toBe(1);
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('reads run-context.json from campaignDir (not child worktree) to enforce nativeRetargetGuard', () => {
    withTempDir('restack-native-guard-', (dir) => {
      const campaignDir = path.join(dir, 'campaign', '.blackhole');
      const worktree = path.join(dir, 'child-worktree');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      const parentHead = 'a'.repeat(40);
      const childHead = 'b'.repeat(40);
      const queuePath = path.join(campaignDir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '1': { status: 'in-flight', pr: 10 },
            '2': { status: 'ready', pr: 20 },
          },
        }),
      );
      fs.writeFileSync(path.join(campaignDir, 'run-context.json'), JSON.stringify({ stack_api: { status: 'available', reason: null } }));

      const ghCalls: string[] = [];
      const errs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation(() => {}),
        spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
        spyOn(ghCli, 'runGhApi').mockImplementation((method: string, endpoint: string) => {
          ghCalls.push(`${method} ${endpoint.split('?')[0]}`);
          if (endpoint.includes('/stacks')) {
            return {
              status: 0,
              stdout: JSON.stringify([{ number: 11, open: true, base: { ref: 'main' }, pull_requests: [{ number: 20, state: 'open', head: { ref: 'blackhole/issue-2', sha: childHead } }] }]),
              stderr: '',
              error: null,
            };
          }
          return { status: 0, stdout: JSON.stringify({ number: 20, base: { ref: 'blackhole/issue-1' } }), stderr: '', error: null };
        }),
      ];
      const git: GitRunner = (_r, args) => {
        if (args[0] === 'merge-tree' && args.includes('-h')) return { ok: true, code: 0, stdout: '--merge-base', stderr: '' };
        if (args[0] === 'rev-parse') {
          const ref = args[args.length - 1]!.replace(/\^\{commit\}$/, '');
          if (ref === 'origin/blackhole/issue-1' || ref === parentHead) return { ok: true, code: 0, stdout: `${parentHead}\n`, stderr: '' };
          return { ok: true, code: 0, stdout: `${childHead}\n`, stderr: '' };
        }
        if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
          // parentHead is ancestor of childHead (up-to-date), childHead is NOT ancestor of parentHead (no cycle)
          const ok = args[2] === parentHead && args[3] === childHead;
          return { ok, code: ok ? 0 : 1, stdout: '', stderr: '' };
        }
        return { ok: true, code: 0, stdout: '', stderr: '' };
      };
      const fetchRow = (_forge: unknown, _repo: string, pr: number) =>
        pr === 10 ? { state: 'open', headRefName: 'blackhole/issue-1' } : { state: 'open', headRefName: 'blackhole/issue-2', baseRefName: 'main' };
      try {
        const code = restack(
          { queue: queuePath, 'repo-root': worktree, 'repo-slug': 'o/r', 'child-issue': '2', 'parent-issue': '1', apply: true },
          fetchRow as never,
          git,
        );
        expect(code).toBe(1);
        expect(ghCalls).toEqual(['GET repos/o/r/stacks']);
        expect(errs.join('\n')).toContain('native stack #11');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('--apply writes queue.json through installStateFile with an archive snapshot', () => {
    withTempDir('restack-apply-archive-', (dir) => {
      const campaignDir = path.join(dir, 'campaign', '.blackhole');
      const worktree = path.join(dir, 'child-worktree');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      const parentHead = 'a'.repeat(40);
      const childHead = 'b'.repeat(40);
      const queuePath = path.join(campaignDir, 'queue.json');
      const initial = JSON.stringify({
        issues: {
          '1': { status: 'in-flight', pr: 10 },
          '2': { status: 'ready', pr: 20 },
        },
      });
      fs.writeFileSync(queuePath, initial);

      const spies = [
        spyOn(console, 'log').mockImplementation(() => {}),
        spyOn(console, 'error').mockImplementation(() => {}),
        spyOn(ghCli, 'runGhApi').mockReturnValue({
          status: 0,
          stdout: JSON.stringify({
            number: 20,
            title: 'child',
            state: 'open',
            head: { ref: 'blackhole/issue-2', sha: childHead },
            base: { ref: 'blackhole/issue-1' },
          }),
          stderr: '',
          error: null,
        }),
      ];
      const git: GitRunner = (_r, args) => {
        if (args[0] === 'merge-tree' && args.includes('-h')) return { ok: true, code: 0, stdout: '--merge-base', stderr: '' };
        if (args[0] === 'rev-parse') {
          const ref = args[args.length - 1]!.replace(/\^\{commit\}$/, '');
          if (ref === 'origin/blackhole/issue-1' || ref === parentHead) return { ok: true, code: 0, stdout: `${parentHead}\n`, stderr: '' };
          return { ok: true, code: 0, stdout: `${childHead}\n`, stderr: '' };
        }
        if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
          const ok = args[2] === parentHead && args[3] === childHead;
          return { ok, code: ok ? 0 : 1, stdout: '', stderr: '' };
        }
        return { ok: true, code: 0, stdout: '', stderr: '' };
      };
      const fetchRow = (_forge: unknown, _repo: string, pr: number) =>
        pr === 10 ? { state: 'open', headRefName: 'blackhole/issue-1' } : { state: 'open', headRefName: 'blackhole/issue-2', baseRefName: 'main' };
      try {
        const code = restack(
          { queue: queuePath, 'repo-root': worktree, 'repo-slug': 'o/r', 'child-issue': '2', 'parent-issue': '1', apply: true },
          fetchRow as never,
          git,
        );
        expect(code).toBe(0);
        expect(JSON.parse(fs.readFileSync(queuePath, 'utf-8')).issues['2']).toMatchObject({
          stacked_on: 1,
          stacked_on_pr: 10,
          parent_branch: 'blackhole/issue-1',
          parent_tip_sha: parentHead,
        });
        const archiveDir = path.join(campaignDir, 'archive');
        const snaps = fs.readdirSync(archiveDir).filter((name) => /^queue-.*\.json$/.test(name));
        expect(snaps).toHaveLength(1);
        expect(fs.readFileSync(path.join(archiveDir, snaps[0]!), 'utf-8')).toBe(initial);
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('--apply fails and leaves queue.json unchanged when installStateFile refuses a stale tracked .blackhole checkout', () => {
    withTempDir('restack-apply-stale-', (dir) => {
      const origin = path.join(dir, 'origin.git');
      const repo = path.join(dir, 'repo');
      const other = path.join(dir, 'other');
      const worktree = path.join(dir, 'child-worktree');
      fs.mkdirSync(origin, { recursive: true });
      fs.mkdirSync(repo, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      runGit(origin, ['init', '-q', '--bare', '-b', 'main']);
      runGit(repo, ['init', '-q', '-b', 'main']);
      runGit(repo, ['remote', 'add', 'origin', origin]);
      const stateDir = path.join(repo, '.blackhole');
      const queuePath = path.join(stateDir, 'queue.json');
      const parentHead = 'a'.repeat(40);
      const childHead = 'b'.repeat(40);
      const initial = JSON.stringify({
        issues: {
          '1': { status: 'in-flight', pr: 10 },
          '2': { status: 'ready', pr: 20 },
        },
      });
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(queuePath, initial);
      runGit(repo, ['add', '.blackhole']);
      runGit(repo, [...gitCommitFlags, 'commit', '-q', '-m', 'track state']);
      runGit(repo, ['push', '-q', 'origin', 'main']);

      runGit(dir, ['clone', '-q', origin, other]);
      fs.writeFileSync(
        path.join(other, '.blackhole', 'queue.json'),
        JSON.stringify({
          issues: {
            '1': { status: 'in-flight', pr: 10 },
            '2': { status: 'ready', pr: 20 },
            '3': { status: 'ready' },
          },
        }),
      );
      runGit(other, [...gitCommitFlags, 'commit', '-q', '-am', 'advance state']);
      runGit(other, ['push', '-q', 'origin', 'main']);

      const errs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation(() => {}),
        spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
        spyOn(ghCli, 'runGhApi').mockReturnValue({
          status: 0,
          stdout: JSON.stringify({
            number: 20,
            title: 'child',
            state: 'open',
            head: { ref: 'blackhole/issue-2', sha: childHead },
            base: { ref: 'blackhole/issue-1' },
          }),
          stderr: '',
          error: null,
        }),
      ];
      const git: GitRunner = (_r, args) => {
        if (args[0] === 'merge-tree' && args.includes('-h')) return { ok: true, code: 0, stdout: '--merge-base', stderr: '' };
        if (args[0] === 'rev-parse') {
          const ref = args[args.length - 1]!.replace(/\^\{commit\}$/, '');
          if (ref === 'origin/blackhole/issue-1' || ref === parentHead) return { ok: true, code: 0, stdout: `${parentHead}\n`, stderr: '' };
          return { ok: true, code: 0, stdout: `${childHead}\n`, stderr: '' };
        }
        if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
          const ok = args[2] === parentHead && args[3] === childHead;
          return { ok, code: ok ? 0 : 1, stdout: '', stderr: '' };
        }
        return { ok: true, code: 0, stdout: '', stderr: '' };
      };
      const fetchRow = (_forge: unknown, _repo: string, pr: number) =>
        pr === 10 ? { state: 'open', headRefName: 'blackhole/issue-1' } : { state: 'open', headRefName: 'blackhole/issue-2', baseRefName: 'main' };
      try {
        const code = restack(
          { queue: queuePath, 'repo-root': worktree, 'repo-slug': 'o/r', 'child-issue': '2', 'parent-issue': '1', apply: true },
          fetchRow as never,
          git,
        );
        expect(code).toBe(1);
        expect(fs.readFileSync(queuePath, 'utf-8')).toBe(initial);
        expect(errs.join('\n')).toContain('state-write-guard refused install:');
        expect(errs.join('\n')).toContain('behind origin/main');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });
});
