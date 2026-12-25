import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as ghCli from '../forge-adapter/cli.ts';
import type { GitRunner } from '../stack-merge.ts';
import { withTempDir } from '../test-fixtures.ts';
import type { StackedChild } from './plan.ts';
import { handleRestackOutcome, restack, restoreBaseAfterPushRejected } from './restack-cmd.ts';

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
      restoreBaseAfterPushRejected(sampleChild, 'p', 'p', 'o/r', 'github', '/repo');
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
      restoreBaseAfterPushRejected(sampleChild, 'p', null, 'o/r', 'github', '/repo');
      expect(errs.join('\n')).toContain('could not be read');

      errs.length = 0;
      restoreBaseAfterPushRejected(sampleChild, 'p', 'main', 'o/r', 'github', '/repo');
      expect(errs.join('\n')).toContain('set it to main by hand');
    } finally {
      for (const s of spies) s.mockRestore();
    }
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
});
