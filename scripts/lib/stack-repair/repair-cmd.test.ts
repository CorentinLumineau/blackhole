import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as ghCli from '../forge-adapter/cli.ts';
import type { GitRunner } from '../stack-merge.ts';
import { withTempDir } from '../test-fixtures.ts';
import type { RepairPlan } from './plan.ts';
import { applyOneRepair, handleReplayOutcome, repair, type RepairApplyContext } from './repair-cmd.ts';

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
