import * as fs from 'fs';
import * as path from 'path';
import { withDecisionsLock } from './campaign-status/pending-decisions.ts';
import { DECISIONS_LOG } from './decision-events.ts';
import { readJsonFile } from './fs.ts';
import {
  DECISION_STATE_FILES,
  git,
  keepFinished,
  LEDGER_ARRAYS,
  mergeAppendOnlyLog,
  mergeDecisionsOnDisk,
  mergeFindingsLedgerJson,
  mergeQueueJson,
  settleCoupled,
  STATE_DIR,
  tryBlobJson,
  validateMergedJson,
  writeAtomic,
} from './state-branch.ts';

export type FastForwardResult =
  | { ok: true; notes: string[]; merged: string[]; kept: Array<{ file: string; reason?: string }>; backupDir: string | null }
  | { ok: false; message: string };

type LocalEdit = { file: string; inHead: boolean; backup: string | null };

type Sides = { repoPath: string; base: string; upstream: string; file: string; localPath: string };
type Report = (line: string) => void;
type Merger = (sides: Sides, report: Report) => string;

type State = Record<string, unknown>;
type Combine = (base: unknown, local: State, remote: State, report: Report) => State;

const asState = (value: unknown): State =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as State) : {};

/** The incoming file is normally this clone's own checkpoint, taken after `base`, so `base` is not
 * their common ancestor and a 3-way merge would undo a later local revert or removal. Only a copy
 * stamped later than the local one comes from another writer; no stamp counts as not newer. */
const isNewer = (remote: State, local: State): boolean =>
  Date.parse(String(remote.refreshed_at)) > Date.parse(String(local.refreshed_at));

/** Local entries whole, plus the incoming ids that neither the local copy nor `base` holds. */
const addUpstreamOnly = (base: unknown, local: unknown, remote: unknown): State => ({
  ...Object.fromEntries(Object.entries(asState(remote)).filter(([id]) => !(id in asState(base)))),
  ...asState(local),
});

/** A finished issue has no way back in the lifecycle, so the local entry does not win over an incoming one that finished it. */
const keepIncomingFinished = (issues: State, remote: State, report: Report): State =>
  Object.fromEntries(
    Object.entries(issues).map(([id, entry]) => {
      const kept = keepFinished(entry, entry, remote[id]) as State;
      const { status } = asState(entry);
      if (kept.status !== status) report(`Merged queue.json: #${id} stays ${String(kept.status)}, as the incoming copy finished it`);
      return [id, kept];
    }),
  );

const combineQueue: Combine = (base, local, remote, report) => {
  if (isNewer(remote, local)) return mergeQueueJson(base, local, remote, report);
  const out: State = { ...local };
  for (const section of ['issues', 'initiatives']) {
    if (local[section] !== undefined || remote[section] !== undefined) {
      out[section] = addUpstreamOnly(asState(base)[section], local[section], remote[section]);
    }
  }
  if (out.issues !== undefined) {
    const incoming = asState(remote.issues);
    out.issues = keepIncomingFinished(asState(out.issues), incoming, report);
    // No base: the local copy wins here too.
    settleCoupled(out as { issues: State; initiatives?: unknown }, undefined, asState(local.issues), incoming, report);
  }
  return out;
};

/** A not-newer ledger goes through the merger against a base that equals the incoming row wherever
 * the local row must win, so two rows minted under one id are still renumbered rather than dropped. */
const combineLedger: Combine = (base, local, remote) => {
  if (isNewer(remote, local)) return mergeFindingsLedgerJson(base, local, remote);
  const localWins: State = { ...remote };
  for (const { key, same } of LEDGER_ARRAYS) {
    const rowsOf = (side: unknown): State[] => {
      const rows = asState(side)[key];
      return Array.isArray(rows) ? rows.map(asState) : [];
    };
    const inBase = new Set(rowsOf(base).map((row) => row.id));
    const localById = new Map(rowsOf(local).map((row) => [row.id, row]));
    localWins[key] = rowsOf(remote).filter((row) => {
      const mine = localById.get(row.id);
      return inBase.has(row.id) || (mine !== undefined && same(mine, row));
    });
  }
  return mergeFindingsLedgerJson(localWins, local, remote);
};

const jsonMerger =
  (entityKey: 'issues' | 'findings', combine: Combine): Merger =>
  ({ repoPath, base, upstream, file, localPath }, report) => {
    const remoteObj = tryBlobJson(repoPath, upstream, file);
    if (remoteObj === undefined) throw new Error('deleted upstream');
    const localObj = asState(readJsonFile(localPath, file));
    const merged = combine(tryBlobJson(repoPath, base, file), localObj, asState(remoteObj), report);
    return validateMergedJson(file, entityKey, merged, remoteObj);
  };

const MERGERS: Record<string, Merger> = {
  [`${STATE_DIR}/queue.json`]: jsonMerger('issues', combineQueue),
  [`${STATE_DIR}/findings-ledger.json`]: jsonMerger('findings', combineLedger),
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

/** Present in a backup directory from the first move of a state file until every file is back, so
 * its survival means a run was killed and the working copies may hold upstream content only. */
const PENDING_MARKER = 'PENDING';
const BACKUP_PREFIX = 'ff-backup-';

const interruptedBackup = (scratch: string): string | undefined =>
  (fs.existsSync(scratch) ? fs.readdirSync(scratch) : [])
    .filter((name) => name.startsWith(BACKUP_PREFIX))
    .map((name) => path.join(scratch, name))
    .find((dir) => fs.existsSync(path.join(dir, PENDING_MARKER)));

const fail = (message: string): FastForwardResult => ({ ok: false, message });

/** Fast-forwards HEAD to `<remote>/<targetBranch>` while keeping uncommitted `.blackhole/` files the
 * incoming commits also change. A file with a semantic merger, or a decision file, ends up holding both sides (`merged`);
 * any other, or one the merger rejects, keeps the local copy (`kept`). The local copies stay under
 * `backupDir`, reported through `onBackup` before any file moves, and a run that finds an
 * interrupted one refuses. Uncommitted files outside `.blackhole/` are never moved: git refuses
 * over them. */
export const fastForwardKeepingState = (
  repoPath: string,
  targetBranch: string,
  remote = 'origin',
  onBackup: (backupDir: string) => void = () => {},
): FastForwardResult => {
  if (targetBranch.startsWith('-') || remote.startsWith('-')) {
    return fail(`invalid remote or branch name (${remote}, ${targetBranch})`);
  }
  const scratch = path.join(repoPath, STATE_DIR, '.tmp');
  const interrupted = interruptedBackup(scratch);
  if (interrupted) {
    return fail(
      `An interrupted fast-forward left the local state copies in ${interrupted}. Copy them back over ` +
        `${repoPath} (${PENDING_MARKER} lists the files), delete ${path.join(interrupted, PENDING_MARKER)}, then retry.`,
    );
  }
  const upstream = `${remote}/${targetBranch}`;
  const nothing: FastForwardResult = { ok: true, notes: [], merged: [], kept: [], backupDir: null };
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
  const to = { base, upstream, scratch, onBackup };
  if (!incoming.some((file) => DECISION_STATE_FILES.includes(file))) return moveKeepingState(repoPath, { ...to, files: incoming });
  // The two decision files are merged as a pair, so both are backed up when either is incoming.
  const files = [...new Set([...incoming, ...DECISION_STATE_FILES])];
  try {
    return withDecisionsLock(path.join(repoPath, STATE_DIR), () => moveKeepingState(repoPath, { ...to, files }));
  } catch (err) {
    return fail(messageOf(err));
  }
};

type Move = { base: string; upstream: string; files: string[]; scratch: string; onBackup: (backupDir: string) => void };

/** The part of `fastForwardKeepingState` that reads and writes the working tree, from the first look at the local copies to the last merge. */
const moveKeepingState = (repoPath: string, { base, upstream, files, scratch, onBackup }: Move): FastForwardResult => {
  const blobAt = (rev: string, file: string): string | null => {
    try {
      return git(repoPath, ['rev-parse', '--quiet', '--verify', `${rev}:${file}`]);
    } catch {
      return null;
    }
  };
  const blobOnDisk = (file: string): string | null =>
    fs.existsSync(path.join(repoPath, file)) ? git(repoPath, ['hash-object', '--', file]) : null;
  const dirty = files.filter((file) => blobOnDisk(file) !== blobAt(base, file));
  const halfStaged = files.filter((file) => {
    const staged = blobAt('', file);
    return staged !== blobAt(base, file) && staged !== blobOnDisk(file);
  });
  if (halfStaged.length) {
    return fail(`Staged and unstaged versions differ, stage or unstage first: ${halfStaged.join(', ')}`);
  }

  let backupDir: string | null = null;
  if (dirty.length) {
    fs.mkdirSync(scratch, { recursive: true });
    backupDir = fs.mkdtempSync(path.join(scratch, BACKUP_PREFIX));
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

  const marker = backupDir && path.join(backupDir, PENDING_MARKER);
  if (marker) {
    onBackup(backupDir!);
    const listed = edits.map(({ file, backup }) => (backup ? file : `${file} (deleted locally)`));
    fs.writeFileSync(marker, `${listed.join('\n')}\n`);
  }

  let failure: string | undefined;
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
    failure = messageOf(err);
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
  if (failure !== undefined) {
    if (marker) fs.rmSync(marker);
    return fail(failure);
  }

  const merged: string[] = [];
  const notes: string[] = [];
  const kept: Array<{ file: string; reason?: string }> = [];
  const changed = edits.filter(({ file }) => blobOnDisk(file) !== blobAt(upstream, file));
  for (const { file, backup } of changed.filter((edit) => !DECISION_STATE_FILES.includes(edit.file))) {
    const merger = MERGERS[file];
    if (!merger || !backup) {
      kept.push({ file });
      continue;
    }
    try {
      const said: string[] = [];
      writeAtomic(path.join(repoPath, file), merger({ repoPath, base, upstream, file, localPath: backup }, (line) => said.push(line)));
      merged.push(file);
      notes.push(...said);
    } catch (err) {
      kept.push({ file, reason: messageOf(err) });
    }
  }
  const decisions = changed.filter(({ file }) => DECISION_STATE_FILES.includes(file));
  if (decisions.length) {
    let refused: { reason?: string } | undefined;
    try {
      const clean = new Set(files.filter((file) => !dirty.includes(file)));
      const written = mergeDecisionsOnDisk(repoPath, base, upstream, clean, (line) => notes.push(line));
      merged.push(...written.filter((file) => clean.has(file)));
    } catch (err) {
      refused = { reason: messageOf(err) };
    }
    for (const { file, backup, inHead } of decisions) {
      if (refused || !backup || (inHead && blobAt(upstream, file) === null)) kept.push({ file, ...refused });
      else merged.push(file);
    }
  }
  if (marker) fs.rmSync(marker);
  return { ok: true, notes, merged, kept, backupDir };
};
