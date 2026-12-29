import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as ghCli from '../forge-adapter/cli.ts';
import type { GitRunner } from '../stack-merge.ts';
import { runGit, withTempDir } from '../test-fixtures.ts';
import type { RepairPlan } from './plan.ts';
import { applyOneRepair, handleReplayOutcome, repair, type RepairApplyContext } from './repair-cmd.ts';

const gitCommitFlags = ['-c', 'user.name=campaign', '-c', 'user.email=campaign@example.invalid', '-c', 'commit.gpgsign=false'];

const samplePlan: RepairPlan = {
  child: { issue: 2, pr: 20, branch: 'blackhole/issue-2', parentTipSha: 'a'.repeat(40) },
  commands: [],
  refusal: null,
};

describe('applyOneRepair', () => {
  test('skips git work and returns true when parent was folded into top PR', () => {
    const gitCalls: string[][] = [];
    const logs: string[] = [];
    const spy = spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m));
    try {
      const ctx: RepairApplyContext = {
        base: 'main',
        repoSlug: 'o/r',
        repoRoot: '/repo',
        campaignDir: '/repo/.blackhole',
        queue: { issues: {} },
        parentState: { state: 'closed', merged: false, foldedInto: 99 },
        acceptPatchIdChange: false,
        forge: 'github',
        git: (_r, args) => {
          gitCalls.push(args);
          return { ok: true, code: 0, stdout: '', stderr: '' };
        },
      };
      expect(applyOneRepair(samplePlan, ctx)).toBe(true);
      expect(gitCalls).toEqual([]);
      expect(logs.join('\n')).toContain('folded into #99');
    } finally {
      spy.mockRestore();
    }
  });

  test('fails closed when fetch fails or recorded tip is not an ancestor of child', () => {
    const errs: string[] = [];
    const spies = [
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
    ];
    try {
      const failingFetch: GitRunner = () => ({ ok: false, code: 1, stdout: '', stderr: 'net err' });
      const ctxBase: RepairApplyContext = {
        base: 'main',
        repoSlug: 'o/r',
        repoRoot: '/repo',
        campaignDir: '/repo/.blackhole',
        queue: { issues: {} },
        parentState: { state: 'closed', merged: true },
        acceptPatchIdChange: false,
        forge: 'github',
        git: failingFetch,
      };
      expect(applyOneRepair(samplePlan, ctxBase)).toBe(false);
      expect(errs.join('\n')).toContain('git fetch origin main failed');

      errs.length = 0;
      const nonAncestorGit: GitRunner = (_r, args) => {
        if (args[0] === 'fetch') return { ok: true, code: 0, stdout: '', stderr: '' };
        if (args[0] === 'rev-parse') return { ok: true, code: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
        return { ok: false, code: 1, stdout: '', stderr: '' };
      };
      expect(applyOneRepair(samplePlan, { ...ctxBase, git: nonAncestorGit })).toBe(false);
      expect(errs.join('\n')).toContain('is not an ancestor');
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe('repair', () => {
  test('handles empty children, --apply without --child-issue, dry run, and open/unreadable parent', () => {
    withTempDir('repair-cmd-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      const writeQ = (issues: Record<string, unknown>) => fs.writeFileSync(queuePath, JSON.stringify({ issues }));
      const baseFlags = { queue: queuePath, 'repo-root': dir, 'repo-slug': 'o/r', base: 'main', 'parent-issue': '1' };
      const spies = [
        spyOn(console, 'log').mockImplementation(() => {}),
        spyOn(console, 'error').mockImplementation(() => {}),
      ];
      try {
        writeQ({ '2': { status: 'ready', pr: 20 } });
        expect(repair(baseFlags, () => null)).toBe(0);

        writeQ({ '1': { pr: 10 }, '2': { status: 'ready', pr: 20, stacked_on: 1, parent_tip_sha: 'a'.repeat(40) } });
        expect(repair(baseFlags, () => null)).toBe(0);
        expect(repair({ ...baseFlags, apply: true }, () => null)).toBe(2);
        expect(repair({ ...baseFlags, apply: true, 'child-issue': '2' }, () => null)).toBe(1);
        expect(repair({ ...baseFlags, apply: true, 'child-issue': '2' }, () => ({ state: 'open' }))).toBe(1);

        writeQ({ '1': { pr: 10 }, '2': { status: 'ready', pr: 20, stacked_on: 1 } });
        expect(repair(baseFlags, () => null)).toBe(1);
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('reads run-context.json from campaignDir (not child worktree) to enforce nativeRetargetGuard', () => {
    withTempDir('repair-native-guard-', (dir) => {
      const campaignDir = path.join(dir, 'campaign', '.blackhole');
      const worktree = path.join(dir, 'child-worktree');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      const tip = 'a'.repeat(40);
      const queuePath = path.join(campaignDir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({ issues: { '1': { pr: 10 }, '2': { status: 'ready', pr: 20, stacked_on: 1, parent_tip_sha: tip } } }),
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
              stdout: JSON.stringify([{ number: 7, open: true, base: { ref: 'main' }, pull_requests: [{ number: 20, state: 'open', head: { ref: 'blackhole/issue-2', sha: 'b'.repeat(40) } }] }]),
              stderr: '',
              error: null,
            };
          }
          return { status: 0, stdout: JSON.stringify({ number: 20, base: { ref: 'main' } }), stderr: '', error: null };
        }),
      ];
      const git: GitRunner = (_r, args) => {
        if (args[0] === 'rev-parse') return { ok: true, code: 0, stdout: `${tip}\n`, stderr: '' };
        if (args[0] === 'diff') return { ok: true, code: 0, stdout: 'a.ts\n', stderr: '' };
        return { ok: true, code: 0, stdout: '', stderr: '' };
      };
      try {
        const code = repair(
          {
            queue: queuePath,
            'repo-root': worktree,
            'repo-slug': 'o/r',
            base: 'main',
            'parent-issue': '1',
            'child-issue': '2',
            'parent-state': 'merged',
            apply: true,
          },
          () => null,
          git,
        );
        expect(code).toBe(1);
        expect(ghCalls).toEqual(['GET repos/o/r/stacks']);
        expect(errs.join('\n')).toContain('native stack #7');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('--apply writes queue.json through installStateFile with an archive snapshot and clears stack edge', () => {
    withTempDir('repair-apply-archive-', (dir) => {
      const campaignDir = path.join(dir, 'campaign', '.blackhole');
      const worktree = path.join(dir, 'child-worktree');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      const tip = 'a'.repeat(40);
      const queuePath = path.join(campaignDir, 'queue.json');
      const initial = JSON.stringify({
        issues: {
          '1': { status: 'merged', pr: 10 },
          '2': { status: 'ready', pr: 20, stacked_on: 1, stacked_on_pr: 10, parent_branch: 'blackhole/issue-1', parent_tip_sha: tip },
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
            head: { ref: 'blackhole/issue-2', sha: 'b'.repeat(40) },
            base: { ref: 'main' },
          }),
          stderr: '',
          error: null,
        }),
      ];
      const git: GitRunner = (_r, args) => {
        if (args[0] === 'rev-parse') return { ok: true, code: 0, stdout: `${tip}\n`, stderr: '' };
        if (args[0] === 'diff') return { ok: true, code: 0, stdout: 'a.ts\n', stderr: '' };
        return { ok: true, code: 0, stdout: '', stderr: '' };
      };
      try {
        const code = repair(
          {
            queue: queuePath,
            'repo-root': worktree,
            'repo-slug': 'o/r',
            base: 'main',
            'parent-issue': '1',
            'child-issue': '2',
            'parent-state': 'merged',
            apply: true,
          },
          () => null,
          git,
        );
        expect(code).toBe(0);
        expect(JSON.parse(fs.readFileSync(queuePath, 'utf-8')).issues['2']).toMatchObject({
          stacked_on: null,
          stacked_on_pr: null,
          parent_branch: null,
          parent_tip_sha: null,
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
    withTempDir('repair-apply-stale-', (dir) => {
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
      const tip = 'a'.repeat(40);
      const initial = JSON.stringify({
        issues: {
          '1': { status: 'merged', pr: 10 },
          '2': { status: 'ready', pr: 20, stacked_on: 1, stacked_on_pr: 10, parent_branch: 'blackhole/issue-1', parent_tip_sha: tip },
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
            '1': { status: 'merged', pr: 10 },
            '2': { status: 'ready', pr: 20, stacked_on: 1, parent_tip_sha: tip },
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
            head: { ref: 'blackhole/issue-2', sha: 'b'.repeat(40) },
            base: { ref: 'main' },
          }),
          stderr: '',
          error: null,
        }),
      ];
      const git: GitRunner = (_r, args) => {
        if (args[0] === 'rev-parse') return { ok: true, code: 0, stdout: `${tip}\n`, stderr: '' };
        if (args[0] === 'diff') return { ok: true, code: 0, stdout: 'a.ts\n', stderr: '' };
        return { ok: true, code: 0, stdout: '', stderr: '' };
      };
      try {
        const code = repair(
          {
            queue: queuePath,
            'repo-root': worktree,
            'repo-slug': 'o/r',
            base: 'main',
            'parent-issue': '1',
            'child-issue': '2',
            'parent-state': 'merged',
            apply: true,
          },
          () => null,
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

  test('prefers child stacked_on_pr over parentIssue.pr when resolving parent state', () => {
    withTempDir('repair-parent-pr-precedence-', (dir) => {
      const campaignDir = path.join(dir, 'campaign', '.blackhole');
      const worktree = path.join(dir, 'child-worktree');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      const tip = 'a'.repeat(40);
      const queuePath = path.join(campaignDir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '1': { status: 'in_progress', pr: 150 },
            '2': { status: 'ready', pr: 20, stacked_on: 1, stacked_on_pr: 100, parent_tip_sha: tip },
          },
        }),
      );

      const queriedPrs: number[] = [];
      const logs: string[] = [];
      const errs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
        spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
        spyOn(ghCli, 'runGhApi').mockReturnValue({
          status: 0,
          stdout: JSON.stringify({
            number: 20,
            title: 'child',
            state: 'open',
            head: { ref: 'blackhole/issue-2', sha: 'b'.repeat(40) },
            base: { ref: 'main' },
          }),
          stderr: '',
          error: null,
        }),
      ];
      const git: GitRunner = (_r, args) => {
        if (args[0] === 'rev-parse') return { ok: true, code: 0, stdout: `${tip}\n`, stderr: '' };
        if (args[0] === 'diff') return { ok: true, code: 0, stdout: 'a.ts\n', stderr: '' };
        return { ok: true, code: 0, stdout: '', stderr: '' };
      };
      try {
        repair(
          {
            queue: queuePath,
            'repo-root': worktree,
            'repo-slug': 'o/r',
            base: 'main',
            'parent-issue': '1',
            'child-issue': '2',
            apply: true,
          },
          (_forge, _repo, pr) => {
            queriedPrs.push(pr);
            if (pr === 20) return { state: 'open', head: { ref: 'blackhole/issue-2', sha: 'b'.repeat(40) } };
            if (pr === 100) return { state: 'closed', merged: false, merged_at: null, head: { sha: tip } };
            if (pr === 150) return { state: 'open', merged: false, merged_at: null };
            return null;
          },
          git,
        );
        expect(queriedPrs).toContain(100);
        expect(queriedPrs).not.toContain(150);
        expect(logs.join('\n')).toContain('parent landing is "abandoned"');
        expect(errs.join('\n')).not.toContain('parent #1 is still open');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('falls back to parentIssue.pr when child has no stacked_on_pr', () => {
    withTempDir('repair-parent-pr-fallback-', (dir) => {
      const campaignDir = path.join(dir, 'campaign', '.blackhole');
      const worktree = path.join(dir, 'child-worktree');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.mkdirSync(worktree, { recursive: true });
      const tip = 'a'.repeat(40);
      const queuePath = path.join(campaignDir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '1': { status: 'merged', pr: 150 },
            '2': { status: 'ready', pr: 20, stacked_on: 1, parent_tip_sha: tip },
          },
        }),
      );

      const queriedPrs: number[] = [];
      const logs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
        spyOn(console, 'error').mockImplementation(() => {}),
        spyOn(ghCli, 'runGhApi').mockReturnValue({
          status: 0,
          stdout: JSON.stringify({
            number: 20,
            title: 'child',
            state: 'open',
            head: { ref: 'blackhole/issue-2', sha: 'b'.repeat(40) },
            base: { ref: 'main' },
          }),
          stderr: '',
          error: null,
        }),
      ];
      const git: GitRunner = (_r, args) => {
        if (args[0] === 'rev-parse') return { ok: true, code: 0, stdout: `${tip}\n`, stderr: '' };
        if (args[0] === 'diff') return { ok: true, code: 0, stdout: 'a.ts\n', stderr: '' };
        return { ok: true, code: 0, stdout: '', stderr: '' };
      };
      try {
        const code = repair(
          {
            queue: queuePath,
            'repo-root': worktree,
            'repo-slug': 'o/r',
            base: 'main',
            'parent-issue': '1',
            'child-issue': '2',
            apply: true,
          },
          (_forge, _repo, pr) => {
            queriedPrs.push(pr);
            if (pr === 20) return { state: 'open', head: { ref: 'blackhole/issue-2', sha: 'b'.repeat(40) } };
            if (pr === 150) return { state: 'closed', merged: true, merged_at: '2026-01-01T00:00:00Z', head: { sha: tip } };
            return null;
          },
          git,
        );
        expect(code).toBe(0);
        expect(queriedPrs).toContain(150);
        expect(logs.join('\n')).toContain('parent landing is "merge-commit"');
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });
});

describe('handleReplayOutcome', () => {
  test('handles conflict (including abandoned note), unsupported, refused, up-to-date, and merged', () => {
    const logs: string[] = [];
    const errs: string[] = [];
    const spies = [
      spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
      spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m)),
    ];
    const ctx: RepairApplyContext = {
      base: 'main',
      repoSlug: 'o/r',
      repoRoot: '/repo',
      campaignDir: '/repo/.blackhole',
      queue: { issues: {} },
      parentState: { state: 'closed', merged: true },
      acceptPatchIdChange: false,
      forge: 'github',
      git: (_r, args) =>
        args[0] === 'diff'
          ? { ok: true, code: 0, stdout: 'a.ts\nb.ts\n', stderr: '' }
          : { ok: true, code: 0, stdout: '', stderr: '' },
    };
    try {
      expect(
        handleReplayOutcome({ status: 'conflict', conflicts: ['x.ts'] }, samplePlan.child, 'abandoned', 'replay', 2, ctx),
      ).toBe(false);
      expect(errs.join('\n')).toContain('stack-parent-abandoned:#2');

      expect(
        handleReplayOutcome({ status: 'unsupported', reason: 'old git' }, samplePlan.child, 'rewrite', 'replay', 2, ctx),
      ).toBe(false);
      expect(
        handleReplayOutcome(
          { status: 'refused', code: 'unowned', reason: 'foreign' },
          samplePlan.child,
          'rewrite',
          'replay',
          2,
          ctx,
        ),
      ).toBe(false);
      expect(handleReplayOutcome({ status: 'up-to-date' }, samplePlan.child, 'rewrite', 'replay', 2, ctx)).toBe(true);
      expect(
        handleReplayOutcome(
          {
            status: 'merged',
            sha: 'deadbeef',
            parents: ['p1', 'p2'],
            expectedFiles: 2,
            observedFiles: 2,
            reviewCarry: true,
            pushed: true,
          },
          samplePlan.child,
          'rewrite',
          'replay',
          2,
          ctx,
        ),
      ).toBe(true);
      expect(logs.join('\n')).toContain('review_carry: true');
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
