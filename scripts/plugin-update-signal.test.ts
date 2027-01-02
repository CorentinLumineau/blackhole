import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import {
  buildPluginUpdateSignal,
  readPluginUpdateDetail,
  resolveCampaignDir,
  resolvePluginRepoRoot,
  resolveRemoteOverride,
  runPluginUpdateSignal,
  UsageError,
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
      const sig = runPluginUpdateSignal(campaignDir, repoDir, { lsRemoteTags: () => 'deadbeef\trefs/tags/v2.0.0\n', homeDir: dir });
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

  test('resolveCampaignDir, resolvePluginRepoRoot, and resolveRemoteOverride reject valueless and empty/whitespace values', () => {
    for (const argv of [['--campaign-dir'], ['--campaign-dir', ''], ['--campaign-dir', '   '], ['--campaign-dir', '--remote', 'x']]) {
      expect(() => resolveCampaignDir(argv)).toThrow(UsageError);
      expect(() => resolveCampaignDir(argv)).toThrow('--campaign-dir requires a directory path');
    }
    for (const argv of [['--plugin-root'], ['--plugin-root', ''], ['--plugin-root', '   ']]) {
      expect(() => resolvePluginRepoRoot(argv, '/tmp')).toThrow(UsageError);
      expect(() => resolvePluginRepoRoot(argv, '/tmp')).toThrow('--plugin-root requires a directory path');
    }
    for (const argv of [['--remote'], ['--remote', ''], ['--remote', '   ']]) {
      expect(() => resolveRemoteOverride(argv, {})).toThrow(UsageError);
      expect(() => resolveRemoteOverride(argv, {})).toThrow('--remote requires a git remote URL or path');
    }
  });

  test('CLI rejects unknown flags, unexpected args, and valueless/empty flags with exit 2 without writing plugin-update.json', () => {
    const cwd = makeTempDir('plugin-update-cli-invalid');
    try {
      const cases: Array<{ args: string[]; expectedError: RegExp }> = [
        { args: ['--campaign-dir'], expectedError: /--campaign-dir requires a non-empty value/ },
        { args: ['--campaign-dir', ''], expectedError: /--campaign-dir requires a non-empty value/ },
        { args: ['--campaign-dir', '   '], expectedError: /--campaign-dir requires a non-empty value/ },
        { args: ['--campaign-dir', '--plugin-root', cwd], expectedError: /--campaign-dir requires a non-empty value/ },
        { args: ['--campaign_dir', path.join(cwd, 'bh')], expectedError: /unknown flag\(s\): --campaign_dir/ },
        { args: ['--plugin-root'], expectedError: /--plugin-root requires a non-empty value/ },
        { args: ['--plugin-root', ''], expectedError: /--plugin-root requires a non-empty value/ },
        { args: ['--plugin-root', '   '], expectedError: /--plugin-root requires a non-empty value/ },
        { args: ['--remote'], expectedError: /--remote requires a non-empty value/ },
        { args: ['--remote', ''], expectedError: /--remote requires a non-empty value/ },
        { args: ['--remote', '   '], expectedError: /--remote requires a non-empty value/ },
        { args: ['--remote', '', '--remote', 'https://example.test/repo.git'], expectedError: /--remote requires a non-empty value/ },
        { args: ['--plugin-root', path.join(cwd, 'missing'), '--remote'], expectedError: /--remote requires a non-empty value/ },
        { args: ['unexpected-positional'], expectedError: /unexpected argument: unexpected-positional/ },
      ];
      for (const { args, expectedError } of cases) {
        const res = spawnSync('bun', ['run', script, ...args], { cwd, encoding: 'utf-8' });
        expect(res.status).toBe(2);
        expect(res.stderr).toMatch(expectedError);
        expect(res.stderr).toContain('Usage: bun run scripts/plugin-update-signal.ts');
      }
      expect(fs.existsSync(path.join(cwd, 'plugin-update.json'))).toBe(false);
      expect(fs.existsSync(path.join(cwd, '.blackhole', 'plugin-update.json'))).toBe(false);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
