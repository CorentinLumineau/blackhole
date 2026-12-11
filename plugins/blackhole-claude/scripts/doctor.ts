import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { checkForgeAuthSync } from './lib/forge-doctor.ts';
import { resolveForgeForRepo } from './lib/forge-detection.ts';
import type { ForgeType } from './lib/forge-adapter/types.ts';
import { FORGE_AUTO_SYNC } from './lib/config-defaults.ts';
import { readJsonFile } from './lib/fs.ts';
import { AGENT_NAMES } from './lib/build/facts.ts';
import { readPrSizing, resolveEffectiveMode } from './lib/pr-sizing.ts';
import { readReleaseHoldPaths, readVersionBump } from './lib/version-bump-model.ts';
import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import { ignoredChecksFromConfig, requiredChecksFromConfig } from './lib/merge-gate/ci-verdict.ts';
import { checkStateWrite } from './lib/repo-state-kind.ts';
import { lintWaiverText, waiverLintTargets } from './lib/dispatch-waiver-lint.ts';
import { inheritedGitEnvConflict, type GitLocation } from './lib/git-env-guard.ts';
import {
  collectCampaignDirs,
  evaluateStateProtection,
  readSandboxSettings,
  resolveProtectedStatePaths,
} from './lib/state-protection.ts';
import { detectForCampaign } from './peer-campaigns.ts';

const DEFAULT_CONFIG_PATH = '.blackhole/config.json';

export type CheckSeverity = 'BLOCK' | 'WARN';
export type DoctorCheck = { id: string; severity: CheckSeverity; ok: boolean; detail?: string };

export const EXPECTED_BC_AGENTS = AGENT_NAMES.map((name) => `${name}.md`);

/** Stale skill directory names one and two generations back (DR-2, #64). */
const LEGACY_SKILL_NAMES = ['bc-campaign', 'backlog-campaign'] as const;

const REQUIRED_CONFIG_KEYS = ['repo', 'target_branch', 'forge'] as const;

export function validateConfigJson(content: string): { ok: boolean; detail?: string } {
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return { ok: false, detail: 'invalid JSON' };
  }

  for (const key of REQUIRED_CONFIG_KEYS) {
    if (!config[key] || typeof config[key] !== 'string') {
      return { ok: false, detail: `missing or invalid ${key}` };
    }
  }

  return { ok: true };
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

/** One id per legacy Gemini plugin path (DR-2, #64) — zipped by index, not derived from a ternary. */
const GEMINI_CHECK_IDS = ['D-GEMINI-01', 'D-GEMINI-02', 'D-GEMINI-03', 'D-GEMINI-04'] as const;

export function checkGeminiSymlinks(paths: string[]): DoctorCheck[] {
  return paths.map((linkPath, index) => {
    const id = GEMINI_CHECK_IDS[index];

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

/** Plugin key the Claude marketplace install is recorded under in installed_plugins.json. */
const CLAUDE_PLUGIN_KEY = 'blackhole@blackhole-marketplace';

/**
 * WARN when a project vendors blackhole (vendor/blackhole) at a different version from the Claude
 * plugin installed for it. Agents load from the plugin while `--cwd` script invocations resolve
 * into the vendored copy, so a mismatch runs prompts and scripts from two different releases.
 */
export function checkPluginVersionDrift(repoRoot: string, homeDir: string): DoctorCheck {
  const id = 'Vendored blackhole matches installed Claude plugin';
  const vendoredPkg = path.join(repoRoot, 'vendor', 'blackhole', 'package.json');
  const installedPath = path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json');
  if (!fs.existsSync(vendoredPkg) || !fs.existsSync(installedPath)) return { id, severity: 'WARN', ok: true };
  let vendored: unknown;
  let rows: unknown;
  try {
    vendored = (readJsonFile(vendoredPkg, vendoredPkg) as { version?: unknown }).version;
    rows = (readJsonFile(installedPath, installedPath) as { plugins?: Record<string, unknown> }).plugins?.[CLAUDE_PLUGIN_KEY];
  } catch {
    return { id, severity: 'WARN', ok: false, detail: 'could not read vendor/blackhole/package.json or installed_plugins.json' };
  }
  const versions = (Array.isArray(rows) ? rows : [])
    .filter((row) => row && (row.scope === 'user' || (row.scope === 'project' && row.projectPath === repoRoot)))
    .map((row) => row.version)
    .filter((v): v is string => typeof v === 'string');
  const mismatched = versions.filter((v) => v !== vendored);
  if (!mismatched.length) return { id, severity: 'WARN', ok: true };
  return {
    id,
    severity: 'WARN',
    ok: false,
    detail: `vendor/blackhole is ${String(vendored)}, installed plugin is ${mismatched.join(', ')}; update one so both match`,
  };
}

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

/** Reports the declared and the effective PR sizing mode, and warns when they diverge or the block is malformed. */
export function checkPrSizing(config: Record<string, unknown>): DoctorCheck {
  const id = 'D-PRSIZING-01';
  try {
    const { declared, effective, reasons } = resolveEffectiveMode(readPrSizing(config));
    const why = reasons.length ? ` (${reasons.join('; ')})` : '';
    return {
      id,
      severity: 'WARN',
      ok: declared === effective,
      detail: `pr_sizing declared=${declared} effective=${effective}${why}`,
    };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Reports the repo's release config (`release.version_bump` and `release.hold_paths`); an invalid `release` key is the failure. */
export function checkVersionBump(config: Record<string, unknown>): DoctorCheck {
  const id = 'D-RELEASE-01';
  try {
    const { model, declared } = readVersionBump(config);
    const holdPaths = readReleaseHoldPaths(config);
    const holdSummary = holdPaths.length ? `; release.hold_paths ${holdPaths.length} pattern(s)` : '';
    return { id, severity: 'WARN', ok: true, detail: `release.version_bump ${model} (${declared ? 'declared' : 'default, undeclared'})${holdSummary}` };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Parses a top-level `name:` field from a GitHub Actions workflow YAML file, or null when absent. */
function parseWorkflowName(yamlContent: string): string | null {
  const lines = yamlContent.replace(/^\ufeff/, '').split(/\r?\n/);
  for (const line of lines) {
    const match = /^name:\s*(.+)$/.exec(line);
    if (!match) continue;
    const raw = match[1].trim();
    if (!raw) return null;
    if ((raw.startsWith('"') && raw.includes('"', 1)) || (raw.startsWith("'") && raw.includes("'", 1))) {
      const quote = raw[0];
      const end = raw.indexOf(quote, 1);
      const inner = raw.slice(1, end).trim();
      return inner || null;
    }
    const stripped = raw.replace(/\s+#.*$/, '').trim();
    return stripped || null;
  }
  return null;
}

/** Reads declared workflow `name:` values under `.github/workflows/`; returns null when the directory is absent. */
function readWorkflowNames(repoRoot: string): string[] | null {
  const workflowsDir = path.join(repoRoot, '.github', 'workflows');
  if (!fs.existsSync(workflowsDir)) return null;
  let entries: string[];
  try {
    if (!fs.statSync(workflowsDir).isDirectory()) return null;
    entries = fs.readdirSync(workflowsDir);
  } catch {
    return null;
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (!/\.ya?ml$/i.test(entry)) continue;
    const fullPath = path.join(workflowsDir, entry);
    try {
      if (!fs.statSync(fullPath).isFile()) continue;
      const name = parseWorkflowName(fs.readFileSync(fullPath, 'utf-8'));
      if (name) names.push(name);
    } catch {
      // Unreadable workflow file is skipped; if no file matches, the check warns.
    }
  }
  return names;
}

/**
 * `D-MERGEGATE-01`: validates `decisions.owner_gate`, `merge_ready.required_checks`, and
 * `merge_ready.ignored_checks`, and checks that `gate_workflow` is set and matches a workflow
 * `name:` under `.github/workflows/` whenever `decisions.owner_gate` is configured or `merge_mode`
 * is not `leave-open`. Advisory `WARN` only so `leave-open` and non-GitHub repos stay unblocked.
 */
export function checkMergeGate(repoRoot: string, config: Record<string, unknown>): DoctorCheck {
  const id = 'D-MERGEGATE-01';
  const issues: string[] = [];

  let requiredChecks: string[] = [];
  let ignoredChecks: string[] = [];
  if (
    config.merge_ready !== undefined &&
    (config.merge_ready === null || typeof config.merge_ready !== 'object' || Array.isArray(config.merge_ready))
  ) {
    issues.push('config merge_ready must be an object');
  } else {
    try {
      requiredChecks = requiredChecksFromConfig(config);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
    }
    try {
      ignoredChecks = ignoredChecksFromConfig(config);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
    }
  }

  const owner = ownerGateConfig(config);
  const mergeMode = typeof config.merge_mode === 'string' ? config.merge_mode : undefined;
  const requiresGateWorkflow = owner !== null || (mergeMode !== undefined && mergeMode !== 'leave-open');
  let gateWorkflow: string | undefined;

  if (owner !== null && 'invalid' in owner) {
    issues.push(owner.invalid);
  } else {
    gateWorkflow = owner?.gate_workflow;
    if (requiresGateWorkflow && !gateWorkflow) {
      issues.push(
        'decisions.owner_gate.gate_workflow is missing (required by scripts/pr-readiness.ts and scripts/merge-train.ts)',
      );
    } else if (gateWorkflow) {
      const workflowNames = readWorkflowNames(repoRoot);
      if (workflowNames === null) {
        issues.push(`gate_workflow=${gateWorkflow} cannot be verified: .github/workflows/ not found`);
      } else if (!workflowNames.includes(gateWorkflow)) {
        issues.push(`gate_workflow=${gateWorkflow} does not match any workflow name: in .github/workflows/`);
      }
    }
  }

  if (issues.length > 0) {
    return { id, severity: 'WARN', ok: false, detail: issues.join('; ') };
  }

  const detail = gateWorkflow
    ? `gate_workflow=${gateWorkflow}; required_checks=${requiredChecks.length}; ignored_checks=${ignoredChecks.length}`
    : `merge_gate not required (merge_mode=${mergeMode ?? 'unset'})`;
  return { id, severity: 'WARN', ok: true, detail };
}

/** Flags text a worker reads that tells it to continue past, ignore or treat as fine a dispatch-gate refusal. Advisory: the gate itself refuses. */
export function checkDispatchWaiver(repoRoot: string): DoctorCheck {
  const id = 'D-DISPATCH-01';
  const hits = waiverLintTargets(repoRoot).flatMap((file) =>
    lintWaiverText(fs.readFileSync(file, 'utf8')).map((f) => `${path.relative(repoRoot, file)}:${f.line}`),
  );
  if (hits.length === 0) return { id, severity: 'WARN', ok: true };
  const shown = hits.slice(0, 5).join(', ');
  const more = hits.length > 5 ? `, +${hits.length - 5} more` : '';
  return { id, severity: 'WARN', ok: false, detail: `text waives a dispatch refusal: ${shown}${more}` };
}

/** Reports kernel sandbox state-protection posture (`kernel-protected`, `detect-only`, or `unavailable`, ADR-081). Advisory `WARN` only. */
export function checkStateProtection(
  repoRoot: string,
  opts: {
    homeDir?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    peerWorktrees?: readonly string[];
  } = {},
): DoctorCheck {
  const id = 'D-SANDBOX-01';
  const homeDir = opts.homeDir ?? os.homedir();
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const campaignDir = path.join(repoRoot, '.blackhole');

  let peerWorktrees = opts.peerWorktrees;
  if (peerWorktrees === undefined) {
    try {
      const detected = fs.existsSync(campaignDir) ? detectForCampaign(campaignDir) : null;
      peerWorktrees = detected ? detected.peers.map((p) => p.worktree) : [];
    } catch {
      peerWorktrees = [];
    }
  }

  const dirs = collectCampaignDirs(repoRoot, { peerWorktrees });
  const protectedPaths = resolveProtectedStatePaths(dirs);
  if (protectedPaths.length === 0) {
    return { id, severity: 'WARN', ok: true, detail: 'no .blackhole state files present' };
  }

  const settingsPath = path.join(homeDir, '.claude', 'settings.json');
  const { settings, error } = readSandboxSettings(settingsPath);
  const evaluation = evaluateStateProtection({
    protectedPaths,
    settings,
    settingsError: error,
    env,
    platform,
  });

  return {
    id,
    severity: 'WARN',
    ok: evaluation.posture === 'kernel-protected',
    detail: `${evaluation.posture} (${evaluation.protectedPaths.length} state path(s); ${evaluation.reason})`,
  };
}

export function exitCodeFromChecks(checks: DoctorCheck[]): number {
  const blockFailed = checks.some((c) => c.severity === 'BLOCK' && !c.ok);
  return blockFailed ? 1 : 0;
}

function resolveConfigPath(repoRoot: string): string {
  if (process.env.CAMPAIGN_CONFIG) {
    return process.env.CAMPAIGN_CONFIG;
  }
  return path.join(repoRoot, DEFAULT_CONFIG_PATH);
}

function runVerify(repoRoot: string): DoctorCheck {
  if (process.env.DOCTOR_SKIP_VERIFY === '1') {
    return { id: 'D-VERIFY-01', severity: 'BLOCK', ok: true };
  }

  const result = spawnSync('bun', ['run', 'verify'], {
    cwd: repoRoot,
    stdio: 'pipe',
    encoding: 'utf-8',
  });

  if (result.status !== 0) {
    const detail =
      result.stderr?.trim() || result.stdout?.trim() || `verify exited with code ${result.status}`;
    return { id: 'D-VERIFY-01', severity: 'BLOCK', ok: false, detail };
  }

  return { id: 'D-VERIFY-01', severity: 'BLOCK', ok: true };
}

function checkConfigExists(configPath: string): DoctorCheck {
  if (!fs.existsSync(configPath)) {
    return {
      id: 'D-CONFIG-01',
      severity: 'BLOCK',
      ok: false,
      detail: `${configPath} not found`,
    };
  }
  return { id: 'D-CONFIG-01', severity: 'BLOCK', ok: true };
}

function checkConfigValid(configPath: string): DoctorCheck {
  const content = fs.readFileSync(configPath, 'utf-8');
  const result = validateConfigJson(content);
  if (!result.ok) {
    return {
      id: 'D-CONFIG-02',
      severity: 'BLOCK',
      ok: false,
      detail: result.detail,
    };
  }
  return { id: 'D-CONFIG-02', severity: 'BLOCK', ok: true };
}

/** WARN row for the state kind of the campaign repo (blackhole-state.md § State kind per repo):
 * `tracked` or `local`, or the refusal `checkStateWrite` would give. Null outside a git work tree. */
export function checkStateKind(repoRoot: string, config: Record<string, unknown>): DoctorCheck | null {
  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: repoRoot, encoding: 'utf-8' });
  if (inside.status !== 0) return null;
  const result = checkStateWrite({
    repo: config.repo as string,
    path: repoRoot,
    targetBranch: config.target_branch as string,
  });
  if (result.ok) return { id: 'state-kind', severity: 'WARN', ok: true, detail: result.kind };
  return { id: 'state-kind', severity: 'WARN', ok: false, detail: result.message };
}

function checkForgeResolution(
  repoRoot: string,
  config: Record<string, unknown>,
): DoctorCheck {
  const forgeField = typeof config.forge === 'string' ? config.forge : undefined;
  const resolved = resolveForgeForRepo(repoRoot, forgeField);
  if (!resolved.ok) {
    return { id: 'D-FORGE-01', severity: 'BLOCK', ok: false, detail: resolved.detail };
  }
  return {
    id: 'D-FORGE-01',
    severity: 'BLOCK',
    ok: true,
    detail: `forge=${resolved.forge} (${resolved.source})`,
  };
}

function runForgeAuthCheck(forge: ForgeType): DoctorCheck {
  const status = checkForgeAuthSync(forge);
  if (!status.ok) {
    return { id: 'D-GH-01', severity: 'BLOCK', ok: false, detail: status.detail };
  }
  return { id: 'D-GH-01', severity: 'BLOCK', ok: true, detail: status.host ?? undefined };
}

function runGhAuth(repoRoot: string, config: Record<string, unknown>): DoctorCheck {
  const resolved = resolveForgeForRepo(
    repoRoot,
    typeof config.forge === 'string' ? config.forge : undefined,
  );
  if (!resolved.ok) {
    return { id: 'D-GH-01', severity: 'BLOCK', ok: false, detail: resolved.detail };
  }
  return runForgeAuthCheck(resolved.forge);
}

function printCheck(check: DoctorCheck): void {
  const warnIcon = check.ok ? '✓' : '⚠';
  const blockIcon = check.ok ? '✓' : '✗';
  const displayIcon = check.severity === 'WARN' ? warnIcon : blockIcon;
  console.log(`  ${displayIcon} ${check.id}${check.detail ? ` — ${check.detail}` : ''}`);
}

const CHECKOUT_ONLY_CHECK_IDS = ['D-VERIFY-01', 'D-AGENTS-01'] as const;

/**
 * `D-GITENV-01`: an inherited `GIT_DIR`, `GIT_WORK_TREE` or `GIT_INDEX_FILE` overrides `cwd` for
 * every bare `git` call, so each git-backed check below would silently inspect another repo.
 * `null` when none is set (or `repoRoot` is not a git repo); `ok: true` when set but in agreement.
 */
export function checkGitEnv(repoRoot: string, env: NodeJS.ProcessEnv = process.env): DoctorCheck | null {
  const set = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'].filter((name) => (env[name] ?? '') !== '');
  if (set.length === 0) return null;
  const conflict = inheritedGitEnvConflict(repoRoot, env);
  if (!conflict) return { id: 'D-GITENV-01', severity: 'BLOCK', ok: true, detail: `${set.join(', ')} set, agrees with ${repoRoot}` };
  const where = (loc: GitLocation | null): string => (loc ? `${loc.toplevel} (git dir ${loc.gitDir}, index ${loc.index})` : 'an unresolvable location');
  return {
    id: 'D-GITENV-01',
    severity: 'BLOCK',
    ok: false,
    detail:
      `${conflict.vars.join(', ')} set: git resolves to ${where(conflict.inherited)}, not ${where(conflict.expected)}. ` +
      'Run `unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE`, or launch with `env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE`.',
  };
}

/** One printed line naming the checkout-only checks `runDoctorChecks` skipped, or null when none were. */
export function checkoutSkipNote(inCheckout: boolean): string | null {
  return inCheckout ? null : `  - ${CHECKOUT_ONLY_CHECK_IDS.join(', ')} — skipped (not a blackhole checkout)`;
}

/**
 * Runs the doctor against the campaign in `repoRoot`, the working directory by default: an
 * installed plugin is invoked from the consumer repo, so the plugin's own directory is never the
 * campaign. `D-VERIFY-01` and `D-AGENTS-01` only run in a blackhole checkout: they check the
 * checkout's own build (`bun run verify`, `bun run build` output), which a consumer repo has not got.
 */
export function runDoctorChecks(repoRoot: string = process.cwd()): DoctorCheck[] {
  const checks: DoctorCheck[] = [];

  // First, so every git-backed check after it is already known to be tainted.
  const gitEnv = checkGitEnv(repoRoot);
  if (gitEnv) checks.push(gitEnv);

  const inCheckout = isBlackholeCheckout(repoRoot);
  if (inCheckout) checks.push(runVerify(repoRoot));

  const configPath = resolveConfigPath(repoRoot);
  checks.push(checkConfigExists(configPath));

  if (checks[checks.length - 1].ok) {
    checks.push(checkConfigValid(configPath));

    if (checks[checks.length - 1].ok) {
      const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
      checks.push(checkPrSizing(config));
      checks.push(checkVersionBump(config));
      checks.push(checkMergeGate(repoRoot, config));
      checks.push(
        checkForgeResolution(repoRoot, config),
      );
      // Forge CLI auth is checked whenever sync runs, which is always (`FORGE_AUTO_SYNC`); a legacy offline-sync key changes nothing.
      if (FORGE_AUTO_SYNC && checks[checks.length - 1].ok) {
        checks.push(runGhAuth(repoRoot, config));
      }
      const stateKind = checkStateKind(repoRoot, config);
      if (stateKind) checks.push(stateKind);
    }
  }

  checks.push(checkDispatchWaiver(repoRoot));
  checks.push(checkStateProtection(repoRoot));

  if (inCheckout) checks.push(checkCursorAgents(repoRoot));

  const homeDir = os.homedir();
  checks.push(checkStaleGlobalSkill(homeDir));
  checks.push(checkPluginVersionDrift(repoRoot, homeDir));

  const geminiPaths = [
    path.join(homeDir, '.gemini', 'config', 'plugins', 'backlog-campaign'),
    path.join(repoRoot, '.agents', 'plugins', 'backlog-campaign'),
    path.join(homeDir, '.gemini', 'config', 'plugins', 'bc-campaign'),
    path.join(repoRoot, '.agents', 'plugins', 'bc-campaign'),
  ];
  checks.push(...checkGeminiSymlinks(geminiPaths));

  return checks;
}

function main(): void {
  console.log('blackhole doctor\n');

  const checks = runDoctorChecks();
  const skipNote = checkoutSkipNote(isBlackholeCheckout(process.cwd()));
  if (skipNote) console.log(skipNote);
  let blockPassed = 0;
  let blockTotal = 0;
  let warnCount = 0;

  for (const check of checks) {
    printCheck(check);
    if (check.severity === 'BLOCK') {
      blockTotal++;
      if (check.ok) blockPassed++;
    } else if (!check.ok) {
      warnCount++;
    }
  }

  console.log(`\n${blockPassed} BLOCK passed, ${warnCount} WARN`);

  process.exit(exitCodeFromChecks(checks));
}

if (import.meta.main) {
  main();
}
