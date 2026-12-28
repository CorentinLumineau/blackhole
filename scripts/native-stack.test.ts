import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { withTempDir } from './lib/test-fixtures.ts';
import type { OpenPrSnapshot, SnapshotPr } from './lib/open-pr-snapshot.ts';
import { evaluateGuard } from './native-stack.ts';

const member = (number: number, position: number, extra: Partial<SnapshotPr> = {}): SnapshotPr => ({
  number,
  headRefName: `feat-${number}`,
  headSha: `sha${number}`,
  baseRefName: 'main',
  isFork: false,
  draft: false,
  createdAt: null,
  files: [],
  nativeStack: { number: 7, position, size: 3, bottom: 1 },
  ...extra,
});
const ok = (...prs: SnapshotPr[]): OpenPrSnapshot => ({ status: 'ok', prs, filesSource: 'refs' });
const stack = ok(member(1, 1), member(2, 2), member(3, 3), member(4, 1, { nativeStack: null }));

describe('evaluateGuard exit codes', () => {
  test('0: merge at the bottom, and any action on a PR outside a stack', () => {
    expect(evaluateGuard('merge', 1, stack).exit).toBe(0);
    for (const action of ['merge', 'retarget', 'parent'] as const) expect(evaluateGuard(action, 4, stack).exit).toBe(0);
  });

  test('1: merge above the bottom names the bottom PR; retarget of any member is refused', () => {
    const merge = evaluateGuard('merge', 3, stack);
    expect(merge.exit).toBe(1);
    expect(merge.message).toContain('#1');
    for (const pr of [1, 2, 3]) expect(evaluateGuard('retarget', pr, stack).exit).toBe(1);
  });

  test('1: parent is allowed only at the top', () => {
    expect(evaluateGuard('parent', 3, stack).exit).toBe(0);
    expect(evaluateGuard('parent', 2, stack).exit).toBe(1);
  });

  test('3: an unreadable snapshot or a PR missing from it cannot be decided', () => {
    expect(evaluateGuard('merge', 1, { status: 'unknown', reason: 'HTTP 403' }).exit).toBe(3);
    expect(evaluateGuard('merge', 99, stack).exit).toBe(3);
  });
});

describe('CLI', () => {
  const run = (args: string[], cwd?: string) =>
    Bun.spawnSync([process.execPath, 'run', path.join(import.meta.dir, 'native-stack.ts'), ...args], { cwd });

  test('2: an unknown subcommand, action or missing flag is a usage error', () => {
    expect(run([]).exitCode).toBe(2);
    expect(run(['guard', '--action', 'bogus', '--pr', '1', '--repo-slug', 'o/r', '--repo-root', '/x']).exitCode).toBe(2);
    expect(run(['guard', '--action', 'merge', '--pr', '1']).exitCode).toBe(2);
  });

  test('2: relative or empty --repo-root is a usage error instead of failing open', () => {
    for (const repoRoot of ['', 'relative/dir', '.']) {
      const r = run(['guard', '--action', 'merge', '--pr', '5', '--repo-slug', 'o/r', '--repo-root', repoRoot]);
      expect(r.exitCode).toBe(2);
      expect(r.stderr.toString()).toContain('Usage:');
    }
    const combined = run(['guard', '--action', 'merge', '--pr', '5', '--repo-slug', '', '--repo-root', 'relative/dir']);
    expect(combined.exitCode).toBe(2);
  });

  test('2: empty or malformed --repo-slug is a usage error regardless of stack API state', () => {
    for (const repoSlug of ['', 'owner', 'owner/', '/repo', 'a/b/c', 'owner/my repo', ' owner/repo']) {
      const r = run(['guard', '--action', 'merge', '--pr', '5', '--repo-slug', repoSlug, '--repo-root', '/x']);
      expect(r.exitCode).toBe(2);
      expect(r.stderr.toString()).toContain('Usage:');
    }
    withTempDir('native-stack-cli-', (root) => {
      fs.mkdirSync(path.join(root, '.blackhole'));
      fs.writeFileSync(path.join(root, '.blackhole', 'run-context.json'), JSON.stringify({ stack_api: { status: 'available', reason: null } }));
      const r = run(['guard', '--action', 'merge', '--pr', '1', '--repo-slug', 'not-a-slug', '--repo-root', root]);
      expect(r.exitCode).toBe(2);
    });
  });

  test('0: without a recorded available stack API the guard allows and reads nothing', () => {
    withTempDir('native-stack-cli-', (root) => {
      fs.mkdirSync(path.join(root, '.blackhole'));
      fs.writeFileSync(path.join(root, '.blackhole', 'run-context.json'), JSON.stringify({ stack_api: { status: 'unavailable', reason: null } }));
      const r = run(['guard', '--action', 'retarget', '--pr', '5', '--repo-slug', 'o/r', '--repo-root', root]);
      expect(r.exitCode).toBe(0);
      expect(r.stdout.toString()).toContain('allowed');
    });
  });

  test('3: a recorded available API whose forge read fails is could-not-decide, never allowed', () => {
    withTempDir('native-stack-cli-', (root) => {
      fs.mkdirSync(path.join(root, '.blackhole'));
      fs.writeFileSync(path.join(root, '.blackhole', 'run-context.json'), JSON.stringify({ stack_api: { status: 'available', reason: null } }));
      const r = Bun.spawnSync([process.execPath, 'run', path.join(import.meta.dir, 'native-stack.ts'), 'guard', '--action', 'merge', '--pr', '1', '--repo-slug', 'o/r', '--repo-root', root], {
        env: { ...process.env, PATH: '/nonexistent', GH_TOKEN: '', GITHUB_TOKEN: '' },
      });
      expect(r.exitCode).toBe(3);
    });
  });
});
