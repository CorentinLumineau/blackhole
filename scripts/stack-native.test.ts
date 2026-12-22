import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { IS_WINDOWS, withTempDir } from './lib/test-fixtures.ts';

const script = path.join(import.meta.dir, 'stack-native.ts');

// A `gh` that records every invocation and fails, so a REST call from the CLI shows up as a log line.
// The stack API status comes from the run-context.json under the repo root, as in production.
const runCli = (stackApi: string | null, args?: string[]) =>
  withTempDir('stack-native-', (dir) => {
    const log = path.join(dir, 'gh.log');
    fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\necho "$@" >> "${log}"\necho 'gh: boom (HTTP 500)' >&2\nexit 1\n`, { mode: 0o755 });
    const root = path.join(dir, 'repo');
    fs.mkdirSync(path.join(root, '.blackhole'), { recursive: true });
    if (stackApi !== null) fs.writeFileSync(path.join(root, '.blackhole', 'run-context.json'), JSON.stringify({ stack_api: { status: stackApi } }));
    const argv = args ?? ['--repo-slug', 'owner/repo', '--child-pr', '11', '--parent-pr', '10', '--target-branch', 'main', '--repo-root', root];
    const r = spawnSync('bun', ['run', script, ...argv], { encoding: 'utf-8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf-8') : '';
    return { r, calls };
  });

// POSIX-only: uses a #!/bin/sh gh stub on PATH (Windows runners resolve real gh.exe instead of .cmd shims).
describe.skipIf(IS_WINDOWS)('stack-native CLI', () => {
  test.each(['unknown', 'unavailable', null])('recorded stack API %s prints manual, exits 0 and makes no REST call', (status) => {
    const { r, calls } = runCli(status);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.action).toBe('manual');
    expect(out.attempts).toBe(0);
    expect(out.reason).toContain(status ?? 'unknown');
    expect(calls).toBe('');
  });

  test('a recorded available API with an unreadable forge is still manual, exit 0, and gh was attempted', () => {
    const { r, calls } = runCli('available');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).action).toBe('manual');
    expect(calls).toContain('api');
  });

  test.each([
    ['a missing required flag', ['--repo-slug', 'owner/repo'], 'stack-native: missing required flag --target-branch'],
    ['a non-integer --child-pr', ['--repo-slug', 'owner/repo', '--child-pr', 'x', '--parent-pr', '10', '--target-branch', 'main'], 'stack-native: --child-pr must be a positive integer, got "x"'],
    ['an unknown flag', ['--repo-slug', 'owner/repo', '--child-pr', '11', '--parent-pr', '10', '--target-branch', 'main', '--stack-api', 'available'], ''],
  ])('%s exits 2 with usage text', (_name, args, reason) => {
    const { r } = runCli('available', args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(reason);
    expect(r.stderr).toContain('Usage:');
  });
});
