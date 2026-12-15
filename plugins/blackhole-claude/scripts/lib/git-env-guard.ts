import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';

/** Variables that make every bare `git` call resolve a repository, worktree or index other than the one `cwd` names. */
export const GIT_REPO_ENV_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'] as const;

/** `base` (default `process.env`) without the variables in `GIT_REPO_ENV_VARS`, so a spawned `git -C <dir>` resolves `<dir>`. */
export const cleanGitEnv = (base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
  const env = { ...base };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  return env;
};

export type GitLocation = { toplevel: string; gitDir: string; index: string };

export type GitEnvConflict = {
  /** The variables set to a non-empty value in the probed environment. */
  vars: string[];
  /** Where git resolves with the environment as inherited; `null` when that probe failed. */
  inherited: GitLocation | null;
  /** Where git resolves for `repoRoot` with the variables removed. */
  expected: GitLocation;
};

type Spawn = typeof spawnSync;

const PROBES = [
  ['rev-parse', '--show-toplevel'],
  ['rev-parse', '--absolute-git-dir'],
  ['rev-parse', '--git-path', 'index'],
] as const;

/** Resolves symlinks; a file that does not exist yet (a fresh index) resolves through its directory. */
const realpathOrSelf = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(p)), path.basename(p));
    } catch {
      return p;
    }
  }
};

const probe = (repoRoot: string, env: NodeJS.ProcessEnv, spawn: Spawn): GitLocation | null => {
  const out: string[] = [];
  for (const args of PROBES) {
    const result = spawn('git', [...args], { cwd: repoRoot, encoding: 'utf-8', env });
    if (result.error || result.status !== 0) return null;
    out.push(String(result.stdout).trim());
  }
  const [toplevel, gitDir, index] = out;
  // `--git-path` is relative to `cwd`, so anchor it before comparing.
  const indexAbs = index.startsWith('/') ? index : `${repoRoot}/${index}`;
  return { toplevel: realpathOrSelf(toplevel), gitDir: realpathOrSelf(gitDir), index: realpathOrSelf(indexAbs) };
};

/**
 * Detects an inherited `GIT_DIR`, `GIT_WORK_TREE` or `GIT_INDEX_FILE` that makes git resolve to a
 * different repository, worktree or index than `repoRoot` names. Returns `null` when none is set,
 * when they agree with `repoRoot`, or when `repoRoot` is not a git repository at all. An inherited
 * probe that fails while a variable is set is a conflict (fail closed). `env` is a parameter so
 * callers and tests never mutate `process.env`.
 */
export function inheritedGitEnvConflict(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  spawn: Spawn = spawnSync,
): GitEnvConflict | null {
  const vars = GIT_REPO_ENV_VARS.filter((name) => (env[name] ?? '') !== '');
  if (vars.length === 0) return null;

  const clean: NodeJS.ProcessEnv = { ...env };
  for (const name of GIT_REPO_ENV_VARS) delete clean[name];

  const expected = probe(repoRoot, clean, spawn);
  if (!expected) return null;
  const inherited = probe(repoRoot, env, spawn);
  if (!inherited) return { vars: [...vars], inherited: null, expected };

  const agrees =
    inherited.toplevel === expected.toplevel &&
    inherited.gitDir === expected.gitDir &&
    inherited.index === expected.index;
  return agrees ? null : { vars: [...vars], inherited, expected };
}
