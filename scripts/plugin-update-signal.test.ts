import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import {
  buildPluginUpdateSignal,
  readPluginUpdateDetail,
  resolvePluginRepoRoot,
  runPluginUpdateSignal,
} from './plugin-update-signal.ts';

const script = path.join(import.meta.dir, 'plugin-update-signal.ts');

describe('plugin-update-signal', () => {
  test('buildPluginUpdateSignal reports behind when a newer semver tag exists', () => {
    const sig = buildPluginUpdateSignal('1.0.0', 'abc123\trefs/tags/v1.2.0\n', new Date('2026-06-01T00:00:00Z'));
    expect(sig).toMatchObject({ version: 1, running: '1.0.0', newest: '1.2.0', behind: true });
    expect(sig.detail).toBeTruthy();
  });

  test('runPluginUpdateSignal writes plugin-update.json atomically and readPluginUpdateDetail reads it', () => {
    const dir = makeTempDir('plugin-update-sig');
    try {
      const repoDir = path.join(dir, 'plugin');
      const campaignDir = path.join(dir, '.blackhole');
      fs.mkdirSync(repoDir, { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'blackhole', version: '1.0.0' }));
      const sig = runPluginUpdateSignal(campaignDir, repoDir, { lsRemoteTags: () => 'deadbeef\trefs/tags/v2.0.0\n' });
      expect(sig.behind).toBe(true);
      expect(readPluginUpdateDetail(campaignDir)).toBe(sig.detail);
      expect(readPluginUpdateDetail(path.join(dir, 'missing'))).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('resolvePluginRepoRoot rejects missing directory and CLI exits 1', () => {
    expect(() => resolvePluginRepoRoot(['--plugin-root', '/no/such/path'], '/tmp')).toThrow(/not an existing directory/);
    const r = spawnSync('bun', ['run', script, '--plugin-root', '/no/such/path'], { encoding: 'utf-8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('not an existing directory');
  });
});
