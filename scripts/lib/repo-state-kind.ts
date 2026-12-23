import { spawnSync } from 'child_process';
import * as path from 'path';
import { gitSpawnGuard } from './git-network.ts';

/** Whether a consumer repo's `.blackhole/` is committed on its target branch (`tracked`) or
 * gitignored (`local`). A different axis from `state_store: local | branch` in run-context.ts,
 * which says whether the disk outlives the session. A `tracked` repo can be written stale by a
 * session that has not pulled; a `local` repo has no remote copy to be stale against. */
export type StateKind = 'tracked' | 'local';

export type StateWriteCheck =
  | { ok: true; kind: StateKind }
  | { ok: false; kind: 'tracked'; reason: 'behind' | 'fetch_failed'; behind: number | null; message: string };

const STATE_PATH = '.blackhole';
/** Absolute: a repo that only installs the plugin has no `scripts/` of its own. */
const GUARD_SCRIPT = path.join(import.meta.dirname, '..', 'repo-state-guard.ts');

const git = (cwd: string, args: string[]): { ok: true; out: string } | { ok: false; error: string } => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf-8', ...gitSpawnGuard(args) });
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0) return { ok: false, error: result.stderr.trim() || `exit ${result.status}` };
  return { ok: true, out: result.stdout.trim() };
};

export const detectStateKind = (repoPath: string): StateKind => {
  const tracked = git(repoPath, ['ls-files', '--', STATE_PATH]);
  return tracked.ok && tracked.out !== '' ? 'tracked' : 'local';
};

/** Commits on `<remote>/<targetBranch>` that touch `.blackhole/` and are not in HEAD. Uncommitted
 * edits and commits on other paths are not behind. Fetches only that one branch. */
export const trackedStateBehind = (
  repoPath: string,
  targetBranch: string,
  remote = 'origin',
): { behind: number } | { error: string } => {
  // A leading '-' would be parsed by git as an option, not a ref or remote.
  if (targetBranch.startsWith('-') || remote.startsWith('-')) {
    return { error: `invalid remote or branch name (${remote}, ${targetBranch})` };
  }
  const fetched = git(repoPath, ['fetch', '--quiet', remote, targetBranch]);
  if (!fetched.ok) return { error: fetched.error };
  const counted = git(repoPath, ['rev-list', '--count', `HEAD..${remote}/${targetBranch}`, '--', STATE_PATH]);
  if (!counted.ok) return { error: counted.error };
  return { behind: Number(counted.out) };
};

export const checkStateWrite = (args: {
  repo: string;
  path: string;
  targetBranch: string;
  kind?: StateKind;
  remote?: string;
}): StateWriteCheck => {
  const { repo, path: repoPath, targetBranch, remote = 'origin' } = args;
  const kind = args.kind ?? detectStateKind(repoPath);
  if (kind === 'local') return { ok: true, kind };

  const prefix = `Refusing to write tracked .blackhole state in ${repo}:`;
  const result = trackedStateBehind(repoPath, targetBranch, remote);
  if ('error' in result) {
    return {
      ok: false,
      kind,
      reason: 'fetch_failed',
      behind: null,
      message: `${prefix} cannot verify it against ${remote}/${targetBranch} (${result.error}).`,
    };
  }
  if (result.behind === 0) return { ok: true, kind };
  // A pull --rebase refuses the dirty tree that tracked state normally leaves; fast-forward does not.
  const diverged = !git(repoPath, ['merge-base', '--is-ancestor', 'HEAD', `${remote}/${targetBranch}`]).ok;
  const retry = diverged
    ? `git pull --rebase ${remote} ${targetBranch}`
    : `bun run "${GUARD_SCRIPT}" fast-forward --target-branch ${targetBranch} --remote ${remote}`;
  return {
    ok: false,
    kind,
    reason: 'behind',
    behind: result.behind,
    message:
      `${prefix} it is ${result.behind} commit(s) behind ${remote}/${targetBranch}. ` +
      `Run ${retry} in ${repoPath}, then retry.`,
  };
};
