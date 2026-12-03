import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const script = path.join(import.meta.dir, 'stack-native.ts');

// A `gh` that records every invocation and fails, so a REST call from the CLI shows up as a log line.
const runCli = (stackApi: string, extra: string[] = []) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-native-'));
  const log = path.join(dir, 'gh.log');
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\necho "$@" >> "${log}"\necho 'gh: boom (HTTP 500)' >&2\nexit 1\n`, { mode: 0o755 });
  const r = spawnSync(
    'bun',
    ['run', script, '--repo-slug', 'owner/repo', '--child-pr', '11', '--parent-pr', '10', '--target-branch', 'main', '--stack-api', stackApi, ...extra],
    { encoding: 'utf-8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } },
  );
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf-8') : '';
  return { r, calls };
};

describe('stack-native CLI', () => {
  test.each(['unknown', 'unavailable'])('--stack-api %s prints manual, exits 0 and makes no REST call', (status) => {
    const { r, calls } = runCli(status);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.action).toBe('manual');
    expect(out.attempts).toBe(0);
    expect(out.reason).toContain(status);
    expect(calls).toBe('');
  });

  test('--stack-api available with an unreadable forge is still manual and exit 0', () => {
    const { r } = runCli('available');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).action).toBe('manual');
  });

  test('a missing required flag exits non-zero', () => {
    const r = spawnSync('bun', ['run', script, '--repo-slug', 'owner/repo'], { encoding: 'utf-8' });
    expect(r.status).not.toBe(0);
  });
});
