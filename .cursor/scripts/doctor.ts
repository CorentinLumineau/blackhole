import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { checkForgeAuthSync } from './lib/forge-doctor.ts';
import { readOriginUrl, repoPathFromOrigin, resolveForgeForRepo } from './lib/forge-detection.ts';
import { gitSpawnGuard } from './lib/git-network.ts';
import type { ForgeType } from './lib/forge-adapter/types.ts';
import { FORGE_AUTO_SYNC } from './lib/config-defaults.ts';
import { readJsonFile } from './lib/fs.ts';
import { findRetiredConfigKeys, loadRetiredConfigKeys } from './lib/retired-config-registry.ts';
import { AGENT_NAMES } from './lib/build/facts.ts';
import { listInvokedScripts } from './lib/script-invocations.ts';
import { offlineIssues } from './lib/boundary.ts';
import { readCiMode } from './lib/ci-watch.ts';
import { readOptimizer } from './lib/optimizer.ts';
import { formatOrchestratorSession, readOrchestratorSession } from './lib/orchestrator-session.ts';
import { readBoundary } from './lib/profile.ts';
import { applyProfile, formatProfile, isSetByProfile } from './lib/profile-defaults.ts';
import { readPrSizing, resolveEffectiveMode } from './lib/pr-sizing.ts';
import { readReleaseContract } from './lib/version-bump-model.ts';
import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import { ignoredChecksFromConfig, requiredChecksFromConfig } from './lib/merge-gate/ci-verdict.ts';
import { checkStateWrite, stateIgnored, stateTrackedInAnyWorktree } from './lib/repo-state-kind.ts';
import { lintWaiverText, waiverLintTargets } from './lib/dispatch-waiver-lint.ts';
import { inheritedGitEnvConflict, type GitLocation } from './lib/git-env-guard.ts';
import {
  collectCampaignDirs,
  evaluateStateProtection,
  readSandboxSettings,
  resolveProtectedStatePaths,
} from './lib/state-protection.ts';
import { detectForCampaign } from './peer-campaigns.ts';
import { detectMultiHarnessDrift, type HarnessName } from './lib/plugin-drift.ts';
import { BLANK_ATTRIBUTION, attributionLinesOn } from './lib/attribution.ts';

const DEFAULT_CONFIG_PATH = '.blackhole/config.json';

export type CheckSeverity = 'BLOCK' | 'WARN';
export type CheckStatus = 'pass' | 'fail' | 'skip';
export type DoctorCheck = {
  id: string;
  severity: CheckSeverity;
  ok: boolean;
  status?: CheckStatus;
  detail?: string;
};

export function resolveCheckStatus(check: DoctorCheck): CheckStatus {
  return check.status ?? (check.ok ? 'pass' : 'fail');
}

export const EXPECTED_BC_AGENTS = AGENT_NAMES.map((name) => `${name}.md`);

/** Stale skill directory names one and two generations back (DR-2, #64). */
const LEGACY_SKILL_NAMES = ['bc-campaign', 'backlog-campaign'] as const;

const REQUIRED_CONFIG_KEYS = ['repo', 'target_branch'] as const;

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
  // Optional: `D-FORGE-01` infers an omitted forge from origin and refuses an unknown one.
  if (config.forge !== undefined && typeof config.forge !== 'string') {
    return { ok: false, detail: 'invalid forge: expected a string, or omit it to infer from origin' };
  }
  try {
    readBoundary(config);
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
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

/** One id per Gemini plugin symlink path (legacy DR-2/#64 paths + active ~/.gemini/config/plugins/blackhole) — zipped by index, not derived from a ternary. */
const GEMINI_CHECK_IDS = ['D-GEMINI-01', 'D-GEMINI-02', 'D-GEMINI-03', 'D-GEMINI-04', 'D-GEMINI-05'] as const;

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

const DRIFT_CHECK_IDS: Record<HarnessName, string> = {
  claude: 'D-DRIFT-CLAUDE',
  gemini: 'D-DRIFT-GEMINI',
  cursor: 'D-DRIFT-CURSOR',
  skills: 'D-DRIFT-SKILLS',
};

/**
 * WARN when a project vendors blackhole (vendor/blackhole) at a different version from installed
 * Claude, Gemini, Cursor, or skills.sh plugins, or when `.gitmodules` declares
 * `vendor/blackhole` as an uninitialized submodule. Marks non-vendored repos and absent harnesses
 * as `skip`.
 */
export function checkPluginVersionDriftChecks(repoRoot: string, homeDir: string): DoctorCheck[] {
  const report = detectMultiHarnessDrift({ repoRoot, homeDir });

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
    const sizing = readPrSizing(config);
    const { declared, effective, reasons } = resolveEffectiveMode(sizing);
    const why = reasons.length ? ` (${reasons.join('; ')})` : '';
    const overrides = Object.keys(sizing.initiatives).length;
    const overrideNote = overrides ? `; initiatives ${overrides} with budget override(s)` : '';
    return {
      id,
      severity: 'WARN',
      ok: declared === effective,
      detail: `pr_sizing declared=${declared} effective=${effective}${why}${overrideNote}`,
    };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Reports the orchestrator session granularity; warns when the block is malformed. */
export function checkOrchestratorSession(config: Record<string, unknown>): DoctorCheck {
  const id = 'D-SESSION-01';
  try {
    const session = readOrchestratorSession(config);
    return { id, severity: 'WARN', ok: true, detail: formatOrchestratorSession(session, config.repo) };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Reports the declared profile; warns when `config-migrate` has not written its defaults into the config yet. */
export function checkProfile(config: Record<string, unknown>): DoctorCheck {
  const id = 'D-PROFILE-01';
  try {
    const pending = applyProfile(structuredClone(config));
    const detail = pending.length ? `${formatProfile(config)}; run \`bun run scripts/config-migrate.ts --campaign-dir .blackhole\` to write: ${pending.join('; ')}` : formatProfile(config);
    return { id, severity: 'WARN', ok: pending.length === 0, detail };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Reports whether the campaign waits for remote CI; warns when the `pipeline` block is malformed. */
export function checkPipeline(config: Record<string, unknown>): DoctorCheck {
  const id = 'D-PIPELINE-01';
  try {
    return { id, severity: 'WARN', ok: true, detail: `ci_mode ${readCiMode(config)}` };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Reports whether the optimizer plans the waves; warns when the block is malformed. */
export function checkOptimizer(config: Record<string, unknown>): DoctorCheck {
  const id = 'D-OPTIMIZER-01';
  try {
    return { id, severity: 'WARN', ok: true, detail: `optimizer ${readOptimizer(config) ? 'on' : 'off'}` };
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Blocks a start whose forge host or AI account is outside the campaign's boundary. The forge login is checked at the claim (`claim.ts`). */
export function checkBoundary(campaignDir: string, config: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): DoctorCheck {
  const id = 'D-BOUNDARY-01';
  try {
    const issues = offlineIssues(campaignDir, config, env);
    return { id, severity: 'BLOCK', ok: issues.length === 0, detail: issues.length ? issues.join('; ') : readBoundary(config) ? 'inside the declared boundary' : 'no boundary declared' };
  } catch (error) {
    return { id, severity: 'BLOCK', ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Reports the repo's release contract (`version_bump`, `hold_paths`, `pr_trailers`, `doc`); an invalid key or a `doc` that is not a file under `repoRoot` is the failure. */
export function checkVersionBump(config: Record<string, unknown>, repoRoot: string): DoctorCheck {
  const id = 'D-RELEASE-01';
  try {
    const { versionBump: { model, declared }, holdPaths, prTrailers, doc } = readReleaseContract(config);
    if (doc !== null && !fs.statSync(path.join(repoRoot, doc), { throwIfNoEntry: false })?.isFile()) {
      return { id, severity: 'WARN', ok: false, detail: `release.doc: ${doc} does not exist` };
    }
    const holdSummary = holdPaths.length ? `; release.hold_paths ${holdPaths.length} pattern(s)` : '';
    const trailerSummary = prTrailers.length ? `; release.pr_trailers ${prTrailers.length} name(s)` : '';
    const docSummary = doc !== null ? `; release.doc ${doc}` : '';
    const source = isSetByProfile(config, 'release.version_bump') ? 'set by the profile' : declared ? 'declared' : 'default, undeclared';
    return { id, severity: 'WARN', ok: true, detail: `release.version_bump ${model} (${source})${holdSummary}${trailerSummary}${docSummary}` };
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

/** One workflow file's declared `name:`, or why the file could not be read. */
function readWorkflowName(fullPath: string): { name: string | null; unread: string | null } {
  try {
    return { name: fs.statSync(fullPath).isFile() ? parseWorkflowName(fs.readFileSync(fullPath, 'utf-8')) : null, unread: null };
  } catch (error) {
    return { name: null, unread: `${path.basename(fullPath)} (${error instanceof Error ? error.message : String(error)})` };
  }
}

/** The declared workflow `name:` values under `.github/workflows/` and what could not be read there; null when the directory is absent. */
function readWorkflowNames(repoRoot: string): { names: string[]; unread: string[] } | null {
  const workflowsDir = path.join(repoRoot, '.github', 'workflows');
  if (!fs.existsSync(workflowsDir)) return null;
  let entries: string[];
  try {
    if (!fs.statSync(workflowsDir).isDirectory()) return null;
    entries = fs.readdirSync(workflowsDir);
  } catch (error) {
    return { names: [], unread: [error instanceof Error ? error.message : String(error)] };
  }
  const files = entries.filter((entry) => /\.ya?ml$/i.test(entry)).map((entry) => readWorkflowName(path.join(workflowsDir, entry)));
  return { names: files.flatMap((f) => f.name ?? []), unread: files.flatMap((f) => f.unread ?? []) };
}

/**
 * `D-MERGEGATE-01`: validates `decisions.owner_gate`, `merge_ready.required_checks`, and
 * `merge_ready.ignored_checks`, and, when `decisions.owner_gate.gate_workflow` is set (it is
 * optional), checks that it matches a workflow `name:` under `.github/workflows/`. Advisory `WARN` only so `leave-open` and non-GitHub repos stay unblocked.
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
  let gateWorkflow: string | undefined;

  if (owner !== null && 'invalid' in owner) {
    issues.push(owner.invalid);
  } else {
    gateWorkflow = owner?.gate_workflow;
    if (gateWorkflow) {
      const workflows = readWorkflowNames(repoRoot);
      if (workflows === null) {
        issues.push(`gate_workflow=${gateWorkflow} cannot be verified: .github/workflows/ not found`);
      } else if (!workflows.names.includes(gateWorkflow) && workflows.unread.length > 0) {
        issues.push(`gate_workflow=${gateWorkflow} cannot be verified: .github/workflows/ is not fully readable: ${workflows.unread.join(', ')}`);
      } else if (!workflows.names.includes(gateWorkflow)) {
        issues.push(`gate_workflow=${gateWorkflow} does not match any workflow name: in .github/workflows/ (only top-level plain or quoted name: lines are read; escapes and multi-line scalars are not)`);
      }
    }
  }

  if (issues.length > 0) {
    return { id, severity: 'WARN', ok: false, detail: issues.join('; ') };
  }

  const detail = gateWorkflow
    ? `gate_workflow=${gateWorkflow}; required_checks=${requiredChecks.length}; ignored_checks=${ignoredChecks.length}`
    : 'gate_workflow not set (optional: merge gate uses gh pr checks)';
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
  let peerError: string | null = null;
  if (peerWorktrees === undefined) {
    try {
      const detected = fs.existsSync(campaignDir) ? detectForCampaign(campaignDir) : null;
      peerWorktrees = detected ? detected.peers.map((p) => p.worktree) : [];
    } catch (error) {
      peerError = `peer campaigns not checked: ${error instanceof Error ? error.message : String(error)}`;
      peerWorktrees = [];
    }
  }
  /** A peer list that could not be read leaves state paths unchecked, so the check never passes on it. */
  const result = (ok: boolean, detail: string): DoctorCheck => ({
    id,
    severity: 'WARN',
    ok: ok && peerError === null,
    detail: peerError === null ? detail : `${detail}; ${peerError}`,
  });

  const dirs = collectCampaignDirs(repoRoot, { peerWorktrees });
  const protectedPaths = resolveProtectedStatePaths(dirs);
  if (protectedPaths.length === 0) {
    return result(true, 'no .blackhole state files present');
  }

  const settingsPath = path.join(homeDir, '.claude', 'settings.json');
  const { settings, error } = readSandboxSettings(settingsPath);
  const evaluation = evaluateStateProtection({
    protectedPaths,
    settings,
    settingsError: error,
    env,
    platform,
    homeDir,
  });

  return result(
    evaluation.posture === 'kernel-protected',
    `${evaluation.posture} (${evaluation.protectedPaths.length} state path(s); ${evaluation.reason})`,
  );
}

const readSettings = (file: string): Record<string, unknown> | null => {
  try {
    const parsed = readJsonFile(file, file);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/**
 * `D-ATTRIB-01`: warns when Claude Code's `attribution` setting, read from the repo's local and shared settings and the
 * user's (under `CLAUDE_CONFIG_DIR` when set), still asks for an AI attribution part. The harness then tells every
 * campaign session to add it, the model follows the harness over agent prose, and `V-GITATTR-01` blocks the PR at
 * review on every fix round. Managed settings, `--settings` and a session started outside `repoRoot` are not read. The
 * doctor only reports: it never writes the consumer's settings.
 */
export function checkAttributionSetting(repoRoot: string, homeDir: string, env: NodeJS.ProcessEnv = {}): DoctorCheck {
  const id = 'D-ATTRIB-01';
  const userDir = env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude');
  const chain = [path.join(repoRoot, '.claude', 'settings.local.json'), path.join(repoRoot, '.claude', 'settings.json'), path.join(userDir, 'settings.json')].map(readSettings);
  const on = attributionLinesOn(chain);
  if (on.length === 0) return { id, severity: 'WARN', ok: true, detail: 'attribution is blank' };
  return {
    id,
    severity: 'WARN',
    ok: false,
    detail:
      `Claude Code's attribution setting leaves ${on.join(', ')} on, so campaign commits and PR bodies carry AI attribution that V-GITATTR-01 blocks at review. ` +
      `Add ${JSON.stringify(BLANK_ATTRIBUTION)} to .claude/settings.local.json or ~/.claude/settings.json.`,
  };
}

/** Playbook trees a session in this repo loads ahead of the installed plugin's own copies. The skill directory gates
 * the check: `.claude/agents` alone is any repo's own agents, whose scripts are not the plugin's to ship. */
const PROJECT_SKILL_DIR = path.join('.claude', 'skills', 'blackhole');
const PROJECT_AGENTS_DIR = path.join('.claude', 'agents');

/** Install folders the built playbooks default `$BLACKHOLE_PLUGIN_ROOT` to, relative to the repo root. */
const RELATIVE_INSTALL_ROOTS = ['.cursor', '.agents/skills/blackhole'];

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
 * `D-SCRIPTS-01`: every script the project-local playbooks run must exist under `$BLACKHOLE_PLUGIN_ROOT`. The plugin
 * cache is version-keyed, so playbooks newer than the installed version call scripts it never shipped and the run
 * fails with `Module not found`. Uses the collector the build ships scripts by, so a prose citation never counts.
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
  const invoked = [...new Set(dirs.flatMap((dir) => listInvokedScripts(dir)))].sort();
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

export function exitCodeFromChecks(checks: DoctorCheck[]): number {
  const blockFailed = checks.some((c) => c.severity === 'BLOCK' && resolveCheckStatus(c) === 'fail');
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

/** Warns when `.blackhole/config.json` still carries keys listed in `retired-config-keys.json` (advisory `WARN`, never blocks legacy repos). */
export function checkRetiredConfigKeys(
  config: Record<string, unknown>,
  retiredKeysOverride?: readonly string[],
  load: () => readonly string[] = loadRetiredConfigKeys,
): DoctorCheck {
  const id = 'D-CONFIG-03';
  let retiredKeys: readonly string[];
  try {
    retiredKeys = retiredKeysOverride ?? load();
  } catch (error) {
    return { id, severity: 'WARN', ok: false, detail: `retired config keys unreadable: ${error instanceof Error ? error.message : String(error)}` };
  }
  const matched = findRetiredConfigKeys(config, retiredKeys);
  if (matched.length === 0) {
    return { id, severity: 'WARN', ok: true };
  }
  return {
    id,
    severity: 'WARN',
    ok: false,
    detail: `retired config key(s) present: ${matched.join(', ')} — remove them (ignored at runtime)`,
  };
}

/** Row for the state kind of the campaign repo (blackhole-state.md § State kind per repo):
 * `tracked` or `local`, or the refusal `checkStateWrite` would give. Null outside a git work tree.
 * Only a checkout known to be behind blocks: a failed fetch means offline, not stale. */
export function checkStateKind(repoRoot: string, config: Record<string, unknown>): DoctorCheck | null {
  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: repoRoot, encoding: 'utf-8' });
  if (inside.status !== 0) return null;
  const result = checkStateWrite({
    repo: config.repo as string,
    path: repoRoot,
    targetBranch: config.target_branch as string,
  });
  if (result.ok && result.kind === 'local' && !stateIgnored(repoRoot) && !stateTrackedInAnyWorktree(repoRoot)) {
    const detail = 'local, but no ignore rule covers .blackhole/: add .blackhole/* to .git/info/exclude';
    return { id: 'state-kind', severity: 'WARN', ok: false, detail };
  }
  if (result.ok) return { id: 'state-kind', severity: 'WARN', ok: true, detail: result.kind };
  return { id: 'state-kind', severity: result.reason === 'behind' ? 'BLOCK' : 'WARN', ok: false, detail: result.message };
}

/** `repo` in `config-template.md`'s copyable block: a config that still carries it was never filled in. */
const PLACEHOLDER_REPO = 'owner/repo-name';

/**
 * `D-REPO-01` (BLOCK): the placeholder repo, or a target branch origin does not have, would otherwise
 * surface only in a worker. `D-REPO-02` (WARN): a repo that is not origin's slug, or a target that is
 * not the remote default branch. A branch missing locally is asked of origin before it is called
 * missing, and an unreachable origin only warns.
 */
export function checkTargetRepo(repoRoot: string, config: Record<string, unknown>): DoctorCheck[] {
  const repo = config.repo as string;
  const branch = config.target_branch as string;
  const blocks: string[] = [];
  const warns: string[] = [];
  if (repo === PLACEHOLDER_REPO) blocks.push(`repo is the template placeholder ${PLACEHOLDER_REPO}`);

  const git = (args: string[]) => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf-8', ...gitSpawnGuard(args) });
  const origin = readOriginUrl(repoRoot);
  if (origin) {
    const slug = repoPathFromOrigin(origin)?.path;
    if (slug && !`/${slug.toLowerCase()}`.endsWith(`/${repo.toLowerCase()}`)) {
      warns.push(`repo ${repo} is not this checkout's origin (${slug})`);
    }
    if (git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).status !== 0) {
      const remote = git(['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${branch}`]);
      if (remote.status === 2) blocks.push(`target_branch ${branch} does not exist on origin`);
      else if (remote.status !== 0) warns.push(`cannot verify target_branch ${branch}: origin is unreachable`);
    }
    const head = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).stdout?.trim().replace(/^origin\//, '');
    if (head && head !== branch) warns.push(`target_branch ${branch} is not the remote default branch ${head}`);
  }

  const row = (id: string, severity: CheckSeverity, found: string[]): DoctorCheck =>
    found.length ? { id, severity, ok: false, detail: found.join('; ') } : { id, severity, ok: true };
  return [row('D-REPO-01', 'BLOCK', blocks), row('D-REPO-02', 'WARN', warns)];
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

function runForgeAuthCheck(forge: ForgeType, target: { repo: string; checkout: string }): DoctorCheck {
  const status = checkForgeAuthSync(forge, target);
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
  return runForgeAuthCheck(resolved.forge, { repo: typeof config.repo === 'string' ? config.repo : '', checkout: repoRoot });
}

export function formatCheckLine(check: DoctorCheck): string {
  const status = resolveCheckStatus(check);
  const displayIcon =
    status === 'skip'
      ? '-'
      : status === 'pass'
        ? '✓'
        : check.severity === 'WARN'
          ? '⚠'
          : '✗';
  return `  ${displayIcon} ${check.id}${check.detail ? ` — ${check.detail}` : ''}`;
}

export function formatDoctorSummary(checks: DoctorCheck[]): string {
  let blockPassed = 0;
  let blockFailed = 0;
  let warnCount = 0;
  let skippedCount = 0;

  for (const check of checks) {
    const status = resolveCheckStatus(check);
    if (status === 'skip') {
      skippedCount++;
    } else if (check.severity === 'BLOCK') {
      if (status === 'pass') blockPassed++;
      else blockFailed++;
    } else if (status === 'fail') {
      warnCount++;
    }
  }

  return `${blockPassed} BLOCK passed, ${blockFailed} BLOCK failed, ${warnCount} WARN, ${skippedCount} skipped`;
}

function printCheck(check: DoctorCheck): void {
  console.log(formatCheckLine(check));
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
export function runDoctorChecks(
  repoRoot: string = process.cwd(),
  opts: { homeDir?: string } = {},
): DoctorCheck[] {
  const checks: DoctorCheck[] = [];

  // First, so every git-backed check after it is already known to be tainted.
  const gitEnv = checkGitEnv(repoRoot);
  if (gitEnv) checks.push(gitEnv);

  const inCheckout = isBlackholeCheckout(repoRoot);
  if (inCheckout) checks.push(runVerify(repoRoot));

  const configPath = resolveConfigPath(repoRoot);
  const hasExplicitConfig = Boolean(process.env.CAMPAIGN_CONFIG);
  // A queue shows a campaign: without its config nobody knows the boundary, so the start is blocked instead of skipped.
  const hasQueue = fs.existsSync(path.join(path.dirname(configPath), 'queue.json'));
  const skipCampaignConfig = inCheckout && !hasExplicitConfig && !hasQueue && !fs.existsSync(configPath);

  if (skipCampaignConfig) {
    checks.push({
      id: 'D-CONFIG-01',
      severity: 'BLOCK',
      ok: true,
      status: 'skip',
      detail: 'skipped (blackhole checkout without .blackhole/config.json)',
    });
  } else {
    checks.push(checkConfigExists(configPath));

    if (resolveCheckStatus(checks[checks.length - 1]) === 'pass') {
      checks.push(checkConfigValid(configPath));

      if (resolveCheckStatus(checks[checks.length - 1]) === 'pass') {
        const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
        checks.push(checkRetiredConfigKeys(config));
        checks.push(checkProfile(config));
        checks.push(checkBoundary(path.dirname(configPath), config));
        checks.push(...checkTargetRepo(repoRoot, config));
        checks.push(checkPrSizing(config));
        checks.push(checkOrchestratorSession(config));
        checks.push(checkPipeline(config));
        checks.push(checkOptimizer(config));
        checks.push(checkVersionBump(config, repoRoot));
        checks.push(checkMergeGate(repoRoot, config));
        checks.push(
          checkForgeResolution(repoRoot, config),
        );
        // Forge CLI auth is checked whenever sync runs, which is always (`FORGE_AUTO_SYNC`); a legacy offline-sync key changes nothing.
        if (FORGE_AUTO_SYNC && resolveCheckStatus(checks[checks.length - 1]) === 'pass') {
          checks.push(runGhAuth(repoRoot, config));
        }
        const stateKind = checkStateKind(repoRoot, config);
        if (stateKind) checks.push(stateKind);
      }
    }
  }

  const homeDir = opts.homeDir ?? os.homedir();
  checks.push(checkDispatchWaiver(repoRoot));
  checks.push(checkStateProtection(repoRoot, { homeDir }));
  checks.push(checkAttributionSetting(repoRoot, homeDir, opts.homeDir === undefined ? process.env : {}));
  checks.push(checkPluginRootScripts(repoRoot, opts.homeDir === undefined ? process.env : {}));

  if (inCheckout) checks.push(checkCursorAgents(repoRoot));

  checks.push(checkStaleGlobalSkill(homeDir));
  checks.push(...checkPluginVersionDriftChecks(repoRoot, homeDir));

  const geminiPaths = [
    path.join(homeDir, '.gemini', 'config', 'plugins', 'backlog-campaign'),
    path.join(repoRoot, '.agents', 'plugins', 'backlog-campaign'),
    path.join(homeDir, '.gemini', 'config', 'plugins', 'bc-campaign'),
    path.join(repoRoot, '.agents', 'plugins', 'bc-campaign'),
    path.join(homeDir, '.gemini', 'config', 'plugins', 'blackhole'),
  ];
  checks.push(...checkGeminiSymlinks(geminiPaths));

  return checks;
}

function main(): void {
  console.log('blackhole doctor\n');

  const checks = runDoctorChecks();
  const skipNote = checkoutSkipNote(isBlackholeCheckout(process.cwd()));
  if (skipNote) console.log(skipNote);

  for (const check of checks) {
    printCheck(check);
  }

  console.log(`\n${formatDoctorSummary(checks)}`);

  process.exit(exitCodeFromChecks(checks));
}

if (import.meta.main) {
  main();
}
