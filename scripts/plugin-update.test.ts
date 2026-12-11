import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  checkPluginReleaseUpdate,
  newestReleaseVersion,
  parseReleaseTagVersionsFromLsRemote,
  pluginUpdateWarning,
} from './lib/plugin-update.ts';
import { buildPluginUpdateSignal, readPluginUpdateDetail, runPluginUpdateSignal } from './plugin-update-signal.ts';
import { makeTempDir } from './lib/fs.ts';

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

  test('host-only drift stays informational: behind and detail follow the release tag only', () => {
    const host = { running: '0.30.0', newest: '0.31.0', newest_source: 'plugin cache', behind: true, installed_versions: ['0.31.0'], cached_versions: [], warning: 'host drift warning' };
    const signal = buildPluginUpdateSignal('0.30.0', null, new Date('2026-12-11T09:00:00.000Z'), host);
    expect(signal.behind).toBe(false);
    expect(signal.detail).toBeNull();
    expect(signal.host_install).toEqual(host);
  });
});
