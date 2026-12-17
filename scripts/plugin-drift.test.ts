import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  PLUGIN_MARKETPLACE,
  buildHostPluginState,
  checkPluginVersion,
  compareVersions,
  declaresBlackholeSubmodule,
  detectMultiHarnessDrift,
  listCachedVersions,
  parseVersion,
  pluginVersionWarning,
  readHostPluginState,
  readInstalledPluginRows,
  readPluginVersionCheck,
} from './lib/plugin-drift.ts';
import { makeTempDir } from './lib/fs.ts';
import { supportsSymlinks } from './lib/test-fixtures.ts';

describe('plugin version check', () => {
  const key = `blackhole@${PLUGIN_MARKETPLACE}`;
  const reader = (files: Record<string, string>) => (p: string) => files[p] ?? null;
  const rowsFile = (rows: unknown) => JSON.stringify({ plugins: { [key]: rows } });

  test('compareVersions compares numerically, not lexically', () => {
    expect(compareVersions('0.9.0', '0.10.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0);
  });

  test('parseVersion keeps only a leading N.N.N', () => {
    expect(parseVersion('0.30.0-rc1')).toEqual([0, 30, 0]);
    expect(parseVersion('fd30cee3ecd5')).toBeNull();
  });

  test('a newer installed_plugins.json row marks the running plugin behind', () => {
    const check = checkPluginVersion('0.28.0', [{ version: '0.29.0', source: 'installed_plugins.json' }]);
    expect(check).toMatchObject({ behind: true, newest: '0.29.0' });
    expect(check.newest_source).toContain('installed_plugins.json');
  });

  test('a newer cache directory marks the running plugin behind and names the cache', () => {
    const check = checkPluginVersion('0.28.0', [{ version: '0.29.0', source: 'plugin cache' }]);
    expect(check.behind).toBe(true);
    expect(check.newest_source).toContain('plugin cache');
  });

  test('equal, newer or unknown running versions are not behind and give no warning', () => {
    const candidates = [{ version: '0.29.0', source: 'installed_plugins.json' }];
    for (const running of ['0.29.0', '0.30.0', null]) {
      const check = checkPluginVersion(running, candidates);
      expect(check.behind).toBe(false);
      expect(pluginVersionWarning(check)).toBeNull();
    }
  });

  test('the warning is one line naming both versions, the source and the remedy', () => {
    const warning = pluginVersionWarning(checkPluginVersion('0.28.0', [{ version: '0.29.0', source: 'installed_plugins.json' }])) as string;
    expect(warning).not.toContain('\n');
    for (const part of ['0.28.0', '0.29.0', 'installed_plugins.json', '/plugin update blackhole@blackhole-marketplace']) expect(warning).toContain(part);
  });

  test('readInstalledPluginRows returns every row, including a project-scope row for another path', () => {
    const rows = [{ scope: 'user', version: '0.28.0' }, { scope: 'project', projectPath: '/elsewhere', version: '0.29.0' }];
    expect(readInstalledPluginRows(reader({ f: rowsFile(rows) }), 'f', key)).toHaveLength(2);
  });

  test('readInstalledPluginRows gives [] for an absent file, malformed JSON or a missing key', () => {
    expect(readInstalledPluginRows(reader({}), 'f', key)).toEqual([]);
    expect(readInstalledPluginRows(reader({ f: '{nope' }), 'f', key)).toEqual([]);
    expect(readInstalledPluginRows(reader({ f: JSON.stringify({ plugins: {} }) }), 'f', key)).toEqual([]);
  });

  test('listCachedVersions keeps only version-named directories', () => {
    expect(listCachedVersions('c', () => ['0.29.0', 'fd30cee3ecd5', '0.10.1'])).toEqual(['0.29.0', '0.10.1']);
  });

  test('readPluginVersionCheck is behind end to end against a temp HOME with a row and a cache dir', () => {
    const home = makeTempDir('plugin-version-home');
    try {
      const pluginsDir = path.join(home, '.claude', 'plugins');
      fs.mkdirSync(path.join(pluginsDir, 'cache', PLUGIN_MARKETPLACE, 'blackhole', '0.31.0'), { recursive: true });
      fs.mkdirSync(path.join(pluginsDir, 'cache', PLUGIN_MARKETPLACE, 'blackhole', 'fd30cee3ecd5'), { recursive: true });
      fs.writeFileSync(path.join(pluginsDir, 'installed_plugins.json'), rowsFile([{ scope: 'user', version: '0.29.0' }, { scope: 'user', version: 7 }]));
      const check = readPluginVersionCheck({ running: '0.28.0', homeDir: home, pluginName: 'blackhole' });
      expect(check).toMatchObject({ behind: true, newest: '0.31.0' });
      expect(check.newest_source).toContain('plugin cache');
      expect(readPluginVersionCheck({ running: '0.31.0', homeDir: home, pluginName: 'blackhole' }).behind).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test('refreshHostPluginSnapshot derives sanitized host install state', () => {
    const home = makeTempDir('plugin-snapshot-home');
    try {
      const pluginsDir = path.join(home, '.claude', 'plugins');
      fs.mkdirSync(path.join(pluginsDir, 'cache', PLUGIN_MARKETPLACE, 'blackhole', '1.8.1'), { recursive: true });
      fs.writeFileSync(
        path.join(pluginsDir, 'installed_plugins.json'),
        rowsFile([{ scope: 'user', version: '1.7.0' }, { scope: 'project', version: '1.8.1' }]),
      );

      const state = readHostPluginState({ running: '1.7.0', homeDir: home, pluginName: 'blackhole' });
      expect(state).toMatchObject({
        running: '1.7.0',
        newest: '1.8.1',
        behind: true,
        installed_versions: ['1.7.0', '1.8.1'],
        cached_versions: ['1.8.1'],
      });
      expect(buildHostPluginState('1.7.0', [{ version: '1.8.1', source: 'installed_plugins.json' }]).behind).toBe(true);

    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('declaresBlackholeSubmodule', () => {
  test('matches standard, quoted, and trailing-slash vendor/blackhole entries', () => {
    expect(
      declaresBlackholeSubmodule('[submodule "vendor/blackhole"]\n\tpath = vendor/blackhole\n\turl = https://example.com/blackhole.git\n'),
    ).toBe(true);
    expect(declaresBlackholeSubmodule('[submodule "bh"]\r\n  path = "vendor/blackhole/"\r\n')).toBe(true);
  });

  test('ignores comments and unrelated submodules', () => {
    expect(declaresBlackholeSubmodule('# path = vendor/blackhole\n; path = vendor/blackhole\n')).toBe(false);
    expect(declaresBlackholeSubmodule('[submodule "other"]\n\tpath = vendor/blackhole-docs\n')).toBe(false);
    expect(declaresBlackholeSubmodule('')).toBe(false);
  });
});

describe('detectMultiHarnessDrift', () => {
  const repoRoot = '/virtual/repo';
  const homeDir = '/virtual/home';
  const vendoredPkg = path.join(repoRoot, 'vendor', 'blackhole', 'package.json');
  const gitmodulesPath = path.join(repoRoot, '.gitmodules');
  const claudeManifest = path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json');
  const geminiManifest = path.join(homeDir, '.gemini', 'config', 'plugins', 'blackhole', 'plugin.json');
  const cursorManifest = path.join(homeDir, '.cursor', 'plugins', 'local', 'blackhole', '.cursor-plugin', 'plugin.json');
  const codexDirectManifest = path.join(homeDir, '.codex', 'plugins', 'blackhole', '.codex-plugin', 'plugin.json');
  const codexCacheRoot = path.join(homeDir, '.codex', 'plugins', 'cache', 'blackhole-codex', 'blackhole');
  const skillsManifest = path.join(homeDir, '.agents', 'skills', 'blackhole', 'package.json');

  const run = (
    files: Record<string, string>,
    dirs: Record<string, string[]> = {},
    brokenSymlinks: Record<string, string> = {},
  ) =>
    detectMultiHarnessDrift({
      repoRoot,
      homeDir,
      readFile: (p) => files[p] ?? null,
      listDir: (p) => dirs[p] ?? [],
      brokenSymlinkTarget: (p) => brokenSymlinks[p] ?? null,
    });

  const claudeFile = (rows: unknown[]) =>
    JSON.stringify({ plugins: { [`blackhole@${PLUGIN_MARKETPLACE}`]: rows } });

  test('returns not-vendored when vendor/blackhole and .gitmodules are absent', () => {
    const report = run({});
    expect(report.status).toBe('not-vendored');
    expect(report.vendoredVersion).toBeNull();
    expect(report.harnesses).toEqual([]);
  });

  test('returns not-vendored when .gitmodules declares only unrelated submodules', () => {
    const report = run({
      [gitmodulesPath]: '[submodule "vendor/other"]\n\tpath = vendor/other\n',
    });
    expect(report.status).toBe('not-vendored');
  });

  test('returns uninitialized-submodule when .gitmodules declares vendor/blackhole but package.json is missing', () => {
    const report = run({
      [gitmodulesPath]: '[submodule "vendor/blackhole"]\n\tpath = vendor/blackhole\n',
    });
    expect(report.status).toBe('uninitialized-submodule');
    expect(report.detail).toContain('vendor/blackhole');
    expect(report.detail).toContain('.gitmodules');
  });

  test('returns error when vendor/blackhole/package.json is malformed or missing version', () => {
    expect(run({ [vendoredPkg]: '{bad json' }).status).toBe('error');
    expect(run({ [vendoredPkg]: JSON.stringify({ name: 'blackhole' }) }).status).toBe('error');
  });

  test('matches all five harnesses when versions align', () => {
    const report = run({
      [vendoredPkg]: JSON.stringify({ version: '1.8.1' }),
      [claudeManifest]: claudeFile([{ scope: 'user', version: '1.8.1' }]),
      [geminiManifest]: JSON.stringify({ version: '1.8.1' }),
      [cursorManifest]: JSON.stringify({ version: '1.8.1' }),
      [codexDirectManifest]: JSON.stringify({ version: '1.8.1' }),
      [skillsManifest]: JSON.stringify({ version: '1.8.1' }),
    });
    expect(report.status).toBe('ok');
    expect(report.vendoredVersion).toBe('1.8.1');
    expect(report.harnesses.map((h) => [h.harness, h.status])).toEqual([
      ['claude', 'match'],
      ['gemini', 'match'],
      ['cursor', 'match'],
      ['codex', 'match'],
      ['skills', 'match'],
    ]);
  });

  test('marks absent harnesses as skip when only one harness is installed', () => {
    const report = run({
      [vendoredPkg]: JSON.stringify({ version: '1.8.1' }),
      [geminiManifest]: JSON.stringify({ version: '1.8.1' }),
    });
    expect(report.status).toBe('ok');
    expect(report.harnesses.map((h) => [h.harness, h.status])).toEqual([
      ['claude', 'skip'],
      ['gemini', 'match'],
      ['cursor', 'skip'],
      ['codex', 'skip'],
      ['skills', 'skip'],
    ]);
  });

  test('detects drift across Claude, Gemini, Cursor, Codex, and skills.sh naming both versions', () => {
    const report = run({
      [vendoredPkg]: JSON.stringify({ version: '1.8.1' }),
      [claudeManifest]: claudeFile([
        { scope: 'project', projectPath: repoRoot, version: '1.7.0' },
        { scope: 'project', projectPath: '/other/repo', version: '0.1.0' },
      ]),
      [geminiManifest]: JSON.stringify({ version: '1.6.0' }),
      [cursorManifest]: JSON.stringify({ version: '1.5.0' }),
      [codexDirectManifest]: JSON.stringify({ version: '1.4.0' }),
      [skillsManifest]: JSON.stringify({ version: '1.9.0' }),
    });
    expect(report.status).toBe('drift');
    const byHarness = Object.fromEntries(report.harnesses.map((h) => [h.harness, h]));
    expect(byHarness.claude).toMatchObject({ status: 'drift', mismatchedVersions: ['1.7.0'] });
    expect(byHarness.claude.detail).toContain('1.8.1');
    expect(byHarness.claude.detail).toContain('1.7.0');
    expect(byHarness.claude.detail).not.toContain('0.1.0');

    expect(byHarness.gemini).toMatchObject({ status: 'drift', mismatchedVersions: ['1.6.0'] });
    expect(byHarness.gemini.detail).toContain('1.8.1');
    expect(byHarness.gemini.detail).toContain('1.6.0');

    expect(byHarness.cursor).toMatchObject({ status: 'drift', mismatchedVersions: ['1.5.0'] });
    expect(byHarness.cursor.detail).toContain('1.8.1');
    expect(byHarness.cursor.detail).toContain('1.5.0');

    expect(byHarness.codex).toMatchObject({ status: 'drift', mismatchedVersions: ['1.4.0'] });
    expect(byHarness.codex.detail).toContain('1.8.1');
    expect(byHarness.codex.detail).toContain('1.4.0');

    expect(byHarness.skills).toMatchObject({ status: 'drift', mismatchedVersions: ['1.9.0'] });
    expect(byHarness.skills.detail).toContain('1.8.1');
    expect(byHarness.skills.detail).toContain('1.9.0');
  });

  test('reads Codex plugin version from cached marketplace directory when direct install is absent', () => {
    const cachedManifest = path.join(codexCacheRoot, '1.3.0', '.codex-plugin', 'plugin.json');
    const report = run(
      {
        [vendoredPkg]: JSON.stringify({ version: '1.8.1' }),
        [cachedManifest]: JSON.stringify({ version: '1.3.0' }),
      },
      { [codexCacheRoot]: ['1.3.0'] },
    );
    const codex = report.harnesses.find((h) => h.harness === 'codex');
    expect(report.status).toBe('drift');
    expect(codex).toMatchObject({ status: 'drift', mismatchedVersions: ['1.3.0'] });
    expect(codex?.detail).toContain('1.8.1');
    expect(codex?.detail).toContain('1.3.0');
  });

  test('reads the Cursor marketplace cache layout (<sha>/.claude-plugin/plugin.json) and reports drift', () => {
    const cursorCacheRoot = path.join(homeDir, '.cursor', 'plugins', 'cache', PLUGIN_MARKETPLACE, 'blackhole');
    const cachedManifest = path.join(cursorCacheRoot, '016dc5198ed0', '.claude-plugin', 'plugin.json');
    const report = run(
      {
        [vendoredPkg]: JSON.stringify({ version: '1.8.1' }),
        [cachedManifest]: JSON.stringify({ version: '0.22.0' }),
      },
      { [cursorCacheRoot]: ['016dc5198ed0'] },
    );
    const cursor = report.harnesses.find((h) => h.harness === 'cursor');
    expect(cursor).toMatchObject({ status: 'drift', mismatchedVersions: ['0.22.0'] });
  });

  test('reports error when an installed harness manifest is malformed JSON', () => {
    const report = run({
      [vendoredPkg]: JSON.stringify({ version: '1.8.1' }),
      [cursorManifest]: '{not valid json',
    });
    const cursor = report.harnesses.find((h) => h.harness === 'cursor');
    expect(report.status).toBe('error');
    expect(cursor?.status).toBe('error');
  });

  test('reports error (not skip) when ~/.gemini/config/plugins/blackhole or ~/.agents/skills/blackhole is a broken symlink', () => {
    const geminiRoot = path.join(homeDir, '.gemini', 'config', 'plugins', 'blackhole');
    const skillsRoot = path.join(homeDir, '.agents', 'skills', 'blackhole');
    const report = run(
      { [vendoredPkg]: JSON.stringify({ version: '1.10.0' }) },
      {},
      {
        [geminiRoot]: '/missing/blackhole/plugins/blackhole',
        [skillsRoot]: '/missing/blackhole',
      },
    );
    expect(report.status).toBe('error');
    const byHarness = Object.fromEntries(report.harnesses.map((h) => [h.harness, h]));
    expect(byHarness.gemini.status).toBe('error');
    expect(byHarness.gemini.detail).toContain('broken Gemini plugin symlink');
    expect(byHarness.gemini.detail).toContain('/missing/blackhole/plugins/blackhole');
    expect(byHarness.skills.status).toBe('error');
    expect(byHarness.skills.detail).toContain('broken skills.sh plugin symlink');
    expect(byHarness.skills.detail).toContain('/missing/blackhole');
  });

  test.skipIf(!supportsSymlinks())(
    'detects dangling ~/.gemini/config/plugins/blackhole and ~/.agents/skills/blackhole symlinks on real fs',
    () => {
      const repo = makeTempDir('plugin-drift-repo');
      const home = makeTempDir('plugin-drift-home');
      try {
        fs.mkdirSync(path.join(repo, 'vendor', 'blackhole'), { recursive: true });
        fs.writeFileSync(path.join(repo, 'vendor', 'blackhole', 'package.json'), JSON.stringify({ version: '1.10.0' }));

        const geminiPluginsDir = path.join(home, '.gemini', 'config', 'plugins');
        fs.mkdirSync(geminiPluginsDir, { recursive: true });
        const missingGeminiTarget = path.join(home, 'gone-gemini-plugin');
        fs.symlinkSync(missingGeminiTarget, path.join(geminiPluginsDir, 'blackhole'));

        const skillsDir = path.join(home, '.agents', 'skills');
        fs.mkdirSync(skillsDir, { recursive: true });
        const missingSkillsTarget = path.join(home, 'gone-skills-root');
        fs.symlinkSync(missingSkillsTarget, path.join(skillsDir, 'blackhole'));

        const report = detectMultiHarnessDrift({ repoRoot: repo, homeDir: home });
        const byHarness = Object.fromEntries(report.harnesses.map((h) => [h.harness, h]));
        expect(report.status).toBe('error');
        expect(byHarness.gemini.status).toBe('error');
        expect(byHarness.gemini.detail).toContain('broken Gemini plugin symlink');
        expect(byHarness.gemini.detail).toContain(missingGeminiTarget);
        expect(byHarness.skills.status).toBe('error');
        expect(byHarness.skills.detail).toContain('broken skills.sh plugin symlink');
        expect(byHarness.skills.detail).toContain(missingSkillsTarget);
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
        fs.rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test('reports error when ~/.agents/skills/blackhole/package.json is unreadable or malformed on real fs', () => {
    const repo = makeTempDir('plugin-drift-unreadable-repo');
    const home = makeTempDir('plugin-drift-unreadable-home');
    try {
      fs.mkdirSync(path.join(repo, 'vendor', 'blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'vendor', 'blackhole', 'package.json'), JSON.stringify({ version: '1.10.0' }));

      // A directory at package.json triggers EISDIR on readFileSync across all platforms/users
      fs.mkdirSync(path.join(home, '.agents', 'skills', 'blackhole', 'package.json'), { recursive: true });

      const report = detectMultiHarnessDrift({ repoRoot: repo, homeDir: home });
      const skills = report.harnesses.find((h) => h.harness === 'skills');
      expect(report.status).toBe('error');
      expect(skills?.status).toBe('error');
      expect(skills?.detail).toContain('could not read installed skills.sh plugin manifest');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
