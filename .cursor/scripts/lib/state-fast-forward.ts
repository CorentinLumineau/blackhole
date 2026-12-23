import * as fs from 'fs';
import * as path from 'path';
import { DECISIONS_LOG } from './decision-events.ts';
import { readJsonFile } from './fs.ts';
import {
  git,
  mergeAppendOnlyLog,
  mergeFindingsLedgerJson,
  mergeQueueJson,
  STATE_DIR,
  tryBlobJson,
  validateMergedJson,
  writeAtomic,
} from './state-branch.ts';

export type FastForwardResult =
  | { ok: true; merged: string[]; kept: Array<{ file: string; reason?: string }>; backupDir: string | null }
  | { ok: false; message: string };

type LocalEdit = { file: string; inHead: boolean; backup: string | null };

type Sides = { repoPath: string; base: string; upstream: string; file: string; localPath: string };
type Merger = (sides: Sides) => string;

const jsonMerger =
  (entityKey: 'issues' | 'findings', merge: typeof mergeQueueJson): Merger =>
  ({ repoPath, base, upstream, file, localPath }) => {
    const remoteObj = tryBlobJson(repoPath, upstream, file);
    if (remoteObj === undefined) throw new Error('deleted upstream');
    const merged = merge(tryBlobJson(repoPath, base, file), readJsonFile(localPath, file), remoteObj);
    return validateMergedJson(repoPath, file, entityKey, merged, remoteObj);
  };

const MERGERS: Record<string, Merger> = {
  [`${STATE_DIR}/queue.json`]: jsonMerger('issues', mergeQueueJson),
  [`${STATE_DIR}/findings-ledger.json`]: jsonMerger('findings', mergeFindingsLedgerJson),
  [`${STATE_DIR}/${DECISIONS_LOG}`]: ({ repoPath, upstream, file, localPath }) =>
    mergeAppendOnlyLog(fs.readFileSync(localPath, 'utf-8'), git(repoPath, ['cat-file', 'blob', `${upstream}:${file}`])),
};

const succeeds = (repoPath: string, args: string[]): boolean => {
  try {
    git(repoPath, args);
    return true;
  } catch {
    return false;
  }
};

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Fast-forwards HEAD to `<remote>/<targetBranch>` while keeping uncommitted `.blackhole/` files the
 * incoming commits also change. A file with a semantic merger ends up holding both sides (`merged`);
 * any other, or one the merger rejects, keeps the local copy (`kept`). The local copies stay under
 * `backupDir`, so neither an interrupted run nor a wrong merge loses them. Uncommitted files outside
 * `.blackhole/` are never moved: git refuses over them. */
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
  const nothing: FastForwardResult = { ok: true, merged: [], kept: [], backupDir: null };
  let base: string;
  let incoming: string[];
  try {
    git(repoPath, ['fetch', '--quiet', remote, targetBranch]);
    if (succeeds(repoPath, ['merge-base', '--is-ancestor', upstream, 'HEAD'])) return nothing;
    if (!succeeds(repoPath, ['merge-base', '--is-ancestor', 'HEAD', upstream])) {
      return fail(`HEAD and ${upstream} have diverged: not a fast-forward.`);
    }
    base = git(repoPath, ['rev-parse', 'HEAD']);
    incoming = git(repoPath, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', upstream, '--', STATE_DIR])
      .split('\0')
      .filter(Boolean);
  } catch (err) {
    return fail(messageOf(err));
  }

  const blobAt = (rev: string, file: string): string | null => {
    try {
      return git(repoPath, ['rev-parse', '--quiet', '--verify', `${rev}:${file}`]);
    } catch {
      return null;
    }
  };
  const blobOnDisk = (file: string): string | null =>
    fs.existsSync(path.join(repoPath, file)) ? git(repoPath, ['hash-object', '--', file]) : null;
  const dirty = incoming.filter((file) => blobOnDisk(file) !== blobAt(base, file));

  let backupDir: string | null = null;
  if (dirty.length) {
    const scratch = path.join(repoPath, STATE_DIR, '.tmp');
    fs.mkdirSync(scratch, { recursive: true });
    backupDir = fs.mkdtempSync(path.join(scratch, 'ff-backup-'));
  }
  const edits: LocalEdit[] = dirty.map((file) => {
    const source = path.join(repoPath, file);
    const backup = fs.existsSync(source) ? path.join(backupDir!, file) : null;
    if (backup) {
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(source, backup);
    }
    return { file, backup, inHead: blobAt(base, file) !== null };
  });

  try {
    for (const { file, inHead } of edits) {
      if (inHead) git(repoPath, ['restore', '--source=HEAD', '--staged', '--worktree', '--', file]);
      else {
        git(repoPath, ['rm', '--cached', '--quiet', '--ignore-unmatch', '--', file]);
        fs.rmSync(path.join(repoPath, file), { force: true });
      }
    }
    git(repoPath, ['merge', '--ff-only', '--quiet', upstream]);
  } catch (err) {
    return fail(messageOf(err));
  } finally {
    for (const { file, backup } of edits) {
      const target = path.join(repoPath, file);
      if (backup === null) fs.rmSync(target, { force: true });
      else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(backup, target);
      }
    }
  }

  const merged: string[] = [];
  const kept: Array<{ file: string; reason?: string }> = [];
  for (const { file, backup } of edits) {
    if (blobOnDisk(file) === blobAt(upstream, file)) continue;
    const merger = MERGERS[file];
    if (!merger || !backup) {
      kept.push({ file });
      continue;
    }
    try {
      writeAtomic(path.join(repoPath, file), merger({ repoPath, base, upstream, file, localPath: backup }));
      merged.push(file);
    } catch (err) {
      kept.push({ file, reason: messageOf(err) });
    }
  }
  return { ok: true, merged, kept, backupDir };
};
