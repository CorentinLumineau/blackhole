import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { SESSION_START_EXPORT_COMMAND } from './claude-plugin-runtime.ts';
import { IS_WINDOWS, withTempDir } from '../test-fixtures.ts';

const hasDash = !IS_WINDOWS && spawnSync('dash', ['-c', ':']).status === 0;
const HOOK_PATHS = [
  '/plain/path', '/with space/p', "/it's/p", '/d$ollar/p', '/back`tick`/p',
  '/new\nline/p', "/q'\\''q/p", '/cmd$(touch __SENTINEL__)/p', '/fmt%s%n%d/p',
];

const runHook = (shell: string, dir: string, env: Record<string, string>, seed?: string) => {
  const envFile = path.join(dir, 'env.sh');
  if (seed !== undefined) fs.writeFileSync(envFile, seed);
  const useFile = env.CLAUDE_ENV_FILE !== '';
  const res = spawnSync(shell, ['-c', SESSION_START_EXPORT_COMMAND], {
    env: { PATH: process.env.PATH ?? '', ...(useFile ? { CLAUDE_ENV_FILE: envFile } : {}), ...env, CLAUDE_ENV_FILE: useFile ? envFile : '' },
    encoding: 'utf-8',
  });
  return { status: res.status, stderr: res.stderr, envFile: fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf-8') : null, file: envFile };
};

const sourced = (file: string): string =>
  spawnSync('bash', ['-c', 'set -e; . "$1"; printf %s "$BLACKHOLE_PLUGIN_ROOT"', 'x', file], { encoding: 'utf-8' }).stdout;

// POSIX-only: spawns sh/dash/bash to exercise POSIX shell quoting in SESSION_START_EXPORT_COMMAND.
for (const [shell, available] of [['sh', true], ['dash', hasDash]] as const) {
  describe.skipIf(IS_WINDOWS || !available)(`SESSION_START_EXPORT_COMMAND under ${shell}`, () => {
  for (const rawPath of HOOK_PATHS) {
    test(`round-trips ${JSON.stringify(rawPath)} byte-exactly`, () => {
      withTempDir('hook-rt', (dir) => {
        const sentinel = path.join(dir, 'hook-sentinel-never-created');
        const p = rawPath.replace('__SENTINEL__', sentinel);
        const r = runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: p });
        expect(r.status).toBe(0);
        expect(r.stderr).toBe('');
        expect(sourced(r.file)).toBe(p);
        expect(fs.existsSync(sentinel)).toBe(false);
      });
    });
  }
  test('recovers from a poisoned newline-less prefix left by an older version', () => {
    withTempDir('hook-poison', (dir) => {
      const r = runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' }, '# stale note');
      expect(sourced(r.file)).toBe('/real/path');
    });
  });
  test('a double run leaves two valid export lines', () => {
    withTempDir('hook-twice', (dir) => {
      runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' });
      const r = runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' });
      expect(sourced(r.file)).toBe('/real/path');
      expect((r.envFile ?? '').split('\n').filter((l) => l.startsWith('export BLACKHOLE_PLUGIN_ROOT=')).length).toBe(2);
    });
  });
  test('warns and writes nothing when CLAUDE_ENV_FILE is unset', () => {
    withTempDir('hook-noenv', (dir) => {
      const r = runHook(shell, dir, { CLAUDE_ENV_FILE: '', CLAUDE_PLUGIN_ROOT: '/real/path' });
      expect(r.status).toBe(0);
      expect(r.stderr).toContain('BLACKHOLE_PLUGIN_ROOT');
      expect(r.envFile).toBeNull();
    });
  });
  test('warns and writes nothing when CLAUDE_PLUGIN_ROOT is unset', () => {
    withTempDir('hook-noroot', (dir) => {
      const r = runHook(shell, dir, {});
      expect(r.status).toBe(0);
      expect(r.stderr).toContain('BLACKHOLE_PLUGIN_ROOT');
      expect(r.envFile).toBeNull();
    });
  });
  test('a pinned root is exported in silence and wins over the export of an earlier start', () => {
    withTempDir('hook-pinned', (dir) => {
      const pin = "/pin of $x, `y` and it's";
      runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' });
      const r = runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path', BLACKHOLE_PLUGIN_ROOT: pin });
      expect(r.status).toBe(0);
      expect(r.stderr).toBe('');
      expect(sourced(r.file)).toBe(pin);
      expect(sourced(runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' }).file)).toBe('/real/path');
    });
  });
  test('a pinned root needs no export when CLAUDE_ENV_FILE is unset', () => {
    withTempDir('hook-pinned-noenv', (dir) => {
      expect(runHook(shell, dir, { CLAUDE_ENV_FILE: '', BLACKHOLE_PLUGIN_ROOT: '/pinned' })).toMatchObject({ status: 0, stderr: '', envFile: null });
    });
  });
  });
}
