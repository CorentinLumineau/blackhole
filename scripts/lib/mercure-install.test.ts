import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { activeMercureRoot } from './mercure-install.ts';
import { withTempDir } from './test-fixtures.ts';

const writeJson = (abs: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof value === 'string' ? value : JSON.stringify(value));
};
const STABLE = 'mercure@mercure';
const BETA = 'mercure@mercure-beta';

const withHost = (plugins: Record<string, unknown[]>, run: (h: { cfg: string; repo: string; active: () => string | null }) => void): void =>
  withTempDir('mercure-install', (dir) => {
    const cfg = path.join(dir, 'cfg');
    const repo = path.join(dir, 'repo');
    writeJson(path.join(cfg, 'plugins', 'installed_plugins.json'), { plugins });
    run({ cfg, repo, active: () => activeMercureRoot(repo, { CLAUDE_CONFIG_DIR: cfg }) });
  });
const row = (installPath: string, version: string, projectPath?: string) => ({ installPath, version, ...(projectPath ? { scope: 'project', projectPath } : { scope: 'user' }) });

describe('activeMercureRoot', () => {
  test('the newest installed version wins across marketplaces', () => {
    withHost({ [STABLE]: [row('/s', '9.18.0')], [BETA]: [row('/b', '10.0.1-beta.2')] }, ({ active }) => expect(active()).toBe('/b'));
  });

  test('a disabled install is skipped; the project settings override the user ones', () => {
    withHost({ [STABLE]: [row('/s', '9.18.0')], [BETA]: [row('/b', '10.0.0')] }, ({ cfg, repo, active }) => {
      writeJson(path.join(cfg, 'settings.json'), { enabledPlugins: { [BETA]: false } });
      expect(active()).toBe('/s');
      writeJson(path.join(repo, '.claude', 'settings.json'), { enabledPlugins: { [BETA]: true, [STABLE]: false } });
      expect(active()).toBe('/b');
    });
  });

  test('a row pinned to this repo wins, one pinned to another project never counts', () => {
    withTempDir('mercure-pin', (dir) => {
      const repo = path.join(dir, 'repo');
      const env = { CLAUDE_CONFIG_DIR: dir };
      const install = (rows: unknown[]) => writeJson(path.join(dir, 'plugins', 'installed_plugins.json'), { plugins: { [STABLE]: rows } });
      install([row('/user', '9.9.0'), row('/pinned', '9.1.0', repo), row('/other', '9.99.0', `${repo}-other`)]);
      expect(activeMercureRoot(repo, env)).toBe('/pinned');
      install([row('/other', '9.99.0', `${repo}-other`)]);
      expect(activeMercureRoot(repo, env)).toBeNull();
    });
  });

  test('a cached version with no installed row, an empty config dir and malformed files are no install', () => {
    withTempDir('mercure-none', (dir) => {
      const active = () => activeMercureRoot(path.join(dir, 'repo'), { CLAUDE_CONFIG_DIR: dir });
      expect(active()).toBeNull();
      fs.mkdirSync(path.join(dir, 'plugins', 'cache', 'mercure', 'mercure', '9.18.0'), { recursive: true });
      expect(active()).toBeNull();
      writeJson(path.join(dir, 'plugins', 'installed_plugins.json'), '{bad');
      writeJson(path.join(dir, 'settings.json'), 'null');
      expect(active()).toBeNull();
    });
  });
});
