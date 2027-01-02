import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  checkPluginReleaseUpdate,
  newestReleaseVersion,
  parseReleaseTagVersionsFromLsRemote,
  pluginUpdateWarning,
} from './lib/plugin-update.ts';
import {
  buildPluginUpdateSignal,
  defaultLsRemoteTags,
  formatPluginUpdateCliOutput,
  readPluginUpdateDetail,
  resolveRemoteOverride,
  runPluginUpdateSignal,
} from './plugin-update-signal.ts';
import { makeTempDir } from './lib/fs.ts';
import { readPluginUpdateSnapshot } from './lib/plugin-drift.ts';

const runGit = (cwd: string, args: string[]): void => {
  const res = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (res.error || res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.error?.message}`);
  }
};

const createBareRepoWithTags = (tags: string[]): string => {
  const bareDir = makeTempDir('plugin-update-bare');
  const workDir = makeTempDir('plugin-update-work');
  try {
    runGit(bareDir, ['init', '--bare']);
    runGit(workDir, ['init']);
    fs.writeFileSync(path.join(workDir, 'README.md'), 'test\n');
    runGit(workDir, ['add', 'README.md']);
    runGit(workDir, ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init']);
    for (const tag of tags) {
      runGit(workDir, ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'tag', '-a', tag, '-m', tag]);
    }
    runGit(workDir, ['remote', 'add', 'origin', bareDir]);
    runGit(workDir, ['push', 'origin', '--tags']);
    return bareDir;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
};

const SAMPLE_LS_REMOTE = [
  'abc111\trefs/tags/v0.29.0',
  'abc222\trefs/tags/v0.30.0',
  'abc222\trefs/tags/v0.30.0^{}',
  'abc333\trefs/tags/v0.31.0',
  'deadbeef\trefs/tags/not-a-version',
].join('\n');

describe('plugin release update', () => {
  test('parseReleaseTagVersionsFromLsRemote keeps only peeled v-prefixed semver tags', () => {
    expect(parseReleaseTagVersionsFromLsRemote(SAMPLE_LS_REMOTE).sort()).toEqual(['0.29.0', '0.30.0', '0.31.0']);
  });

  test('newestReleaseVersion picks the highest semver', () => {
    expect(newestReleaseVersion(['0.9.0', '0.10.0', '0.31.0'])).toBe('0.31.0');
  });

  test('a newer release tag prints the advisory line', () => {
    const check = checkPluginReleaseUpdate('0.30.0', SAMPLE_LS_REMOTE);
    expect(check.behind).toBe(true);
    expect(check.newest).toBe('0.31.0');
    const warning = pluginUpdateWarning(check) as string;
    expect(warning).not.toContain('\n');
    expect(warning).toContain('update available: 0.30.0 -> 0.31.0');
    expect(warning).toContain('/plugin update');
    expect(warning).toContain('/reload-plugins at the next wave boundary');
  });

  test('offline or ls-remote failure prints nothing', () => {
    for (const output of [null, '', 'fatal: unable to access']) {
      const check = checkPluginReleaseUpdate('0.30.0', output);
      expect(check.behind).toBe(false);
      expect(pluginUpdateWarning(check)).toBeNull();
    }
  });

  test('runPluginUpdateSignal writes plugin-update.json and readPluginUpdateDetail returns the line', () => {
    const campaignDir = makeTempDir('plugin-update-signal');
    const pluginRoot = makeTempDir('plugin-root');
    const homeDir = makeTempDir('plugin-home');
    try {
      fs.writeFileSync(path.join(pluginRoot, 'package.json'), JSON.stringify({ version: '0.30.0' }));
      const pluginsDir = path.join(homeDir, '.claude', 'plugins');
      fs.mkdirSync(pluginsDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginsDir, 'installed_plugins.json'),
        JSON.stringify({ plugins: { 'blackhole@blackhole-marketplace': [{ scope: 'user', version: '0.30.0' }] } }),
      );
      const signal = runPluginUpdateSignal(campaignDir, pluginRoot, {
        lsRemoteTags: () => SAMPLE_LS_REMOTE,
        homeDir,
      });
      expect(signal.detail).toContain('update available:');
      expect(signal.host_install).toMatchObject({ running: '0.30.0', installed_versions: ['0.30.0'], behind: false });
      expect(fs.existsSync(path.join(campaignDir, 'plugin-update.json'))).toBe(true);
      expect(buildPluginUpdateSignal('0.30.0', SAMPLE_LS_REMOTE).detail).toBe(signal.detail);
      expect(readPluginUpdateDetail(campaignDir)).toBe(signal.detail);
    } finally {
      fs.rmSync(campaignDir, { recursive: true, force: true });
      fs.rmSync(pluginRoot, { recursive: true, force: true });
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });

  test('defaultLsRemoteTags queries a local bare repo from a non-git plugin directory', () => {
    const bareRepo = createBareRepoWithTags(['v1.7.0', 'v1.8.1']);
    const campaignDir = makeTempDir('plugin-update-nongit-campaign');
    const pluginRoot = makeTempDir('plugin-update-nongit-root');
    const homeDir = makeTempDir('plugin-update-nongit-home');
    try {
      fs.writeFileSync(path.join(pluginRoot, 'package.json'), JSON.stringify({ version: '1.7.0' }));

      const rawTags = defaultLsRemoteTags(pluginRoot, bareRepo);
      expect(rawTags).not.toBeNull();
      expect(parseReleaseTagVersionsFromLsRemote(rawTags as string).sort()).toEqual(['1.7.0', '1.8.1']);

      const signal = runPluginUpdateSignal(campaignDir, pluginRoot, { remote: bareRepo, homeDir });
      expect(signal.running).toBe('1.7.0');
      expect(signal.newest).toBe('1.8.1');
      expect(signal.behind).toBe(true);
      expect(signal.detail).toContain('update available: 1.7.0 -> 1.8.1');

      const cli = spawnSync(
        'bun',
        ['run', path.join(import.meta.dir, 'plugin-update-signal.ts'), '--plugin-root', pluginRoot, '--campaign-dir', campaignDir, '--remote', bareRepo],
        { encoding: 'utf-8', env: { ...process.env, HOME: homeDir, CLAUDE_CONFIG_DIR: '' } },
      );
      expect(cli.status).toBe(0);
      expect(cli.stdout.trim()).toBe(signal.detail);
    } finally {
      fs.rmSync(bareRepo, { recursive: true, force: true });
      fs.rmSync(campaignDir, { recursive: true, force: true });
      fs.rmSync(pluginRoot, { recursive: true, force: true });
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });

  test('the CLI reads the host install under a non-empty CLAUDE_CONFIG_DIR', () => {
    const dir = makeTempDir('plugin-update-profile');
    try {
      const profile = path.join(dir, 'profile');
      const campaignDir = path.join(dir, '.blackhole');
      fs.mkdirSync(path.join(profile, 'plugins'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '0.30.0' }));
      fs.writeFileSync(
        path.join(profile, 'plugins', 'installed_plugins.json'),
        JSON.stringify({ plugins: { 'blackhole@blackhole-marketplace': [{ scope: 'user', version: '0.30.0' }] } }),
      );
      const cli = spawnSync(
        'bun',
        ['run', path.join(import.meta.dir, 'plugin-update-signal.ts'), '--plugin-root', dir, '--campaign-dir', campaignDir, '--remote', path.join(dir, 'no.git')],
        { encoding: 'utf-8', env: { ...process.env, HOME: dir, CLAUDE_CONFIG_DIR: profile } },
      );
      expect(cli.status).toBe(0);
      expect(readPluginUpdateSnapshot(campaignDir)?.host_install?.installed_versions).toEqual(['0.30.0']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('defaultLsRemoteTags fails open against an unreachable remote URL in a non-git directory', () => {
    const campaignDir = makeTempDir('plugin-update-offline-campaign');
    const pluginRoot = makeTempDir('plugin-update-offline-root');
    const homeDir = makeTempDir('plugin-update-offline-home');
    const unreachableRemote = path.join(pluginRoot, 'does-not-exist.git');
    try {
      fs.writeFileSync(path.join(pluginRoot, 'package.json'), JSON.stringify({ version: '1.7.0' }));

      expect(defaultLsRemoteTags(pluginRoot, unreachableRemote)).toBeNull();

      const signal = runPluginUpdateSignal(campaignDir, pluginRoot, { remote: unreachableRemote, homeDir });
      expect(signal.running).toBe('1.7.0');
      expect(signal.newest).toBeNull();
      expect(signal.behind).toBe(false);
      expect(signal.detail).toBeNull();
      expect(formatPluginUpdateCliOutput(signal)).toBe('plugin_update=unavailable running=1.7.0 newest=unknown');
    } finally {
      fs.rmSync(campaignDir, { recursive: true, force: true });
      fs.rmSync(pluginRoot, { recursive: true, force: true });
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });

  test('defaultLsRemoteTags uses origin when pluginRepoRoot is a git repository with origin', () => {
    const bareRepo = createBareRepoWithTags(['v1.8.1']);
    const pluginRepo = makeTempDir('plugin-update-git-root');
    const prevEnv = process.env.BLACKHOLE_PLUGIN_REPO_URL;
    delete process.env.BLACKHOLE_PLUGIN_REPO_URL;
    try {
      runGit(pluginRepo, ['init']);
      runGit(pluginRepo, ['remote', 'add', 'origin', bareRepo]);

      const rawTags = defaultLsRemoteTags(pluginRepo);
      expect(rawTags).not.toBeNull();
      expect(parseReleaseTagVersionsFromLsRemote(rawTags as string)).toEqual(['1.8.1']);
    } finally {
      if (prevEnv === undefined) delete process.env.BLACKHOLE_PLUGIN_REPO_URL;
      else process.env.BLACKHOLE_PLUGIN_REPO_URL = prevEnv;
      fs.rmSync(bareRepo, { recursive: true, force: true });
      fs.rmSync(pluginRepo, { recursive: true, force: true });
    }
  });

  test('resolveRemoteOverride prefers --remote over BLACKHOLE_PLUGIN_REPO_URL and formatPluginUpdateCliOutput distinguishes current vs unavailable', () => {
    expect(resolveRemoteOverride(['--remote', 'https://example.com/fork.git'], { BLACKHOLE_PLUGIN_REPO_URL: 'https://example.com/env.git' })).toBe(
      'https://example.com/fork.git',
    );
    expect(resolveRemoteOverride([], { BLACKHOLE_PLUGIN_REPO_URL: '  https://example.com/env.git  ' })).toBe('https://example.com/env.git');
    expect(resolveRemoteOverride([], {})).toBeUndefined();
    expect(() => resolveRemoteOverride(['--remote'], {})).toThrow('--remote requires a git remote URL or path');

    const current = buildPluginUpdateSignal('1.8.1', 'abc111\trefs/tags/v1.8.1\n');
    expect(formatPluginUpdateCliOutput(current)).toBe('plugin_update=current running=1.8.1 newest=1.8.1');

    const unavailable = buildPluginUpdateSignal('1.8.1', null);
    expect(formatPluginUpdateCliOutput(unavailable)).toBe('plugin_update=unavailable running=1.8.1 newest=unknown');
  });

  test('host-only drift stays informational: behind and detail follow the release tag only', () => {
    const host = { running: '0.30.0', newest: '0.31.0', newest_source: 'plugin cache', behind: true, installed_versions: ['0.31.0'], cached_versions: [], warning: 'host drift warning' };
    const signal = buildPluginUpdateSignal('0.30.0', null, new Date('2026-12-11T09:00:00.000Z'), host);
    expect(signal.behind).toBe(false);
    expect(signal.detail).toBeNull();
    expect(signal.host_install).toEqual(host);
  });
});
