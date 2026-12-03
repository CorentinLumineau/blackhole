import { inheritedGitEnvConflict } from './git-env-guard.ts';
import { mergeBaseOf, realGit } from './stack-merge.ts';

/** Whether an existing carry target is the base branch's copy or one this PR added or changed. */
export type TargetOwnership = 'inherited' | 'pr-owned' | 'unknown';

/**
 * Compares the working-tree file with its content at merge-base(`baseRef`, HEAD), so committed
 * and uncommitted changes count alike. Every git failure is `unknown`, which callers must treat
 * as not safe to overwrite.
 */
export const targetOwnership = (
  repoRoot: string,
  targetPath: string,
  baseRef: string,
  env: NodeJS.ProcessEnv = process.env,
): TargetOwnership => {
  if (inheritedGitEnvConflict(repoRoot, env) !== null) return 'unknown';
  const mergeBase = mergeBaseOf(repoRoot, baseRef, 'HEAD');
  if (mergeBase === null) return 'unknown';
  // Probed before the diff because `git diff` reports an untracked file as unchanged.
  const atBase = realGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${mergeBase}:./${targetPath}`]);
  if (atBase.code === 1) return 'pr-owned';
  if (!atBase.ok) return 'unknown';
  const diff = realGit(repoRoot, ['diff', '--quiet', mergeBase, '--', targetPath]);
  if (diff.code === 0) return 'inherited';
  return diff.code === 1 ? 'pr-owned' : 'unknown';
};
