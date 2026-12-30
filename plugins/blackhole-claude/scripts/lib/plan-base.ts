import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { unquote } from './doc-status-vocabulary.ts';
import { readJsonFile } from './fs.ts';
import { cleanGitEnv } from './git-env-guard.ts';
import { gitFailureText, gitSpawnGuard } from './git-network.ts';

export type GitResult = { status: number | null; stdout: string; stderr: string };
export type GitRunner = (repoRoot: string, args: string[]) => GitResult;

export type PlanBaseCheckResult =
  | { ok: true; skipped?: boolean; ref?: string; reason?: string }
  | { ok: false; reason: string };

const defaultGit: GitRunner = (repoRoot, args) => {
  const res = spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf-8', ...gitSpawnGuard(args, cleanGitEnv()) });
  return { status: res.status, stdout: res.stdout ?? '', stderr: gitFailureText(res) };
};

/** Rejects flag-like strings, whitespace, and control characters before passing a ref to git. */
export const isSafeGitRef = (ref: string): boolean =>
  ref.length > 0 && !ref.startsWith('-') && !/[\s\x00-\x1f\x7f]/.test(ref);

/** Extracts `plan_base_commit` from plan YAML frontmatter, or null when absent/null/placeholder. */
export const parsePlanBaseCommit = (planContent: string): string | null => {
  const { frontmatter } = parseMdFrontmatter(planContent);
  if (!frontmatter) return null;
  const raw = parseFrontmatterFields(frontmatter).plan_base_commit;
  if (!raw) return null;
  const cleaned = unquote(raw.replace(/(?:^|\s)#.*$/, '').trim()).trim();
  if (!cleaned || cleaned === 'null' || cleaned === '~' || (cleaned.startsWith('<') && cleaned.endsWith('>'))) {
    return null;
  }
  return cleaned;
};

/** Reads `target_branch` from `<campaignDir>/config.json`, defaulting to `'main'`. */
export const resolveTargetBranch = (campaignDir: string): string => {
  const configPath = path.join(campaignDir, 'config.json');
  if (!fs.existsSync(configPath)) return 'main';
  const config = readJsonFile(configPath, configPath) as { target_branch?: unknown } | null;
  return typeof config?.target_branch === 'string' && config.target_branch.trim() !== ''
    ? config.target_branch.trim()
    : 'main';
};

export type PlanBaseAncestryOpts = {
  repoRoot: string;
  baseCommit: string;
  targetBranch: string;
  fetch?: boolean;
  git?: GitRunner;
};

/**
 * Verifies that `plan_base_commit` resolves to a commit that is an ancestor of
 * `origin/<targetBranch>` (falling back to local `<targetBranch>` only when no `origin/<targetBranch>`
 * ref exists, e.g. remoteless repos). Refuses off-target bases such as unmerged local checkpoint
 * branch commits (issue #2362).
 */
export const checkPlanBaseAncestry = (opts: PlanBaseAncestryOpts): PlanBaseCheckResult => {
  const { repoRoot, baseCommit, targetBranch, fetch = false } = opts;
  const git = opts.git ?? defaultGit;

  if (!isSafeGitRef(baseCommit)) {
    return { ok: false, reason: `plan_base_commit is not a valid git commit ref: ${baseCommit}` };
  }
  if (!isSafeGitRef(targetBranch)) {
    return { ok: false, reason: `target_branch is not a valid git ref: ${targetBranch}` };
  }

  if (git(repoRoot, ['rev-parse', '--git-dir']).status !== 0) {
    return { ok: true, skipped: true, reason: 'not a git repository' };
  }

  if (fetch && git(repoRoot, ['remote', 'get-url', 'origin']).status === 0) {
    const fetched = git(repoRoot, ['fetch', 'origin', targetBranch]);
    if (fetched.status !== 0) {
      return {
        ok: false,
        reason: `git fetch origin ${targetBranch} failed in ${repoRoot} (exit ${fetched.status ?? 'signal'})${fetched.stderr ? `: ${fetched.stderr}` : ''}`,
      };
    }
  }

  let targetRef: string | null = null;
  for (const candidate of [`origin/${targetBranch}`, targetBranch]) {
    if (git(repoRoot, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]).status === 0) {
      targetRef = candidate;
      break;
    }
  }
  if (targetRef === null) {
    return { ok: true, skipped: true, reason: `target branch ${targetBranch} does not resolve` };
  }

  if (git(repoRoot, ['rev-parse', '--verify', '--quiet', `${baseCommit}^{commit}`]).status !== 0) {
    return {
      ok: false,
      reason: `plan_base_commit ${baseCommit} does not resolve to a commit in ${repoRoot}`,
    };
  }

  const ancestor = git(repoRoot, ['merge-base', '--is-ancestor', baseCommit, targetRef]);
  if (ancestor.status === 0) return { ok: true, ref: targetRef };
  if (ancestor.status === 1) {
    return {
      ok: false,
      reason: `plan_base_commit ${baseCommit} is not an ancestor of ${targetRef} — re-stamp plan_base_commit from ${targetRef} after fetching`,
    };
  }
  return {
    ok: false,
    reason: `git merge-base --is-ancestor ${baseCommit} ${targetRef} failed (exit ${ancestor.status ?? 'signal'})`,
  };
};

/**
 * Checks the campaign plan file (`plans/issue-<N>.md` or `plans/issue-<N>-design.md`) for an
 * off-target `plan_base_commit`. Skips cleanly when no plan file exists or `plan_base_commit` is
 * absent (missing plans remain governed by V-PLAN-01 / V-UI-01 / V-AUTO-03). `targetBranch` replaces
 * the read of config.json, and is called only for a plan that has a base commit.
 */
export const checkCampaignPlanBase = (
  campaignDir: string,
  issue: number,
  opts: { repoRoot?: string; fetch?: boolean; git?: GitRunner; targetBranch?: () => string } = {},
): PlanBaseCheckResult => {
  const candidates = [
    path.join(campaignDir, 'plans', `issue-${issue}.md`),
    path.join(campaignDir, 'plans', `issue-${issue}-design.md`),
  ];
  const planPath = candidates.find((p) => fs.existsSync(p));
  if (!planPath) return { ok: true, skipped: true, reason: 'plan file absent' };

  const baseCommit = parsePlanBaseCommit(fs.readFileSync(planPath, 'utf-8'));
  if (!baseCommit) return { ok: true, skipped: true, reason: 'plan_base_commit absent' };

  const repoRoot =
    opts.repoRoot ?? (path.basename(campaignDir) === '.blackhole' ? path.dirname(campaignDir) : campaignDir);
  const targetBranch = opts.targetBranch?.() ?? resolveTargetBranch(campaignDir);

  return checkPlanBaseAncestry({
    repoRoot,
    baseCommit,
    targetBranch,
    fetch: opts.fetch,
    git: opts.git,
  });
};
