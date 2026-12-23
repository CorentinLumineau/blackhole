import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { SESSION_START_EXPORT_COMMAND } from './claude-plugin-runtime.ts';
import { IS_WINDOWS, withTempDir } from '../test-fixtures.ts';

const SYSTEM_PATH = '/usr/bin:/bin';

const runHook = (dir: string, home: string, hookPath = SYSTEM_PATH, extraEnv: Record<string, string> = {}) => {
  const envFile = path.join(dir, 'env.sh');
  spawnSync('sh', ['-c', SESSION_START_EXPORT_COMMAND], {
    env: { PATH: hookPath, HOME: home, CLAUDE_ENV_FILE: envFile, CLAUDE_PLUGIN_ROOT: '/real/path', ...extraEnv },
    encoding: 'utf-8',
  });
  const sourcedPath = spawnSync('bash', ['-c', 'set -e; . "$1"; printf %s "$PATH"', 'x', envFile], {
    env: { HOME: home, PATH: SYSTEM_PATH, ...extraEnv },
    encoding: 'utf-8',
  }).stdout;
  return { sourcedPath, envFile };
};

const installBun = (binDir: string) => {
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'bun'), '#!/bin/sh\n', { mode: 0o755 });
};

describe.skipIf(IS_WINDOWS)('SESSION_START_EXPORT_COMMAND bun PATH', () => {
  test('prepends ~/.bun/bin when bun is installed there but not on PATH', () => {
    withTempDir('hook-bun', (dir) => {
      const home = path.join(dir, 'home');
      installBun(path.join(home, '.bun', 'bin'));
      expect(runHook(dir, home).sourcedPath).toBe(`${home}/.bun/bin:${SYSTEM_PATH}`);
    });
  });

  test('writes no PATH export when bun is already on PATH', () => {
    withTempDir('hook-bun-onpath', (dir) => {
      const home = path.join(dir, 'home');
      installBun(path.join(home, '.bun', 'bin'));
      const { envFile } = runHook(dir, home, `${home}/.bun/bin:${SYSTEM_PATH}`);
      const written = fs.readFileSync(envFile, 'utf-8');
      expect(written).toContain("export BLACKHOLE_PLUGIN_ROOT='/real/path'");
      expect(written).not.toMatch(/^export PATH=/m);
    });
  });

  test('prepends $BUN_INSTALL/bin when bun lives in a custom BUN_INSTALL', () => {
    withTempDir('hook-bun-install', (dir) => {
      const home = path.join(dir, 'home');
      const bunInstall = path.join(dir, 'custom-bun');
      installBun(path.join(bunInstall, 'bin'));
      expect(runHook(dir, home, SYSTEM_PATH, { BUN_INSTALL: bunInstall }).sourcedPath).toBe(
        `${bunInstall}/bin:${SYSTEM_PATH}`,
      );
    });
  });

  test('leaves PATH alone when ~/.bun/bin/bun is absent', () => {
    withTempDir('hook-nobun', (dir) => {
      expect(runHook(dir, path.join(dir, 'home')).sourcedPath).toBe(SYSTEM_PATH);
    });
  });
});

describe.skipIf(IS_WINDOWS)('SESSION_START_EXPORT_COMMAND without bun (#2955)', () => {
  const run = (dir: string, hookPath: string, extra: Record<string, string> = {}) =>
    spawnSync('sh', ['-c', SESSION_START_EXPORT_COMMAND], {
      env: { PATH: hookPath, HOME: path.join(dir, 'home'), ...extra },
      encoding: 'utf-8',
    });

  test('names the missing runtime and where to get it, without blocking the session', () => {
    withTempDir('hook-nobun-hint', (dir) => {
      for (const extra of [{}, { BLACKHOLE_PLUGIN_ROOT: '/pinned' }]) {
        const result = run(dir, SYSTEM_PATH, extra);
        expect(result.status).toBe(0);
        expect(result.stdout + result.stderr).toContain('https://bun.sh');
      }
    });
  });

  test('says nothing about bun when it is installed', () => {
    withTempDir('hook-bun-nohint', (dir) => {
      installBun(path.join(dir, 'home', '.bun', 'bin'));
      const result = run(dir, SYSTEM_PATH, { BLACKHOLE_PLUGIN_ROOT: '/pinned' });
      expect(result.stdout + result.stderr).toBe('');
    });
  });
});

test('README lists Bun under Requirements before the install paths (#2955)', () => {
  const readme = fs.readFileSync(path.resolve(import.meta.dir, '../../../README.md'), 'utf-8');
  const requirements = readme.slice(readme.indexOf('### Requirements'), readme.indexOf('### Cursor'));
  expect(readme.indexOf('### Requirements')).toBeGreaterThan(0);
  expect(requirements).toContain('https://bun.sh');
});
