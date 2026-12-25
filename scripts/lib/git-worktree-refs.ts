import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { GIT_REPO_ENV_VARS } from './git-env-guard.ts';
import { gitFailureText, gitSpawnGuard } from './git-network.ts';

export type GitRun = { ok: boolean; code: number; stdout: string; stderr: string };
export type GitRunner = (cwd: string, args: string[]) => GitRun;

export type LocalBranchInfo = { branch: string; sha: string };
export type WorktreeEntry = { path: string; head?: string; branch?: string; bare?: boolean; locked?: boolean };
export type RemoteHead = { ok: true; sha: string | null } | { ok: false; reason: string };

/** Refs per `git ls-remote` call, so the command line stays far below the Windows limit. */
const LS_REMOTE_MAX_REFS = 100;

/** Default git runner: runs `git -C <cwd>` with inherited GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE cleared. */
export const defaultGit: GitRunner = (cwd, args) => {
  const env = { ...process.env };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8', ...gitSpawnGuard(args, env) });
  return {
    ok: res.status === 0,
    code: res.status ?? -1,
    stdout: res.stdout ?? '',
    stderr: gitFailureText(res),
  };
};

/** `fs.realpathSync` that returns the resolved input path when realpath cannot be resolved. */
export const safeRealpath = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

const applyWorktreeField = (entry: WorktreeEntry, line: string): void => {
  if (line.startsWith('HEAD ')) {
    entry.head = line.slice('HEAD '.length);
    return;
  }
  if (line.startsWith('branch ')) {
    entry.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    return;
  }
  if (line === 'bare') {
    entry.bare = true;
    return;
  }
  if (line === 'locked' || line.startsWith('locked ')) {
    entry.locked = true;
  }
};

/** Parses `git worktree list --porcelain` stanzas into structured entries. */
export const parseWorktreeList = (porcelain: string): WorktreeEntry[] => {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  const flush = (): void => {
    if (current) entries.push(current);
    current = null;
  };
  for (const rawLine of porcelain.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      current = { path: line.slice('worktree '.length) };
      continue;
    }
    if (current) applyWorktreeField(current, line);
  }
  flush();
  return entries;
};

/** Indexes registered worktrees by their checked-out branch, keeping the first worktree seen per branch. */
export const indexWorktreesByBranch = (worktrees: readonly WorktreeEntry[]): Map<string, WorktreeEntry> => {
  const byBranch = new Map<string, WorktreeEntry>();
  for (const wt of worktrees) {
    if (wt.branch && !byBranch.has(wt.branch)) byBranch.set(wt.branch, wt);
  }
  return byBranch;
};

/** Parses `git for-each-ref --format='%(refname:short)|%(objectname)' refs/heads/`. */
export const parseLocalBranches = (output: string): LocalBranchInfo[] =>
  output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.lastIndexOf('|');
      return idx === -1 ? null : { branch: line.slice(0, idx), sha: line.slice(idx + 1) };
    })
    .filter((row): row is LocalBranchInfo => row !== null && row.branch !== '');

/** Parses `git ls-remote --heads` stdout into a `branch -> sha` map. */
export const parseLsRemoteHeads = (stdout: string): Map<string, string> => {
  const heads = new Map<string, string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\S+)\s+refs\/heads\/(.+)$/.exec(line);
    if (match) heads.set(match[2], match[1]);
  }
  return heads;
};

/** The remote tip of each branch, `LS_REMOTE_MAX_REFS` per git call; a failed call fails every branch it asked for. */
export const fetchRemoteHeads = (
  branches: readonly string[],
  remote: string,
  repoRoot: string,
  git: GitRunner,
): Map<string, RemoteHead> => {
  const results = new Map<string, RemoteHead>();
  for (let i = 0; i < branches.length; i += LS_REMOTE_MAX_REFS) {
    const chunk = branches.slice(i, i + LS_REMOTE_MAX_REFS);
    const lsRes = git(repoRoot, ['ls-remote', '--heads', remote, ...chunk.map((b) => `refs/heads/${b}`)]);
    const heads = parseLsRemoteHeads(lsRes.stdout);
    const failureReason = lsRes.stderr.trim() || 'ls-remote-failed';
    for (const branch of chunk) {
      results.set(
        branch,
        lsRes.ok ? { ok: true, sha: heads.get(branch) ?? null } : { ok: false, reason: failureReason },
      );
    }
  }
  return results;
};
