import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type { ForgeState } from './lib/e2e/fake-forge.ts';
import { merge_stacks, type MergeAsyncCall } from './lib/native-stack.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const script = path.join(import.meta.dir, 'merge-stacks.ts');
const shimDir = path.resolve(import.meta.dir, '..', 'e2e', 'bin');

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
  const SHA_BOTTOM = 'a'.repeat(40);
  const SHA_TOP = 'b'.repeat(40);

  const stackedForge = (overrides: Partial<ForgeState> = {}): ForgeState => ({
    repo: 'owner/repo',
    issues: [],
    prs: [
      {
        number: 9,
        title: 'Bottom PR',
        head: { ref: 'feat-bottom', sha: SHA_BOTTOM, repo: { full_name: 'owner/repo' } },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
      },
      {
        number: 10,
        title: 'Top PR',
        head: { ref: 'feat-top', sha: SHA_TOP, repo: { full_name: 'owner/repo' } },
        base: { ref: 'feat-bottom', repo: { full_name: 'owner/repo' } },
      },
    ],
    prFiles: { '9': ['src/a.ts'], '10': ['src/b.ts'] },
    stacks: [
      {
        number: 1,
        open: true,
        base: { ref: 'main' },
        pull_requests: [
          { number: 9, state: 'open', head: { ref: 'feat-bottom', sha: SHA_BOTTOM } },
          { number: 10, state: 'open', head: { ref: 'feat-top', sha: SHA_TOP } },
        ],
      },
    ],
    ...overrides,
  });

  const run = (
    stackApi: string | null,
    opts: { pr?: number; sha?: string; forge?: ForgeState; extra?: string[]; config?: string } = {},
  ) => {
    return withTempDir('merge-stacks-', (dir) => {
      const root = path.join(dir, 'repo');
      fs.mkdirSync(path.join(root, '.blackhole'), { recursive: true });
      if (stackApi !== null) {
        fs.writeFileSync(path.join(root, '.blackhole', 'run-context.json'), JSON.stringify({ stack_api: { status: stackApi } }));
      }
      if (opts.config !== undefined) fs.writeFileSync(path.join(root, '.blackhole', 'config.json'), opts.config);
      const env: Record<string, string | undefined> = { ...process.env };
      const logPath = path.join(dir, 'forge.jsonl');
      if (opts.forge) {
        const statePath = path.join(dir, 'forge.json');
        fs.writeFileSync(statePath, JSON.stringify(opts.forge));
        env.PATH = `${shimDir}${path.delimiter}${process.env.PATH ?? ''}`;
        env.E2E_FORGE_STATE = statePath;
        env.E2E_FORGE_LOG = logPath;
      }
      const args = [
        'merge',
        '--repo-slug',
        'owner/repo',
        '--pr',
        String(opts.pr ?? 9),
        '--sha',
        opts.sha ?? SHA_BOTTOM,
        '--merge-method',
        'squash',
        '--repo-root',
        root,
        ...(opts.extra ?? []),
      ];
      const { status, stdout, stderr } = spawnSync('bun', ['run', script, ...args], { encoding: 'utf-8', env });
      return { status, stdout, stderr, forgeCalled: fs.existsSync(logPath) };
    });
  };

  test('unknown stack API advises sync without forge I/O', () => {
    const r = run('unknown');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).transport).toBe('sync');
  });

  test('--fold is accepted and, outside a native stack, still advises sync', () => {
    const r = run('unknown', { extra: ['--fold'] });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ transport: 'sync', status: 'advised' });
  });

  test('an unknown flag still exits 2', () => {
    const r = run('unknown', { extra: ['--folds'] });
    expect(r.status).toBe(2);
  });

  test('missing flag exits 2', () => {
    const r = spawnSync('bun', ['run', script, 'merge', '--repo-slug', 'o/r'], { encoding: 'utf-8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('merge-stacks: missing required flag --pr');
    expect(r.stderr).toContain('Usage:');
  });

  test('a malformed --sha exits 2 and is named', () => {
    const r = spawnSync('bun', ['run', script, 'merge', '--repo-slug', 'o/r', '--pr', '7', '--sha', 'abc123', '--merge-method', 'squash'], { encoding: 'utf-8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('merge-stacks: --sha must be 40 hex digits, got "abc123"');
  });

  test('stackApi available: bottom PR merges via merge-async and exits 0', () => {
    const r = run('available', {
      pr: 9,
      sha: SHA_BOTTOM,
      forge: stackedForge({ mergeAsync: { '9': { uuid: 'u-bottom', pollsUntilMerged: 1 } } }),
    });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ transport: 'async', status: 'merged', uuid: 'u-bottom' });
  });

  test('merge_mode leave-open exits 1 before any forge call, while immediate merges the same PR', () => {
    const forge = stackedForge({ mergeAsync: { '9': { uuid: 'u-bottom', pollsUntilMerged: 1 } } });
    const refused = run('available', { forge, config: '{"merge_mode":"leave-open"}' });
    expect(refused).toMatchObject({ status: 1, stdout: '', forgeCalled: false });
    expect(refused.stderr).toContain('merge_mode is "leave-open"');

    const fold = run('unknown', { config: '{"merge_mode":"leave-open"}', extra: ['--fold'] });
    expect(fold.status).toBe(0);

    const merged = run('available', { forge, config: '{"merge_mode":"immediate"}' });
    expect(merged).toMatchObject({ status: 0, forgeCalled: true });
    expect(JSON.parse(merged.stdout)).toMatchObject({ transport: 'async', status: 'merged' });
  });

  test('an unreadable campaign config exits 3 before any forge call', () => {
    const r = run('available', { forge: stackedForge(), config: '{' });
    expect(r).toMatchObject({ status: 3, stdout: '', forgeCalled: false });
    expect(r.stderr).toContain('config.json');
  });

  test('stackApi available: mid-stack PR is refused and exits 1', () => {
    const r = run('available', {
      pr: 10,
      sha: SHA_TOP,
      forge: stackedForge(),
    });
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({ transport: 'refused', status: 'refused' });
  });

  test('stackApi available: missing PR in open-PR snapshot exits 3', () => {
    const r = run('available', {
      pr: 99,
      sha: SHA_BOTTOM,
      forge: stackedForge(),
    });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('PR #99 is not in the open-PR snapshot');
  });

  test('stackApi available: unreadable open-PR snapshot exits 3', () => {
    const r = run('available', {
      pr: 9,
      sha: SHA_BOTTOM,
      forge: stackedForge({ repo: 'other/repo' }),
    });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('could not read open PRs');
  });

  test('stackApi available: pending async merge poll exhaustion exits 3', () => {
    const r = run('available', {
      pr: 9,
      sha: SHA_BOTTOM,
      forge: stackedForge({ mergeAsync: { '9': { uuid: 'u-pending', pollsUntilMerged: 99 } } }),
      extra: ['--interval-ms', '1'],
    });
    expect(r.status).toBe(3);
    expect(JSON.parse(r.stdout)).toMatchObject({ transport: 'async', status: 'pending', uuid: 'u-pending' });
  });

  test('a refused enqueue exits 1 with status failed, never the code of a merge', () => {
    const r = run('available', { pr: 9, sha: SHA_BOTTOM, forge: stackedForge({ mergeAsync: { '9': { uuid: 'u', status: 'refused' } } }) });
    expect(JSON.parse(r.stdout)).toMatchObject({ transport: 'async', status: 'failed' });
    expect(r.status).toBe(1);
  });

  test('a job that ends failed exits 1 with status failed', () => {
    const forge = stackedForge({ mergeAsync: { '9': { uuid: 'u-failed', status: 'failed', message: 'required check failed' } } });
    const r = run('available', { pr: 9, sha: SHA_BOTTOM, forge, extra: ['--interval-ms', '1'] });
    expect(JSON.parse(r.stdout)).toMatchObject({ transport: 'async', status: 'failed', reason: 'required check failed' });
    expect(r.status).toBe(1);
  });

  test('an unusable --interval-ms is a usage error', () => {
    expect(run('available', { extra: ['--interval-ms', '-1'] }).status).toBe(2);
    expect(run('available', { extra: ['--interval-ms', 'soon'] }).status).toBe(2);
  });
});
