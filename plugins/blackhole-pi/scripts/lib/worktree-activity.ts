import * as fs from 'fs';
import * as path from 'path';
import { parseWorktreeList, type GitRunner } from './merged-branch-cleanup.ts';
import { issuesOf } from './worktree-removal.ts';

const mtimeOf = (p: string): number[] => {
  try {
    return [fs.statSync(p).mtimeMs];
  } catch {
    return [];
  }
};

/**
 * When the worktrees of the clone at `repoRoot` last changed, by issue: the reflog and every modified or new file. The index is
 * left out, since a mere `git status` rewrites it. Worktrees are listed on the first call and each issue is read once.
 */
export function worktreeActivity(repoRoot: string, git: GitRunner): (issue: number) => number | null {
  let byIssue: Map<string, string[]> | undefined;
  const known = new Map<number, number | null>();
  const list = (): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    const listed = git(repoRoot, ['worktree', 'list', '--porcelain']);
    if (!listed.ok) return out;
    for (const wt of parseWorktreeList(listed.stdout)) for (const n of new Set(issuesOf(wt))) out.set(n, [...(out.get(n) ?? []), wt.path]);
    return out;
  };
  const timesOf = (wt: string): number[] => {
    const gitDir = git(wt, ['rev-parse', '--absolute-git-dir']);
    const paths = [['diff', '--name-only', '--relative', '-z', 'HEAD'], ['ls-files', '--others', '--exclude-standard', '-z']].flatMap((args) => git(wt, ['--no-optional-locks', ...args]).stdout.split('\0'));
    return [...(gitDir.ok ? mtimeOf(path.join(gitDir.stdout.trim(), 'logs', 'HEAD')) : []), ...paths.filter(Boolean).flatMap((p) => mtimeOf(path.join(wt, p)))];
  };
  return (issue) => {
    if (!known.has(issue)) {
      byIssue ??= list();
      const times = (byIssue.get(String(issue)) ?? []).flatMap(timesOf);
      known.set(issue, times.length ? Math.max(...times) : null);
    }
    return known.get(issue) ?? null;
  };
}
