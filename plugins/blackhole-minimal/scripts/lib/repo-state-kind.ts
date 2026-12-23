import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as nodePath from 'path';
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
  const { repo, path, targetBranch, remote = 'origin' } = args;
  const kind = args.kind ?? detectStateKind(path);
  if (kind === 'local') return { ok: true, kind };

  const prefix = `Refusing to write tracked .blackhole state in ${repo}:`;
  const result = trackedStateBehind(path, targetBranch, remote);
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
  return {
    ok: false,
    kind,
    reason: 'behind',
    behind: result.behind,
    message:
      `${prefix} it is ${result.behind} commit(s) behind ${remote}/${targetBranch}. ` +
      `Run git pull --rebase ${remote} ${targetBranch} in ${path}, then retry.`,
  };
};

export type FastForwardResult = { ok: true; kept: string[] } | { ok: false; message: string };

type LocalEdit = { file: string; inHead: boolean; backup: string | null };

/** Fast-forwards HEAD to `<remote>/<targetBranch>` while keeping uncommitted `.blackhole/` files the
 * incoming commits also change: the local copy is the newer state, the upstream one stays readable
 * in HEAD. Each such copy sits under `.blackhole/.tmp/` until it is written back, so an interrupted
 * run loses nothing. Uncommitted files outside `.blackhole/` are never moved: git refuses over them.
 * `kept` lists the files whose local copy now differs from upstream. */
export const fastForwardKeepingState = (
  repoPath: string,
  targetBranch: string,
  remote = 'origin',
): FastForwardResult => {
  const fail = (message: string): FastForwardResult => ({ ok: false, message });
  if (targetBranch.startsWith('-') || remote.startsWith('-')) {
    return fail(`invalid remote or branch name (${remote}, ${targetBranch})`);
  }
  const upstream = `${remote}/${targetBranch}`;
  const fetched = git(repoPath, ['fetch', '--quiet', remote, targetBranch]);
  if (!fetched.ok) return fail(fetched.error);
  if (git(repoPath, ['merge-base', '--is-ancestor', upstream, 'HEAD']).ok) return { ok: true, kept: [] };
  if (!git(repoPath, ['merge-base', '--is-ancestor', 'HEAD', upstream]).ok) {
    return fail(`HEAD and ${upstream} have diverged: not a fast-forward.`);
  }

  const incoming = git(repoPath, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', upstream, '--', STATE_PATH]);
  if (!incoming.ok) return fail(incoming.error);
  const blobAt = (rev: string, file: string): string | null => {
    const found = git(repoPath, ['rev-parse', '--quiet', '--verify', `${rev}:${file}`]);
    return found.ok ? found.out : null;
  };
  const blobOnDisk = (file: string): string | null => {
    if (!fs.existsSync(nodePath.join(repoPath, file))) return null;
    const hashed = git(repoPath, ['hash-object', '--', file]);
    return hashed.ok ? hashed.out : null;
  };
  const dirty = incoming.out.split('\0').filter((file) => file && blobOnDisk(file) !== blobAt('HEAD', file));

  const scratch = nodePath.join(repoPath, STATE_PATH, '.tmp');
  fs.mkdirSync(scratch, { recursive: true });
  const backupDir = fs.mkdtempSync(nodePath.join(scratch, 'ff-backup-'));
  const edits: LocalEdit[] = dirty.map((file) => {
    const source = nodePath.join(repoPath, file);
    const backup = fs.existsSync(source) ? nodePath.join(backupDir, file) : null;
    if (backup) {
      fs.mkdirSync(nodePath.dirname(backup), { recursive: true });
      fs.copyFileSync(source, backup);
    }
    return { file, backup, inHead: blobAt('HEAD', file) !== null };
  });

  let merged: ReturnType<typeof git>;
  try {
    for (const { file, inHead } of edits) {
      if (inHead) {
        const reset = git(repoPath, ['restore', '--source=HEAD', '--staged', '--worktree', '--', file]);
        if (!reset.ok) return fail(reset.error);
      } else {
        git(repoPath, ['rm', '--cached', '--quiet', '--ignore-unmatch', '--', file]);
        fs.rmSync(nodePath.join(repoPath, file), { force: true });
      }
    }
    merged = git(repoPath, ['merge', '--ff-only', '--quiet', upstream]);
  } finally {
    for (const { file, backup } of edits) {
      const target = nodePath.join(repoPath, file);
      if (backup === null) fs.rmSync(target, { force: true });
      else {
        fs.mkdirSync(nodePath.dirname(target), { recursive: true });
        fs.copyFileSync(backup, target);
      }
    }
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
  if (!merged.ok) return fail(merged.error);
  return { ok: true, kept: dirty.filter((file) => blobOnDisk(file) !== blobAt('HEAD', file)) };
};
