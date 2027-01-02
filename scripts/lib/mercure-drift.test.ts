import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { mercureDrift, mercureMinor, readInstalledMercure } from './mercure-drift.ts';
import { REVIEWED_MERCURE } from './mercure-compat.ts';
import { withTempDir } from './test-fixtures.ts';

describe('mercureDrift', () => {
  test('a newer installed minor is unreviewed', () => {
    expect(mercureDrift('9.16.1', '9.18.0')).toBe(true);
    expect(mercureDrift('9.16.1', '10.0.0')).toBe(true);
  });

  test('patch-only, equal and older installed versions are not unreviewed', () => {
    expect(mercureDrift('9.16.1', '9.16.9')).toBe(false);
    expect(mercureDrift('9.16.1', '9.16.1')).toBe(false);
    expect(mercureDrift('9.16.1', '9.15.0')).toBe(false);
  });

  test('a missing or unparsable installed version is not unreviewed', () => {
    expect(mercureDrift('9.16.1', null)).toBe(false);
    expect(mercureDrift('9.16.1', 'garbage')).toBe(false);
  });

  test('an unparsable reviewed version never claims drift', () => {
    expect(mercureDrift('garbage', '9.18.0')).toBe(false);
  });

  test('mercureMinor keeps major.minor and drops patch and suffix', () => {
    expect(mercureMinor('9.18.0')).toBe('9.18');
    expect(mercureMinor('9.18.2-rc1')).toBe('9.18');
    expect(mercureMinor('garbage')).toBeNull();
  });

  test('the shipped watermark parses', () => {
    expect(mercureMinor(REVIEWED_MERCURE.version)).not.toBeNull();
    expect(REVIEWED_MERCURE.reviewed_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('readInstalledMercure', () => {
  const writeRows = (home: string, version: string) => {
    fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'mercure@mercure': [{ scope: 'user', version }] } }),
    );
  };
  const writeCache = (home: string, version: string) =>
    fs.mkdirSync(path.join(home, '.claude', 'plugins', 'cache', 'mercure', 'mercure', version), { recursive: true });
  const writeCursor = (home: string, version: string, body?: string) => {
    const dir = path.join(home, '.cursor', 'plugins', 'local', 'mercure', '.claude-plugin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), body ?? JSON.stringify({ version }));
  };

  test('takes the newest of the installed row, the cache directory and the Cursor local plugin', () => {
    withTempDir('mercure-drift', (home) => {
      writeRows(home, '9.16.1');
      writeCache(home, '9.17.0');
      writeCursor(home, '9.18.0');
      expect(readInstalledMercure({ homeDir: home })).toBe('9.18.0');
    });
  });

  test('reads a single source on its own', () => {
    withTempDir('mercure-drift', (home) => {
      writeRows(home, '9.16.1');
      expect(readInstalledMercure({ homeDir: home })).toBe('9.16.1');
    });
    withTempDir('mercure-drift', (home) => {
      writeCursor(home, '9.17.2');
      expect(readInstalledMercure({ homeDir: home })).toBe('9.17.2');
    });
  });

  test('reads the Claude install under claudeConfigDir instead of <homeDir>/.claude', () => {
    withTempDir('mercure-drift', (home) => {
      writeRows(home, '9.16.1');
      const profile = path.join(home, 'profile');
      fs.mkdirSync(path.join(profile, 'plugins', 'cache', 'mercure', 'mercure', '9.2.0'), { recursive: true });
      expect(readInstalledMercure({ homeDir: home, claudeConfigDir: profile })).toBe('9.2.0');
    });
  });

  test('returns null when every source is absent', () => {
    withTempDir('mercure-drift', (home) => {
      expect(readInstalledMercure({ homeDir: home })).toBeNull();
    });
  });

  test('returns null when every source is unreadable', () => {
    withTempDir('mercure-drift', (home) => {
      fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
      fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), '{not json');
      writeCursor(home, '', '{not json');
      expect(readInstalledMercure({ homeDir: home })).toBeNull();
    });
  });

  test('injected readers replace the filesystem for the Claude sources', () => {
    const rows = JSON.stringify({ plugins: { 'mercure@mercure': [{ version: '9.20.0' }] } });
    const version = readInstalledMercure({
      homeDir: '/nowhere',
      readFile: (p) => (p.endsWith('installed_plugins.json') ? rows : null),
      listDir: () => [],
    });
    expect(version).toBe('9.20.0');
  });
});
