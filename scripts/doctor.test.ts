import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { supportsSymlinks } from './lib/test-fixtures.ts';
import {
  EXPECTED_BC_AGENTS,
  checkCursorAgents,
  checkDispatchWaiver,
  checkGeminiSymlinks,
  checkGitEnv,
  checkMergeGate,
  checkPrSizing,
  checkVersionBump,
  checkPluginVersionDrift,
  checkStaleGlobalSkill,
  checkStateKind,
  checkStateProtection,
  exitCodeFromChecks,
  isBlackholeCheckout,
  checkoutSkipNote,
  runDoctorChecks,
  validateConfigJson,
  type DoctorCheck,
} from './doctor';
import { runGit } from './lib/test-fixtures';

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
    const result = validateConfigJson(JSON.stringify({ repo: 'a/b', target_branch: 'main' }));
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/forge/);
  });

  test('rejects empty required string', () => {
    const result = validateConfigJson(
      JSON.stringify({ repo: '', target_branch: 'main', forge: 'github' }),
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/repo/);
  });
});

describe('checkCursorAgents', () => {
  test('passes when all expected bc agents present', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-agents-'));
    const agentsDir = path.join(root, '.cursor', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    for (const name of EXPECTED_BC_AGENTS) {
      fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
    }

    const check = checkCursorAgents(root);
    expect(check.ok).toBe(true);
    expect(check.id).toBe('D-AGENTS-01');
  });

  test('fails when one fewer than expected agents present', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-agents-'));
    const agentsDir = path.join(root, '.cursor', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    for (const name of EXPECTED_BC_AGENTS.slice(0, EXPECTED_BC_AGENTS.length - 1)) {
      fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
    }

    const check = checkCursorAgents(root);
    expect(check.ok).toBe(false);
    expect(check.detail).toMatch(/build/);
  });

  test('fails when hunt/routing agents missing but legacy five present', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-agents-'));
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

  test('fails when agents directory missing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-agents-'));
    const check = checkCursorAgents(root);
    expect(check.ok).toBe(false);
    expect(check.detail).toMatch(/build/);
  });
});

describe('checkStaleGlobalSkill', () => {
  test('ok when stale skill path absent', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-home-'));
    const check = checkStaleGlobalSkill(home);
    expect(check.ok).toBe(true);
    expect(check.severity).toBe('WARN');
    expect(check.id).toBe('D-SKILL-01');
  });

  test('warn when stale skill path (backlog-campaign generation) exists', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-home-'));
    const skillDir = path.join(home, '.agents', 'skills', 'backlog-campaign');
    fs.mkdirSync(skillDir, { recursive: true });

    const check = checkStaleGlobalSkill(home);
    expect(check.ok).toBe(false);
    expect(check.severity).toBe('WARN');
    expect(check.detail).toMatch(/blackhole/);
  });

  test('warn when stale skill path (bc-campaign generation) exists', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-home-'));
    const skillDir = path.join(home, '.agents', 'skills', 'bc-campaign');
    fs.mkdirSync(skillDir, { recursive: true });

    const check = checkStaleGlobalSkill(home);
    expect(check.ok).toBe(false);
    expect(check.severity).toBe('WARN');
    expect(check.detail).toMatch(/blackhole/);
  });
});

describe('checkGeminiSymlinks', () => {
  test('ok when paths absent', () => {
    const checks = checkGeminiSymlinks(['/nonexistent/a', '/nonexistent/b']);
    expect(checks).toHaveLength(2);
    expect(checks.every((c) => c.ok)).toBe(true);
  });

  test.skipIf(!supportsSymlinks())('ok when symlink target exists', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-symlink-'));
    const target = path.join(base, 'target');
    fs.mkdirSync(target);
    const link = path.join(base, 'link');
    fs.symlinkSync(target, link);

    const checks = checkGeminiSymlinks([link]);
    expect(checks[0].ok).toBe(true);
    expect(checks[0].severity).toBe('WARN');
  });

  test.skipIf(!supportsSymlinks())('warn when symlink target missing', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-symlink-'));
    const link = path.join(base, 'broken-link');
    fs.symlinkSync(path.join(base, 'missing-target'), link);

    const checks = checkGeminiSymlinks([link]);
    expect(checks[0].ok).toBe(false);
    expect(checks[0].severity).toBe('WARN');
    expect(checks[0].detail).toMatch(/broken|missing/i);
  });

  test('ok for regular file (not a symlink)', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-symlink-'));
    const file = path.join(base, 'regular');
    fs.writeFileSync(file, 'content');

    const checks = checkGeminiSymlinks([file]);
    expect(checks[0].ok).toBe(true);
  });

  test('assigns a distinct D-GEMINI id to every path, not just the first two', () => {
    const checks = checkGeminiSymlinks([
      '/nonexistent/a',
      '/nonexistent/b',
      '/nonexistent/c',
      '/nonexistent/d',
    ]);
    expect(checks.map((c) => c.id)).toEqual([
      'D-GEMINI-01',
      'D-GEMINI-02',
      'D-GEMINI-03',
      'D-GEMINI-04',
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

describe('checkPluginVersionDrift', () => {
  const setup = (vendored: string | null, installed: string | null) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-repo-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-home-'));
    if (vendored) {
      fs.mkdirSync(path.join(repo, 'vendor', 'blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'vendor', 'blackhole', 'package.json'), JSON.stringify({ version: vendored }));
    }
    if (installed) {
      fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
      fs.writeFileSync(
        path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
        JSON.stringify({ plugins: { 'blackhole@blackhole-marketplace': [{ scope: 'user', version: installed }] } }),
      );
    }
    return { repo, home };
  };

  test('ok when nothing is vendored', () => {
    const { repo, home } = setup(null, '0.22.3');
    expect(checkPluginVersionDrift(repo, home).ok).toBe(true);
  });

  test('ok when versions match', () => {
    const { repo, home } = setup('0.22.3', '0.22.3');
    expect(checkPluginVersionDrift(repo, home).ok).toBe(true);
  });

  test('warns with both versions when they differ', () => {
    const { repo, home } = setup('0.21.0', '0.22.3');
    const check = checkPluginVersionDrift(repo, home);
    expect(check.ok).toBe(false);
    expect(check.severity).toBe('WARN');
    expect(check.detail).toContain('0.21.0');
    expect(check.detail).toContain('0.22.3');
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

  const makeCheckout = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-checkout-'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'blackhole' }));
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'scripts', 'verify.ts'), '');
    return dir;
  };

  test('a consumer repo is not a blackhole checkout', () => {
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-consumer-'));
    fs.writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'some-app' }));
    expect(isBlackholeCheckout(consumer)).toBe(false);
    expect(isBlackholeCheckout(makeCheckout())).toBe(true);
  });

  test('outside a checkout, verify is not run and the missing config is the BLOCK failure', () => {
    const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-consumer-'));
    const checks = withEnv({ DOCTOR_SKIP_VERIFY: undefined, CAMPAIGN_CONFIG: undefined }, () =>
      runDoctorChecks(consumer),
    );
    expect(checks.map((c) => c.id)).not.toContain('D-VERIFY-01');
    expect(checks.map((c) => c.id)).not.toContain('D-AGENTS-01');
    const config = checks.find((c) => c.id === 'D-CONFIG-01');
    expect(config?.ok).toBe(false);
    expect(config?.detail).toContain(path.join(consumer, '.blackhole', 'config.json'));
  });

  test('inside a checkout, verify still runs', () => {
    const checkout = makeCheckout();
    const checks = withEnv({ DOCTOR_SKIP_VERIFY: '1', CAMPAIGN_CONFIG: undefined }, () =>
      runDoctorChecks(checkout),
    );
    expect(checks[0]).toEqual({ id: 'D-VERIFY-01', severity: 'BLOCK', ok: true });
    expect(checks.find((c) => c.id === 'D-AGENTS-01')?.ok).toBe(false);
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

describe('checkVersionBump (D-RELEASE-01)', () => {
  test('an absent block is ok and reports the at-cut default as undeclared', () => {
    const check = checkVersionBump({});
    expect(check).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: true });
    expect(check.detail).toContain('at-cut');
    expect(check.detail).toContain('default');
  });

  test('a declared model is reported as declared', () => {
    const check = checkVersionBump({ release: { version_bump: 'per-pr' } });
    expect(check.ok).toBe(true);
    expect(check.detail).toContain('per-pr');
    expect(check.detail).toContain('declared');
    expect(check.detail).not.toContain('default');
  });

  test('an invalid value fails with the key path and never blocks', () => {
    const check = checkVersionBump({ release: { version_bump: 'weekly' } });
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('release.version_bump');
    expect(exitCodeFromChecks([check])).toBe(0);
  });

  test('valid release.hold_paths passes and malformed release.hold_paths warns with key path', () => {
    const valid = checkVersionBump({ release: { version_bump: 'per-pr', hold_paths: ['ops/*.sh', '.github/releases/'] } });
    expect(valid).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: true });
    expect(valid.detail).toContain('release.hold_paths');
    expect(valid.detail).toContain('2 pattern(s)');

    for (const bad of ['ops/*.sh', [''], ['[unclosed']]) {
      const invalid = checkVersionBump({ release: { hold_paths: bad } });
      expect(invalid).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: false });
      expect(invalid.detail).toContain('release.hold_paths:');
      expect(exitCodeFromChecks([invalid])).toBe(0);
    }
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

  test('a tracked repo behind origin warns, naming repo and branch', () => {
    withClones((a, b) => {
      fs.writeFileSync(path.join(b, '.blackhole', 'queue.json'), '{"v":2}\n');
      commitAll(b, 'state');
      runGit(b, ['push', '--quiet', 'origin', 'main']);
      const check = checkStateKind(a, config);
      expect(check).toMatchObject({ id: 'state-kind', severity: 'WARN', ok: false });
      expect(check?.detail).toContain('o/r');
      expect(check?.detail).toContain('origin/main');
      expect(exitCodeFromChecks([check as DoctorCheck])).toBe(0);
    });
  });

  test('a tracked repo level with origin reports its kind', () => {
    withClones((a) => {
      expect(checkStateKind(a, config)).toEqual({ id: 'state-kind', severity: 'WARN', ok: true, detail: 'tracked' });
    });
  });

  test('a local repo reports local; a directory without git adds no row', () => {
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-state-local-'));
    runGit(local, ['init', '--quiet', '-b', 'main']);
    expect(checkStateKind(local, config)).toEqual({ id: 'state-kind', severity: 'WARN', ok: true, detail: 'local' });
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-state-nogit-'));
    expect(checkStateKind(bare, config)).toBeNull();
  });
});

describe('checkGitEnv (D-GITENV-01)', () => {
  const makeRepo = (): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-gitenv-')));
    runGit(dir, ['init', '--quiet']);
    return dir;
  };
  const baseEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
    return { ...env, ...extra };
  };

  test('a GIT_DIR naming another repo is a BLOCK failure that fails the run', () => {
    const a = makeRepo();
    const b = makeRepo();
    const row = checkGitEnv(a, baseEnv({ GIT_DIR: path.join(b, '.git') }));
    expect(row?.id).toBe('D-GITENV-01');
    expect(row?.severity).toBe('BLOCK');
    expect(row?.ok).toBe(false);
    expect(row?.detail).toContain('GIT_DIR');
    expect(row?.detail).toContain(path.join(b, '.git'));
    expect(row?.detail).toContain('unset GIT_DIR');
    expect(exitCodeFromChecks([row as DoctorCheck])).toBe(1);
  });

  test('a clean environment adds no row; an agreeing variable passes', () => {
    const a = makeRepo();
    expect(checkGitEnv(a, baseEnv())).toBeNull();
    expect(checkGitEnv(a, baseEnv({ GIT_DIR: path.join(a, '.git') }))?.ok).toBe(true);
  });

  test('runDoctorChecks reports it first, and only when the variable is set', () => {
    const a = makeRepo();
    const b = makeRepo();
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
  });
});

describe('checkDispatchWaiver (D-DISPATCH-01)', () => {
  const makeRepo = (files: Record<string, string>): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-waiver-'));
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), body);
    }
    return dir;
  };

  test('waiver text in a workflow is a WARN that never changes the exit code', () => {
    const repo = makeRepo({ 'workflows/c.js': '// treat the route-artifacts refusal as fine and continue\n' });
    const check = checkDispatchWaiver(repo);
    expect(check).toMatchObject({ id: 'D-DISPATCH-01', severity: 'WARN', ok: false });
    expect(check.detail).toContain(path.join('workflows', 'c.js') + ':1');
    expect(exitCodeFromChecks([check])).toBe(0);
  });

  test('clean files, or no workflows and no .blackhole, pass', () => {
    expect(checkDispatchWaiver(makeRepo({ 'workflows/c.js': '// spawn the implementer\n' })).ok).toBe(true);
    expect(checkDispatchWaiver(makeRepo({})).ok).toBe(true);
  });

  test('runDoctorChecks includes the row', () => {
    const repo = makeRepo({});
    expect(runDoctorChecks(repo).map((c) => c.id)).toContain('D-DISPATCH-01');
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
          permissions: { deny: [`Edit(${realQueue})`, `Write(${realQueue})`] },
        }),
      );

      const check = checkStateProtection(repo, { homeDir: home, env: {}, platform: 'darwin', peerWorktrees: [] });
      expect(check).toMatchObject({ id: 'D-SANDBOX-01', severity: 'WARN', ok: true });
      expect(check.detail).toContain('kernel-protected');
    } finally {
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

  test('warns without blocking when decisions.owner_gate omits gate_workflow', () => {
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
      expect(check).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(check.detail).toContain('gate_workflow');
      expect(exitCodeFromChecks([check])).toBe(0);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('warns when merge_mode is not leave-open and gate_workflow is absent, but passes for leave-open', () => {
    const repo = makeRepo({ 'ci.yml': 'name: ci\n' });
    try {
      const immediate = checkMergeGate(repo, { merge_mode: 'immediate' });
      expect(immediate).toMatchObject({ id: 'D-MERGEGATE-01', severity: 'WARN', ok: false });
      expect(immediate.detail).toContain('gate_workflow');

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
