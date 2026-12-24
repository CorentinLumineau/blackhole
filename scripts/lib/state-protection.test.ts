import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  PROTECTED_STATE_FILES,
  collectCampaignDirs,
  evaluateStateProtection,
  readSandboxSettings,
  resolveProtectedStatePaths,
} from './state-protection.ts';

const makeCampaign = (root: string, files: readonly string[] = ['queue.json', 'config.json']): string => {
  const dir = path.join(root, '.blackhole');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of files) {
    const target = path.join(dir, name);
    if (name === 'archive') fs.mkdirSync(target, { recursive: true });
    else fs.writeFileSync(target, '{}\n');
  }
  return dir;
};

describe('collectCampaignDirs and resolveProtectedStatePaths', () => {
  test('collects anchored and peer .blackhole dirs without duplicates', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-dirs-'));
    try {
      const mainRepo = path.join(tmp, 'main');
      const peerRepo = path.join(tmp, 'peer');
      const missingRepo = path.join(tmp, 'no-blackhole');
      makeCampaign(mainRepo);
      makeCampaign(peerRepo);
      fs.mkdirSync(missingRepo, { recursive: true });

      const dirs = collectCampaignDirs(mainRepo, { peerWorktrees: [mainRepo, peerRepo, missingRepo] });
      expect(dirs).toEqual([path.join(mainRepo, '.blackhole'), path.join(peerRepo, '.blackhole')]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('resolves existing single-writer paths by default and excludes worker-writable dirs', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-paths-'));
    try {
      const dir = makeCampaign(tmp, ['queue.json', 'findings-ledger.json', 'archive']);
      fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'staged'), { recursive: true });

      const paths = resolveProtectedStatePaths([dir]);
      const realDir = fs.realpathSync(dir);
      expect(paths).toEqual([
        path.join(realDir, 'queue.json'),
        path.join(realDir, 'findings-ledger.json'),
        path.join(realDir, 'archive'),
      ]);
      expect(paths.some((p) => p.endsWith('plans') || p.endsWith('staged'))).toBe(false);

      const all = resolveProtectedStatePaths([dir], { includeAbsent: true });
      expect(all).toHaveLength(PROTECTED_STATE_FILES.length);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('evaluateStateProtection', () => {
  const samplePaths = ['/repo/.blackhole/queue.json', '/repo/.blackhole/config.json'];

  test('reports kernel-protected when sandbox, denyWrite, allowUnsandboxedCommands=false, and Edit deny rules cover all paths', () => {
    const verdict = evaluateStateProtection({
      protectedPaths: samplePaths,
      platform: 'darwin',
      env: {},
      settings: {
        sandbox: {
          enabled: true,
          allowUnsandboxedCommands: false,
          filesystem: { denyWrite: samplePaths },
        },
        permissions: {
          deny: [
            'Edit(//repo/.blackhole/queue.json)',
            'Edit(//repo/.blackhole/config.json)',
          ],
        },
      },
    });
    expect(verdict.posture).toBe('kernel-protected');
    expect(verdict.uncoveredPaths).toEqual([]);
  });

  test.each([
    ['a sandbox that is switched off', { enabled: false }, 'sandbox.enabled is not true'],
    ['nested user namespaces', { enabled: true, allowNestedUserns: true }, 'sandbox.allowNestedUserns weakens write denies'],
  ])('reports detect-only for %s, whatever the rules cover', (_name, over, reason) => {
    const verdict = evaluateStateProtection({
      protectedPaths: samplePaths,
      platform: 'darwin',
      env: {},
      settings: {
        sandbox: { allowUnsandboxedCommands: false, filesystem: { denyWrite: samplePaths }, ...over },
        permissions: { deny: ['Edit(//repo/.blackhole/**)'] },
      },
    });
    expect(verdict).toMatchObject({ posture: 'detect-only', uncoveredPaths: samplePaths, reason });
  });

  test('reports detect-only when any protected path is missing from denyWrite', () => {
    const verdict = evaluateStateProtection({
      protectedPaths: samplePaths,
      platform: 'linux',
      env: {},
      settings: {
        sandbox: {
          enabled: true,
          allowUnsandboxedCommands: false,
          filesystem: { denyWrite: ['/repo/.blackhole/queue.json'] },
        },
        permissions: {
          deny: ['Edit(//repo/.blackhole/**)'],
        },
      },
    });
    expect(verdict.posture).toBe('detect-only');
    expect(verdict.uncoveredPaths).toEqual(['/repo/.blackhole/config.json']);
  });

  test('reports detect-only when allowUnsandboxedCommands is not false', () => {
    const verdict = evaluateStateProtection({
      protectedPaths: samplePaths,
      platform: 'darwin',
      env: {},
      settings: {
        sandbox: {
          enabled: true,
          allowUnsandboxedCommands: true,
          filesystem: { denyWrite: samplePaths },
        },
        permissions: { deny: ['Edit(//repo/.blackhole/**)'] },
      },
    });
    expect(verdict.posture).toBe('detect-only');
    expect(verdict.reason).toContain('allowUnsandboxedCommands');
  });

  test('#2941 reports detect-only when allowUnsandboxedCommands is omitted', () => {
    const verdict = evaluateStateProtection({
      protectedPaths: samplePaths,
      platform: 'darwin',
      env: {},
      settings: {
        sandbox: { enabled: true, filesystem: { denyWrite: samplePaths } },
        permissions: { deny: ['Edit(//repo/.blackhole/**)'] },
      },
    });
    expect(verdict.posture).toBe('detect-only');
    expect(verdict.reason).toContain('allowUnsandboxedCommands');
  });

  const withDeny = (deny: string[]) =>
    evaluateStateProtection({
      protectedPaths: samplePaths,
      platform: 'darwin',
      env: {},
      homeDir: '/repo',
      settings: { sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: samplePaths } }, permissions: { deny } },
    });

  test.each([
    [['Edit(//repo/.blackhole/**)']],
    [['Edit(//repo/.blackhole/*)']],
    [['Edit(//repo/.blackhole)']],
    [['Edit(//**)']],
    [['Edit(~/.blackhole/**)']],
    [['Edit', 'Write']],
  ])('counts deny rules that Claude Code applies to every path: %j', (deny) => {
    expect(withDeny(deny).posture).toBe('kernel-protected');
  });

  test.each([
    ['a single slash, relative to the settings file', ['Edit(/repo/.blackhole/**)', 'Write(/repo/.blackhole/**)']],
    ['a path relative to the working directory', ['Edit(./.blackhole/**)', 'Edit(.blackhole/**)']],
    ['a Write rule with a path, which is never matched', ['Write(//repo/.blackhole/**)']],
    ['a bare Edit without a bare Write', ['Edit']],
    ['a sibling directory with the same prefix', ['Edit(//repo/.black/**)']],
    ['no rule', []],
  ])('reports detect-only for %s', (_name, deny) => {
    const verdict = withDeny(deny);
    expect(verdict).toMatchObject({ posture: 'detect-only', uncoveredPaths: samplePaths });
    expect(verdict.reason).toContain('permissions.deny');
  });

  test('reports unavailable on non-Claude hosts or native Windows without configured sandbox', () => {
    const agy = evaluateStateProtection({
      protectedPaths: samplePaths,
      platform: 'darwin',
      env: { ANTIGRAVITY: '1' },
      settings: null,
    });
    expect(agy.posture).toBe('unavailable');

    const win = evaluateStateProtection({
      protectedPaths: samplePaths,
      platform: 'win32',
      env: {},
      settings: null,
    });
    expect(win.posture).toBe('unavailable');
  });

  test('reports detect-only with reason when settings file is unreadable JSON', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-settings-'));
    try {
      const bad = path.join(tmp, 'settings.json');
      fs.writeFileSync(bad, '{not-json');
      const read = readSandboxSettings(bad);
      expect(read.error).toBeTruthy();

      const verdict = evaluateStateProtection({
        protectedPaths: samplePaths,
        settings: read.settings,
        settingsError: read.error,
      });
      expect(verdict.posture).toBe('detect-only');
      expect(verdict.reason).toContain('unreadable');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
