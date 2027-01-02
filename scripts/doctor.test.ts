import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { cleanGitEnv, runGit, supportsSymlinks, withTempDir } from './lib/test-fixtures.ts';
import { rewriteRootPinnedInvocations } from './lib/build/claude-plugin-runtime.ts';
import { ensureStateIgnored } from './lib/repo-state-kind.ts';
import { formatVerifyResultLine, formatVerifySummary } from './verify.ts';
import {
  EXPECTED_BC_AGENTS,
  checkCursorAgents,
  checkDispatchWaiver,
  checkGeminiSymlinks,
  checkGitEnv,
  checkMergeGate,
  checkPipeline,
  checkPrSizing,
  checkRetiredConfigKeys,
  checkVersionBump,
  checkPluginVersionDriftChecks,
  checkStaleGlobalSkill,
  checkTargetRepo,
  checkStateKind,
  checkStateProtection,
  checkAttributionSetting,
  checkPluginRootScripts,
  exitCodeFromChecks,
  formatCheckLine,
  formatDoctorSummary,
  isBlackholeCheckout,
  parseVerifyWarnings,
  checkoutSkipNote,
  resolveCheckStatus,
  runDoctorChecks,
  validateConfigJson,
  type DoctorCheck,
} from './doctor';

const validConfig = JSON.stringify({
  repo: 'owner/repo',
  target_branch: 'main',
  forge: 'github',
});

describe('validateConfigJson', () => {
  test('accepts valid fixture shape', () => {
    const result = validateConfigJson(validConfig);
    expect(result.ok).toBe(true);
  });

  test('rejects invalid JSON', () => {
    const result = validateConfigJson('{ not json');
    expect(result.ok).toBe(false);
    expect(result.detail).toBeDefined();
  });

  test('rejects missing required key', () => {
    const result = validateConfigJson(JSON.stringify({ repo: 'a/b' }));
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/target_branch/);
  });

  test('rejects empty required string', () => {
    const result = validateConfigJson(
      JSON.stringify({ repo: '', target_branch: 'main', forge: 'github' }),
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/repo/);
  });
});

describe('checkRetiredConfigKeys (D-CONFIG-03)', () => {
  test('passes when config has only active keys', () => {
    const check = checkRetiredConfigKeys({
      repo: 'owner/repo',
      target_branch: 'main',
      forge: 'github',
      parallel_max: 4,
      docs_governance: { enabled: true },
      kaizen: { enabled: false, max_waves: 10 },
      incident_mode: { enabled: false, parallel_max_override: 1 },
      usage_budget: { enabled: true, weekly: { stop_campaign_at: 100 } },
    });
    expect(check).toEqual({ id: 'D-CONFIG-03', severity: 'WARN', ok: true });
  });

  test('warns on top-level, nested, and empty-object retired keys without blocking', () => {
    const check = checkRetiredConfigKeys({
      repo: 'owner/repo',
      target_branch: 'main',
      forge: 'github',
      auto_sync: true,
      worker_model_policy: 'cost-optimized',
      docs_governance: { enabled: true, severity_overrides: {} },
      router_confidence_thresholds: { split: 70 },
      usage_budget: { enabled: true, max_workers: 12 },
    });
    expect(check).toMatchObject({ id: 'D-CONFIG-03', severity: 'WARN', ok: false });
    expect(check.detail).toContain('auto_sync');
    expect(check.detail).toContain('worker_model_policy');
    expect(check.detail).toContain('docs_governance.severity_overrides');
    expect(check.detail).toContain('router_confidence_thresholds.split');
    expect(check.detail).toContain('usage_budget.max_workers');
    expect(exitCodeFromChecks([check])).toBe(0);
  });

  test('a registry that cannot be loaded is an advisory WARN row, never a crash or a block', () => {
    const check = checkRetiredConfigKeys({ repo: 'owner/repo' }, undefined, () => {
      throw new Error('retired-config-keys.json not found under /x');
    });
    expect(check).toMatchObject({ id: 'D-CONFIG-03', severity: 'WARN', ok: false });
    expect(check.detail).toContain('retired config keys unreadable');
    expect(check.detail).toContain('not found under /x');
    expect(exitCodeFromChecks([check])).toBe(0);
  });

  test('runDoctorChecks emits D-CONFIG-03 as WARN for a valid config with retired keys', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-retired-'));
    try {
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.blackhole', 'config.json'),
        JSON.stringify({
          repo: 'owner/repo',
          target_branch: 'main',
          forge: 'github',
          worker_model_policy: 'cost-optimized',
        }),
      );
      const checks = runDoctorChecks(dir);
      const retiredCheck = checks.find((c) => c.id === 'D-CONFIG-03');
      expect(retiredCheck).toMatchObject({ id: 'D-CONFIG-03', severity: 'WARN', ok: false });
      expect(retiredCheck?.detail).toContain('worker_model_policy');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('checkCursorAgents', () => {
  test('passes when all expected bc agents present', () => {
    withTempDir('doctor-agents-', (root) => {
      const agentsDir = path.join(root, '.cursor', 'agents');
      fs.mkdirSync(agentsDir, { recursive: true });
      for (const name of EXPECTED_BC_AGENTS) {
        fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
      }

      const check = checkCursorAgents(root);
      expect(check.ok).toBe(true);
      expect(check.id).toBe('D-AGENTS-01');
    });
  });

  test('fails when one fewer than expected agents present', () => {
    withTempDir('doctor-agents-', (root) => {
      const agentsDir = path.join(root, '.cursor', 'agents');
      fs.mkdirSync(agentsDir, { recursive: true });
      for (const name of EXPECTED_BC_AGENTS.slice(0, EXPECTED_BC_AGENTS.length - 1)) {
        fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
      }

      const check = checkCursorAgents(root);
      expect(check.ok).toBe(false);
      expect(check.detail).toMatch(/build/);
    });
  });

  test('fails when hunt/routing agents missing but legacy five present', () => {
    withTempDir('doctor-agents-', (root) => {
      const agentsDir = path.join(root, '.cursor', 'agents');
      fs.mkdirSync(agentsDir, { recursive: true });
      const legacyFive = ['coordinator.md', 'orchestrator.md', 'planner.md', 'implementer.md', 'reviewer.md'];
      for (const name of legacyFive) {
        fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
      }

      const check = checkCursorAgents(root);
      expect(check.ok).toBe(false);
      expect(check.detail).toMatch(/router\.md|investigator\.md|hunter\.md/);
    });
  });

  test('fails when agents directory missing', () => {
    withTempDir('doctor-agents-', (root) => {
      const check = checkCursorAgents(root);
      expect(check.ok).toBe(false);
      expect(check.detail).toMatch(/build/);
    });
  });
});

describe('checkStaleGlobalSkill', () => {
  test('ok when stale skill path absent', () => {
    withTempDir('doctor-home-', (home) => {
      const check = checkStaleGlobalSkill(home);
      expect(check.ok).toBe(true);
      expect(check.severity).toBe('WARN');
      expect(check.id).toBe('D-SKILL-01');
    });
  });

  test('warn when stale skill path (backlog-campaign generation) exists', () => {
    withTempDir('doctor-home-', (home) => {
      const skillDir = path.join(home, '.agents', 'skills', 'backlog-campaign');
      fs.mkdirSync(skillDir, { recursive: true });

      const check = checkStaleGlobalSkill(home);
      expect(check.ok).toBe(false);
      expect(check.severity).toBe('WARN');
      expect(check.detail).toMatch(/blackhole/);
    });
  });

  test('warn when stale skill path (bc-campaign generation) exists', () => {
    withTempDir('doctor-home-', (home) => {
      const skillDir = path.join(home, '.agents', 'skills', 'bc-campaign');
      fs.mkdirSync(skillDir, { recursive: true });

      const check = checkStaleGlobalSkill(home);
      expect(check.ok).toBe(false);
      expect(check.severity).toBe('WARN');
      expect(check.detail).toMatch(/blackhole/);
    });
  });
});

describe('checkGeminiSymlinks', () => {
  test('ok when paths absent', () => {
    const checks = checkGeminiSymlinks(['/nonexistent/a', '/nonexistent/b']);
    expect(checks).toHaveLength(2);
    expect(checks.every((c) => c.ok)).toBe(true);
  });

  test.skipIf(!supportsSymlinks())('ok when symlink target exists', () => {
    withTempDir('doctor-symlink-', (base) => {
      const target = path.join(base, 'target');
      fs.mkdirSync(target);
      const link = path.join(base, 'link');
      fs.symlinkSync(target, link);

      const checks = checkGeminiSymlinks([link]);
      expect(checks[0].ok).toBe(true);
      expect(checks[0].severity).toBe('WARN');
    });
  });

  test.skipIf(!supportsSymlinks())('warn when symlink target missing', () => {
    withTempDir('doctor-symlink-', (base) => {
      const link = path.join(base, 'broken-link');
      fs.symlinkSync(path.join(base, 'missing-target'), link);

      const checks = checkGeminiSymlinks([link]);
      expect(checks[0].ok).toBe(false);
      expect(checks[0].severity).toBe('WARN');
      expect(checks[0].detail).toMatch(/broken|missing/i);
    });
  });

  test('ok for regular file (not a symlink)', () => {
    withTempDir('doctor-symlink-', (base) => {
      const file = path.join(base, 'regular');
      fs.writeFileSync(file, 'content');

      const checks = checkGeminiSymlinks([file]);
      expect(checks[0].ok).toBe(true);
    });
  });

  test('assigns a distinct D-GEMINI id to every path, including the 5th active blackhole path', () => {
    const checks = checkGeminiSymlinks([
      '/nonexistent/a',
      '/nonexistent/b',
      '/nonexistent/c',
      '/nonexistent/d',
      '/nonexistent/e',
    ]);
    expect(checks.map((c) => c.id)).toEqual([
      'D-GEMINI-01',
      'D-GEMINI-02',
      'D-GEMINI-03',
      'D-GEMINI-04',
      'D-GEMINI-05',
    ]);
  });
});

describe('exitCodeFromChecks', () => {
  test('returns 1 when any BLOCK check fails', () => {
    const checks: DoctorCheck[] = [
      { id: 'D-CONFIG-01', severity: 'BLOCK', ok: true },
      { id: 'D-AGENTS-01', severity: 'BLOCK', ok: false },
    ];
    expect(exitCodeFromChecks(checks)).toBe(1);
  });

  test('returns 0 when only WARN checks fail', () => {
    const checks: DoctorCheck[] = [
      { id: 'D-CONFIG-01', severity: 'BLOCK', ok: true },
      { id: 'D-SKILL-01', severity: 'WARN', ok: false },
    ];
    expect(exitCodeFromChecks(checks)).toBe(0);
  });

  test('returns 0 when all checks pass', () => {
    const checks: DoctorCheck[] = [
      { id: 'D-CONFIG-01', severity: 'BLOCK', ok: true },
      { id: 'D-SKILL-01', severity: 'WARN', ok: true },
    ];
    expect(exitCodeFromChecks(checks)).toBe(0);
  });
});

describe('runDoctorChecks repo root', () => {
  const withEnv = <T>(env: Record<string, string | undefined>, fn: () => T): T => {
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      return fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };

  const withCheckout = <T>(fn: (dir: string) => T): T =>
    withTempDir('doctor-checkout-', (dir) => {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'blackhole' }));
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.writeFileSync(path.join(dir, 'scripts', 'verify.ts'), '');
      return fn(dir);
    });

  test('a consumer repo is not a blackhole checkout', () => {
    withTempDir('doctor-consumer-', (consumer) => {
      fs.writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'some-app' }));
      expect(isBlackholeCheckout(consumer)).toBe(false);
    });
    withCheckout((checkout) => {
      expect(isBlackholeCheckout(checkout)).toBe(true);
    });
  });

  test('outside a checkout, verify is not run and the missing config is the BLOCK failure', () => {
    withTempDir('doctor-consumer-', (consumer) => {
      const checks = withEnv({ DOCTOR_SKIP_VERIFY: undefined, CAMPAIGN_CONFIG: undefined }, () =>
        runDoctorChecks(consumer),
      );
      expect(checks.map((c) => c.id)).not.toContain('D-VERIFY-01');
      expect(checks.map((c) => c.id)).not.toContain('D-AGENTS-01');
      const config = checks.find((c) => c.id === 'D-CONFIG-01');
      expect(config?.ok).toBe(false);
      expect(config?.detail).toContain(path.join(consumer, '.blackhole', 'config.json'));
    });
  });

  test('a failing verify in a checkout is a BLOCK with its stderr as detail', () => {
    withCheckout((checkout) => {
      fs.writeFileSync(
        path.join(checkout, 'package.json'),
        JSON.stringify({ name: 'blackhole', scripts: { verify: 'echo boom >&2; exit 1' } }),
      );
      const checks = withEnv({ DOCTOR_SKIP_VERIFY: undefined, CAMPAIGN_CONFIG: undefined }, () => runDoctorChecks(checkout));
      expect(checks[0]).toMatchObject({ id: 'D-VERIFY-01', severity: 'BLOCK', ok: false });
      expect(checks[0].detail).toContain('boom');
    });
  }, 60_000);

  test('verify advisory warnings (e.g. untracked local V-CONFIG-02) surface as WARN rows and doctor still exits 0', () => {
    const results = [
      { id: 'V-BUILD-01', ok: true },
      { id: 'V-ADR-08', ok: true, detail: 'unrelated advisory' },
      { id: 'V-CONFIG-02', ok: true, detail: 'keys in untracked local .blackhole/config.json absent from config-template.md: reason' },
    ];
    const parsed = parseVerifyWarnings(`blackhole verify\n\n${results.map(formatVerifyResultLine).join('\n')}\n${formatVerifySummary(results)}\n`);
    expect(parsed).toEqual([
      {
        id: 'V-CONFIG-02',
        severity: 'WARN',
        ok: false,
        detail: 'keys in untracked local .blackhole/config.json absent from config-template.md: reason',
      },
    ]);

    withCheckout((checkout) => {
      fs.writeFileSync(
        path.join(checkout, 'package.json'),
        JSON.stringify({
          name: 'blackhole',
          scripts: {
            verify: "bun -e \"console.log('  \\u26a0 V-CONFIG-02 \\u2014 keys in untracked local .blackhole/config.json absent from config-template.md: reason')\"",
          },
        }),
      );
      const agentsDir = path.join(checkout, '.cursor', 'agents');
      fs.mkdirSync(agentsDir, { recursive: true });
      for (const name of EXPECTED_BC_AGENTS) {
        fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
      }
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-verify-warn-home-'));
      try {
        const checks = withEnv({ DOCTOR_SKIP_VERIFY: undefined, CAMPAIGN_CONFIG: undefined }, () =>
          runDoctorChecks(checkout, { homeDir: home }),
        );
        expect(checks[0]).toEqual({ id: 'D-VERIFY-01', severity: 'BLOCK', ok: true });
        const warnRow = checks.find((c) => c.id === 'V-CONFIG-02');
        expect(warnRow).toMatchObject({ id: 'V-CONFIG-02', severity: 'WARN', ok: false });
        expect(warnRow?.detail).toContain('reason');
        expect(exitCodeFromChecks(checks)).toBe(0);
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    });
  }, 60_000);

  const forgeChecks = (configForge: string, env: Record<string, string | undefined>): DoctorCheck[] =>
    withTempDir('doctor-forge-', (repo) => {
      fs.mkdirSync(path.join(repo, '.blackhole'));
      fs.writeFileSync(
        path.join(repo, '.blackhole', 'config.json'),
        JSON.stringify({ ...JSON.parse(validConfig), forge: configForge }),
      );
      return withEnv({ CAMPAIGN_CONFIG: undefined, ...env }, () => runDoctorChecks(repo));
    });

  test('an unresolvable forge blocks the forge row and skips the auth row', () => {
    const checks = forgeChecks('sourcehut', {});
    expect(checks.find((c) => c.id === 'D-FORGE-01')).toMatchObject({ severity: 'BLOCK', ok: false });
    expect(checks.map((c) => c.id)).not.toContain('D-GH-01');
  }, 60_000);

  test('a forge CLI that is not logged in blocks the auth row only', () => {
    withTempDir('doctor-gh-stub-', (bin) => {
      fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho "not logged in" >&2\nexit 1\n', { mode: 0o755 });
      const checks = forgeChecks('github', { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
      expect(checks.find((c) => c.id === 'D-FORGE-01')?.ok).toBe(true);
      expect(checks.find((c) => c.id === 'D-GH-01')).toMatchObject({ severity: 'BLOCK', ok: false });
    });
  }, 60_000);

  test('inside a checkout, verify still runs', () => {
    withCheckout((checkout) => {
      const checks = withEnv({ DOCTOR_SKIP_VERIFY: '1', CAMPAIGN_CONFIG: undefined }, () =>
        runDoctorChecks(checkout),
      );
      expect(checks[0]).toEqual({ id: 'D-VERIFY-01', severity: 'BLOCK', ok: true });
      expect(checks.find((c) => c.id === 'D-AGENTS-01')?.ok).toBe(false);
    });
  });
});

describe('checkoutSkipNote', () => {
  test('outside a checkout, names the skipped checkout-only checks once', () => {
    expect(checkoutSkipNote(false)).toBe('  - D-VERIFY-01, D-AGENTS-01 — skipped (not a blackhole checkout)');
  });

  test('inside a checkout, prints nothing', () => {
    expect(checkoutSkipNote(true)).toBeNull();
  });
});

describe('checkPrSizing (D-PRSIZING-01)', () => {
  test('an absent block is ok and reports effective issue mode', () => {
    const check = checkPrSizing({});
    expect(check).toMatchObject({ id: 'D-PRSIZING-01', severity: 'WARN', ok: true });
    expect(check.detail).toContain('declared=issue');
    expect(check.detail).toContain('effective=issue');
  });

  test('an empty block declares milestone, warns on degradation to issue, and never blocks', () => {
    const check = checkPrSizing({ wave_scheduling: { pr_sizing: {} } });
    expect(check).toMatchObject({ id: 'D-PRSIZING-01', severity: 'WARN', ok: false });
    expect(check.detail).toContain('declared=milestone');
    expect(check.detail).toContain('effective=issue');
    expect(check.detail).toContain('consumer_gate_ready is not true');
    expect(check.detail).toContain('ac_tag_pattern is not set');
    expect(check.detail).not.toContain('grouping engine not active');
    expect(exitCodeFromChecks([check])).toBe(0);
  });

  test('an invalid block fails with the key path and never blocks', () => {
    const check = checkPrSizing({ wave_scheduling: { pr_sizing: { consumer_gate_ready: 'x' } } });
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('wave_scheduling.pr_sizing.consumer_gate_ready');
    expect(exitCodeFromChecks([check])).toBe(0);
  });

  test('readiness met declares and resolves to milestone with ok: true', () => {
    const check = checkPrSizing({
      wave_scheduling: { pr_sizing: { consumer_gate_ready: true, ac_tag_pattern: 'x' } },
    });
    expect(check).toMatchObject({ id: 'D-PRSIZING-01', severity: 'WARN', ok: true });
    expect(check.detail).toContain('declared=milestone');
    expect(check.detail).toContain('effective=milestone');
  });
});

describe('checkPrSizing per-initiative overrides (D-PRSIZING-01)', () => {
  const cfg = (initiatives: unknown) => ({ wave_scheduling: { pr_sizing: { consumer_gate_ready: true, ac_tag_pattern: 'x', initiatives } } });

  test('a ceiling breach fails with the exact key path first in the detail', () => {
    const check = checkPrSizing(cfg({ alpha: { max_loc: 5000 } }));
    expect(check).toMatchObject({ id: 'D-PRSIZING-01', ok: false });
    expect(check.detail.startsWith('wave_scheduling.pr_sizing.initiatives.alpha.max_loc')).toBe(true);
    expect(exitCodeFromChecks([check])).toBe(0);
  });

  test('a valid override keeps ok tied to declared vs effective mode and names the override count', () => {
    const check = checkPrSizing(cfg({ alpha: { max_loc: 900 }, beta: { max_files: 20 } }));
    expect(check).toMatchObject({ id: 'D-PRSIZING-01', ok: true });
    expect(check.detail).toContain('initiatives 2 with budget override(s)');
  });
});

describe('checkPipeline (D-PIPELINE-01)', () => {
  test('reports the CI mode, blocking when the block is absent', () => {
    expect(checkPipeline({})).toEqual({ id: 'D-PIPELINE-01', severity: 'WARN', ok: true, detail: 'ci_mode blocking' });
    expect(checkPipeline({ pipeline: { ci_mode: 'async' } }).detail).toBe('ci_mode async');
  });

  test('an invalid block fails with the key path and never blocks', () => {
    const check = checkPipeline({ pipeline: { ci_mode: 'fast' } });
    expect(check).toMatchObject({ ok: false, detail: expect.stringContaining('pipeline.ci_mode') });
    expect(exitCodeFromChecks([check])).toBe(0);
  });
});

describe('checkVersionBump (D-RELEASE-01)', () => {
  test('an absent block is ok and reports the at-cut default as undeclared', () => {
    const check = checkVersionBump({}, os.tmpdir());
    expect(check).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: true });
    expect(check.detail).toContain('at-cut');
    expect(check.detail).toContain('default');
  });

  test('a declared model is reported as declared', () => {
    const check = checkVersionBump({ release: { version_bump: 'per-pr' } }, os.tmpdir());
    expect(check.ok).toBe(true);
    expect(check.detail).toContain('per-pr');
    expect(check.detail).toContain('declared');
    expect(check.detail).not.toContain('default');
  });

  test('an invalid value fails with the key path and never blocks', () => {
    const check = checkVersionBump({ release: { version_bump: 'weekly' } }, os.tmpdir());
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('release.version_bump');
    expect(exitCodeFromChecks([check])).toBe(0);
  });

  test('valid release.hold_paths passes and malformed release.hold_paths warns with key path', () => {
    const valid = checkVersionBump({ release: { version_bump: 'per-pr', hold_paths: ['ops/*.sh', '.github/releases/'] } }, os.tmpdir());
    expect(valid).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: true });
    expect(valid.detail).toContain('release.hold_paths');
    expect(valid.detail).toContain('2 pattern(s)');

    for (const bad of ['ops/*.sh', [''], ['[unclosed']]) {
      const invalid = checkVersionBump({ release: { hold_paths: bad } }, os.tmpdir());
      expect(invalid).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: false });
      expect(invalid.detail).toContain('release.hold_paths:');
      expect(exitCodeFromChecks([invalid])).toBe(0);
    }
  });

  const withRepo = (fn: (repo: string) => void) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-release-'));
    try {
      fs.mkdirSync(path.join(repo, 'docs'));
      fs.writeFileSync(path.join(repo, 'docs', 'RELEASING.md'), '# releasing\n');
      fn(repo);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  };

  test('valid pr_trailers and an existing doc pass and the detail names both', () => {
    withRepo((repo) => {
      const check = checkVersionBump({ release: { pr_trailers: ['Release-Note'], doc: 'docs/RELEASING.md' } }, repo);
      expect(check).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: true });
      expect(check.detail).toContain('release.pr_trailers 1 name(s)');
      expect(check.detail).toContain('release.doc docs/RELEASING.md');
    });
  });

  test('malformed release.pr_trailers warns with the key path and never blocks', () => {
    withRepo((repo) => {
      for (const bad of ['Release-Note', '', [''], [42]]) {
        const invalid = checkVersionBump({ release: { pr_trailers: bad } }, repo);
        expect(invalid).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: false });
        expect(invalid.detail).toContain('release.pr_trailers');
        expect(exitCodeFromChecks([invalid])).toBe(0);
      }
    });
  });

  test('a release.doc naming a missing file or a directory warns with the key path', () => {
    withRepo((repo) => {
      const missing = checkVersionBump({ release: { doc: 'docs/MISSING.md' } }, repo);
      expect(missing).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: false });
      expect(missing.detail).toBe('release.doc: docs/MISSING.md does not exist');
      expect(checkVersionBump({ release: { doc: 'docs' } }, repo).ok).toBe(false);
      expect(exitCodeFromChecks([missing])).toBe(0);
    });
  });
});

describe('checkStateKind', () => {
  const config = { repo: 'o/r', target_branch: 'main', forge: 'github' };
  const commitAll = (repo: string, message: string) => {
    runGit(repo, ['add', '-A']);
    runGit(repo, ['commit', '--quiet', '-m', message]);
  };
  const withClones = (fn: (a: string, b: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-state-kind-'));
    const remote = path.join(dir, 'remote.git');
    runGit(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
    const clone = (name: string) => {
      const repo = path.join(dir, name);
      runGit(dir, ['clone', '--quiet', remote, repo]);
      runGit(repo, ['config', 'user.email', 't@example.com']);
      runGit(repo, ['config', 'user.name', 'T']);
      return repo;
    };
    const a = clone('a');
    fs.mkdirSync(path.join(a, '.blackhole'));
    fs.writeFileSync(path.join(a, '.blackhole', 'queue.json'), '{}\n');
    commitAll(a, 'init');
    runGit(a, ['push', '--quiet', 'origin', 'main']);
    const b = clone('b');
    try {
      fn(a, b);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('a tracked repo behind origin blocks, naming repo and branch', () => {
    withClones((a, b) => {
      fs.writeFileSync(path.join(b, '.blackhole', 'queue.json'), '{"v":2}\n');
      commitAll(b, 'state');
      runGit(b, ['push', '--quiet', 'origin', 'main']);
      const check = checkStateKind(a, config);
      expect(check).toMatchObject({ id: 'state-kind', severity: 'BLOCK', ok: false });
      expect(check?.detail).toContain('o/r');
      expect(check?.detail).toContain('origin/main');
      expect(exitCodeFromChecks([check as DoctorCheck])).not.toBe(0);
    });
  });

  test('a tracked repo that cannot be fetched warns: offline is not stale', () => {
    withClones((a) => {
      runGit(a, ['remote', 'set-url', 'origin', path.join(a, 'missing.git')]);
      const check = checkStateKind(a, config);
      expect(check).toMatchObject({ id: 'state-kind', severity: 'WARN', ok: false });
      expect(check?.detail).toContain('cannot verify');
      expect(exitCodeFromChecks([check as DoctorCheck])).toBe(0);
    });
  });

  test('a tracked repo level with origin reports its kind', () => {
    withClones((a) => {
      expect(checkStateKind(a, config)).toEqual({ id: 'state-kind', severity: 'WARN', ok: true, detail: 'tracked' });
    });
  });

  test('a worktree without tracked state is not told to hide the state another checkout tracks', () => {
    withClones((a) => {
      const linked = path.join(path.dirname(a), 'linked');
      runGit(a, ['worktree', 'add', '--quiet', '-b', 'bare', linked]);
      runGit(linked, ['rm', '--quiet', '-r', '.blackhole']);
      runGit(linked, ['commit', '--quiet', '-m', 'no state']);
      expect(checkStateKind(linked, config)).toMatchObject({ ok: true, detail: 'local' });
    });
  });

  test('a local repo reports local; a directory without git adds no row', () => {
    withTempDir('doctor-state-local-', (local) => {
      runGit(local, ['init', '--quiet', '-b', 'main']);
      fs.writeFileSync(path.join(local, '.gitignore'), '.blackhole/\n');
      expect(checkStateKind(local, config)).toEqual({ id: 'state-kind', severity: 'WARN', ok: true, detail: 'local' });
    });
    withTempDir('doctor-state-nogit-', (bare) => {
      expect(checkStateKind(bare, config)).toBeNull();
    });
  });
});

describe('checkGitEnv (D-GITENV-01)', () => {
  const withRepo = <T>(fn: (dir: string) => T): T =>
    withTempDir('doctor-gitenv-', (raw) => {
      const dir = fs.realpathSync(raw);
      runGit(dir, ['init', '--quiet']);
      return fn(dir);
    });
  const baseEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
    return { ...env, ...extra };
  };

  test('a GIT_DIR naming another repo is a BLOCK failure that fails the run', () => {
    withRepo((a) =>
      withRepo((b) => {
        const row = checkGitEnv(a, baseEnv({ GIT_DIR: path.join(b, '.git') }));
        expect(row?.id).toBe('D-GITENV-01');
        expect(row?.severity).toBe('BLOCK');
        expect(row?.ok).toBe(false);
        expect(row?.detail).toContain('GIT_DIR');
        expect(row?.detail).toContain(path.join(b, '.git'));
        expect(row?.detail).toContain('unset GIT_DIR');
        expect(exitCodeFromChecks([row as DoctorCheck])).toBe(1);
      }),
    );
  });

  test('a clean environment adds no row; an agreeing variable passes', () => {
    withRepo((a) => {
      expect(checkGitEnv(a, baseEnv())).toBeNull();
      expect(checkGitEnv(a, baseEnv({ GIT_DIR: path.join(a, '.git') }))?.ok).toBe(true);
    });
  });

  test('runDoctorChecks reports it first, and only when the variable is set', () => {
    withRepo((a) =>
      withRepo((b) => {
        const saved = { dir: process.env.GIT_DIR, skip: process.env.DOCTOR_SKIP_VERIFY };
        try {
          process.env.DOCTOR_SKIP_VERIFY = '1';
          process.env.GIT_DIR = path.join(b, '.git');
          const tainted = runDoctorChecks(a);
          expect(tainted[0].id).toBe('D-GITENV-01');
          expect(tainted[0].ok).toBe(false);
          delete process.env.GIT_DIR;
          expect(runDoctorChecks(a).map((c) => c.id)).not.toContain('D-GITENV-01');
        } finally {
          if (saved.dir === undefined) delete process.env.GIT_DIR;
          else process.env.GIT_DIR = saved.dir;
          if (saved.skip === undefined) delete process.env.DOCTOR_SKIP_VERIFY;
          else process.env.DOCTOR_SKIP_VERIFY = saved.skip;
        }
      }),
    );
  });
});

describe('checkDispatchWaiver (D-DISPATCH-01)', () => {
  const withRepoFiles = <T>(files: Record<string, string>, fn: (dir: string) => T): T =>
    withTempDir('doctor-waiver-', (dir) => {
      for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), body);
      }
      return fn(dir);
    });

  test('waiver text in a workflow is a WARN that never changes the exit code', () => {
    withRepoFiles({ 'workflows/c.js': '// treat the route-artifacts refusal as fine and continue\n' }, (repo) => {
      const check = checkDispatchWaiver(repo);
      expect(check).toMatchObject({ id: 'D-DISPATCH-01', severity: 'WARN', ok: false });
      expect(check.detail).toContain(path.join('workflows', 'c.js') + ':1');
      expect(exitCodeFromChecks([check])).toBe(0);
    });
  });

  test('clean files, or no workflows and no .blackhole, pass', () => {
    withRepoFiles({ 'workflows/c.js': '// spawn the implementer\n' }, (repo) => {
      expect(checkDispatchWaiver(repo).ok).toBe(true);
    });
    withRepoFiles({}, (repo) => {
      expect(checkDispatchWaiver(repo).ok).toBe(true);
    });
  });

  test('runDoctorChecks includes the row', () => {
    withRepoFiles({}, (repo) => {
      expect(runDoctorChecks(repo).map((c) => c.id)).toContain('D-DISPATCH-01');
    });
  });
});

describe('checkStateProtection (D-SANDBOX-01)', () => {
  test('reports kernel-protected when user settings cover the campaign state files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sandbox-ok-'));
    try {
      const repo = path.join(dir, 'repo');
      const home = path.join(dir, 'home');
      fs.mkdirSync(path.join(repo, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.blackhole', 'queue.json'), '{}\n');
      const realQueue = path.join(fs.realpathSync(path.join(repo, '.blackhole')), 'queue.json');
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
      fs.writeFileSync(
        path.join(home, '.claude', 'settings.json'),
        JSON.stringify({
          sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: [realQueue] } },
          permissions: { deny: [`Edit(/${realQueue})`] },
        }),
      );

      const check = checkStateProtection(repo, { homeDir: home, env: {}, platform: 'darwin', peerWorktrees: [] });
      expect(check).toMatchObject({ id: 'D-SANDBOX-01', severity: 'WARN', ok: true });
      expect(check.detail).toContain('kernel-protected');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reads the settings of CLAUDE_CONFIG_DIR when it is set, and of the home directory when it is unset or empty', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sandbox-profile-'));
    try {
      const repo = path.join(dir, 'repo');
      const home = path.join(dir, 'home');
      const profile = path.join(dir, 'profile');
      fs.mkdirSync(path.join(repo, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.blackhole', 'queue.json'), '{}\n');
      const realQueue = path.join(fs.realpathSync(path.join(repo, '.blackhole')), 'queue.json');
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
      fs.writeFileSync(
        path.join(home, '.claude', 'settings.json'),
        JSON.stringify({
          sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: [realQueue] } },
          permissions: { deny: [`Edit(/${realQueue})`] },
        }),
      );
      fs.mkdirSync(profile);
      fs.writeFileSync(path.join(profile, 'settings.json'), '{}');
      const ok = (env: NodeJS.ProcessEnv): boolean => checkStateProtection(repo, { homeDir: home, env, platform: 'darwin', peerWorktrees: [] }).ok;

      expect(ok({ CLAUDE_CONFIG_DIR: profile })).toBe(false);
      expect(ok({ CLAUDE_CONFIG_DIR: '' })).toBe(true);
      expect(ok({})).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a home directory given to runDoctorChecks wins over CLAUDE_CONFIG_DIR', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sandbox-home-'));
    const before = process.env.CLAUDE_CONFIG_DIR;
    try {
      const repo = path.join(dir, 'repo');
      const profile = path.join(dir, 'profile');
      fs.mkdirSync(path.join(repo, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.blackhole', 'queue.json'), '{}\n');
      fs.mkdirSync(profile);
      fs.writeFileSync(path.join(profile, 'settings.json'), '{not json');
      process.env.CLAUDE_CONFIG_DIR = profile;

      const check = runDoctorChecks(repo, { homeDir: path.join(dir, 'home') }).find((c) => c.id === 'D-SANDBOX-01');
      expect(check?.detail).toContain('state path(s)');
      expect(check?.detail).not.toContain('unreadable sandbox settings');
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reports detect-only or unavailable as non-blocking WARN when unprotected', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sandbox-warn-'));
    try {
      const repo = path.join(dir, 'repo');
      const home = path.join(dir, 'home');
      fs.mkdirSync(path.join(repo, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.blackhole', 'queue.json'), '{}\n');

      const detectOnly = checkStateProtection(repo, { homeDir: home, env: {}, platform: 'darwin', peerWorktrees: [] });
      expect(detectOnly).toMatchObject({ id: 'D-SANDBOX-01', severity: 'WARN', ok: false });
      expect(detectOnly.detail).toContain('detect-only');
      expect(exitCodeFromChecks([detectOnly])).toBe(0);

      const unavailable = checkStateProtection(repo, {
        homeDir: home,
        env: { ANTIGRAVITY: '1' },
        platform: 'darwin',
        peerWorktrees: [],
      });
      expect(unavailable).toMatchObject({ id: 'D-SANDBOX-01', severity: 'WARN', ok: false });
      expect(unavailable.detail).toContain('unavailable');
      expect(exitCodeFromChecks([unavailable])).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('does not pass when the peer campaigns could not be read', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sandbox-peers-'));
    try {
      const repo = path.join(dir, 'repo');
      const campaignDir = path.join(repo, '.blackhole');
      fs.mkdirSync(campaignDir, { recursive: true });
      expect(Bun.spawnSync(['git', 'init', '-q', repo]).exitCode).toBe(0);
      fs.writeFileSync(path.join(campaignDir, 'config.json'), '{not json');

      const check = checkStateProtection(repo, { homeDir: path.join(dir, 'home'), env: {}, platform: 'darwin' });
      expect(check).toMatchObject({ id: 'D-SANDBOX-01', severity: 'WARN', ok: false });
      expect(check.detail).toContain('peer campaigns not checked');
      expect(check.detail).toContain('config.json');
      expect(check.detail).toContain('detect-only');
      expect(exitCodeFromChecks([check])).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('runDoctorChecks includes D-SANDBOX-01', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sandbox-run-'));
    try {
      expect(runDoctorChecks(dir).map((c) => c.id)).toContain('D-SANDBOX-01');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('checkMergeGate (D-MERGEGATE-01)', () => {
  const makeRepo = (workflows: Record<string, string> | null = {}): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-mergegate-'));
    if (workflows !== null) {
      const wfDir = path.join(dir, '.github', 'workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      for (const [name, content] of Object.entries(workflows)) {
        fs.writeFileSync(path.join(wfDir, name), content);
      }
    }
    return dir;
  };

  test('passes with ok: true and reports gate_workflow when config and workflow name match', () => {
    const repo = makeRepo({
      'pr-fast-gate.yml': 'name: pr-fast-gate\non: pull_request\n',
      'other.yaml': 'name: "other-workflow" # comment\n',
    });
    try {
      const check = checkMergeGate(repo, {
        merge_mode: 'immediate',
        decisions: {
          owner_gate: {
            pending_label: 'needs-owner',
            approved_label: 'owner-approved',
            gate_workflow: 'pr-fast-gate',
          },
        },
        merge_ready: {
          required_checks: ['verify main'],
          ignored_checks: ['^Vercel'],
        },
      });
      expect(check).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(check.detail).toContain('gate_workflow=pr-fast-gate');
      expect(check.detail).toContain('required_checks=1');
      expect(check.detail).toContain('ignored_checks=1');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('matches quoted workflow names and ignores inline comments', () => {
    const repo = makeRepo({
      'gate.yaml': "name: 'my-gate'\non: pull_request\n",
    });
    try {
      const check = checkMergeGate(repo, {
        decisions: {
          owner_gate: {
            pending_label: 'needs-owner',
            approved_label: 'owner-approved',
            gate_workflow: 'my-gate',
          },
        },
      });
      expect(check).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(check.detail).toContain('gate_workflow=my-gate');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('passes when decisions.owner_gate omits the optional gate_workflow', () => {
    const repo = makeRepo({ 'pr-fast-gate.yml': 'name: pr-fast-gate\n' });
    try {
      const check = checkMergeGate(repo, {
        decisions: {
          owner_gate: {
            pending_label: 'needs-owner',
            approved_label: 'owner-approved',
          },
        },
      });
      expect(check).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(check.detail).toContain('gate_workflow not set');
      expect(exitCodeFromChecks([check])).toBe(0);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('passes for any merge_mode without gate_workflow (gh pr checks is the documented fallback)', () => {
    const repo = makeRepo({ 'ci.yml': 'name: ci\n' });
    try {
      const immediate = checkMergeGate(repo, { merge_mode: 'immediate' });
      expect(immediate).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });

      const leaveOpen = checkMergeGate(repo, { merge_mode: 'leave-open' });
      expect(leaveOpen).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('warns on malformed decisions.owner_gate and invalid merge_ready types', () => {
    const repo = makeRepo({ 'pr-fast-gate.yml': 'name: pr-fast-gate\n' });
    try {
      const badOwner = checkMergeGate(repo, {
        decisions: { owner_gate: { pending_label: 'needs-owner' } },
      });
      expect(badOwner).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(badOwner.detail).toContain('decisions.owner_gate');

      const badMergeReadyObject = checkMergeGate(repo, { merge_ready: 'invalid' });
      expect(badMergeReadyObject).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(badMergeReadyObject.detail).toContain('merge_ready');

      const badRequired = checkMergeGate(repo, {
        merge_ready: { required_checks: 'verify main' },
      });
      expect(badRequired).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(badRequired.detail).toContain('merge_ready.required_checks');

      const badIgnoredRegex = checkMergeGate(repo, {
        merge_ready: { ignored_checks: ['[unclosed'] },
      });
      expect(badIgnoredRegex).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(badIgnoredRegex.detail).toContain('merge_ready.ignored_checks');
      expect(exitCodeFromChecks([badOwner, badMergeReadyObject, badRequired, badIgnoredRegex])).toBe(0);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('warns when gate_workflow does not match any workflow name or .github/workflows is missing', () => {
    const mismatchedRepo = makeRepo({ 'ci.yml': 'name: other-ci\n' });
    const noWorkflowsRepo = makeRepo(null);
    try {
      const config = {
        decisions: {
          owner_gate: {
            pending_label: 'needs-owner',
            approved_label: 'owner-approved',
            gate_workflow: 'pr-fast-gate',
          },
        },
      };

      const mismatched = checkMergeGate(mismatchedRepo, config);
      expect(mismatched).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(mismatched.detail).toContain('pr-fast-gate');
      expect(mismatched.detail).toContain('.github/workflows/');

      const missingDir = checkMergeGate(noWorkflowsRepo, config);
      expect(missingDir).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(missingDir.detail).toContain('.github/workflows/');
      expect(exitCodeFromChecks([mismatched, missingDir])).toBe(0);
    } finally {
      fs.rmSync(mismatchedRepo, { recursive: true, force: true });
      fs.rmSync(noWorkflowsRepo, { recursive: true, force: true });
    }
  });

  describe('workflows that cannot be read', () => {
    const config = { decisions: { owner_gate: { pending_label: 'needs-owner', approved_label: 'owner-approved', gate_workflow: 'pr-fast-gate' } } };
    const repoWithBrokenLink = (workflows: Record<string, string>): string => {
      const repo = makeRepo(workflows);
      fs.symlinkSync(path.join(repo, 'gone'), path.join(repo, '.github', 'workflows', 'broken.yml'), 'junction');
      return repo;
    };

    test('an unread file is named instead of reported as a mismatch', () => {
      const repo = repoWithBrokenLink({ 'ci.yml': 'name: other-ci\n' });
      try {
        const { ok, detail } = checkMergeGate(repo, config);
        expect(ok).toBe(false);
        expect(detail).toContain('gate_workflow=pr-fast-gate cannot be verified: .github/workflows/ is not fully readable: broken.yml (ENOENT');
        expect(detail).not.toContain('does not match');
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
    });

    test('an unread file does not matter once another one declares the gate', () => {
      const repo = repoWithBrokenLink({ 'gate.yml': 'name: pr-fast-gate\n' });
      try {
        expect(checkMergeGate(repo, config)).toMatchObject({ ok: true });
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
    });

    test('a directory that cannot be listed is not reported as absent', () => {
      const repo = makeRepo({});
      const listing = spyOn(fs, 'readdirSync').mockImplementation(() => {
        throw new Error('EACCES: permission denied');
      });
      try {
        const { detail } = checkMergeGate(repo, config);
        expect(detail).toContain('is not fully readable: EACCES: permission denied');
        expect(detail).not.toContain('not found');
      } finally {
        listing.mockRestore();
        fs.rmSync(repo, { recursive: true, force: true });
      }
    });
  });

  test('runDoctorChecks includes D-MERGEGATE-01 when config is valid', () => {
    const repo = makeRepo({ 'pr-fast-gate.yml': 'name: pr-fast-gate\n' });
    const saved = process.env.CAMPAIGN_CONFIG;
    try {
      delete process.env.CAMPAIGN_CONFIG;
      fs.mkdirSync(path.join(repo, '.blackhole'), { recursive: true });
      fs.writeFileSync(
        path.join(repo, '.blackhole', 'config.json'),
        JSON.stringify({
          repo: 'owner/repo',
          target_branch: 'main',
          forge: 'github',
          merge_mode: 'immediate',
          decisions: {
            owner_gate: {
              pending_label: 'needs-owner',
              approved_label: 'owner-approved',
              gate_workflow: 'pr-fast-gate',
            },
          },
        }),
      );
      const checks = runDoctorChecks(repo);
      const mergeGate = checks.find((c) => c.id === 'D-MERGEGATE-01');
      expect(mergeGate).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: true });
      expect(mergeGate?.detail).toContain('gate_workflow=pr-fast-gate');
    } finally {
      if (saved === undefined) delete process.env.CAMPAIGN_CONFIG;
      else process.env.CAMPAIGN_CONFIG = saved;
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('formatCheckLine and formatDoctorSummary', () => {
  test('renders distinct icons for pass, WARN fail, BLOCK fail, and skip', () => {
    expect(formatCheckLine({ id: 'A', severity: 'BLOCK', ok: true, status: 'pass' })).toBe('  ✓ A');
    expect(formatCheckLine({ id: 'B', severity: 'WARN', ok: false, status: 'fail', detail: 'drifted' })).toBe(
      '  ⚠ B — drifted',
    );
    expect(formatCheckLine({ id: 'C', severity: 'BLOCK', ok: false, status: 'fail', detail: 'missing' })).toBe(
      '  ✗ C — missing',
    );
    expect(formatCheckLine({ id: 'D', severity: 'BLOCK', ok: true, status: 'skip', detail: 'not applicable' })).toBe(
      '  - D — not applicable',
    );
    expect(formatCheckLine({ id: 'E', severity: 'WARN', ok: true, status: 'skip' })).toBe('  - E');
  });

  test('summarizes passed BLOCK, failed BLOCK, active WARN, and skipped counts matching exitCodeFromChecks', () => {
    const failingChecks: DoctorCheck[] = [
      { id: 'D-VERIFY-01', severity: 'BLOCK', ok: true, status: 'pass' },
      { id: 'D-CONFIG-01', severity: 'BLOCK', ok: false, status: 'fail' },
      { id: 'D-AGENTS-01', severity: 'BLOCK', ok: false, status: 'fail' },
      { id: 'D-SKILL-01', severity: 'WARN', ok: true, status: 'pass' },
      { id: 'D-DRIFT-CLAUDE', severity: 'WARN', ok: false, status: 'fail' },
      { id: 'D-DRIFT-GEMINI', severity: 'WARN', ok: true, status: 'skip' },
    ];
    expect(formatDoctorSummary(failingChecks)).toBe('1 BLOCK passed, 2 BLOCK failed, 1 WARN, 1 skipped');
    expect(exitCodeFromChecks(failingChecks)).toBe(1);

    const passingWithSkips: DoctorCheck[] = [
      { id: 'D-VERIFY-01', severity: 'BLOCK', ok: true, status: 'pass' },
      { id: 'D-CONFIG-01', severity: 'BLOCK', ok: true, status: 'skip' },
      { id: 'D-AGENTS-01', severity: 'BLOCK', ok: true, status: 'pass' },
      { id: 'D-DRIFT-01', severity: 'WARN', ok: true, status: 'skip' },
      { id: 'D-SKILL-01', severity: 'WARN', ok: false, status: 'fail' },
    ];
    expect(formatDoctorSummary(passingWithSkips)).toBe('2 BLOCK passed, 0 BLOCK failed, 1 WARN, 2 skipped');
    expect(exitCodeFromChecks(passingWithSkips)).toBe(0);
  });

  test('exitCodeFromChecks treats skipped BLOCK checks as exit code 0', () => {
    const checks: DoctorCheck[] = [
      { id: 'D-CONFIG-01', severity: 'BLOCK', ok: false, status: 'skip' },
    ];
    expect(exitCodeFromChecks(checks)).toBe(0);
  });
});

describe('checkout mode and multi-harness drift integration', () => {
  const withEnv = <T>(env: Record<string, string | undefined>, fn: () => T): T => {
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      return fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };

  const makeHealthyCheckout = (): { root: string; home: string } => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-healthy-checkout-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-healthy-home-'));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'blackhole' }));
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'scripts', 'verify.ts'), '');
    const agentsDir = path.join(root, '.cursor', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    for (const name of EXPECTED_BC_AGENTS) {
      fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
    }
    return { root, home };
  };

  test('healthy blackhole checkout skips D-CONFIG-01 and D-DRIFT-01 and exits 0', () => {
    const { root, home } = makeHealthyCheckout();
    try {
      const checks = withEnv({ DOCTOR_SKIP_VERIFY: '1', CAMPAIGN_CONFIG: undefined }, () =>
        runDoctorChecks(root, { homeDir: home }),
      );
      const config = checks.find((c) => c.id === 'D-CONFIG-01');
      expect(config).toBeDefined();
      expect(resolveCheckStatus(config as DoctorCheck)).toBe('skip');
      expect(checks.map((c) => c.id)).not.toContain('D-CONFIG-02');

      const drift = checks.find((c) => c.id === 'D-DRIFT-01');
      expect(drift).toBeDefined();
      expect(resolveCheckStatus(drift as DoctorCheck)).toBe('skip');

      // A homeDir override reads no process env, so D-SCRIPTS-01 has no plugin root to compare against.
      const scripts = checks.find((c) => c.id === 'D-SCRIPTS-01');
      expect(resolveCheckStatus(scripts as DoctorCheck)).toBe('skip');

      expect(formatDoctorSummary(checks)).toContain('0 BLOCK failed');
      expect(formatDoctorSummary(checks)).toContain('3 skipped');
      expect(exitCodeFromChecks(checks)).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test('blackhole checkout still enforces D-CONFIG-01 when CAMPAIGN_CONFIG is set', () => {
    const { root, home } = makeHealthyCheckout();
    try {
      const missingConfig = path.join(root, 'custom-missing-config.json');
      const checks = withEnv({ DOCTOR_SKIP_VERIFY: '1', CAMPAIGN_CONFIG: missingConfig }, () =>
        runDoctorChecks(root, { homeDir: home }),
      );
      const config = checks.find((c) => c.id === 'D-CONFIG-01');
      expect(config?.ok).toBe(false);
      expect(resolveCheckStatus(config as DoctorCheck)).toBe('fail');
      expect(formatDoctorSummary(checks)).toContain('1 BLOCK failed');
      expect(exitCodeFromChecks(checks)).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test('blackhole checkout still enforces D-CONFIG-01 and D-CONFIG-02 when .blackhole/config.json exists', () => {
    const { root, home } = makeHealthyCheckout();
    try {
      fs.mkdirSync(path.join(root, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(root, '.blackhole', 'config.json'), '{ invalid json');
      const checks = withEnv({ DOCTOR_SKIP_VERIFY: '1', CAMPAIGN_CONFIG: undefined }, () =>
        runDoctorChecks(root, { homeDir: home }),
      );
      expect(resolveCheckStatus(checks.find((c) => c.id === 'D-CONFIG-01') as DoctorCheck)).toBe('pass');
      expect(resolveCheckStatus(checks.find((c) => c.id === 'D-CONFIG-02') as DoctorCheck)).toBe('fail');
      expect(exitCodeFromChecks(checks)).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test('checkPluginVersionDriftChecks warns on uninitialized vendor/blackhole submodule and skips non-vendored repo', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-submodule-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-submodule-home-'));
    try {
      const skipped = checkPluginVersionDriftChecks(repo, home);
      expect(skipped).toHaveLength(1);
      expect(skipped[0]).toMatchObject({ id: 'D-DRIFT-01', severity: 'WARN', ok: true, status: 'skip' });
      expect(formatCheckLine(skipped[0])).toStartWith('  - ');

      fs.writeFileSync(
        path.join(repo, '.gitmodules'),
        '[submodule "vendor/blackhole"]\n\tpath = vendor/blackhole\n\turl = https://github.com/CorentinLumineau/blackhole.git\n',
      );
      const warned = checkPluginVersionDriftChecks(repo, home);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toMatchObject({ id: 'D-DRIFT-01', severity: 'WARN', ok: false, status: 'fail' });
      expect(warned[0].detail).toContain('vendor/blackhole');
      expect(formatCheckLine(warned[0])).toStartWith('  ⚠ ');
      expect(exitCodeFromChecks(warned)).toBe(0);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test('checkPluginVersionDriftChecks checks Claude, Gemini, Cursor, and skills.sh and skips absent harnesses', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-multi-drift-repo-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-multi-drift-home-'));
    try {
      fs.mkdirSync(path.join(repo, 'vendor', 'blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'vendor', 'blackhole', 'package.json'), JSON.stringify({ version: '1.8.1' }));

      // Claude matches, Gemini drifts, Cursor absent, skills.sh absent initially
      fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
      fs.writeFileSync(
        path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
        JSON.stringify({ plugins: { 'blackhole@blackhole-marketplace': [{ scope: 'user', version: '1.8.1' }] } }),
      );
      fs.mkdirSync(path.join(home, '.gemini', 'config', 'plugins', 'blackhole'), { recursive: true });
      fs.writeFileSync(
        path.join(home, '.gemini', 'config', 'plugins', 'blackhole', 'plugin.json'),
        JSON.stringify({ version: '1.7.0' }),
      );
      const checks = checkPluginVersionDriftChecks(repo, home);
      const byId = Object.fromEntries(checks.map((c) => [c.id, c]));

      expect(byId['D-DRIFT-CLAUDE']).toMatchObject({ severity: 'WARN', ok: true, status: 'pass' });
      expect(byId['D-DRIFT-GEMINI']).toMatchObject({ severity: 'WARN', ok: false, status: 'fail' });
      expect(byId['D-DRIFT-GEMINI'].detail).toContain('1.8.1');
      expect(byId['D-DRIFT-GEMINI'].detail).toContain('1.7.0');
      expect(byId['D-DRIFT-CURSOR']).toMatchObject({ severity: 'WARN', ok: true, status: 'skip' });
      expect(byId['D-DRIFT-SKILLS']).toMatchObject({ severity: 'WARN', ok: true, status: 'skip' });
      expect(exitCodeFromChecks(checks)).toBe(0);

      // Install ~/.agents/skills/blackhole at matching version -> pass
      const skillsPkg = path.join(home, '.agents', 'skills', 'blackhole', 'package.json');
      fs.mkdirSync(path.dirname(skillsPkg), { recursive: true });
      fs.writeFileSync(skillsPkg, JSON.stringify({ version: '1.8.1' }));
      const matchingById = Object.fromEntries(checkPluginVersionDriftChecks(repo, home).map((c) => [c.id, c]));
      expect(matchingById['D-DRIFT-SKILLS']).toMatchObject({ severity: 'WARN', ok: true, status: 'pass' });

      // Diverge ~/.agents/skills/blackhole version -> WARN fail naming both versions
      fs.writeFileSync(skillsPkg, JSON.stringify({ version: '1.9.0' }));
      const driftingById = Object.fromEntries(checkPluginVersionDriftChecks(repo, home).map((c) => [c.id, c]));
      expect(driftingById['D-DRIFT-SKILLS']).toMatchObject({ severity: 'WARN', ok: false, status: 'fail' });
      expect(driftingById['D-DRIFT-SKILLS'].detail).toContain('1.8.1');
      expect(driftingById['D-DRIFT-SKILLS'].detail).toContain('1.9.0');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test.skipIf(!supportsSymlinks())(
    'runDoctorChecks and checkPluginVersionDriftChecks emit WARN (not skip) when ~/.gemini/config/plugins/blackhole is a broken symlink',
    () => {
      const { root, home } = makeHealthyCheckout();
      const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-broken-gemini-repo-'));
      try {
        const geminiPluginsDir = path.join(home, '.gemini', 'config', 'plugins');
        fs.mkdirSync(geminiPluginsDir, { recursive: true });
        const missingTarget = path.join(home, 'deleted-blackhole-plugin');
        fs.symlinkSync(missingTarget, path.join(geminiPluginsDir, 'blackhole'));

        // Non-vendored checkout still catches the broken symlink via D-GEMINI-05
        const checkoutChecks = withEnv({ DOCTOR_SKIP_VERIFY: '1', CAMPAIGN_CONFIG: undefined }, () =>
          runDoctorChecks(root, { homeDir: home }),
        );
        const geminiActiveCheck = checkoutChecks.find((c) => c.id === 'D-GEMINI-05');
        expect(geminiActiveCheck).toMatchObject({ id: 'D-GEMINI-05', severity: 'WARN', ok: false });
        expect(geminiActiveCheck?.detail).toContain('broken symlink');
        expect(geminiActiveCheck?.detail).toContain(missingTarget);
        expect(exitCodeFromChecks(checkoutChecks)).toBe(0);

        // Vendored repo reports D-DRIFT-GEMINI as WARN fail (not skip) while preserving sibling D-DRIFT-* checks
        fs.mkdirSync(path.join(repo, 'vendor', 'blackhole'), { recursive: true });
        fs.writeFileSync(path.join(repo, 'vendor', 'blackhole', 'package.json'), JSON.stringify({ version: '1.10.0' }));
        const driftChecks = checkPluginVersionDriftChecks(repo, home);
        const driftById = Object.fromEntries(driftChecks.map((c) => [c.id, c]));
        expect(driftById['D-DRIFT-GEMINI']).toMatchObject({ severity: 'WARN', ok: false, status: 'fail' });
        expect(driftById['D-DRIFT-GEMINI'].detail).toContain('broken Gemini plugin symlink');
        expect(driftById['D-DRIFT-GEMINI'].detail).toContain(missingTarget);
        expect(driftById['D-DRIFT-CLAUDE']).toMatchObject({ severity: 'WARN', ok: true, status: 'skip' });
        expect(driftById['D-DRIFT-SKILLS']).toMatchObject({ severity: 'WARN', ok: true, status: 'skip' });
        expect(exitCodeFromChecks(driftChecks)).toBe(0);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(home, { recursive: true, force: true });
        fs.rmSync(repo, { recursive: true, force: true });
      }
    },
  );
});

describe('checkAttributionSetting (D-ATTRIB-01)', () => {
  const withSettings = (files: Record<string, unknown>, fn: (repo: string, home: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-attrib-'));
    try {
      const repo = path.join(dir, 'repo');
      const home = path.join(dir, 'home');
      for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), typeof content === 'string' ? content : JSON.stringify(content));
      }
      fn(repo, home);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const blank = { attribution: { commit: '', pr: '', sessionUrl: false } };

  test('warns, without blocking, under the harness default and names the setting to add', () => {
    withSettings({}, (repo, home) => {
      const check = checkAttributionSetting(repo, home);
      expect(check).toMatchObject({ id: 'D-ATTRIB-01', severity: 'WARN', ok: false });
      expect(check.detail).toContain('leaves commit, pr, sessionUrl on');
      expect(check.detail).toContain('{"attribution":{"commit":"","pr":"","sessionUrl":false}}');
      expect(exitCodeFromChecks([check])).toBe(0);
    });
  });

  test('passes when the user settings blank both lines, and the repo local file outranks them', () => {
    withSettings({ 'home/.claude/settings.json': blank }, (repo, home) => {
      expect(checkAttributionSetting(repo, home)).toMatchObject({ ok: true });
    });
    withSettings({ 'home/.claude/settings.json': blank, 'repo/.claude/settings.local.json': { attribution: { commit: '', pr: 'by a bot' } } }, (repo, home) => {
      expect(checkAttributionSetting(repo, home).detail).toContain('leaves pr, sessionUrl on');
    });
    withSettings({ 'repo/.claude/settings.json': '{ not json', 'repo/.claude/settings.local.json': blank }, (repo, home) => {
      expect(checkAttributionSetting(repo, home)).toMatchObject({ ok: true });
    });
  });

  test('CLAUDE_CONFIG_DIR moves the user settings file the doctor reads', () => {
    withSettings({ 'home/.claude/settings.json': blank, 'config/settings.json': {} }, (repo, home) => {
      const configDir = path.join(path.dirname(home), 'config');
      expect(checkAttributionSetting(repo, home, { CLAUDE_CONFIG_DIR: configDir })).toMatchObject({ ok: false });
      expect(checkAttributionSetting(repo, home, {})).toMatchObject({ ok: true });
    });
  });

  test('runDoctorChecks includes the row', () => {
    withSettings({}, (repo, home) => {
      fs.mkdirSync(repo, { recursive: true });
      expect(runDoctorChecks(repo, { homeDir: home }).map((c) => c.id)).toContain('D-ATTRIB-01');
    });
  });
});

describe('D-SCRIPTS-01 with an untracked install and no absolute plugin root (#2955)', () => {
  const withInstall = (root: string, fn: (repo: string) => void) =>
    withTempDir('doctor-install-root', (repo) => {
      runGit(repo, ['init', '--quiet']);
      fs.mkdirSync(path.join(repo, root, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(repo, root, 'scripts', 'campaign-status.ts'), '');
      fn(repo);
    });

  for (const root of ['.cursor', '.agents/skills/blackhole']) {
    test(`warns for ${root} until the root is absolute or the folder is tracked`, () => {
      withInstall(root, (repo) => {
        for (const env of [{}, { BLACKHOLE_PLUGIN_ROOT: root }]) {
          const check = checkPluginRootScripts(repo, env);
          expect(check).toMatchObject({ id: 'D-SCRIPTS-01', severity: 'WARN', ok: false });
          expect(check.detail).toContain(`export BLACKHOLE_PLUGIN_ROOT="${path.join(repo, root)}"`);
        }
        expect(checkPluginRootScripts(repo, { BLACKHOLE_PLUGIN_ROOT: path.join(repo, root) })).toMatchObject({ ok: true });
        runGit(repo, ['add', '-A']);
        expect(checkPluginRootScripts(repo, {})).toMatchObject({ ok: true, status: 'skip' });
      });
    });
  }
});

describe('checkPluginRootScripts (D-SCRIPTS-01)', () => {
  const withTree = (files: Record<string, string>, fn: (repo: string, pluginRoot: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-scripts-'));
    try {
      for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), content);
      }
      fn(path.join(dir, 'repo'), path.join(dir, 'plugin'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const playbook = 'Run `bun run scripts/record-review.ts --issue N` then `bun scripts/ci-verdict.ts`. See `scripts/build.ts`.';

  test('skips when BLACKHOLE_PLUGIN_ROOT is unset', () => {
    withTree({ 'repo/.claude/skills/blackhole/references/phase-review.md': playbook }, (repo) => {
      expect(checkPluginRootScripts(repo, {})).toMatchObject({ id: 'D-SCRIPTS-01', severity: 'WARN', ok: true, status: 'skip' });
    });
  });

  test('counts a call that names the plugin root in its script path', () => {
    const call = rewriteRootPinnedInvocations('Run `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/issue-text.ts --issue <N>`.');
    withTree({ 'repo/.claude/skills/blackhole/SKILL.md': '', 'repo/.claude/agents/planner.md': call, 'plugin/scripts/x.ts': '' }, (repo, plugin) => {
      const check = checkPluginRootScripts(repo, { BLACKHOLE_PLUGIN_ROOT: plugin });
      expect(check.ok).toBe(false);
      expect(check.detail).toContain('scripts/issue-text.ts');
    });
  });

  test('skips when the repo has no project-local playbooks', () => {
    withTree({ 'plugin/scripts/record-review.ts': '' }, (repo, plugin) => {
      expect(checkPluginRootScripts(repo, { BLACKHOLE_PLUGIN_ROOT: plugin })).toMatchObject({ ok: true, status: 'skip' });
    });
  });

  test("skips a consumer repo whose own .claude/agents run its own scripts, without the blackhole skill", () => {
    withTree(
      { 'repo/.claude/agents/deployer.md': 'Run `bun run scripts/deploy.ts`.', 'plugin/scripts/record-review.ts': '' },
      (repo, plugin) => {
        expect(checkPluginRootScripts(repo, { BLACKHOLE_PLUGIN_ROOT: plugin })).toMatchObject({ ok: true, status: 'skip' });
      },
    );
  });

  test('passes when every invoked script exists under the plugin root, ignoring prose citations', () => {
    withTree(
      {
        'repo/.claude/skills/blackhole/references/phase-review.md': playbook,
        'plugin/scripts/record-review.ts': '',
        'plugin/scripts/ci-verdict.ts': '',
      },
      (repo, plugin) => {
        const check = checkPluginRootScripts(repo, { BLACKHOLE_PLUGIN_ROOT: plugin });
        expect(check).toMatchObject({ id: 'D-SCRIPTS-01', ok: true });
        expect(check.status).toBeUndefined();
      },
    );
  });

  test('warns naming each missing script, from skills and agents alike, and the plugin root', () => {
    withTree(
      {
        'repo/.claude/skills/blackhole/references/phase-review.md': playbook,
        'repo/.claude/agents/reviewer.md': 'Then `bun run --cwd <wt> scripts/audit-context.ts`.',
        'plugin/scripts/ci-verdict.ts': '',
      },
      (repo, plugin) => {
        const check = checkPluginRootScripts(repo, { BLACKHOLE_PLUGIN_ROOT: plugin });
        expect(check).toMatchObject({ id: 'D-SCRIPTS-01', severity: 'WARN', ok: false });
        expect(check.detail).toContain('scripts/audit-context.ts, scripts/record-review.ts');
        expect(check.detail).toContain(plugin);
        expect(check.detail).not.toContain('scripts/build.ts');
        expect(exitCodeFromChecks([check])).toBe(0);
      },
    );
  });
});

describe('forge may be omitted (#2955)', () => {
  test('a config without forge is valid and is left to origin detection', () => {
    expect(validateConfigJson(JSON.stringify({ repo: 'a/b', target_branch: 'main' }))).toEqual({ ok: true });
  });

  test('a forge that is not a string is refused', () => {
    const result = validateConfigJson(JSON.stringify({ repo: 'a/b', target_branch: 'main', forge: 3 }));
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/forge/);
  });
});

describe('checkTargetRepo (#2955)', () => {
  const withOrigin = (name: string, fn: (clone: string) => void) =>
    withTempDir(name, (dir) => {
      const remote = path.join(dir, 'remote.git');
      const clone = path.join(dir, 'clone');
      runGit(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
      runGit(dir, ['clone', '--quiet', remote, clone]);
      runGit(clone, ['commit', '--quiet', '--allow-empty', '-m', 'init']);
      runGit(clone, ['push', '--quiet', 'origin', 'HEAD:main']);
      runGit(clone, ['remote', 'set-head', 'origin', 'main']);
      fn(clone);
    });
  const failed = (checks: DoctorCheck[], severity: 'BLOCK' | 'WARN') =>
    checks.filter((c) => c.severity === severity && resolveCheckStatus(c) === 'fail').map((c) => c.detail).join('; ');

  test('blocks the template placeholder repo and a target branch that origin does not have', () => {
    withOrigin('doctor-target', (clone) => {
      expect(failed(checkTargetRepo(clone, { repo: 'owner/repo-name', target_branch: 'main' }), 'BLOCK')).toContain('placeholder');
      expect(failed(checkTargetRepo(clone, { repo: 'a/b', target_branch: 'develop' }), 'BLOCK')).toContain('develop');
    });
  });

  test('passes a branch that exists on origin even when it is not fetched', () => {
    withOrigin('doctor-unfetched', (clone) => {
      runGit(clone, ['push', '--quiet', 'origin', 'HEAD:release']);
      runGit(clone, ['update-ref', '-d', 'refs/remotes/origin/release']);
      expect(failed(checkTargetRepo(clone, { repo: 'a/b', target_branch: 'release' }), 'BLOCK')).toBe('');
    });
  });

  test('warns on a repo that is not the origin slug and on a non-default target branch', () => {
    withOrigin('doctor-warn', (clone) => {
      runGit(clone, ['push', '--quiet', 'origin', 'HEAD:develop']);
      runGit(clone, ['remote', 'set-url', 'origin', 'http://127.0.0.1:1/git/acme/toy.git']);
      const checks = checkTargetRepo(clone, { repo: 'someone/else', target_branch: 'develop' });
      expect(failed(checks, 'BLOCK')).toBe('');
      expect(failed(checks, 'WARN')).toContain('acme/toy');
      expect(failed(checks, 'WARN')).toContain('default branch main');
      expect(failed(checkTargetRepo(clone, { repo: 'Acme/Toy', target_branch: 'main' }), 'WARN')).toBe('');
    });
  });

  test('runDoctorChecks includes it', () => {
    withOrigin('doctor-wired', (clone) => {
      fs.mkdirSync(path.join(clone, '.blackhole'));
      fs.writeFileSync(path.join(clone, '.blackhole', 'config.json'), JSON.stringify({ repo: 'a/b', target_branch: 'develop' }));
      expect(failed(runDoctorChecks(clone, { homeDir: clone }), 'BLOCK')).toContain('develop');
    });
  });
});

describe('local .blackhole/ state must be ignored (#2955)', () => {
  const withCampaign = (name: string, fn: (repo: string) => void) =>
    withTempDir(name, (dir) => {
      runGit(dir, ['init', '--quiet', '-b', 'main']);
      fs.mkdirSync(path.join(dir, '.blackhole'));
      fs.writeFileSync(path.join(dir, '.blackhole', 'queue.json'), '{}');
      fn(dir);
    });
  const config = { repo: 'a/b', target_branch: 'main' };
  const porcelain = (repo: string) =>
    spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf-8', env: cleanGitEnv() }).stdout;

  test('warns when no rule ignores the state, and passes once ensureStateIgnored wrote one', () => {
    withCampaign('state-ignore', (repo) => {
      expect(checkStateKind(repo, config)).toMatchObject({ ok: false, severity: 'WARN' });
      expect(ensureStateIgnored(repo)).toContain('info/exclude');
      expect(porcelain(repo)).toBe('');
      expect(checkStateKind(repo, config)).toMatchObject({ ok: true, detail: 'local' });
      expect(ensureStateIgnored(repo)).toBeNull();
    });
  });

  test('leaves a consumer negation able to re-include the status artifact', () => {
    withCampaign('state-ignore-negation', (repo) => {
      ensureStateIgnored(repo);
      fs.writeFileSync(path.join(repo, '.gitignore'), '!.blackhole/status-artifact.json\n');
      fs.writeFileSync(path.join(repo, '.blackhole', 'status-artifact.json'), '{}');
      expect(porcelain(repo)).toContain('status-artifact.json');
    });
  });

  test('writes nothing when state is tracked or already ignored, or outside git', () => {
    withCampaign('state-tracked', (repo) => {
      runGit(repo, ['add', '.blackhole/queue.json']);
      expect(ensureStateIgnored(repo)).toBeNull();
    });
    withCampaign('state-already', (repo) => {
      fs.writeFileSync(path.join(repo, '.gitignore'), '.blackhole/*\n');
      expect(ensureStateIgnored(repo)).toBeNull();
    });
    withTempDir('state-nogit', (dir) => expect(ensureStateIgnored(dir)).toBeNull());
  });
});
