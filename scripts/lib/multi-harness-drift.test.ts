import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as multiHarnessDrift from './multi-harness-drift.ts';
import {
  PLUGIN_MARKETPLACE,
  brokenSymlinkTargetOrNull,
  declaresBlackholeSubmodule,
  detectMultiHarnessDrift,
  listDirOrEmpty,
  readFileOrNull,
  readInstalledPluginRows,
  readPluginVersion,
  type HarnessDriftResult,
  type MultiHarnessDriftReport,
} from './multi-harness-drift.ts';
import * as pluginDrift from './plugin-drift.ts';
import { makeTempDir } from './fs.ts';
import { supportsSymlinks } from './test-fixtures.ts';

describe('plugin-drift backward-compatible re-exports', () => {
  test('re-exports every extracted symbol with identical reference identity', () => {
    expect(pluginDrift.PLUGIN_MARKETPLACE).toBe(multiHarnessDrift.PLUGIN_MARKETPLACE);
    expect(pluginDrift.readInstalledPluginRows).toBe(multiHarnessDrift.readInstalledPluginRows);
    expect(pluginDrift.readFileOrNull).toBe(multiHarnessDrift.readFileOrNull);
    expect(pluginDrift.listDirOrEmpty).toBe(multiHarnessDrift.listDirOrEmpty);
    expect(pluginDrift.readPluginVersion).toBe(multiHarnessDrift.readPluginVersion);
    expect(pluginDrift.brokenSymlinkTargetOrNull).toBe(multiHarnessDrift.brokenSymlinkTargetOrNull);
    expect(pluginDrift.declaresBlackholeSubmodule).toBe(multiHarnessDrift.declaresBlackholeSubmodule);
    expect(pluginDrift.detectMultiHarnessDrift).toBe(multiHarnessDrift.detectMultiHarnessDrift);
  });
});

describe('readPluginVersion (direct import)', () => {
  test('prefers .claude-plugin/plugin.json, falls back to package.json, then root plugin.json', () => {
    const dir = makeTempDir('multi-harness-version');
    try {
      expect(readPluginVersion(dir)).toBeNull();

      fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ version: '1.0.0' }));
      expect(readPluginVersion(dir)).toBe('1.0.0');

      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.1.0' }));
      expect(readPluginVersion(dir)).toBe('1.1.0');

      fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '1.2.0' }));
      expect(readPluginVersion(dir)).toBe('1.2.0');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('skips malformed or version-less manifests and falls back to the next candidate', () => {
    const dir = makeTempDir('multi-harness-version-fallback');
    try {
      fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), '{bad json');
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'blackhole' }));
      fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ version: '2.0.0' }));
      expect(readPluginVersion(dir)).toBe('2.0.0');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('brokenSymlinkTargetOrNull (direct import)', () => {
  test('returns null for missing paths and regular files', () => {
    const dir = makeTempDir('multi-harness-broken-link');
    try {
      const regular = path.join(dir, 'file.txt');
      fs.writeFileSync(regular, 'hello');
      expect(brokenSymlinkTargetOrNull(path.join(dir, 'does-not-exist'))).toBeNull();
      expect(brokenSymlinkTargetOrNull(regular)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(!supportsSymlinks())('returns resolved target for broken relative/absolute symlinks and null for valid symlinks', () => {
    const dir = makeTempDir('multi-harness-symlinks');
    try {
      const target = path.join(dir, 'existing.txt');
      fs.writeFileSync(target, 'ok');
      const validLink = path.join(dir, 'valid-link');
      fs.symlinkSync(target, validLink);
      expect(brokenSymlinkTargetOrNull(validLink)).toBeNull();

      const brokenRelative = path.join(dir, 'broken-rel');
      fs.symlinkSync('./missing-relative', brokenRelative);
      expect(brokenSymlinkTargetOrNull(brokenRelative)).toBe(path.resolve(dir, './missing-relative'));

      const missingAbs = path.join(dir, 'missing-abs');
      const brokenAbs = path.join(dir, 'broken-abs');
      fs.symlinkSync(missingAbs, brokenAbs);
      expect(brokenSymlinkTargetOrNull(brokenAbs)).toBe(missingAbs);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('multi-harness drift direct helpers', () => {
  test('readFileOrNull and listDirOrEmpty return fallback values for absent paths', () => {
    const dir = makeTempDir('multi-harness-fs');
    try {
      expect(readFileOrNull(path.join(dir, 'nope.json'))).toBeNull();
      expect(listDirOrEmpty(path.join(dir, 'nope-dir'))).toEqual([]);

      fs.mkdirSync(path.join(dir, 'sub-a'));
      fs.writeFileSync(path.join(dir, 'plain.txt'), 'content');
      expect(readFileOrNull(path.join(dir, 'plain.txt'))).toBe('content');
      expect(listDirOrEmpty(dir)).toEqual(['sub-a']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('readInstalledPluginRows parses rows for key and returns [] when missing or malformed', () => {
    const key = `blackhole@${PLUGIN_MARKETPLACE}`;
    const files: Record<string, string> = {
      '/ok.json': JSON.stringify({ plugins: { [key]: [{ scope: 'user', version: '1.2.3' }] } }),
      '/bad.json': '{not-json',
    };
    const rf = (p: string) => files[p] ?? null;
    expect(readInstalledPluginRows(rf, '/ok.json', key)).toEqual([{ scope: 'user', version: '1.2.3' }]);
    expect(readInstalledPluginRows(rf, '/bad.json', key)).toEqual([]);
    expect(readInstalledPluginRows(rf, '/absent.json', key)).toEqual([]);
  });

  test('declaresBlackholeSubmodule detects vendor/blackhole entries accurately', () => {
    expect(declaresBlackholeSubmodule('[submodule "vendor/blackhole"]\n  path = vendor/blackhole\n')).toBe(true);
    expect(declaresBlackholeSubmodule('[submodule "other"]\n  path = vendor/other\n')).toBe(false);
  });

  test('detectMultiHarnessDrift prefers Cursor local install over marketplace cache', () => {
    const repoRoot = '/virtual/repo';
    const homeDir = '/virtual/home';
    const vendoredPkg = path.join(repoRoot, 'vendor', 'blackhole', 'package.json');
    const localCursor = path.join(homeDir, '.cursor', 'plugins', 'local', 'blackhole', '.cursor-plugin', 'plugin.json');
    const cacheRoot = path.join(homeDir, '.cursor', 'plugins', 'cache', PLUGIN_MARKETPLACE, 'blackhole');
    const cachedCursor = path.join(cacheRoot, 'abc123', '.claude-plugin', 'plugin.json');

    const files: Record<string, string> = {
      [vendoredPkg]: JSON.stringify({ version: '1.10.0' }),
      [localCursor]: JSON.stringify({ version: '1.10.0' }),
      [cachedCursor]: JSON.stringify({ version: '0.1.0' }),
    };

    const report: MultiHarnessDriftReport = detectMultiHarnessDrift({
      repoRoot,
      homeDir,
      readFile: (p) => files[p] ?? null,
      listDir: (p) => (p === cacheRoot ? ['abc123'] : []),
    });
    const cursor = report.harnesses.find((h): h is HarnessDriftResult => h.harness === 'cursor');
    expect(report.status).toBe('ok');
    expect(cursor).toMatchObject({ status: 'match', installedVersions: ['1.10.0'], mismatchedVersions: [] });
  });

  test('detectMultiHarnessDrift reads the Claude rows from claudeConfigDir, else from <homeDir>/.claude', () => {
    const repoRoot = '/virtual/repo';
    const homeDir = '/virtual/home';
    const configDir = '/virtual/profile';
    const rows = (version: string) =>
      JSON.stringify({ plugins: { [`blackhole@${PLUGIN_MARKETPLACE}`]: [{ scope: 'user', version }] } });
    const files: Record<string, string> = {
      [path.join(repoRoot, 'vendor', 'blackhole', 'package.json')]: JSON.stringify({ version: '1.10.0' }),
      [path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json')]: rows('1.0.0'),
      [path.join(configDir, 'plugins', 'installed_plugins.json')]: rows('1.10.0'),
    };
    const claudeVersions = (claudeConfigDir?: string) =>
      detectMultiHarnessDrift({ repoRoot, homeDir, claudeConfigDir, readFile: (p) => files[p] ?? null, listDir: () => [] })
        .harnesses.find((h) => h.harness === 'claude')?.installedVersions;

    expect(claudeVersions(configDir)).toEqual(['1.10.0']);
    expect(claudeVersions()).toEqual(['1.0.0']);
    expect(claudeVersions('')).toEqual(['1.0.0']);
  });

  test('detectMultiHarnessDrift evaluates Claude scope: "local" rows for matching projectPath and ignores other repos', () => {
    const repoRoot = '/virtual/repo';
    const homeDir = '/virtual/home';
    const vendoredPkg = path.join(repoRoot, 'vendor', 'blackhole', 'package.json');
    const claudeManifest = path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json');
    const claudeFile = (rows: unknown[]) =>
      JSON.stringify({ plugins: { [`blackhole@${PLUGIN_MARKETPLACE}`]: rows } });

    const runWithRows = (rows: unknown[]) => {
      const files: Record<string, string> = {
        [vendoredPkg]: JSON.stringify({ version: '1.10.0' }),
        [claudeManifest]: claudeFile(rows),
      };
      return detectMultiHarnessDrift({
        repoRoot,
        homeDir,
        readFile: (p) => files[p] ?? null,
        listDir: () => [],
      });
    };

    const driftReport = runWithRows([
      { scope: 'local', projectPath: repoRoot, version: '1.9.0' },
      { scope: 'local', projectPath: '/other/repo', version: '0.1.0' },
    ]);
    const driftClaude = driftReport.harnesses.find((h): h is HarnessDriftResult => h.harness === 'claude');
    expect(driftReport.status).toBe('drift');
    expect(driftClaude).toMatchObject({
      status: 'drift',
      installedVersions: ['1.9.0'],
      mismatchedVersions: ['1.9.0'],
    });
    expect(driftClaude?.detail).toContain('1.10.0');
    expect(driftClaude?.detail).toContain('1.9.0');
    expect(driftClaude?.detail).not.toContain('0.1.0');

    const matchReport = runWithRows([
      { scope: 'local', projectPath: repoRoot, version: '1.10.0' },
      { scope: 'local', projectPath: '/other/repo', version: '0.1.0' },
    ]);
    const matchClaude = matchReport.harnesses.find((h): h is HarnessDriftResult => h.harness === 'claude');
    expect(matchReport.status).toBe('ok');
    expect(matchClaude).toMatchObject({
      status: 'match',
      installedVersions: ['1.10.0'],
      mismatchedVersions: [],
    });

    const skipReport = runWithRows([{ scope: 'local', projectPath: '/other/repo', version: '1.9.0' }]);
    const skipClaude = skipReport.harnesses.find((h): h is HarnessDriftResult => h.harness === 'claude');
    expect(skipReport.status).toBe('ok');
    expect(skipClaude).toMatchObject({
      status: 'skip',
      installedVersions: [],
      mismatchedVersions: [],
    });
  });
});
