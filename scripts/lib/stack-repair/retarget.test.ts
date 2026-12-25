import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as ghCli from '../forge-adapter/cli.ts';
import { withTempDir } from '../test-fixtures.ts';
import type { StackedChild } from './plan.ts';
import {
  ciRetriggerNotice,
  nativeRetargetGuard,
  printCiRetrigger,
  retargetAndVerify,
  squashMergeWarning,
  verifyChildFileCount,
  verifyPublishedReplay,
  verifyRetarget,
} from './retarget.ts';

const sampleChild: StackedChild = {
  issue: 42,
  pr: 420,
  branch: 'blackhole/issue-42',
  parentTipSha: 'a'.repeat(40),
};

describe('verifyRetarget, verifyChildFileCount & verifyPublishedReplay', () => {
  test('verifyRetarget trims whitespace and reports mismatch', () => {
    expect(verifyRetarget('main\n', 'main')).toEqual({ ok: true, reason: 'base.ref == main' });
    expect(verifyRetarget('other', 'main').ok).toBe(false);
  });

  test('verifyChildFileCount compares expected vs observed counts', () => {
    expect(verifyChildFileCount(3, 3).ok).toBe(true);
    expect(verifyChildFileCount(3, 7).reason).toContain('is 7, expected 3');
  });

  test('verifyPublishedReplay queries three-dot git diff against the published sha', () => {
    const verdict = verifyPublishedReplay('/repo', 'origin/main', 'deadbeef', 2, () => ({
      ok: true,
      code: 0,
      stdout: 'a.ts\nb.ts\n',
      stderr: '',
    }));
    expect(verdict.ok).toBe(true);
  });
});

describe('squashMergeWarning', () => {
  test('covers lossless, unknown, merge-commit escape hatch, and squash-only repos', () => {
    expect(squashMergeWarning({ allow_squash_merge: false })).toBeNull();
    expect(squashMergeWarning({})).toContain('did not report');
    expect(squashMergeWarning({ allow_squash_merge: true, allow_merge_commit: true })).toContain('avoids the whole problem');
    expect(squashMergeWarning({ allow_squash_merge: true, allow_merge_commits: true })).toContain('avoids the whole problem');
    expect(squashMergeWarning({ allow_squash_merge: true, allow_merge_commit: false })).toContain('mandatory');
  });
});

describe('nativeRetargetGuard & retargetAndVerify', () => {
  test('allows retarget when stack_api is not available or forge is not github', () => {
    withTempDir('retarget-guard-', (dir) => {
      expect(nativeRetargetGuard(dir)('github', 'o/r', 420)).toEqual({ allowed: true });
      fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ stack_api: { status: 'available', reason: null } }));
      expect(nativeRetargetGuard(dir)('gitea', 'o/r', 420)).toEqual({ allowed: true });
    });
  });

  test('refuses retarget when custom guard rejects or forge is unsupported', () => {
    const errs: string[] = [];
    const spy = spyOn(console, 'error').mockImplementation((m: string) => void errs.push(m));
    try {
      expect(retargetAndVerify(sampleChild, 'main', 'o/r', 'github', '/work', () => ({ allowed: false, reason: 'native stack #3' }))).toBe(false);
      expect(errs.join('\n')).toContain('native stack #3');
      expect(retargetAndVerify(sampleChild, 'main', 'o/r', 'gitlab' as never, '/work', () => ({ allowed: true }))).toBe(false);
      expect(errs.join('\n')).toContain('no retarget channel for forge "gitlab"');
    } finally {
      spy.mockRestore();
    }
  });

  test('succeeds on GitHub when PATCH and read-back base match', () => {
    const logs: string[] = [];
    const spies = [
      spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
      spyOn(ghCli, 'runGhApi').mockImplementation((method: string) => ({
        status: 0,
        stdout: JSON.stringify(
          method === 'PATCH'
            ? { number: 420 }
            : { number: 420, state: 'open', head: { ref: 'blackhole/issue-42', sha: 'abc' }, base: { ref: 'main' } },
        ),
        stderr: '',
        error: null,
      })),
    ];
    try {
      expect(retargetAndVerify(sampleChild, 'main', 'o/r', 'github', '/work', () => ({ allowed: true }))).toBe(true);
      expect(logs).toEqual(['#42: retarget — base.ref == main']);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe('ciRetriggerNotice & printCiRetrigger', () => {
  test('returns null on github and prints notice on gitea', () => {
    expect(ciRetriggerNotice('github', sampleChild, 'main', 'replay', 'abc')).toBeNull();
    expect(ciRetriggerNotice('gitea', sampleChild, 'main', 'retarget-only', null)).toContain('with no push');
    expect(ciRetriggerNotice('gitea', sampleChild, 'main', 'replay', 'abc123')).toContain('pushed abc123');

    const logs: string[] = [];
    const spy = spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m));
    try {
      printCiRetrigger('github', sampleChild, 'main', 'replay', 'abc');
      expect(logs).toEqual([]);
      printCiRetrigger('gitea', sampleChild, 'main', 'replay', 'abc');
      expect(logs).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});
