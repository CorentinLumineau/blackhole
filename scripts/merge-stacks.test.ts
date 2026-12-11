import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { merge_stacks, type MergeAsyncCall } from './lib/native-stack.ts';

const script = path.join(import.meta.dir, 'merge-stacks.ts');

describe('merge_stacks module', () => {
  test('sync advice needs no poll calls', () => {
    let calls = 0;
    const call: MergeAsyncCall = () => (calls++, { status: 0, stdout: '{}', stderr: '' });
    const r = merge_stacks({ repo: 'o/r', pr: 1, sha: 'f'.repeat(40), mergeMethod: 'squash', nativeStack: null, call });
    expect(r.transport).toBe('sync');
    expect(calls).toBe(0);
  });
});

describe('merge_stacks fold', () => {
  test('refuses to fold from a non-top native stack member and never calls the forge', () => {
    let calls = 0;
    const r = merge_stacks({
      repo: 'o/r',
      pr: 9,
      sha: 'f'.repeat(40),
      mergeMethod: 'squash',
      nativeStack: { number: 5, position: 1, size: 3, bottom: 9 },
      fold: true,
      dissolveCall: () => (calls++, { status: 0, stdout: '', stderr: '' }),
    });
    expect(r).toMatchObject({ transport: 'refused', status: 'refused' });
    expect(calls).toBe(0);
  });
});

describe('merge-stacks CLI', () => {
  const run = (stackApi: string | null, extra: string[] = []) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-stacks-'));
    const root = path.join(dir, 'repo');
    fs.mkdirSync(path.join(root, '.blackhole'), { recursive: true });
    if (stackApi !== null) fs.writeFileSync(path.join(root, '.blackhole', 'run-context.json'), JSON.stringify({ stack_api: { status: stackApi } }));
    const args = ['merge', '--repo-slug', 'owner/repo', '--pr', '9', '--sha', 'a'.repeat(40), '--merge-method', 'squash', '--repo-root', root, ...extra];
    return spawnSync('bun', ['run', script, ...args], { encoding: 'utf-8', env: { ...process.env, PATH: process.env.PATH } });
  };

  test('unknown stack API advises sync without forge I/O', () => {
    const r = run('unknown');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).transport).toBe('sync');
  });

  test('--fold is accepted and, outside a native stack, still advises sync', () => {
    const r = run('unknown', ['--fold']);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ transport: 'sync', status: 'advised' });
  });

  test('an unknown flag still exits 2', () => {
    const r = run('unknown', ['--folds']);
    expect(r.status).toBe(2);
  });

  test('missing flag exits 2', () => {
    const r = spawnSync('bun', ['run', script, 'merge', '--repo-slug', 'o/r'], { encoding: 'utf-8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Usage:');
  });
});