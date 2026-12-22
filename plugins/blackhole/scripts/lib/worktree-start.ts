import { parseWorktreeList, safeRealpath, type GitRunner } from './merged-branch-cleanup.ts';

export type WorktreeStart = {
  path: string;
  branch: string;
  /** Where the work starts: an existing worktree or branch holds what an earlier worker did, `base` holds none. */
  from: 'worktree' | 'local-branch' | 'remote-branch' | 'base';
  /** The `git` arguments that create the worktree; null when it already exists. */
  args: string[] | null;
};

/**
 * How to open worktree `wt` on `branch` without losing what is already on it, or why it cannot be. A branch the remote moved
 * past the local one starts from the remote. `isFresh` leaves an existing branch alone and takes the next free `<branch>-<n>`:
 * its work was turned down. Reads only; the remote refs are as fresh as the caller's last fetch.
 */
export function worktreeStart({ repoRoot, wt, branch, base, isFresh = false, git }: { repoRoot: string; wt: string; branch: string; base: string; isFresh?: boolean; git: GitRunner }): WorktreeStart | { error: string } {
  const has = (ref: string): boolean => git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok;
  const local = (name: string): string => `refs/heads/${name}`;
  const remote = (name: string): string => `refs/remotes/origin/${name}`;
  let name = branch;
  for (let n = 2; isFresh && (has(local(name)) || has(remote(name))); n++) name = `${branch}-${n}`;

  const listed = git(repoRoot, ['worktree', 'list', '--porcelain']);
  if (!listed.ok) return { error: `git worktree list failed: ${listed.stderr.trim()}` };
  const worktrees = parseWorktreeList(listed.stdout);
  const open = worktrees.find((w) => w.branch === name);
  if (open) return { path: open.path, branch: name, from: 'worktree', args: null };
  const other = worktrees.find((w) => safeRealpath(w.path) === safeRealpath(wt));
  if (other) return { error: `${wt} is open on ${other.branch ?? 'a detached head'}, not on ${name}; see recovery-protocol.md §4 before touching it` };

  const add = (from: WorktreeStart['from'], ...args: string[]): WorktreeStart => ({ path: wt, branch: name, from, args: ['worktree', 'add', ...args] });
  if (has(local(name))) {
    const isBehind = has(remote(name)) && git(repoRoot, ['merge-base', '--is-ancestor', local(name), remote(name)]).ok;
    return isBehind ? add('remote-branch', '--no-track', '-B', name, wt, `origin/${name}`) : add('local-branch', wt, name);
  }
  if (has(remote(name))) return add('remote-branch', '--no-track', '-b', name, wt, `origin/${name}`);
  return has(base) ? add('base', '--no-track', '-b', name, wt, base) : { error: `unknown base ${base}` };
}
