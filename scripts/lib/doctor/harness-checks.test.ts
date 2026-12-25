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

  test('runVerify respects DOCTOR_SKIP_VERIFY=1', () => {
    const prev = process.env.DOCTOR_SKIP_VERIFY;
    process.env.DOCTOR_SKIP_VERIFY = '1';
    try {
      expect(runVerify(process.cwd())).toEqual([{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: true }]);
    } finally {
      if (prev === undefined) delete process.env.DOCTOR_SKIP_VERIFY;
      else process.env.DOCTOR_SKIP_VERIFY = prev;
    }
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
