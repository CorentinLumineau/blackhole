import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { checkForgeAuthSync } from '../forge-doctor.ts';
import { readOriginUrl, repoPathFromOrigin, resolveForgeForRepo } from '../forge-detection.ts';
import { gitSpawnGuard } from '../git-network.ts';
import type { ForgeType } from '../forge-adapter/types.ts';
import { readJsonFile } from '../fs.ts';
import { ownerGateBlock } from '../campaign-status/owner-gate-block.ts';
import { ownerGateConfig } from '../campaign-status/owner-gate.ts';
import { cancelledClearsOnLaterSkipFromConfig, ignoredChecksFromConfig, requiredChecksFromConfig, targetRequiredChecksFromConfig } from '../merge-gate/ci-verdict.ts';
import { checkStateWrite, stateIgnored, stateTrackedInAnyWorktree } from '../repo-state-kind.ts';
import { lintWaiverText, waiverLintTargets } from '../dispatch-waiver-lint.ts';
import { inheritedGitEnvConflict, type GitLocation } from '../git-env-guard.ts';
import { collectCampaignDirs, evaluateStateProtection, readSandboxSettings, resolveProtectedStatePaths } from '../state-protection.ts';
import { detectForCampaign } from '../../peer-campaigns.ts';
import { BLANK_ATTRIBUTION, attributionLinesOn } from '../attribution.ts';
import type { CheckSeverity, DoctorCheck } from './types.ts';

const PLACEHOLDER_REPO = 'owner/repo-name';
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function extractQuotedScalar(raw: string): string | null | undefined {
  const quote = raw[0];
  if (quote !== '"' && quote !== "'") return undefined;
  const end = raw.indexOf(quote, 1);
  return end === -1 ? undefined : raw.slice(1, end).trim() || null;
}

/** Parses a top-level `name:` field from a GitHub Actions workflow YAML file, or null when absent. */
function parseWorkflowName(yamlContent: string): string | null {
  for (const line of yamlContent.replace(/^\ufeff/, '').split(/\r?\n/)) {
    const match = /^name:\s*(.+)$/.exec(line);
    if (!match) continue;
    const raw = match[1].trim();
    if (!raw) return null;
    const quoted = extractQuotedScalar(raw);
    if (quoted !== undefined) return quoted;
    return raw.replace(/(?:^|\s+)#.*$/, '').trim() || null;
  }
  return null;
}

function readWorkflowName(fullPath: string): { name: string | null; unread: string | null } {
  try {
    const name = fs.statSync(fullPath).isFile() ? parseWorkflowName(fs.readFileSync(fullPath, 'utf-8')) : null;
    return { name, unread: null };
  } catch (error) {
    return { name: null, unread: `${path.basename(fullPath)} (${errorMessage(error)})` };
  }
}

function readWorkflowNames(repoRoot: string): { names: string[]; unread: string[] } | null {
  const workflowsDir = path.join(repoRoot, '.github', 'workflows');
  if (!fs.existsSync(workflowsDir)) return null;
  let entries: string[];
  try {
    if (!fs.statSync(workflowsDir).isDirectory()) return null;
    entries = fs.readdirSync(workflowsDir);
  } catch (error) {
    return { names: [], unread: [errorMessage(error)] };
  }
  const files = entries.filter((e) => /\.ya?ml$/i.test(e)).map((e) => readWorkflowName(path.join(workflowsDir, e)));
  return { names: files.flatMap((f) => f.name ?? []), unread: files.flatMap((f) => f.unread ?? []) };
}

function collectMergeReadyConfig(config: Record<string, unknown>): {
  requiredChecks: string[];
  ignoredChecks: string[];
  issues: string[];
} {
  const raw = config.merge_ready;
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
    return { requiredChecks: [], ignoredChecks: [], issues: ['config merge_ready must be an object'] };
  }
  const issues: string[] = [];
  let requiredChecks: string[] = [];
  let ignoredChecks: string[] = [];
  try { requiredChecks = requiredChecksFromConfig(config); } catch (error) { issues.push(errorMessage(error)); }
  // Falls back to the list above, whose fault is already reported.
  try { targetRequiredChecksFromConfig({ merge_ready: { ...raw, required_checks: [] } }); } catch (error) { issues.push(errorMessage(error)); }
  try { ignoredChecks = ignoredChecksFromConfig(config); } catch (error) { issues.push(errorMessage(error)); }
  try { cancelledClearsOnLaterSkipFromConfig(config); } catch (error) { issues.push(errorMessage(error)); }
  return { requiredChecks, ignoredChecks, issues };
}

function verifyGateWorkflow(repoRoot: string, gateWorkflow: string): string | null {
  const workflows = readWorkflowNames(repoRoot);
  if (workflows === null) return `gate_workflow=${gateWorkflow} cannot be verified: .github/workflows/ not found`;
  if (workflows.names.includes(gateWorkflow)) return null;
  if (workflows.unread.length > 0) {
    return `gate_workflow=${gateWorkflow} cannot be verified: .github/workflows/ is not fully readable: ${workflows.unread.join(', ')}`;
  }
  return `gate_workflow=${gateWorkflow} does not match any workflow name: in .github/workflows/ (only top-level plain or quoted name: lines are read; escapes and multi-line scalars are not)`;
}

/** `D-MERGEGATE-01`: validates `decisions.owner_gate`, `merge_ready.required_checks`, `merge_ready.target_required_checks`, `merge_ready.ignored_checks` and `merge_ready.cancelled_clears_on_later_skip`. */
export function checkMergeGate(repoRoot: string, config: Record<string, unknown>): DoctorCheck {
  const id = 'D-MERGEGATE-01';
  const { requiredChecks, ignoredChecks, issues } = collectMergeReadyConfig(config);
  const owner = ownerGateConfig(config);
  let gateWorkflows: string[] = [];

  const holds = (ownerGateBlock(config) as { hold_labels?: unknown } | null | undefined)?.hold_labels;
  if (holds !== undefined && !(Array.isArray(holds) && holds.every((l) => typeof l === 'string' && l.trim() !== ''))) {
    issues.push('decisions.owner_gate.hold_labels must be an array of non-empty strings');
  }

  if (owner !== null && 'invalid' in owner) {
    issues.push(owner.invalid);
  } else if (owner) {
    gateWorkflows = [...new Set([...(owner.gate_workflow ? [owner.gate_workflow] : []), ...(owner.gate_workflows ?? [])])];
    for (const wf of gateWorkflows) {
      const workflowIssue = verifyGateWorkflow(repoRoot, wf);
      if (workflowIssue) issues.push(workflowIssue);
    }
  }

  if (issues.length > 0) return { id, severity: 'WARN', ok: false, detail: issues.join('; ') };
  const detail =
    gateWorkflows.length > 0
      ? `${gateWorkflows.length === 1 ? `gate_workflow=${gateWorkflows[0]}` : `gate_workflows=${gateWorkflows.join(', ')}`}; required_checks=${requiredChecks.length}; ignored_checks=${ignoredChecks.length}`
      : 'gate_workflow not set (optional: merge gate uses gh pr checks)';
  return { id, severity: 'WARN', ok: true, detail };
}

/** Flags text a worker reads that tells it to continue past, ignore or treat as fine a dispatch-gate refusal. */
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

function resolvePeerWorktrees(
  repoRoot: string,
  override?: readonly string[],
): { peerWorktrees: readonly string[]; peerError: string | null } {
  if (override !== undefined) return { peerWorktrees: override, peerError: null };
  const campaignDir = path.join(repoRoot, '.blackhole');
  try {
    const detected = fs.existsSync(campaignDir) ? detectForCampaign(campaignDir) : null;
    return { peerWorktrees: detected ? detected.peers.map((p) => p.worktree) : [], peerError: null };
  } catch (error) {
    return { peerWorktrees: [], peerError: `peer campaigns not checked: ${errorMessage(error)}` };
  }
}

/** Reports kernel sandbox state-protection posture (`kernel-protected`, `detect-only`, or `unavailable`, ADR-081). */
export function checkStateProtection(
  repoRoot: string,
  opts: { homeDir?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; peerWorktrees?: readonly string[] } = {},
): DoctorCheck {
  const id = 'D-SANDBOX-01';
  const homeDir = opts.homeDir ?? os.homedir();
  const env = opts.env ?? process.env;
  const { peerWorktrees, peerError } = resolvePeerWorktrees(repoRoot, opts.peerWorktrees);
  const result = (ok: boolean, detail: string): DoctorCheck => ({
    id,
    severity: 'WARN',
    ok: ok && peerError === null,
    detail: peerError === null ? detail : `${detail}; ${peerError}`,
  });

  const protectedPaths = resolveProtectedStatePaths(collectCampaignDirs(repoRoot, { peerWorktrees }));
  if (protectedPaths.length === 0) return result(true, 'no .blackhole state files present');

  const { settings, error } = readSandboxSettings(path.join(env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude'), 'settings.json'));
  const evaluation = evaluateStateProtection({ protectedPaths, settings, settingsError: error, env, platform: opts.platform, homeDir });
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

/** `D-ATTRIB-01`: warns when Claude Code's `attribution` setting leaves an AI attribution part enabled. */
export function checkAttributionSetting(repoRoot: string, homeDir: string, env: NodeJS.ProcessEnv = {}): DoctorCheck {
  const id = 'D-ATTRIB-01';
  const userDir = env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude');
  const chain = [
    path.join(repoRoot, '.claude', 'settings.local.json'),
    path.join(repoRoot, '.claude', 'settings.json'),
    path.join(userDir, 'settings.json'),
  ].map(readSettings);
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

/** Row for the state kind of the campaign repo (`tracked` or `local`, or the refusal `checkStateWrite` gives). Null outside a git work tree. */
export function checkStateKind(repoRoot: string, config: Record<string, unknown>): DoctorCheck | null {
  if (spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: repoRoot, encoding: 'utf-8' }).status !== 0) return null;
  const result = checkStateWrite({ repo: config.repo as string, path: repoRoot, targetBranch: config.target_branch as string });
  if (result.ok && result.kind === 'local' && !stateIgnored(repoRoot) && !stateTrackedInAnyWorktree(repoRoot)) {
    return { id: 'state-kind', severity: 'WARN', ok: false, detail: 'local, but no ignore rule covers .blackhole/: add .blackhole/* to .git/info/exclude' };
  }
  if (result.ok) return { id: 'state-kind', severity: 'WARN', ok: true, detail: result.kind };
  return { id: 'state-kind', severity: result.reason === 'behind' ? 'BLOCK' : 'WARN', ok: false, detail: result.message };
}

function checkOriginTarget(repoRoot: string, origin: string, repo: string, branch: string): { blocks: string[]; warns: string[] } {
  const blocks: string[] = [];
  const warns: string[] = [];
  const git = (args: string[]) => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf-8', ...gitSpawnGuard(args) });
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
  return { blocks, warns };
}

/** `D-REPO-01` (BLOCK) & `D-REPO-02` (WARN): validates `repo` and `target_branch` against origin. */
export function checkTargetRepo(repoRoot: string, config: Record<string, unknown>): DoctorCheck[] {
  const repo = config.repo as string;
  const branch = config.target_branch as string;
  const blocks: string[] = repo === PLACEHOLDER_REPO ? [`repo is the template placeholder ${PLACEHOLDER_REPO}`] : [];
  const warns: string[] = [];
  const origin = readOriginUrl(repoRoot);
  if (origin) {
    const fromOrigin = checkOriginTarget(repoRoot, origin, repo, branch);
    blocks.push(...fromOrigin.blocks);
    warns.push(...fromOrigin.warns);
  }
  const row = (id: string, severity: CheckSeverity, found: string[]): DoctorCheck =>
    found.length ? { id, severity, ok: false, detail: found.join('; ') } : { id, severity, ok: true };
  return [row('D-REPO-01', 'BLOCK', blocks), row('D-REPO-02', 'WARN', warns)];
}

export function checkForgeResolution(repoRoot: string, config: Record<string, unknown>): DoctorCheck {
  const resolved = resolveForgeForRepo(repoRoot, typeof config.forge === 'string' ? config.forge : undefined);
  if (!resolved.ok) return { id: 'D-FORGE-01', severity: 'BLOCK', ok: false, detail: resolved.detail };
  return { id: 'D-FORGE-01', severity: 'BLOCK', ok: true, detail: `forge=${resolved.forge} (${resolved.source})` };
}

function runForgeAuthCheck(forge: ForgeType, target: { repo: string; checkout: string }): DoctorCheck {
  const status = checkForgeAuthSync(forge, target);
  if (!status.ok) return { id: 'D-GH-01', severity: 'BLOCK', ok: false, detail: status.detail };
  return { id: 'D-GH-01', severity: 'BLOCK', ok: true, detail: status.host ?? undefined };
}

export function runGhAuth(repoRoot: string, config: Record<string, unknown>): DoctorCheck {
  const resolved = resolveForgeForRepo(repoRoot, typeof config.forge === 'string' ? config.forge : undefined);
  if (!resolved.ok) return { id: 'D-GH-01', severity: 'BLOCK', ok: false, detail: resolved.detail };
  return runForgeAuthCheck(resolved.forge, { repo: typeof config.repo === 'string' ? config.repo : '', checkout: repoRoot });
}

/** `D-GITENV-01`: detects inherited `GIT_DIR`, `GIT_WORK_TREE` or `GIT_INDEX_FILE` conflicting with `repoRoot`. */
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
