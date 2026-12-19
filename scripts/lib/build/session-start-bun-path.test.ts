import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { SESSION_START_EXPORT_COMMAND } from './claude-plugin-runtime.ts';
import { IS_WINDOWS, withTempDir } from '../test-fixtures.ts';

const SYSTEM_PATH = '/usr/bin:/bin';

const runHook = (dir: string, home: string) => {
  const envFile = path.join(dir, 'env.sh');
  spawnSync('sh', ['-c', SESSION_START_EXPORT_COMMAND], {
    env: { PATH: SYSTEM_PATH, HOME: home, CLAUDE_ENV_FILE: envFile, CLAUDE_PLUGIN_ROOT: '/real/path' },
    encoding: 'utf-8',
  });
  const sourcedPath = spawnSync('bash', ['-c', 'set -e; . "$1"; printf %s "$PATH"', 'x', envFile], {
    env: { HOME: home, PATH: SYSTEM_PATH },
    encoding: 'utf-8',
  }).stdout;
  return { sourcedPath, envFile };
};

describe.skipIf(IS_WINDOWS)('SESSION_START_EXPORT_COMMAND bun PATH', () => {
  test('prepends ~/.bun/bin when bun is installed there but not on PATH', () => {
    withTempDir('hook-bun', (dir) => {
      const home = path.join(dir, 'home');
      fs.mkdirSync(path.join(home, '.bun', 'bin'), { recursive: true });
      fs.writeFileSync(path.join(home, '.bun', 'bin', 'bun'), '#!/bin/sh\n', { mode: 0o755 });
      expect(runHook(dir, home).sourcedPath).toBe(`${home}/.bun/bin:${SYSTEM_PATH}`);
    });
  });

  test('leaves PATH alone when ~/.bun/bin/bun is absent', () => {
    withTempDir('hook-nobun', (dir) => {
      expect(runHook(dir, path.join(dir, 'home')).sourcedPath).toBe(SYSTEM_PATH);
    });
  });
});
