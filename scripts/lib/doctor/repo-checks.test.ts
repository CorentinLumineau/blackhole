import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import * as doctorFacade from '../../doctor.ts';
import {
  checkAttributionSetting,
  checkDispatchWaiver,
  checkForgeResolution,
  checkGitEnv,
  checkMergeGate,
  checkStateKind,
  checkStateProtection,
  checkTargetRepo,
  runGhAuth,
} from './repo-checks.ts';

describe('doctor/repo-checks', () => {
  test('checkGitEnv returns null when no GIT_* override variables are set', () => {
    expect(checkGitEnv(process.cwd(), {})).toBeNull();
  });

  test('checkMergeGate validates merge_ready shape and gate_workflow against .github/workflows', () => {
    withTempDir('doctor-merge-gate-', (dir) => {
      const badMergeReady = checkMergeGate(dir, { merge_ready: 'invalid' });
      expect(badMergeReady).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(badMergeReady.detail).toContain('merge_ready must be an object');
      const badList = checkMergeGate(dir, { merge_ready: { cancelled_clears_on_later_skip: 'trust' } });
      expect(badList.detail).toContain('merge_ready.cancelled_clears_on_later_skip must be an array');
      const badTarget = checkMergeGate(dir, { merge_ready: { target_required_checks: 'verify main' } });
      expect(badTarget.ok).toBe(false);
      expect(badTarget.detail).toContain('merge_ready.target_required_checks must be an array');

      const baseOwnerGate = { pending_label: 'needs-owner', approved_label: 'owner-approved' };
      for (const hold_labels of ['wait', [''], [3]]) {
        const badHold = checkMergeGate(dir, { decisions: { owner_gate: { ...baseOwnerGate, hold_labels } } });
        expect(badHold.detail).toContain('decisions.owner_gate.hold_labels must be an array of non-empty strings');
      }
      expect(checkMergeGate(dir, { decisions: { owner_gate: { hold_labels: ['wait'] } } }).ok).toBe(true);
      const missingDir = checkMergeGate(dir, { decisions: { owner_gate: { ...baseOwnerGate, gate_workflow: 'CI' } } });
      expect(missingDir).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(missingDir.detail).toContain('.github/workflows/ not found');

      const wfDir = path.join(dir, '.github', 'workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      fs.writeFileSync(path.join(wfDir, 'ci.yml'), 'name: "Owner Gate"\non: [push]\n');

      const matched = checkMergeGate(dir, { decisions: { owner_gate: { ...baseOwnerGate, gate_workflow: 'Owner Gate' } } });
      expect(matched).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(matched.detail).toContain('gate_workflow=Owner Gate');

      const unmatched = checkMergeGate(dir, { decisions: { owner_gate: { ...baseOwnerGate, gate_workflow: 'Other' } } });
      expect(unmatched).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });

      const unset = checkMergeGate(dir, { decisions: { owner_gate: baseOwnerGate } });
      expect(unset).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(unset.detail).toContain('gate_workflow not set');
    });
  });

  test('checkMergeGate verifies gate_workflows alone and combined with gate_workflow', () => {
    withTempDir('doctor-merge-gate-multi-', (dir) => {
      const baseOwnerGate = { pending_label: 'needs-owner', approved_label: 'owner-approved' };

      // gate_workflows only when .github/workflows/ is absent must fail (never false-green)
      const missingDir = checkMergeGate(dir, {
        decisions: { owner_gate: { ...baseOwnerGate, gate_workflows: ['Owner Gate'] } },
      });
      expect(missingDir).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(missingDir.detail).toContain('gate_workflow=Owner Gate cannot be verified: .github/workflows/ not found');

      const wfDir = path.join(dir, '.github', 'workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      fs.writeFileSync(path.join(wfDir, 'gate.yml'), 'name: "Owner Gate"\non: [push]\n');
      fs.writeFileSync(path.join(wfDir, 'scan.yml'), 'name: Security Scan\non: [push]\n');

      // gate_workflows only: all exist
      const multiValid = checkMergeGate(dir, {
        decisions: { owner_gate: { ...baseOwnerGate, gate_workflows: ['Owner Gate', 'Security Scan'] } },
      });
      expect(multiValid).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(multiValid.detail).toBe('gate_workflows=Owner Gate, Security Scan; required_checks=0; ignored_checks=0');

      // gate_workflows only: single valid entry
      const singleInList = checkMergeGate(dir, {
        decisions: { owner_gate: { ...baseOwnerGate, gate_workflows: ['Security Scan'] } },
      });
      expect(singleInList).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(singleInList.detail).toBe('gate_workflow=Security Scan; required_checks=0; ignored_checks=0');

      // gate_workflows only: misspelled/missing workflow must fail (never false-green)
      const multiMissing = checkMergeGate(dir, {
        decisions: { owner_gate: { ...baseOwnerGate, gate_workflows: ['Owner Gate', 'Typo Scan'] } },
      });
      expect(multiMissing).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(multiMissing.detail).toContain('gate_workflow=Typo Scan does not match');
      expect(multiMissing.detail).not.toContain('Owner Gate');

      // Combined: gate_workflow valid, one entry in gate_workflows missing
      const combinedMissing = checkMergeGate(dir, {
        decisions: {
          owner_gate: { ...baseOwnerGate, gate_workflow: 'Owner Gate', gate_workflows: ['Security Scan', 'Missing Gate'] },
        },
      });
      expect(combinedMissing).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(combinedMissing.detail).toContain('gate_workflow=Missing Gate does not match');
      expect(combinedMissing.detail).not.toContain('Owner Gate');
      expect(combinedMissing.detail).not.toContain('Security Scan');

      // Combined: valid and duplicate workflow names are deduplicated
      const combinedDedup = checkMergeGate(dir, {
        decisions: {
          owner_gate: { ...baseOwnerGate, gate_workflow: 'Owner Gate', gate_workflows: ['Owner Gate', 'Security Scan', 'Security Scan'] },
        },
      });
      expect(combinedDedup).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(combinedDedup.detail).toBe('gate_workflows=Owner Gate, Security Scan; required_checks=0; ignored_checks=0');

      // Combined: duplicate missing workflow is reported only once
      const dupMissing = checkMergeGate(dir, {
        decisions: { owner_gate: { ...baseOwnerGate, gate_workflow: 'Ghost', gate_workflows: ['Ghost'] } },
      });
      expect(dupMissing).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(dupMissing.detail?.match(/gate_workflow=Ghost/g)).toHaveLength(1);
    });
  });

  test('checkMergeGate strips lone YAML comments in workflow name while preserving quoted and mid-token hashes', () => {
    withTempDir('doctor-merge-gate-yaml-comments-', (dir) => {
      const baseOwnerGate = { pending_label: 'needs-owner', approved_label: 'owner-approved' };
      const wfDir = path.join(dir, '.github', 'workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      fs.writeFileSync(path.join(wfDir, 'todo.yml'), 'name: #TODO\non: [push]\n');
      fs.writeFileSync(path.join(wfDir, 'pending.yml'), 'name: # pending\non: [push]\n');
      fs.writeFileSync(path.join(wfDir, 'hash-only.yml'), 'name: #\non: [push]\n');
      fs.writeFileSync(path.join(wfDir, 'quoted.yml'), 'name: "#1"\non: [push]\n');
      fs.writeFileSync(path.join(wfDir, 'quoted-spaced.yml'), 'name: "CI #1"  # trailing comment\non: [push]\n');
      fs.writeFileSync(path.join(wfDir, 'mid-token.yml'), 'name: CI#1\non: [push]\n');
      fs.writeFileSync(path.join(wfDir, 'trailing.yml'), 'name: Build  # trailing comment\non: [push]\n');
      fs.writeFileSync(path.join(wfDir, 'both.yml'), 'name: Gate#2 # trailing comment\non: [push]\n');

      for (const loneComment of ['#TODO', '# pending', '#']) {
        const res = checkMergeGate(dir, {
          decisions: { owner_gate: { ...baseOwnerGate, gate_workflow: loneComment } },
        });
        expect(res).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
        expect(res.detail).toContain(`gate_workflow=${loneComment} does not match`);
      }

      for (const validName of ['#1', 'CI #1', 'CI#1', 'Build', 'Gate#2']) {
        const res = checkMergeGate(dir, {
          decisions: { owner_gate: { ...baseOwnerGate, gate_workflow: validName } },
        });
        expect(res).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
        expect(res.detail).toContain(`gate_workflow=${validName}`);
      }
    });
  });

  test('checkTargetRepo blocks template placeholder repo', () => {
    withTempDir('doctor-target-repo-', (dir) => {
      const checks = checkTargetRepo(dir, { repo: 'owner/repo-name', target_branch: 'main' });
      expect(checks[0]).toMatchObject({ id: 'D-REPO-01', severity: 'BLOCK', ok: false });
      expect(checks[1]).toMatchObject({ id: 'D-REPO-02', severity: 'WARN', ok: true });
    });
  });

  test('checkForgeResolution and runGhAuth fail on unknown forge', () => {
    withTempDir('doctor-forge-res-', (dir) => {
      const forge = checkForgeResolution(dir, { forge: 'unknown-forge', repo: 'a/b' });
      expect(forge).toMatchObject({ id: 'D-FORGE-01', severity: 'BLOCK', ok: false });

      const auth = runGhAuth(dir, { forge: 'unknown-forge', repo: 'a/b' });
      expect(auth).toMatchObject({ id: 'D-GH-01', severity: 'BLOCK', ok: false });
    });
  });

  test('checkStateKind returns null outside a git work tree', () => {
    withTempDir('doctor-state-kind-', (dir) => {
      expect(checkStateKind(dir, { repo: 'a/b', target_branch: 'main' })).toBeNull();
    });
  });

  test('checkStateProtection passes when no .blackhole state files exist', () => {
    withTempDir('doctor-state-prot-', (dir) => {
      const res = checkStateProtection(dir, { homeDir: dir, env: {}, platform: 'darwin', peerWorktrees: [] });
      expect(res).toEqual({
        id: 'D-SANDBOX-01',
        severity: 'WARN',
        ok: true,
        detail: 'no .blackhole state files present',
      });
    });
  });

  test('checkAttributionSetting passes when settings blank attribution', () => {
    withTempDir('doctor-attrib-', (dir) => {
      fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.claude', 'settings.local.json'),
        JSON.stringify({ attribution: { commit: '', pr: '', sessionUrl: false } }),
      );
      expect(checkAttributionSetting(dir, dir, {})).toEqual({
        id: 'D-ATTRIB-01',
        severity: 'WARN',
        ok: true,
        detail: 'attribution is blank',
      });
    });
  });

  test('checkDispatchWaiver passes on empty repo without waiver files', () => {
    withTempDir('doctor-waiver-', (dir) => {
      expect(checkDispatchWaiver(dir)).toEqual({ id: 'D-DISPATCH-01', severity: 'WARN', ok: true });
    });
  });

  test('scripts/doctor.ts re-exports public repo-check functions', () => {
    expect(doctorFacade.checkGitEnv).toBe(checkGitEnv);
    expect(doctorFacade.checkTargetRepo).toBe(checkTargetRepo);
    expect(doctorFacade.checkMergeGate).toBe(checkMergeGate);
    expect(doctorFacade.checkStateKind).toBe(checkStateKind);
    expect(doctorFacade.checkDispatchWaiver).toBe(checkDispatchWaiver);
    expect(doctorFacade.checkStateProtection).toBe(checkStateProtection);
    expect(doctorFacade.checkAttributionSetting).toBe(checkAttributionSetting);
  });
});
