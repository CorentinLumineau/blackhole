import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { supportsSymlinks, withTempDir } from '../test-fixtures.ts';
import * as doctorFacade from '../../doctor.ts';
import {
  EXPECTED_BC_AGENTS,
  checkCursorAgents,
  checkGeminiSymlinks,
  checkPluginRootScripts,
  checkPluginVersionDriftChecks,
  checkStaleGlobalSkill,
  isBlackholeCheckout,
  parseVerifyWarnings,
  resolveSymlinkTarget,
  runVerify,
} from './harness-checks.ts';

describe('doctor/harness-checks', () => {
  test('isBlackholeCheckout returns false for non-blackhole directories', () => {
    withTempDir('doctor-checkout-', (dir) => {
      expect(isBlackholeCheckout(dir)).toBe(false);
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'other' }));
      expect(isBlackholeCheckout(dir)).toBe(false);
    });
  });

  test('checkCursorAgents detects missing dir, partial agents, and full agents', () => {
    withTempDir('doctor-cursor-agents-', (dir) => {
      expect(checkCursorAgents(dir)).toMatchObject({ id: 'D-AGENTS-01', severity: 'BLOCK', ok: false });

      const agentsDir = path.join(dir, '.cursor', 'agents');
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.writeFileSync(path.join(agentsDir, EXPECTED_BC_AGENTS[0]), '# agent\n');
      expect(checkCursorAgents(dir)).toMatchObject({ id: 'D-AGENTS-01', severity: 'BLOCK', ok: false });

      for (const file of EXPECTED_BC_AGENTS) {
        fs.writeFileSync(path.join(agentsDir, file), '# agent\n');
      }
      expect(checkCursorAgents(dir)).toEqual({ id: 'D-AGENTS-01', severity: 'BLOCK', ok: true });
    });
  });

  test('checkStaleGlobalSkill flags legacy skill directories', () => {
    withTempDir('doctor-stale-skill-', (dir) => {
      expect(checkStaleGlobalSkill(dir)).toEqual({ id: 'D-SKILL-01', severity: 'WARN', ok: true });
      fs.mkdirSync(path.join(dir, '.agents', 'skills', 'bc-campaign'), { recursive: true });
      expect(checkStaleGlobalSkill(dir)).toMatchObject({ id: 'D-SKILL-01', severity: 'WARN', ok: false });
    });
  });

  test('checkGeminiSymlinks and resolveSymlinkTarget detect broken symlinks', () => {
    if (!supportsSymlinks()) return;
    withTempDir('doctor-gemini-links-', (dir) => {
      const broken = path.join(dir, 'broken');
      fs.symlinkSync('./does-not-exist', broken);
      expect(resolveSymlinkTarget(broken)).toBe(path.join(dir, 'does-not-exist'));
      const [check] = checkGeminiSymlinks([broken]);
      expect(check).toMatchObject({ id: 'D-GEMINI-01', severity: 'WARN', ok: false });
    });
  });

  test('checkPluginVersionDriftChecks skips non-vendored repos', () => {
    withTempDir('doctor-drift-', (dir) => {
      const checks = checkPluginVersionDriftChecks(dir, dir);
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({ id: 'D-DRIFT-01', severity: 'WARN', ok: true, status: 'skip' });
    });
  });

  test('checkPluginVersionDriftChecks reads the Claude install under a non-empty CLAUDE_CONFIG_DIR', () => {
    withTempDir('doctor-drift-profile-', (dir) => {
      const [repo, home, profile] = ['repo', 'home', 'profile'].map((name) => path.join(dir, name));
      const write = (file: string, body: unknown) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(body));
      };
      const install = (configDir: string, version: string) =>
        write(path.join(configDir, 'plugins', 'installed_plugins.json'), {
          plugins: { 'blackhole@blackhole-marketplace': [{ scope: 'user', version }] },
        });
      write(path.join(repo, 'vendor', 'blackhole', 'package.json'), { version: '1.8.1' });
      install(path.join(home, '.claude'), '1.0.0');
      install(profile, '1.8.1');
      const claude = (env?: NodeJS.ProcessEnv) =>
        checkPluginVersionDriftChecks(repo, home, env).find((c) => c.id === 'D-DRIFT-CLAUDE');

      expect(claude({ CLAUDE_CONFIG_DIR: profile })).toMatchObject({ ok: true, status: 'pass' });
      expect(claude({ CLAUDE_CONFIG_DIR: '' })).toMatchObject({ ok: false, status: 'fail' });
      expect(claude()).toMatchObject({ ok: false, status: 'fail' });
    });
  });

  test('checkPluginRootScripts skips when BLACKHOLE_PLUGIN_ROOT is unset and repo has no untracked install', () => {
    withTempDir('doctor-plugin-scripts-', (dir) => {
      const res = checkPluginRootScripts(dir, {});
      expect(res).toMatchObject({ id: 'D-SCRIPTS-01', severity: 'WARN', ok: true, status: 'skip' });
    });
  });

  test('parseVerifyWarnings extracts V-CONFIG-02 warning rows', () => {
    const out = '  ✓ V-1 — ok\n  ⚠ V-CONFIG-02 — retired key foo\n';
    expect(parseVerifyWarnings(out)).toEqual([
      { id: 'V-CONFIG-02', severity: 'WARN', ok: false, detail: 'retired key foo' },
    ]);
  });

  test('runVerify skips spawning when DOCTOR_SKIP_VERIFY=1 in injected env', () => {
    let called = false;
    const checks = runVerify('/virtual/repo', {
      env: { DOCTOR_SKIP_VERIFY: '1' },
      spawn: () => {
        called = true;
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    expect(called).toBe(false);
    expect(checks).toEqual([{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: true }]);
  });

  test('runVerify returns passing D-VERIFY-01 and forwards expected spawn arguments', () => {
    let captured: { command: string; args: readonly string[]; cwd: string; stdio: string; encoding: string } | undefined;
    const checks = runVerify('/virtual/blackhole-repo', {
      env: {},
      spawn: (command, args, options) => {
        captured = { command, args, ...options };
        return { status: 0, stdout: '  ✓ V-1 — ok\n', stderr: '' };
      },
    });
    expect(captured).toEqual({
      command: 'bun',
      args: ['run', 'verify'],
      cwd: '/virtual/blackhole-repo',
      stdio: 'pipe',
      encoding: 'utf-8',
    });
    expect(checks).toEqual([{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: true }]);
  });

  test('runVerify appends V-CONFIG-02 warnings parsed from stdout on exit 0', () => {
    const checks = runVerify('/virtual/repo', {
      env: {},
      spawn: () => ({
        status: 0,
        stdout: '  ✓ V-1 — ok\n  ⚠ V-CONFIG-02 — retired key foo\n  ⚠ V-CONFIG-02 — retired key bar\n',
        stderr: '',
      }),
    });
    expect(checks).toEqual([
      { id: 'D-VERIFY-01', severity: 'BLOCK', ok: true },
      { id: 'V-CONFIG-02', severity: 'WARN', ok: false, detail: 'retired key foo' },
      { id: 'V-CONFIG-02', severity: 'WARN', ok: false, detail: 'retired key bar' },
    ]);
  });

  test('runVerify formats non-zero failure detail from stderr, falling back to stdout then exit code', () => {
    expect(
      runVerify('/virtual/repo', {
        env: {},
        spawn: () => ({ status: 1, stdout: 'stdout detail', stderr: '  stderr failure  \n' }),
      }),
    ).toEqual([{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: false, detail: 'stderr failure' }]);

    expect(
      runVerify('/virtual/repo', {
        env: {},
        spawn: () => ({ status: 2, stdout: '  stdout failure  \n', stderr: '   ' }),
      }),
    ).toEqual([{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: false, detail: 'stdout failure' }]);

    expect(
      runVerify('/virtual/repo', {
        env: {},
        spawn: () => ({ status: 127, stdout: '', stderr: '' }),
      }),
    ).toEqual([{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: false, detail: 'verify exited with code 127' }]);

    expect(
      runVerify('/virtual/repo', {
        env: {},
        spawn: () => ({ status: null, stdout: null, stderr: null }),
      }),
    ).toEqual([{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: false, detail: 'verify exited with code null' }]);
  });

  test('scripts/doctor.ts re-exports public harness-check symbols', () => {
    expect(doctorFacade.EXPECTED_BC_AGENTS).toBe(EXPECTED_BC_AGENTS);
    expect(doctorFacade.isBlackholeCheckout).toBe(isBlackholeCheckout);
    expect(doctorFacade.checkCursorAgents).toBe(checkCursorAgents);
    expect(doctorFacade.checkStaleGlobalSkill).toBe(checkStaleGlobalSkill);
    expect(doctorFacade.resolveSymlinkTarget).toBe(resolveSymlinkTarget);
    expect(doctorFacade.checkGeminiSymlinks).toBe(checkGeminiSymlinks);
    expect(doctorFacade.checkPluginVersionDriftChecks).toBe(checkPluginVersionDriftChecks);
    expect(doctorFacade.checkPluginRootScripts).toBe(checkPluginRootScripts);
    expect(doctorFacade.parseVerifyWarnings).toBe(parseVerifyWarnings);
  });
});
