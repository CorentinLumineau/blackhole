import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { commit, debt, git, METRIC, write } from './lib/improvement-loop/fixture-repo.ts';
import { entryOf, manifestOf } from './lib/improvement-loop/fixture.ts';
import type { LoopManifest } from './lib/improvement-loop/manifest.ts';
import { runGit, withTempGitRepo } from './lib/test-fixtures.ts';

const SCRIPT = path.resolve(import.meta.dir, 'improvement-loop-verify.ts');
/** A repo with a loop on 10 lines of debt, then a commit that claims 10 -> 7 and really reaches `actual`. */
const withClaim = (over: Partial<LoopManifest>, actual: number, fn: (repo: string, base: string, head: string) => void, extra: Record<string, string> = {}) =>
  withTempGitRepo('improvement-loop-verify-', async (repo) => {
    write(repo, 'metric.sh', METRIC);
    write(repo, 'debt.txt', debt(10));
    write(repo, '.blackhole/loops/debt.json', JSON.stringify(manifestOf(over)));
    for (const [file, text] of Object.entries(extra)) write(repo, file, text);
    const base = commit(repo, 'base');
    write(repo, 'debt.txt', debt(actual));
    write(repo, '.blackhole/metrics/debt.jsonl', `${JSON.stringify(entryOf())}\n`);
    fn(repo, base, commit(repo, 'improve'));
  });
const verify = (repo: string, ...args: string[]) => {
  const r = spawnSync('bun', ['run', SCRIPT, '--repo-root', repo, ...args], { encoding: 'utf8' });
  return { code: r.status, err: r.stderr, result: r.stdout ? JSON.parse(r.stdout) : null };
};

describe('improvement-loop-verify CLI', () => {
  test('passes a real improvement measured in clean worktrees, and leaves none behind', () =>
    withClaim({ guard_cmds: ['test -f debt.txt'], setup_cmd: 'test ! -f .runs' }, 7, (repo, base, head) => {
      write(repo, 'debt.txt', debt(50));
      const { code, result } = verify(repo, '--base', base, '--head', head);
      expect(result).toEqual({ ok: true, errors: [], gamed: [], rows: [{ loop: 'debt', before: 10, after: 7, delta: -3, verdict: 'pass' }] });
      expect(code).toBe(0);
      expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    }));

  test('fails a claim the head does not reproduce, and a red guard', () =>
    withClaim({ guard_cmds: ['false'] }, 9, (repo, base, head) => {
      const { code, result } = verify(repo, '--base', base, '--head', head);
      expect(code).toBe(1);
      expect(result.errors).toEqual(['debt: re-measured gain 1 is below min_delta 2', 'debt: guard `false` exited 1']);
      expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    }));

  const envelope = (over: Record<string, unknown>) =>
    `echo '${JSON.stringify({ metric_id: 'debt', commit_sha: 'f'.repeat(40), method_version: '1.0.0', value: 7, ...over })}'`;
  test.each([
    ['reports another commit', envelope({}), `metric_cmd measured ${'f'.repeat(40)} on base`],
    ['has no metric_id', envelope({ metric_id: undefined }), 'metric_cmd envelope on base needs metric_id'],
    ['prints a bare number', 'echo 7', 'metric_cmd envelope on base needs metric_id'],
    ['prints text', 'echo seven', 'metric_cmd printed no JSON envelope on base'],
    ['has a value that is not a number', envelope({ value: '7' }), 'metric_cmd envelope on base needs metric_id'],
  ])('fails a claim whose metric %s', (_name, metric, reason) =>
    withClaim({}, 7, (repo, base, head) => {
      const { code, result } = verify(repo, '--base', base, '--head', head);
      expect(result.errors.join('\n')).toContain(reason);
      expect(result.rows).toEqual([]);
      expect(code).toBe(1);
    }, { 'metric.sh': metric }));

  test('fails a claim whose setup_cmd fails, and says why', () =>
    withClaim({ setup_cmd: 'echo "no lockfile" >&2; exit 3' }, 7, (repo, base, head) => {
      const { code, result } = verify(repo, '--base', base, '--head', head);
      expect(result.errors.join('\n')).toContain('setup_cmd failed on base: no lockfile');
      expect(code).toBe(1);
    }));

  test('a guard that is killed, and so has no exit status, is red', () =>
    withClaim({ guard_cmds: ['kill -9 $$'] }, 7, (repo, base, head) => {
      const { code, result } = verify(repo, '--base', base, '--head', head);
      expect(result.errors.join('\n')).toContain('debt: guard `kill -9 $$` exited');
      expect(code).toBe(1);
    }));

  test('reads a gamed change from the real diff, renames and quoted paths included', () =>
    withClaim({}, 7, (repo, base) => {
      runGit(repo, ['mv', 'é.test.ts', 'moved.test.ts']);
      write(repo, 'moved.test.ts', ['const a = 1;', 'const b = 2;', 'const c = 3;', '// expect(a).toBe(1);', ''].join('\n'));
      const { code, result } = verify(repo, '--base', base, '--head', commit(repo, 'game'));
      expect(code).toBe(1);
      expect(result.gamed).toEqual([{ rule: 'assertion-removed', path: 'moved.test.ts', detail: '1 assertion line(s) removed' }]);
      expect(result.rows).toEqual([]);
    }, { 'é.test.ts': ['const a = 1;', 'const b = 2;', 'const c = 3;', 'expect(a).toBe(1);', ''].join('\n') }));

  test('takes the median of `runs` for a noisy metric', () =>
    withClaim({ runs: 3 }, 7, (repo, base, head) => {
      expect(verify(repo, '--base', base, '--head', head).result.rows).toMatchObject([{ before: 10, after: 7 }]);
    }, { noisy: '' }));

  test('measures from the merge-base, so a later commit on the target is not part of the change', () =>
    withClaim({}, 7, (repo, base, head) => {
      runGit(repo, ['checkout', '--quiet', '-b', 'target', base]);
      write(repo, 'metric.sh', `${METRIC}\n# newer`);
      const tip = commit(repo, 'target moves on');
      expect(verify(repo, '--base', tip, '--head', head).code).toBe(0);
    }));

  test('fails a rewritten ledger line and a body that disagrees with the ledger', () =>
    withClaim({}, 7, (repo, _base, head) => {
      write(repo, '.blackhole/metrics/debt.jsonl', `${JSON.stringify(entryOf({ after: 6 }))}\n`);
      const rewritten = commit(repo, 'rewrite');
      expect(verify(repo, '--base', head, '--head', rewritten).result.errors).toEqual(['debt: ledger history was rewritten; only append lines']);
      const body = path.join(repo, 'body.md');
      fs.writeFileSync(body, 'no table');
      expect(verify(repo, '--base', `${head}^`, '--head', head, '--body-file', body).result.errors).toEqual(['kept ledger line debt|10|7|-3 has no matching row in the PR body table']);
    }));

  test('a repo with no loops passes; bad arguments and an unknown revision exit 2', () =>
    withTempGitRepo('improvement-loop-verify-', async (repo) => {
      write(repo, 'a', 'a');
      commit(repo, 'only');
      expect(verify(repo, '--base', 'HEAD', '--head', 'HEAD')).toMatchObject({ code: 0, result: { ok: true, rows: [] } });
      expect(verify(repo, '--base', 'HEAD').code).toBe(2);
      expect(verify(repo, '--base', 'HEAD', '--head', 'HEAD', '--bogus', 'x').code).toBe(2);
      expect(verify(repo, '--base', 'nope', '--head', 'HEAD')).toMatchObject({ code: 2, result: null });
    }));

  test('rejects valueless or empty --repo-root without falling back to process.cwd()', () =>
    withTempGitRepo('improvement-loop-verify-', async (repo) => {
      write(repo, 'a', 'a');
      commit(repo, 'only');
      const runRaw = (...args: string[]) => {
        const r = spawnSync('bun', ['run', SCRIPT, ...args], { cwd: repo, encoding: 'utf8' });
        return { code: r.status, err: r.stderr, result: r.stdout ? JSON.parse(r.stdout) : null };
      };
      expect(runRaw('--base', 'HEAD', '--head', 'HEAD')).toMatchObject({ code: 0, result: { ok: true, rows: [] } });
      for (const argv of [
        ['--repo-root', '--base', 'HEAD', '--head', 'HEAD'],
        ['--base', 'HEAD', '--head', 'HEAD', '--repo-root'],
        ['--repo-root', '', '--base', 'HEAD', '--head', 'HEAD'],
        ['--repo-root', '   ', '--base', 'HEAD', '--head', 'HEAD'],
      ]) {
        expect(runRaw(...argv)).toMatchObject({ code: 2, result: null, err: expect.stringContaining('--repo-root') });
      }
    }));
});
