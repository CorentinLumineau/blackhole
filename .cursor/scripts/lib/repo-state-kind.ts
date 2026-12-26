import { spawnSync } from 'child_process';
import * as fs from 'fs';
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
/** `status-artifact.json` does not count as tracked state: a local-state repo commits that file alone. */
const STATE_TRACKED_PATHSPECS = [STATE_PATH, `:(exclude)${STATE_PATH}/status-artifact.json`];
/** Absolute: a repo that only installs the plugin has no `scripts/` of its own. */
const GUARD_SCRIPT = path.join(import.meta.dirname, '..', 'repo-state-guard.ts');

const git = (cwd: string, args: string[]): { ok: true; out: string } | { ok: false; error: string } => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf-8', ...gitSpawnGuard(args) });
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0) return { ok: false, error: result.stderr.trim() || `exit ${result.status}` };
  return { ok: true, out: result.stdout.trim() };
};

export const detectStateKind = (repoPath: string): StateKind => {
  const tracked = git(repoPath, ['ls-files', '--', ...STATE_TRACKED_PATHSPECS]);
  return tracked.ok && tracked.out !== '' ? 'tracked' : 'local';
};

/** `/*`, not the directory itself: an excluded directory would stop a consumer's own `!` rule from
 * re-including a file under it (`status-artifact.json`). */
const STATE_EXCLUDE_RULE = `${STATE_PATH}/*`;

export const stateIgnored = (repoPath: string): boolean =>
  git(repoPath, ['check-ignore', '-q', `${STATE_PATH}/queue.json`]).ok;

/** `info/exclude` is shared by every worktree of a clone, so state tracked in any one of them rules the line out.
 * `status-artifact.json` does not count: a local-state repo commits that file alone. */
export const stateTrackedInAnyWorktree = (repoPath: string): boolean => {
  const list = git(repoPath, ['worktree', 'list', '--porcelain']);
  if (!list.ok) return false;
  return list.out
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .some((line) => {
      const tracked = git(line.slice('worktree '.length), ['ls-files', '--', ...STATE_TRACKED_PATHSPECS]);
      return tracked.ok && tracked.out !== '';
    });
};

/** Ignores untracked, not yet ignored campaign state in the clone's own `info/exclude` (no commit), and takes
 * that line back once the state is tracked. Returns the file when the line was added, else null. */
export const ensureStateIgnored = (repoPath: string): string | null => {
  const exclude = git(repoPath, ['rev-parse', '--git-path', 'info/exclude']);
  if (!exclude.ok) return null;
  const file = path.resolve(repoPath, exclude.out);
  // latin1 maps bytes one to one, so the lines kept are rewritten unchanged whatever their encoding.
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : '';
  if (stateTrackedInAnyWorktree(repoPath)) {
    const kept = current.split(/(?<=\n)/).filter((line) => line !== `${STATE_EXCLUDE_RULE}\n` && line !== STATE_EXCLUDE_RULE).join('');
    if (kept !== current) fs.writeFileSync(file, kept, 'latin1');
    return null;
  }
  if (detectStateKind(repoPath) === 'tracked' || stateIgnored(repoPath)) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${current === '' || current.endsWith('\n') ? '' : '\n'}${STATE_EXCLUDE_RULE}\n`);
  return file;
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
