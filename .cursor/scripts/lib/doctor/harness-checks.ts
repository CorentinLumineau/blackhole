import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { AGENT_NAMES } from '../build/facts.ts';
import { readJsonFile } from '../fs.ts';
import { gitSpawnGuard } from '../git-network.ts';
import { detectMultiHarnessDrift, type HarnessName } from '../plugin-drift.ts';
import { listInvokedScripts, listRootedScripts } from '../script-invocations.ts';
import type { DoctorCheck } from './types.ts';

export const EXPECTED_BC_AGENTS = AGENT_NAMES.map((name) => `${name}.md`);

/** Stale skill directory names one and two generations back (DR-2, #64). */
const LEGACY_SKILL_NAMES = ['bc-campaign', 'backlog-campaign'] as const;

/** One id per Gemini plugin symlink path (legacy DR-2/#64 paths + active ~/.gemini/config/plugins/blackhole). */
const GEMINI_CHECK_IDS = ['D-GEMINI-01', 'D-GEMINI-02', 'D-GEMINI-03', 'D-GEMINI-04', 'D-GEMINI-05'] as const;

const DRIFT_CHECK_IDS: Record<HarnessName, string> = {
  claude: 'D-DRIFT-CLAUDE',
  gemini: 'D-DRIFT-GEMINI',
  cursor: 'D-DRIFT-CURSOR',
  skills: 'D-DRIFT-SKILLS',
};

/** Playbook trees a session in this repo loads ahead of the installed plugin's own copies. */
const PROJECT_SKILL_DIR = path.join('.claude', 'skills', 'blackhole');
const PROJECT_AGENTS_DIR = path.join('.claude', 'agents');

/** Install folders the built playbooks default `$BLACKHOLE_PLUGIN_ROOT` to, relative to the repo root. */
const RELATIVE_INSTALL_ROOTS = ['.cursor', '.agents/skills/blackhole'];

/** True when `repoRoot` is a blackhole source checkout, the one tree where `bun run verify` exists. */
export function isBlackholeCheckout(repoRoot: string): boolean {
  const pkgPath = path.join(repoRoot, 'package.json');
  if (!fs.existsSync(pkgPath) || !fs.existsSync(path.join(repoRoot, 'scripts', 'verify.ts'))) return false;
  try {
    return (readJsonFile(pkgPath, pkgPath) as { name?: unknown }).name === 'blackhole';
  } catch {
    return false;
  }
}

export function checkCursorAgents(repoRoot: string): DoctorCheck {
  const agentsDir = path.join(repoRoot, '.cursor', 'agents');
  if (!fs.existsSync(agentsDir)) {
    return {
      id: 'D-AGENTS-01',
      severity: 'BLOCK',
      ok: false,
      detail: '.cursor/agents/ missing — run `bun run build`',
    };
  }

  const bcAgents = fs
    .readdirSync(agentsDir)
    .filter((f) => (EXPECTED_BC_AGENTS as readonly string[]).includes(f));

  const missing = EXPECTED_BC_AGENTS.filter((name) => !bcAgents.includes(name));
  if (missing.length > 0) {
    return {
      id: 'D-AGENTS-01',
      severity: 'BLOCK',
      ok: false,
      detail: `expected ${EXPECTED_BC_AGENTS.length} agent .md files, found ${bcAgents.length} — run \`bun run build\` (missing: ${missing.join(', ')})`,
    };
  }

  return { id: 'D-AGENTS-01', severity: 'BLOCK', ok: true };
}

export function checkStaleGlobalSkill(homeDir: string): DoctorCheck {
  for (const name of LEGACY_SKILL_NAMES) {
    const stalePath = path.join(homeDir, '.agents', 'skills', name);
    if (fs.existsSync(stalePath)) {
      return {
        id: 'D-SKILL-01',
        severity: 'WARN',
        ok: false,
        detail: `stale skill at ${stalePath} — remove or migrate to blackhole`,
      };
    }
  }
  return { id: 'D-SKILL-01', severity: 'WARN', ok: true };
}

export function resolveSymlinkTarget(linkPath: string): string {
  const target = fs.readlinkSync(linkPath);
  return path.isAbsolute(target) ? target : path.resolve(path.dirname(linkPath), target);
}

export function checkGeminiSymlinks(paths: string[]): DoctorCheck[] {
  return paths.map((linkPath, index) => {
    const id = GEMINI_CHECK_IDS[index] ?? `D-GEMINI-${String(index + 1).padStart(2, '0')}`;

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(linkPath);
    } catch {
      return { id, severity: 'WARN', ok: true };
    }

    if (!stat.isSymbolicLink()) {
      return { id, severity: 'WARN', ok: true };
    }

    const resolved = resolveSymlinkTarget(linkPath);
    if (fs.existsSync(resolved)) {
      return { id, severity: 'WARN', ok: true };
    }

    return {
      id,
      severity: 'WARN',
      ok: false,
      detail: `broken symlink ${linkPath} → ${resolved}`,
    };
  });
}

/**
 * WARN when a project vendors blackhole (vendor/blackhole) at a different version from installed
 * Claude, Gemini, Cursor, or skills.sh plugins, or when `.gitmodules` declares
 * `vendor/blackhole` as an uninitialized submodule. Marks non-vendored repos and absent harnesses
 * as `skip`.
 */
export function checkPluginVersionDriftChecks(repoRoot: string, homeDir: string, env: NodeJS.ProcessEnv = {}): DoctorCheck[] {
  const report = detectMultiHarnessDrift({ repoRoot, homeDir, claudeConfigDir: env.CLAUDE_CONFIG_DIR });

  if (report.status === 'not-vendored') {
    return [
      {
        id: 'D-DRIFT-01',
        severity: 'WARN',
        ok: true,
        status: 'skip',
        detail: `skipped (${report.detail})`,
      },
    ];
  }

  if (report.status === 'uninitialized-submodule' || (report.status === 'error' && report.harnesses.length === 0)) {
    return [
      {
        id: 'D-DRIFT-01',
        severity: 'WARN',
        ok: false,
        status: 'fail',
        detail: report.detail,
      },
    ];
  }

  return report.harnesses.map((entry) => {
    const id = DRIFT_CHECK_IDS[entry.harness];
    if (entry.status === 'skip') {
      return { id, severity: 'WARN', ok: true, status: 'skip', detail: entry.detail };
    }
    if (entry.status === 'match') {
      return { id, severity: 'WARN', ok: true, status: 'pass', detail: entry.detail };
    }
    return { id, severity: 'WARN', ok: false, status: 'fail', detail: entry.detail };
  });
}

/** An untracked install is absent from worktrees, so only an absolute plugin root reaches it from `--cwd <worktree>`. */
function untrackedInstallRoot(repoRoot: string): string | null {
  const found = RELATIVE_INSTALL_ROOTS.find((root) => {
    const script = path.join(root, 'scripts', 'campaign-status.ts');
    return fs.existsSync(path.join(repoRoot, script))
      && spawnSync('git', ['ls-files', '--error-unmatch', '--', script], { cwd: repoRoot, ...gitSpawnGuard(['ls-files']) }).status !== 0;
  });
  return found ? path.resolve(repoRoot, found) : null;
}

/**
 * `D-SCRIPTS-01`: every script the project-local playbooks run must exist under `$BLACKHOLE_PLUGIN_ROOT`.
 */
export function checkPluginRootScripts(repoRoot: string, env: NodeJS.ProcessEnv = {}): DoctorCheck {
  const id = 'D-SCRIPTS-01';
  const pluginRoot = env.BLACKHOLE_PLUGIN_ROOT;
  const untracked = pluginRoot && path.isAbsolute(pluginRoot) ? null : untrackedInstallRoot(repoRoot);
  if (untracked) {
    return {
      id,
      severity: 'WARN',
      ok: false,
      detail:
        `The plugin install is untracked, so worktree commands cannot find it: export BLACKHOLE_PLUGIN_ROOT="${untracked}" ` +
        'or commit the installed folder.',
    };
  }
  if (!pluginRoot) return { id, severity: 'WARN', ok: true, status: 'skip', detail: 'skipped (BLACKHOLE_PLUGIN_ROOT unset)' };
  if (!fs.existsSync(path.join(repoRoot, PROJECT_SKILL_DIR))) {
    return { id, severity: 'WARN', ok: true, status: 'skip', detail: 'skipped (no project-local blackhole skill)' };
  }
  const dirs = [PROJECT_SKILL_DIR, PROJECT_AGENTS_DIR].map((rel) => path.join(repoRoot, rel)).filter((dir) => fs.existsSync(dir));
  const invoked = [...new Set(dirs.flatMap((dir) => [...listInvokedScripts(dir), ...listRootedScripts(dir)]))].sort();
  const missing = invoked.filter((rel) => !fs.existsSync(path.join(pluginRoot, rel)));
  if (missing.length === 0) return { id, severity: 'WARN', ok: true, detail: `${invoked.length} invoked scripts present` };
  return {
    id,
    severity: 'WARN',
    ok: false,
    detail:
      `${missing.length} script(s) the project-local playbooks run are missing from BLACKHOLE_PLUGIN_ROOT (${pluginRoot}): ${missing.join(', ')}. ` +
      'Refresh the installed plugin (blackhole-protocol.md § Installed plugin cache refresh).',
  };
}

/** Extracts advisory `⚠ V-CONFIG-02 — <detail>` warning rows emitted by `bun run verify` when it exits 0. */
export function parseVerifyWarnings(stdout: string): DoctorCheck[] {
  const warnings: DoctorCheck[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*⚠\s+(V-CONFIG-02)\s+—\s+(.+)$/);
    if (match) warnings.push({ id: match[1], severity: 'WARN', ok: false, detail: match[2].trim() });
  }
  return warnings;
}

export interface VerifySpawnResult {
  status: number | null;
  stdout?: string | null;
  stderr?: string | null;
}

export type RunVerifySpawn = (
  command: string,
  args: readonly string[],
  options: { cwd: string; stdio: 'pipe'; encoding: 'utf-8' },
) => VerifySpawnResult;

export interface RunVerifyDeps {
  env?: NodeJS.ProcessEnv;
  spawn?: RunVerifySpawn;
}

export function runVerify(repoRoot: string, deps: RunVerifyDeps = {}): DoctorCheck[] {
  const env = deps.env ?? process.env;
  if (env.DOCTOR_SKIP_VERIFY === '1') {
    return [{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: true }];
  }

  const spawn: RunVerifySpawn = deps.spawn ?? spawnSync;
  const result = spawn('bun', ['run', 'verify'], {
    cwd: repoRoot,
    stdio: 'pipe',
    encoding: 'utf-8',
  });

  if (result.status !== 0) {
    const detail =
      result.stderr?.trim() || result.stdout?.trim() || `verify exited with code ${result.status}`;
    return [{ id: 'D-VERIFY-01', severity: 'BLOCK', ok: false, detail }];
  }

  return [
    { id: 'D-VERIFY-01', severity: 'BLOCK', ok: true },
    ...parseVerifyWarnings(result.stdout ?? ''),
  ];
}
