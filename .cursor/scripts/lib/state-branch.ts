import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isDeepStrictEqual } from 'util';
import { asHeld, awaitsAcceptance, INGEST_NOTE, isAcceptanceNote, OUTSIDE_AUTHOR, withoutHold } from './author-trust.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { FORGE_CLI_MAX_BUFFER } from './forge-adapter/spawn.ts';
import { readJsonFile } from './fs.ts';
import { terminalOf } from './lifecycle.ts';
import { GIT_NETWORK_TIMEOUT_MS, gitNoPromptEnv, gitSpawnGuard } from './git-network.ts';
import { DECISIONS_LOG } from './decision-events.ts';
import { questionOf } from './concept-approval.ts';
import { noteForReason, noteShownIdsLocked, readShownIds, sameOptions, withDecisionsLock, type PendingOption } from './campaign-status/pending-decisions.ts';
import { GROUP_FIELDS, groupError, initiativeError, validateStateWrite } from './state-write-guard.ts';

// Branch state store (ADR-049). On a machine whose disk does not outlive the session, or in a
// linked git worktree sharing a repo with concurrent slots, campaign state is committed to a
// dedicated branch at each turn end and restored from it on resume. The commit is built with
// plumbing against a throwaway index, so the working tree, the real index and the checked-out
// branch are never touched.

export const STATE_BRANCH = 'blackhole/state';
export const STATE_DIR = '.blackhole';

const QUEUE_STATE_FILE = `${STATE_DIR}/queue.json`;
const LEDGER_STATE_FILE = `${STATE_DIR}/findings-ledger.json`;
const OWNER_DECISIONS_STATE_FILE = `${STATE_DIR}/owner-decisions.json`;
const PENDING_DECISIONS_STATE_FILE = `${STATE_DIR}/pending-decisions.json`;
export const DECISION_STATE_FILES: readonly string[] = [OWNER_DECISIONS_STATE_FILE, PENDING_DECISIONS_STATE_FILE];
const BASE_TIP_REL = path.join(STATE_DIR, '.tmp', 'state-branch-base');
/** Files a push merges entry by entry. One missing on a disk was lost, not deleted: the branch keeps it. */
const MERGED_FILES = [QUEUE_STATE_FILE, LEDGER_STATE_FILE, ...DECISION_STATE_FILES, `${STATE_DIR}/${DECISIONS_LOG}`];
const DEFAULT_MAX_PUSH_RETRIES = 3;
/** Another push is writing the ref: the tip may not have moved yet. */
const REF_LOCK_RE = /cannot lock ref[^\n]*File exists/;
/** The first wait for that lock, doubled on each retry. */
const REF_LOCK_WAIT_MS = 1000;

/** Scratch and machine-local material that must not travel: state snapshots, hook-event
 * inboxes, write intermediates, and signals that describe this machine (each is re-derived on
 * the next one). Everything else under `.blackhole/` is campaign state. */
const EXCLUDED_DIRS = new Set(['.tmp', 'hook-events', 'archive']);
const MACHINE_FILES = new Set(['run-context.json', 'plugin-update.json', 'pace-log.jsonl', 'usage-history.jsonl', 'usage-stale-aborts.jsonl', 'status-refresh.json', 'worker-context.json', 'wave-plan.json', 'wave-receipt.json', 'agent-wait.json']);
const isExcludedFile = (rel: string, name: string): boolean =>
  name.endsWith('.tmp') || (rel === STATE_DIR && MACHINE_FILES.has(name));
const isExcludedDir = (rel: string, name: string): boolean => rel === STATE_DIR && EXCLUDED_DIRS.has(name);
/** Whether a repo-relative path under `.blackhole/` is one `listStateFiles` would list. */
const isStatePath = (rel: string): boolean =>
  !isExcludedDir(STATE_DIR, rel.split('/')[1] ?? '') && !isExcludedFile(path.posix.dirname(rel), path.posix.basename(rel));

export const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv, input?: string): string => {
  const baseEnv = env ? { ...process.env, ...env } : process.env;
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf-8',
    ...gitSpawnGuard(args, baseEnv),
    input,
    maxBuffer: FORGE_CLI_MAX_BUFFER,
  });
  if (result.error) throw new Error(`git ${args.join(' ')}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
  return result.stdout.trim();
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

type Row = Record<string, unknown>;

const newerIso = (a: unknown, b: unknown): string | undefined => {
  const sa = typeof a === 'string' && a.trim() ? a : undefined;
  const sb = typeof b === 'string' && b.trim() ? b : undefined;
  if (!sa) return sb;
  if (!sb) return sa;
  const ta = Date.parse(sa);
  const tb = Date.parse(sb);
  if (!Number.isFinite(ta)) return sb;
  if (!Number.isFinite(tb)) return sa;
  return ta >= tb ? sa : sb;
};

const mergeRecord3Way = (
  base: Record<string, unknown> | undefined,
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...remote };
  // A key that only the base holds is absent from `out` already: both sides removed it.
  for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    const l = local[key];
    const r = remote[key];
    // With a base, the side that changed the key wins, removal included. When both did, or with no base,
    // local wins, and a value wins over an absence.
    const value = base && isDeepStrictEqual(l, base[key]) ? r : base && isDeepStrictEqual(r, base[key]) ? l : l !== undefined ? l : r;
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  return out;
};

const TAG_FIELDS = ['initiative', 'milestone_id'] as const;

/** Queue entry fields the write guard accepts only as one record (`groupError`, `initiativeError`). */
const COUPLED_ENTRY_FIELDS: ReadonlyArray<readonly string[]> = [TAG_FIELDS, GROUP_FIELDS];

/** Lists of issue numbers, merged number by number, so an edge one side added survives what the other side wrote to the same list. */
const NUMBER_SET_FIELDS = ['depends_on', 'body_deps'] as const;

/** A number of `base` stays while both sides still hold it, and one that either side added stays; undefined when no side holds the list. */
const mergeNumberSet = (base: unknown, local: unknown, remote: unknown): number[] | undefined => {
  if (local === undefined && remote === undefined) return undefined;
  const [b, l, r] = [base, local, remote].map((list) => new Set<number>(Array.isArray(list) ? list : []));
  return [...new Set([...l!, ...r!])].filter((n) => !b!.has(n) || (l!.has(n) && r!.has(n)));
};

/**
 * `mergeRecord3Way` for a queue entry, with each of `COUPLED_ENTRY_FIELDS` merged as one field. What lies under a wait for
 * acceptance (`withoutHold`) is merged first; `asHeld` drops `INGEST_NOTE`, so where a side waits it counts as no note, or the
 * other side's note would be lost to it. The wait is then taken from the side that changed it; with no base to tell (`{}`), the
 * entry waits, and the next sync judges it again.
 */
const mergeQueueEntry = (
  baseEntry: Record<string, unknown>,
  localEntry: Record<string, unknown>,
  remoteEntry: Record<string, unknown>,
): Record<string, unknown> => {
  const [waitedBefore, localWaits, remoteWaits] = [baseEntry, localEntry, remoteEntry].map((e) => awaitsAcceptance(e as QueueIssue));
  const [base, local, remote] = [baseEntry, localEntry, remoteEntry].map((e): Record<string, unknown> => {
    const lifted = withoutHold(e as QueueIssue) as Record<string, unknown>;
    // The start of a wait took the worker off. That is no step of the work, and as one it would outvote the status the other side wrote with its note.
    const from = (e as QueueIssue).held_from;
    const onlyStopped = from === undefined || (from.status === 'ready' && from.notes === (baseEntry.notes ?? null));
    const under = baseEntry.status === 'in-flight' && awaitsAcceptance(e as QueueIssue) && e.status === 'blocked' && onlyStopped ? { ...lifted, status: 'in-flight' } : lifted;
    return (localWaits || remoteWaits) && under.notes === INGEST_NOTE ? { ...under, notes: null } : under;
  });
  const out = mergeRecord3Way(base, local, remote);
  for (const field of NUMBER_SET_FIELDS) {
    const merged = mergeNumberSet(base[field], local[field], remote[field]);
    if (merged === undefined || (field === 'body_deps' && merged.length === 0)) delete out[field];
    else out[field] = merged;
  }
  for (const fields of COUPLED_ENTRY_FIELDS) {
    const tupleOf = (side: Record<string, unknown>) => {
      const held = fields.filter((f) => side[f] !== undefined).map((f) => [f, side[f]]);
      return { tuple: held.length ? Object.fromEntries(held) : undefined };
    };
    for (const f of fields) delete out[f];
    Object.assign(out, mergeRecord3Way(tupleOf(base), tupleOf(local), tupleOf(remote)).tuple);
  }
  const waits = localWaits === remoteWaits ? localWaits : !waitedBefore;
  if (!waits) return out;
  const note = [localEntry.notes, remoteEntry.notes].find((n) => isAcceptanceNote(n as string | null | undefined));
  return asHeld(out as QueueIssue, (note as string | undefined) ?? OUTSIDE_AUTHOR) as Record<string, unknown>;
};

const compareIssueKeys = (a: string, b: string): number => {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isInteger(na) && Number.isInteger(nb)) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
};

type Entries = Record<string, unknown>;

const fieldsOf = (fields: readonly string[], entry: unknown): Entries =>
  Object.fromEntries(fields.flatMap((f) => (isPlainObject(entry) && entry[f] !== undefined ? [[f, entry[f]]] : [])));

const withFields = (fields: readonly string[], entry: unknown, from: unknown): Entries => ({
  ...Object.fromEntries(Object.entries(entry as Entries).filter(([k]) => !fields.includes(k))),
  ...fieldsOf(fields, from),
});

/** The issues tied by a group of any of `sides`, so one side's grouping of a whole set names nothing outside it. */
const groupClusters = (sides: Entries[]): string[][] => {
  const clusterOf = new Map<string, Set<string>>();
  for (const [num, entry] of sides.flatMap((side) => Object.entries(side))) {
    if (!isPlainObject(entry) || GROUP_FIELDS.every((f) => entry[f] === undefined)) continue;
    const members = Array.isArray(entry.group_members) ? entry.group_members.map(String) : [];
    const cluster = new Set([num, ...members].flatMap((n) => [...(clusterOf.get(n) ?? [n])]));
    for (const n of cluster) clusterOf.set(n, cluster);
  }
  return [...new Set(clusterOf.values())].map((cluster) => [...cluster].sort(compareIssueKeys));
};

/**
 * Makes `merged.issues`, combined entry by entry, pass the rules the write guard judges across entries: a group over all
 * its members, and an entry's initiative against the merged `initiatives`. What fails takes those fields whole from one
 * copy, the local one unless it left them as `base` had them, and drops them when neither copy fits. No entry is removed.
 */
export const settleCoupled = (
  merged: { issues: Entries; initiatives?: unknown },
  base: Entries | undefined,
  local: Entries,
  remote: Entries,
  report: (line: string) => void,
): void => {
  const { issues } = merged;
  const sides = [
    { from: 'local', side: local },
    { from: 'remote', side: remote },
  ];
  for (const cluster of groupClusters([local, remote, issues])) {
    const nums = cluster.filter((n) => isPlainObject(issues[n]));
    if (groupError(Object.fromEntries(nums.map((n) => [n, issues[n]]))) === null) continue;
    const untouched = base !== undefined && cluster.every((n) => isDeepStrictEqual(fieldsOf(GROUP_FIELDS, local[n]), fieldsOf(GROUP_FIELDS, base[n])));
    const taking = (side: Entries): Entries => Object.fromEntries(nums.map((n) => [n, withFields(GROUP_FIELDS, issues[n], side[n])]));
    const fit = (untouched ? [...sides].reverse() : sides).find(({ side }) => groupError(taking(side)) === null);
    Object.assign(issues, taking(fit?.side ?? {}));
    report(`Merged queue.json: group of ${cluster.map((n) => `#${n}`).join(', ')} ${fit ? `taken from the ${fit.from} copy` : 'dissolved, neither copy fits'}`);
  }

  const tagError = (num: string, entry: unknown): string | null => initiativeError({ initiatives: merged.initiatives, issues: { [num]: entry } });
  // With no section in either copy, or one the guard refuses by itself, there is nothing to judge the entries by.
  if (merged.initiatives === undefined || initiativeError({ initiatives: merged.initiatives }) !== null) return;
  for (const [num, entry] of Object.entries(issues)) {
    if (tagError(num, entry) === null) continue;
    const fit = sides.find(({ side }) => side[num] !== undefined && tagError(num, withFields(TAG_FIELDS, entry, side[num])) === null);
    issues[num] = withFields(TAG_FIELDS, entry, fit?.side[num]);
    report(`Merged queue.json: ${fit ? `initiative and milestone of #${num} taken from the ${fit.from} copy` : `#${num} left its initiative, neither copy fits`}`);
  }
};

/** `merged` with the status and phase of the copy that finished the issue: work one side saw end never starts again. */
export const keepFinished = (merged: unknown, local: unknown, remote: unknown): unknown => {
  const finished = terminalOf('issue')
    .map((status) => [local, remote].find((side) => isPlainObject(side) && side.status === status))
    .find((side) => side !== undefined) as Record<string, unknown> | undefined;
  if (!finished || !isPlainObject(merged)) return merged;
  const { dispatch: _dispatch, ...rest } = merged;
  return { ...rest, status: finished.status, ...(finished.phase === undefined ? {} : { phase: finished.phase }) };
};

const milestoneMap = (list: unknown): Map<unknown, Record<string, unknown>> | null => {
  if (!Array.isArray(list)) return null;
  const map = new Map<unknown, Record<string, unknown>>();
  for (const m of list) {
    if (!isPlainObject(m) || m.id === undefined || map.has(m.id)) return null;
    map.set(m.id, m);
  }
  return map;
};

const sameMilestonePlan = (a: Map<unknown, Record<string, unknown>>, b: Map<unknown, Record<string, unknown>>): boolean =>
  a.size === b.size && [...a.entries()].every(([id, m]) => b.has(id) && isDeepStrictEqual(m.issues, b.get(id)!.issues));

const keepEndedMilestone = (m: Record<string, unknown>, other: Record<string, unknown> | undefined): Record<string, unknown> =>
  other && !terminalOf('milestone').includes(String(m.status)) && terminalOf('milestone').includes(String(other.status))
    ? { ...m, status: other.status }
    : m;

/** The milestones of `winner`, each one the other copy saw end ended too; a milestone that lists other issues there is another plan. */
const keepEndedMilestones = (winner: unknown, other: unknown): unknown => {
  if (!Array.isArray(winner) || !Array.isArray(other)) return winner;
  return winner.map((m) => {
    const twin = isPlainObject(m) ? other.find((x) => isPlainObject(x) && x.id === m.id && isDeepStrictEqual(x.issues, m.issues)) : undefined;
    return isPlainObject(m) ? keepEndedMilestone(m, twin as Record<string, unknown> | undefined) : m;
  });
};

/**
 * Merges `winner` and `other` milestones. When both copies kept the same milestone plan (same ids and `issues`), each
 * milestone merges three-way by `id` so independent claims and metadata edits survive; otherwise `winner`'s plan holds
 * whole and only ended milestones from `other` carry over.
 */
const mergeMilestones = (base: unknown, winner: unknown, other: unknown): unknown => {
  const winnerMap = milestoneMap(winner);
  const otherMap = milestoneMap(other);
  if (!winnerMap || !otherMap || !sameMilestonePlan(winnerMap, otherMap)) return keepEndedMilestones(winner, other);
  const baseMap = milestoneMap(base);
  return (winner as Record<string, unknown>[]).map((wm) => {
    const om = otherMap.get(wm.id)!;
    const rawBase = baseMap?.get(wm.id);
    const bm = rawBase && isDeepStrictEqual(rawBase.issues, wm.issues) ? rawBase : undefined;
    const merged = isDeepStrictEqual(wm, om) ? wm : bm ? mergeRecord3Way(bm, wm, om) : wm;
    return keepEndedMilestone(keepEndedMilestone(merged, wm), om);
  });
};

/**
 * One initiative of both copies. The copy that changed since `base` wins, local when both did, since a plan mixed from two
 * designs is no plan; `mergeMilestones` holds the one exception, unless the write guard refuses its result (two edits of
 * `depends_on` can close a cycle). What ended in either copy stays ended, and a pause only one copy knows holds until its
 * owner resumes it.
 */
const mergeInitiative = (b: unknown, l: unknown, r: unknown): unknown => {
  if (!isPlainObject(l) || !isPlainObject(r)) return l ?? r;
  const [winner, other] = isDeepStrictEqual(l, b) ? [r, l] : [l, r];
  const baseStatus = isPlainObject(b) ? b.status : undefined;
  const isNews = other.status !== baseStatus && other.status !== winner.status;
  const statusOf = [winner, other].find((side) => terminalOf('initiative').includes(String(side.status))) ?? (isNews && (other.status === 'paused' || winner.status === baseStatus) ? other : winner);
  const { pause_reason: _reason, ...rest } = winner;
  const withMilestones = (milestones: unknown) => ({ ...rest, milestones, status: statusOf.status, ...(statusOf.pause_reason === undefined ? {} : { pause_reason: statusOf.pause_reason }), ...(statusOf.resumed_at === undefined ? {} : { resumed_at: statusOf.resumed_at }) });
  const merged = withMilestones(mergeMilestones(isPlainObject(b) ? b.milestones : undefined, winner.milestones, other.milestones));
  return initiativeError({ initiatives: { merged } }) === null ? merged : withMilestones(keepEndedMilestones(winner.milestones, other.milestones));
};

const mergeInitiatives = (b: unknown, l: unknown, r: unknown): unknown => {
  // A side written without the section has nothing to merge, and deleted nothing.
  if (!isPlainObject(l) || !isPlainObject(r)) return [r, l].find(isPlainObject);
  const base = isPlainObject(b) ? b : {};
  const out: Record<string, unknown> = {};
  for (const id of new Set([...Object.keys(r), ...Object.keys(l)])) {
    const kept = l[id] ?? r[id];
    if ((l[id] === undefined || r[id] === undefined) && id in base && isDeepStrictEqual(kept, base[id])) continue;
    out[id] = mergeInitiative(base[id], l[id], r[id]);
  }
  return out;
};

/** Deterministic entity-level 3-way (or 2-way when base is absent) merge for `.blackhole/queue.json`. */
export const mergeQueueJson = (
  base: unknown,
  local: unknown,
  remote: unknown,
  report: (line: string) => void = (line) => console.error(line),
): Record<string, unknown> => {
  if (!isPlainObject(local) || !isPlainObject(local.issues)) {
    throw new Error('local queue.json is missing a valid "issues" object');
  }
  if (!isPlainObject(remote) || !isPlainObject(remote.issues)) {
    throw new Error('remote queue.json is missing a valid "issues" object');
  }
  const baseObj = isPlainObject(base) ? base : undefined;
  const baseIssues = baseObj && isPlainObject(baseObj.issues) ? baseObj.issues : undefined;
  const localIssues = local.issues;
  const remoteIssues = remote.issues;

  const mergedTop = mergeRecord3Way(baseObj, local, remote);
  const refreshed = newerIso(local.refreshed_at, remote.refreshed_at);
  if (refreshed !== undefined) mergedTop.refreshed_at = refreshed;
  const initiatives = mergeInitiatives(baseObj?.initiatives, local.initiatives, remote.initiatives);
  if (initiatives !== undefined) mergedTop.initiatives = initiatives;

  const allKeys = Array.from(new Set([...Object.keys(remoteIssues), ...Object.keys(localIssues)])).sort(compareIssueKeys);
  const mergedIssues: Record<string, unknown> = {};
  for (const key of allKeys) {
    const l = localIssues[key];
    const r = remoteIssues[key];
    const b = baseIssues?.[key];
    if (l === undefined) {
      // Absent locally and unchanged remotely since base: a local deletion. A remote edit wins over it.
      if (!(baseIssues && key in baseIssues && isDeepStrictEqual(r, b))) mergedIssues[key] = r;
    } else if (r === undefined) {
      if (!(baseIssues && key in baseIssues && isDeepStrictEqual(l, b))) mergedIssues[key] = l;
    } else if (isDeepStrictEqual(l, r)) {
      mergedIssues[key] = l;
    } else if (baseIssues && key in baseIssues) {
      if (isDeepStrictEqual(l, b)) {
        mergedIssues[key] = r;
      } else if (isDeepStrictEqual(r, b)) {
        mergedIssues[key] = l;
      } else if (isPlainObject(b) && isPlainObject(l) && isPlainObject(r)) {
        mergedIssues[key] = mergeQueueEntry(b, l, r);
      } else {
        mergedIssues[key] = l;
      }
    } else if (isPlainObject(l) && isPlainObject(r)) {
      mergedIssues[key] = mergeQueueEntry({}, l, r);
    } else {
      mergedIssues[key] = l;
    }
    if (mergedIssues[key] !== undefined) mergedIssues[key] = keepFinished(mergedIssues[key], l, r);
  }

  mergedTop.issues = mergedIssues;
  settleCoupled(mergedTop as { issues: Entries; initiatives?: unknown }, baseIssues, localIssues, remoteIssues, report);
  return mergedTop;
};

const isRow = (value: unknown): value is Record<string, unknown> => isPlainObject(value) && value.id !== undefined;

const agreeOn = (a: Record<string, unknown>, b: Record<string, unknown>, keys: string[]): boolean =>
  keys.every((key) => isDeepStrictEqual(a[key], b[key]));

type RowArray = {
  key: string;
  prefix: string;
  counter: string;
  same: (a: Record<string, unknown>, b: Record<string, unknown>) => boolean;
};

/** Rows of one ledger array: `counter` names its id counter, `same` tells one row edited twice from two rows under one id. */
export const LEDGER_ARRAYS = [
  {
    key: 'findings',
    prefix: 'F',
    counter: 'next_id',
    same: (a: Record<string, unknown>, b: Record<string, unknown>): boolean =>
      agreeOn(a, b, ['issue_ref', 'vcode', 'file', 'line', 'summary']) || (a.created_at !== undefined && agreeOn(a, b, ['created_at', 'issue_ref', 'vcode', 'file'])),
  },
  {
    key: 'routing_decisions',
    prefix: 'R',
    counter: 'next_routing_id',
    same: (a: Record<string, unknown>, b: Record<string, unknown>): boolean => agreeOn(a, b, ['issue_ref', 'trigger', 'created_at']),
  },
] as const;

/**
 * Merges one ledger array row by row. Each clone numbers rows from its own counter, so two clones can
 * mint one id for two rows: the remote row keeps it, because it is already published, and the local
 * one takes the next free id, with its old id added to `renumbered_from` for the texts that cite it.
 */
const mergeLedgerRows = (
  { key, prefix, counter, same }: RowArray,
  base: Record<string, unknown> | undefined,
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
): Record<string, unknown> => {
  const [localRows, remoteRows] = [local[key], remote[key]];
  // A side written by a build without this array has nothing to merge, and deleted nothing.
  if (!Array.isArray(localRows) || !Array.isArray(remoteRows)) {
    const side = [remote, local].find((ledger) => Array.isArray(ledger[key]));
    return side ? { [key]: side[key], [counter]: side[counter] } : {};
  }
  const byId = (rows: unknown): Map<unknown, Record<string, unknown>> => new Map((Array.isArray(rows) ? rows : []).filter(isRow).map((row) => [row.id, row]));
  const baseById = byId(base?.[key]);
  const localById = byId(localRows);
  const remoteById = byId(remoteRows);
  const merged: unknown[] = [];
  const displaced: Record<string, unknown>[] = [];

  for (const r of remoteRows) {
    if (!isRow(r)) {
      merged.push(r);
      continue;
    }
    const b = baseById.get(r.id);
    const l = localById.get(r.id);
    if (!l) {
      // Absent locally and unchanged remotely since base: a local deletion.
      if (!(b && isDeepStrictEqual(r, b))) merged.push(r);
    } else if (!b && !same(l, r)) {
      merged.push(r);
      displaced.push(l);
    } else if (b && isDeepStrictEqual(r, b)) {
      merged.push(l);
    } else if (b && isDeepStrictEqual(l, b)) {
      merged.push(r);
    } else {
      merged.push(mergeRecord3Way(b, l, r));
    }
  }
  for (const l of localRows) {
    if (isRow(l)) {
      if (remoteById.has(l.id)) continue;
      // Absent remotely and unchanged locally since base: a remote deletion.
      const b = baseById.get(l.id);
      if (b && isDeepStrictEqual(l, b)) continue;
    } else if (remoteRows.some((r) => isDeepStrictEqual(r, l))) {
      continue;
    }
    merged.push(l);
  }

  const numbers = merged.map((row) => (isRow(row) ? Number(/\d+$/.exec(String(row.id))?.[0] ?? 0) : 0));
  const counterOf = (side: Record<string, unknown>): number => (Number.isFinite(side[counter]) ? (side[counter] as number) : 0);
  let next = Math.max(counterOf(local), counterOf(remote), numbers.reduce((max, n) => Math.max(max, n), 0) + 1);
  for (const row of displaced) {
    merged.push({ ...row, id: `${prefix}-${String(next).padStart(5, '0')}`, renumbered_from: [...(Array.isArray(row.renumbered_from) ? row.renumbered_from : []), String(row.id)] });
    next += 1;
  }
  return { [key]: merged, [counter]: next };
};

const higher = (a: unknown, b: unknown): number | undefined => {
  const numbers = [a, b].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  return numbers.length ? Math.max(...numbers) : undefined;
};

/** One hunt kind (`findings-ledger.md` § Field rules): counters never go down, and a band is done when either copy scanned it since the base, unless a reset cleared it. */
const mergeHuntKind = (base: Row | undefined, local: Row, remote: Row): Row => {
  const out = mergeRecord3Way(base, local, remote);
  const bandsOf = (side: Row | undefined): unknown[] => (Array.isArray(side?.bands_done) ? side.bands_done : []);
  const [was, here, there] = [bandsOf(base), bandsOf(local), bandsOf(remote)];
  const both = [...new Set([...here, ...there])];
  const merged: Row = {
    waves: higher(local.waves, remote.waves),
    waves_at_reset: higher(local.waves_at_reset, remote.waves_at_reset),
    last_wave_at: newerIso(local.last_wave_at, remote.last_wave_at),
    bands_done: 'bands_done' in local || 'bands_done' in remote ? both.filter((band) => !was.includes(band) || (here.includes(band) && there.includes(band))) : undefined,
  };
  for (const [key, value] of Object.entries(merged)) if (value !== undefined) out[key] = value;
  // The run of dry waves is the one the last wave ended or went on with.
  const bothRan = base === undefined || (!isDeepStrictEqual(local.dry_waves, base.dry_waves) && !isDeepStrictEqual(remote.dry_waves, base.dry_waves));
  const last = merged.last_wave_at === local.last_wave_at ? local : remote;
  if (bothRan && last.dry_waves !== undefined) out.dry_waves = last.dry_waves;
  if (base === undefined && (local.exhausted === true || remote.exhausted === true)) out.exhausted = true;
  return out;
};

const mergeHuntState = (base: unknown, local: Row, remote: Row): Row => {
  const was = isPlainObject(base) ? base : undefined;
  const kindsOf = (side: Row | undefined): Row => (isPlainObject(side?.kinds) ? side.kinds : {});
  const [wasKinds, here, there] = [kindsOf(was), kindsOf(local), kindsOf(remote)];
  const out = mergeRecord3Way(was, local, remote);
  const loops = higher(local.loop_counter, remote.loop_counter);
  if (loops !== undefined) out.loop_counter = loops;
  const kinds = mergeRecord3Way(was && wasKinds, here, there);
  for (const name of Object.keys(kinds)) {
    const [b, l, r] = [wasKinds[name], here[name], there[name]];
    if (isPlainObject(l) && isPlainObject(r)) kinds[name] = mergeHuntKind(isPlainObject(b) ? b : undefined, l, r);
  }
  if (Object.keys(kinds).length > 0) out.kinds = kinds;
  return out;
};

/** Deterministic entity-level 3-way (or 2-way when base is absent) merge for `.blackhole/findings-ledger.json`. */
export const mergeFindingsLedgerJson = (
  base: unknown,
  local: unknown,
  remote: unknown,
): Record<string, unknown> => {
  if (!isPlainObject(local) || !Array.isArray(local.findings)) {
    throw new Error('local findings-ledger.json is missing a valid "findings" array');
  }
  if (!isPlainObject(remote) || !Array.isArray(remote.findings)) {
    throw new Error('remote findings-ledger.json is missing a valid "findings" array');
  }
  const baseObj = isPlainObject(base) ? base : undefined;
  const merged = mergeRecord3Way(baseObj, local, remote);
  const refreshed = newerIso(local.refreshed_at, remote.refreshed_at);
  if (refreshed !== undefined) merged.refreshed_at = refreshed;
  if (isPlainObject(local.hunt_state) && isPlainObject(remote.hunt_state)) merged.hunt_state = mergeHuntState(baseObj?.hunt_state, local.hunt_state, remote.hunt_state);
  for (const array of LEDGER_ARRAYS) Object.assign(merged, mergeLedgerRows(array, baseObj, local, remote));
  return merged;
};

/** One copy of the two decision files; a file the copy does not hold is undefined. */
export type DecisionFiles = { pending?: unknown; owner?: unknown };

const PENDING_ARRAY: RowArray = { key: 'decisions', prefix: 'PD', counter: 'next_id', same: (a, b) => a.question === b.question };

const decisionRows = (file: unknown, name: string): Row[] => {
  if (file === undefined) return [];
  if (!isPlainObject(file) || !Array.isArray(file.decisions)) throw new Error(`cannot merge ${name} without a "decisions" array`);
  return file.decisions.filter(isPlainObject);
};

type Answer = { id: string; question: string; evidence: unknown; answered: true; refs: number[] };
type Ask = Pick<Answer, 'evidence'> & { question: unknown; answered?: true };

/** Another reason is another occasion to ask. An answer that records none (written before `resolve` kept it) is for any reason. */
const isSameAsk = (a: Ask, b: Ask): boolean => a.question === b.question && (a.evidence === b.evidence || [a, b].some((ask) => ask.answered && ask.evidence === undefined));
const askOf = ({ question, evidence }: Row): Ask => ({ question, evidence: evidence ?? '' });

/** The rows that record the answer to a parked question (`campaign-record.ts resolve`). */
const answeredIn = (rows: Row[]): Answer[] =>
  rows.flatMap((row): Answer[] => {
    const question = questionOf(row);
    if (typeof row.id !== 'string' || question === undefined) return [];
    return [{ id: row.id, question, evidence: row.evidence, answered: true, refs: Array.isArray(row.refs) ? (row.refs as number[]) : [] }];
  });

const asksOf = (pending: Row[], owner: Row[]): Map<string, Ask> =>
  new Map<string, Ask>([...answeredIn(owner).map((a): [string, Ask] => [a.id, a]), ...pending.map((d): [string, Ask] => [String(d.id), askOf(d)])]);

/**
 * Both append-only rulings lists as one, interleaved by date: each side keeps its own order, which rows without
 * `releases` depend on (`holdInForce`), and a row both hold is kept once.
 */
const unionRulings = (local: Row[], remote: Row[]): Row[] => {
  const has = (rows: Row[], row: Row): boolean => rows.some((r) => isDeepStrictEqual(r, row));
  const out: Row[] = [];
  const mine = [...local];
  const theirs = [...remote];
  const take = (row: Row): void => {
    if (!has(out, row)) out.push(row);
  };
  while (mine.length && theirs.length) {
    const [l, r] = [mine[0]!, theirs[0]!];
    const sharedL = has(theirs, l);
    const sharedR = has(mine, r);
    // Up to a row both hold, only the other side has something left to say.
    const fromMine = sharedL !== sharedR ? sharedR : !sharedL && String(l.date) < String(r.date);
    take((fromMine ? mine : theirs).shift()!);
  }
  [...theirs, ...mine].forEach(take);
  return out;
};

/**
 * A local question the merge moved: `to` is the id it has in the result. `taken`: `from` names another question of the
 * incoming copy, or, with `reason` (the one given here), the same question asked for another reason. `to` is `from`
 * where the incoming copy asked later: the id stays and its reason changed. `reused`: `from` is still parked.
 */
type Renumbered = { from: string; to: string; question: string; taken: boolean; reason?: string; reused: boolean };

/**
 * Merges `owner-decisions.json` and `pending-decisions.json` together, because a `PD-<n>` id is cited in both. Two
 * slots can mint one id for two questions, or for one question with two reasons (`isSameAsk`): the published one keeps
 * it and the local one takes the next free id in both files, told through `moved`. A question answered on either side leaves the parked list.
 */
export const mergeDecisionFiles = (base: DecisionFiles, local: DecisionFiles, remote: DecisionFiles, moved: (row: Renumbered) => void = () => {}): DecisionFiles => {
  const sides = [base, local, remote].map((side) => ({
    pending: decisionRows(side.pending, 'pending-decisions.json'),
    owner: decisionRows(side.owner, 'owner-decisions.json'),
  }));
  const [was, mine, theirs] = sides as [(typeof sides)[number], (typeof sides)[number], (typeof sides)[number]];
  const known = new Set([...was.pending, ...was.owner].map((row) => row.id));
  const localAsks = asksOf(mine.pending, mine.owner);
  const remoteAsks = asksOf(theirs.pending, theirs.owner);

  const counters = [local.pending, remote.pending].map((file) => (isPlainObject(file) && Number.isFinite(file.next_id) ? (file.next_id as number) : 1));
  const taken = sides.flatMap(({ pending, owner }) => [...pending, ...owner].map((row) => Number(/^PD-(\d+)$/.exec(String(row.id))?.[1] ?? 0) + 1));
  let next = [...counters, ...taken].reduce((max, n) => Math.max(max, n), 1);
  const renamed = new Map<unknown, string>();
  for (const [id, ask] of localAsks) {
    const published = remoteAsks.get(id);
    if (known.has(id) || !published || isSameAsk(ask, published)) continue;
    renamed.set(id, `PD-${next}`);
    next += 1;
  }
  const rename = (row: Row): Row => {
    const id = renamed.get(row.id);
    return id ? { ...row, id, renumbered_from: [...(Array.isArray(row.renumbered_from) ? row.renumbered_from : []), row.id] } : row;
  };

  const out: DecisionFiles = {};
  if (local.owner !== undefined) {
    out.owner = { ...(local.owner as Row), decisions: unionRulings(mine.owner.map(rename), theirs.owner) };
  }
  if (local.pending !== undefined) {
    const localRows = mine.pending.map(rename);
    const answers = [...answeredIn(mine.owner.map(rename)), ...answeredIn(theirs.owner)];
    const isAnswered = (d: Row): boolean => answers.some((a) => a.id === d.id && isSameAsk(a, askOf(d)));
    // Removal is an answer, so it beats an edit of the other side, unlike a ledger row.
    const removed = new Set(
      remote.pending === undefined ? [] : was.pending.map((d) => d.id).filter((id) => [localRows, theirs.pending].some((rows) => !rows.some((d) => d.id === id))),
    );
    const open = (rows: Row[]): Row[] => rows.filter((d) => !removed.has(d.id) && !isAnswered(d));
    const localFile = { ...(local.pending as Row), decisions: open(localRows), next_id: next };
    const remoteFile = { ...(remote.pending as Row | undefined), decisions: open(theirs.pending) };
    const merged = mergeLedgerRows(PENDING_ARRAY, base.pending as Row | undefined, localFile, remoteFile);
    const blocksOf = (d: Row): number[] => (Array.isArray(d.blocks) ? (d.blocks as number[]) : []);
    const unionBlocks = (rows: Row[]): number[] => [...new Set(rows.flatMap(blocksOf))];
    const rows = (merged.decisions as Row[]).map((d) => ({
      ...d,
      blocks: unionBlocks([d, ...[localFile, remoteFile].flatMap((file) => file.decisions.filter((x) => x.id === d.id))]),
    }));
    // An item that joined a question its answer does not name is still waiting: asked again under a new id, so the
    // recorded answer is never widened to it.
    const reasked = [...localRows, ...theirs.pending].filter(isAnswered).flatMap(({ id: _id, ...d }): Row[] => {
      const covered = new Set(answers.filter((a) => isSameAsk(a, askOf(d))).flatMap((a) => a.refs));
      const blocks = blocksOf(d).filter((n) => !covered.has(n));
      return blocks.length ? [{ ...d, blocks }] : [];
    });
    const folded: Row[] = [];
    for (const d of [...rows, ...reasked] as Row[]) {
      const at = folded.findIndex((x) => x.question === d.question && sameOptions(x.options as PendingOption[], d.options as PendingOption[]));
      const twin = folded[at];
      if (!twin) {
        folded.push(d);
        continue;
      }
      // Another reason is a new occasion to ask: the owner decides on the later one, under the id that was given to it.
      const isNewer = d.id !== undefined && d.evidence !== twin.evidence && Date.parse(String(d.created_at)) > Date.parse(String(twin.created_at));
      folded[at] = { ...(isNewer ? d : twin), blocks: unionBlocks([twin, d]) };
    }
    let fresh = Math.max(next, merged.next_id as number);
    const decisions = folded.map((d) => (d.id === undefined ? { id: `PD-${fresh++}`, ...d } : d));
    out.pending = { ...localFile, ...merged, decisions, next_id: fresh };
  }
  const open = decisionRows(out.pending, 'pending-decisions.json');
  const kept = new Set([...open, ...decisionRows(out.owner, 'owner-decisions.json')].map((row) => row.id));
  for (const [id, { question, evidence }] of localAsks) {
    const to = renamed.get(id) ?? id;
    // A question the incoming copy parks too was folded into that row, under its id.
    const twin = kept.has(to) ? undefined : open.find((d) => d.question === question);
    if (!twin && !renamed.has(id)) continue;
    const isOtherReason = renamed.has(id) && remoteAsks.get(id)?.question === question;
    moved({
      from: id,
      to: String(twin ? twin.id : to),
      question: String(question),
      taken: renamed.has(id),
      ...(isOtherReason ? { reason: String(evidence || 'no stated reason') } : {}),
      reused: open.some((d) => d.id === id),
    });
  }
  return out;
};

/**
 * Writes `mergeDecisionFiles` of the disk against `remoteTip`, under the caller's `withDecisionsLock`, and returns the
 * files it wrote. A file in `alreadyRemote` has no local change and its disk copy is the remote one: its local side is
 * the base, since read as local the remote rows would be renumbered as this copy's own. Of such files only the parked
 * list is ever written, and only when an answer recorded here changes it: the rest of the remote copy stands as it is.
 * Each renumbering is told through `report` and noted for `readShownIds`.
 */
export const mergeDecisionsOnDisk = (
  repoRoot: string,
  baseTip: string | null,
  remoteTip: string,
  alreadyRemote: ReadonlySet<string> = new Set(),
  report: (line: string) => void = () => {},
): string[] => {
  const files = [
    ['pending', PENDING_DECISIONS_STATE_FILE],
    ['owner', OWNER_DECISIONS_STATE_FILE],
  ] as const;
  const read = (at: (rel: string) => unknown): DecisionFiles => Object.fromEntries(files.map(([side, rel]) => [side, at(rel)]));
  const remote = read((rel) => lastGoodJson(repoRoot, remoteTip, rel));
  const moves: Renumbered[] = [];
  const merged = mergeDecisionFiles(
    read((rel) => baseJson(repoRoot, baseTip, rel)),
    read((rel) => (alreadyRemote.has(rel) ? baseJson(repoRoot, baseTip, rel) : fs.existsSync(path.join(repoRoot, rel)) ? readJsonFile(path.join(repoRoot, rel), rel) : undefined)),
    remote,
    (row) => moves.push(row),
  );
  const told = moves.length ? readShownIds(path.join(repoRoot, STATE_DIR)) : {};
  // A new id told here for another question keeps that note: an answer to that one can still come.
  const isToldForOther = ({ to, question }: Renumbered): boolean => told[to] !== undefined && told[to] !== question;
  // An id that now asks the same question for another reason is noted with the old one, so it matches no question and
  // an answer to it is refused until `decide` has listed it.
  const stoodFor = ({ question, reason, reused }: Renumbered): string => (reason !== undefined && reused ? noteForReason(question, reason) : question);
  if (moves.length) {
    // The former ids come last: where one is also a new id, an answer to it is refused, not applied to a guess.
    noteShownIdsLocked(
      path.join(repoRoot, STATE_DIR),
      [...moves.filter((m) => !isToldForOther(m)).map(({ to, question }) => ({ id: to, question })), ...moves.map((m) => ({ id: m.from, question: stoodFor(m) }))],
    );
  }
  for (const move of moves) {
    const { from, to, question, taken, reason } = move;
    if (from === to) {
      report(`${from} "${question}" is now asked for the reason the incoming copy gave later, not for "${reason}": list it with \`decide\` before it is answered`);
      continue;
    }
    const why = reason !== undefined
      ? `as the incoming copy holds it under ${from} for another reason`
      : taken ? `as the incoming copy holds another question under ${from}` : 'the id that question is parked under after the merge';
    report(`Renumbered ${from} "${question}": it is now ${to}, ${why}${isToldForOther(move) ? ` (${to} was last told for "${told[to]}": \`resolve\` refuses it until \`decide\` has listed the current ids)` : ''}`);
  }
  const changes = ([side, rel]: (typeof files)[number]): boolean =>
    merged[side] !== undefined &&
    (!alreadyRemote.has(rel) || (side === 'pending' && remote.pending !== undefined && !isDeepStrictEqual(merged.pending, remote.pending)));
  return files.filter(changes).map(([side, rel]) => {
    writeAtomic(path.join(repoRoot, rel), `${JSON.stringify(merged[side], null, 2)}\n`);
    return rel;
  });
};

/** Two append-only logs as one: every line of either once, in time order (each line opens with its `ts`). */
export const mergeAppendOnlyLog = (local: string, remote: string): string => {
  const lines = [...new Set([...remote.split('\n'), ...local.split('\n')])].filter((l) => l.trim());
  const at = (line: string): string => /^\{"ts":"([^"]*)"/.exec(line)?.[1] ?? '';
  return lines.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0)).map((l) => `${l}\n`).join('');
};

const readBaseTip = (repoRoot: string): string | null => {
  const abs = path.join(repoRoot, BASE_TIP_REL);
  if (!fs.existsSync(abs)) return null;
  const tip = fs.readFileSync(abs, 'utf-8').trim();
  if (!tip) return null;
  const check = spawnSync('git', ['cat-file', '-e', `${tip}^{commit}`], { cwd: repoRoot, encoding: 'utf-8' });
  return !check.error && check.status === 0 ? tip : null;
};

export const writeAtomic = (absPath: string, content: string | Buffer): void => {
  const tmp = `${absPath}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  try {
    if (typeof content === 'string') {
      fs.writeFileSync(tmp, content, 'utf-8');
    } else {
      fs.writeFileSync(tmp, content);
    }
    fs.renameSync(tmp, absPath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Preserve the original write/rename failure.
    }
    throw err;
  }
};

const writeBaseTip = (repoRoot: string, commit: string): void => {
  writeAtomic(path.join(repoRoot, BASE_TIP_REL), `${commit}\n`);
};

export const tryBlobJson = (repoRoot: string, commit: string, rel: string): unknown | undefined => {
  const spec = `${commit}:${rel}`;
  const result = spawnSync('git', ['cat-file', 'blob', spec], {
    cwd: repoRoot,
    encoding: 'utf-8',
    maxBuffer: FORGE_CLI_MAX_BUFFER,
  });
  if (result.error || result.status !== 0) return undefined;
  try {
    return JSON.parse(result.stdout);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${spec}: ${message}`);
  }
};

/** The copy of `rel` the remote stands for: the one on `tip`, or, where that one is damaged, the last that parses. */
const lastGoodJson = (repoRoot: string, tip: string, rel: string): unknown | undefined => {
  try {
    return tryBlobJson(repoRoot, tip, rel);
  } catch {
    const good = lastParsingTip(repoRoot, tip, rel);
    if (good) return tryBlobJson(repoRoot, good, rel);
    if (git(repoRoot, ['rev-parse', '--is-shallow-repository']) === 'true') {
      throw new Error(`${rel} is malformed at ${tip} and this shallow clone may lack its last good copy: run \`git fetch --unshallow\`, then retry`);
    }
    return undefined;
  }
};

/**
 * The copy both sides started from. `recordBase` never leaves a damaged one; if one is there, it is no base at all,
 * because an older copy in its place could make entries this disk has not seen read as deleted here.
 */
const baseJson = (repoRoot: string, baseTip: string | null, rel: string): unknown | undefined => {
  if (!baseTip) return undefined;
  try {
    return tryBlobJson(repoRoot, baseTip, rel);
  } catch {
    return undefined;
  }
};

const countObjEntities = (obj: unknown, entityKey: 'issues' | 'findings'): number => {
  if (!isPlainObject(obj)) return 0;
  const val = obj[entityKey];
  if (Array.isArray(val)) return val.length;
  return isPlainObject(val) ? Object.keys(val).length : 0;
};

export const validateMergedJson = (
  rel: string,
  entityKey: 'issues' | 'findings',
  mergedObj: Record<string, unknown>,
  remoteObj: unknown,
): string => {
  const serialized = `${JSON.stringify(mergedObj, null, 2)}\n`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-merge-guard-'));
  try {
    const baseName = path.basename(rel);
    const livePath = path.join(tmpDir, baseName);
    const tmpPath = path.join(tmpDir, `${baseName}.tmp`);
    fs.writeFileSync(livePath, `${JSON.stringify(remoteObj, null, 2)}\n`, 'utf-8');
    fs.writeFileSync(tmpPath, serialized, 'utf-8');
    // The merge removes an entity only for a deletion it detected against the base, so a shrink below
    // the remote is deliberate; a collapse to zero stays refused by the guard.
    const allowShrink = countObjEntities(mergedObj, entityKey) < countObjEntities(remoteObj, entityKey);
    const guard = validateStateWrite({ tmpPath, livePath, entityKey, allowShrink, allowJumps: true });
    if (!guard.ok) {
      throw new Error(`state-write-guard refused merged ${rel}: ${guard.reason}`);
    }
    return serialized;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};

const mergeLocalWithRemote = (
  repoRoot: string,
  baseTip: string | null,
  remoteTip: string,
): void => {
  const targets: Array<{
    rel: string;
    entityKey: 'issues' | 'findings';
    merge: (base: unknown, local: unknown, remote: unknown) => Record<string, unknown>;
  }> = [
    { rel: QUEUE_STATE_FILE, entityKey: 'issues', merge: mergeQueueJson },
    { rel: LEDGER_STATE_FILE, entityKey: 'findings', merge: mergeFindingsLedgerJson },
  ];

  for (const { rel, entityKey, merge } of targets) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) continue;
    const remoteObj = lastGoodJson(repoRoot, remoteTip, rel);
    if (remoteObj === undefined) continue;
    let localObj: unknown;
    try {
      localObj = readJsonFile(abs, rel);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`cannot merge malformed local ${rel}: ${message}`);
    }
    const merged = merge(baseJson(repoRoot, baseTip, rel), localObj, remoteObj);
    const validated = validateMergedJson(
      rel,
      entityKey,
      merged,
      remoteObj,
    );
    writeAtomic(abs, validated);
  }

  withDecisionsLock(path.join(repoRoot, STATE_DIR), () => mergeDecisionsOnDisk(repoRoot, baseTip, remoteTip));

  const logRel = `${STATE_DIR}/${DECISIONS_LOG}`;
  const logPath = path.join(repoRoot, logRel);
  const remoteLog = spawnSync('git', ['cat-file', 'blob', `${remoteTip}:${logRel}`], { cwd: repoRoot, encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER });
  if (!remoteLog.error && remoteLog.status === 0) writeAtomic(logPath, mergeAppendOnlyLog(fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf-8') : '', remoteLog.stdout));

  takeRemoteChanges(repoRoot, baseTip, remoteTip);
};

/** The `MERGED_FILES` that hold one JSON document; the append-only log is read line by line. */
const MERGED_JSON_FILES = MERGED_FILES.filter((rel) => rel.endsWith('.json'));

/** Whether `content` is not a JSON document, as a write cut short leaves it. */
const isMalformedJson = (content: Buffer): boolean => {
  try {
    JSON.parse(content.toString('utf-8'));
    return false;
  } catch {
    return true;
  }
};

/** A merged JSON file whose copy on a commit is damaged is never written to this disk. */
const isDamagedCopy = (rel: string, content: Buffer): boolean => MERGED_JSON_FILES.includes(rel) && isMalformedJson(content);

/** Brings back each of `MERGED_FILES` that `tip` holds, parsable, and this disk does not. */
const restoreMergedFiles = (repoRoot: string, tip: string): void => {
  if (MERGED_FILES.every((rel) => fs.existsSync(path.join(repoRoot, rel)))) return;
  const held = new Set(treeEntries(repoRoot, tip).map(({ rel }) => rel));
  withDecisionsLock(path.join(repoRoot, STATE_DIR), () => {
    for (const rel of MERGED_FILES) {
      const abs = path.join(repoRoot, rel);
      if (!held.has(rel) || fs.existsSync(abs)) continue;
      const content = blobContent(repoRoot, `${tip}:${rel}`);
      if (!isDamagedCopy(rel, content)) writeAtomic(abs, content);
    }
  });
};

/** Whether `rel` or a directory above it, below `.blackhole/`, is a symlink. */
const isBehindSymlink = (repoRoot: string, rel: string): boolean => {
  const parts = rel.split('/');
  for (let n = 2; n <= parts.length; n++) {
    const stat = fs.lstatSync(path.join(repoRoot, ...parts.slice(0, n)), { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) return true;
    if (!stat?.isDirectory()) return false;
  }
  return false;
};

/**
 * `listStateFiles` follows no symlink, so a push would drop from the branch every file behind one, and
 * taking a change would write outside `.blackhole/`. Refused, so that the link is seen.
 */
const refuseSymlinkedState = (repoRoot: string, tip: string): void => {
  const hit = treeEntries(repoRoot, tip).find(({ rel }) => isStatePath(rel) && isBehindSymlink(repoRoot, rel));
  if (hit) throw new Error(`${hit.rel} is on ${STATE_BRANCH} but behind a symlink here: replace the link with the real files, then push again`);
};

/**
 * Writes to disk each file that changed on the remote since the base and not here, because a push
 * builds its tree from local files alone. A file changed on both sides keeps the local copy, and one
 * the base has, unchanged on the remote and absent here, was deleted here. Without a base only the
 * files missing here are written. Runs after the merges above, whose results count as local changes.
 * A file absent on the remote is kept: an older build or a recreated branch drops files nobody deleted.
 */
const takeRemoteChanges = (repoRoot: string, baseTip: string | null, remoteTip: string): void => {
  const baseHashes = new Map(baseTip ? treeEntries(repoRoot, baseTip).map(({ rel, hash }) => [rel, hash]) : []);
  // Read before the lock: see pullState.
  const changedEntries = treeEntries(repoRoot, remoteTip)
    .filter(({ rel, hash }) => isStatePath(rel) && hash !== baseHashes.get(rel));
  const contents = readBlobs(repoRoot, changedEntries.map(({ rel }) => `${remoteTip}:${rel}`));
  const changed = changedEntries.map(({ rel }, i) => ({ rel, content: contents[i]! }));
  // The local hashes are read under the lock, so a decision written meanwhile counts as a local change.
  withDecisionsLock(path.join(repoRoot, STATE_DIR), () => {
    const files = listStateFiles(repoRoot);
    const hashes = hashFiles(repoRoot, files);
    const localHashes = new Map(files.map((rel, i) => [rel, hashes[i]]));
    for (const { rel, content } of changed) {
      const local = localHashes.get(rel);
      if (local !== undefined && local !== baseHashes.get(rel)) continue;
      if (!isDamagedCopy(rel, content)) writeAtomic(path.join(repoRoot, rel), content);
    }
  });
};

/** The state files of one commit. `-z`: without it git quotes a name that is not plain ASCII. */
const treeEntries = (repoRoot: string, tip: string): TreeEntry[] =>
  git(repoRoot, ['ls-tree', '-r', '-z', tip, '--', STATE_DIR])
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf('\t');
      return { hash: entry.slice(0, tab).split(' ')[2]!, rel: entry.slice(tab + 1) };
    });

/** The blob hash of each file, in order, written to the object store. */
const hashFiles = (repoRoot: string, files: string[]): string[] => {
  if (files.length === 0) return [];
  // One git process for every file: a spawn per file costs ~3 ms, paid at every turn end.
  const hashes = git(repoRoot, ['hash-object', '-w', '--stdin-paths'], undefined, `${files.join('\n')}\n`).split('\n');
  if (hashes.length !== files.length) throw new Error(`git hash-object returned ${hashes.length} hashes for ${files.length} state files`);
  return hashes;
};

/** Repo-relative POSIX paths of every state file under `.blackhole/`, sorted. */
export const listStateFiles = (repoRoot: string): string[] => {
  const out: string[] = [];
  const walk = (rel: string) => {
    const abs = path.join(repoRoot, rel);
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (isExcludedDir(rel, entry.name)) continue;
        walk(childRel);
      } else if (entry.isFile() && !isExcludedFile(rel, entry.name)) {
        out.push(childRel);
      }
    }
  };
  if (fs.existsSync(path.join(repoRoot, STATE_DIR))) walk(STATE_DIR);
  return out.sort();
};

// git translates its messages under the user's locale (LANGUAGE, LC_ALL, LANG), and the fetch
// below reports an absent branch in words that are matched, and its refusals are shown as they are: run it in the C locale.
const cLocaleEnv = (): NodeJS.ProcessEnv => ({ ...process.env, LC_ALL: 'C' });

/** The state branch tip on the remote, fetched into the local tracking ref, or null when absent. */
export const fetchStateTip = (repoRoot: string, remote = 'origin'): string | null => {
  const ref = `refs/remotes/${remote}/${STATE_BRANCH}`;
  const result = spawnSync('git', ['fetch', '--quiet', remote, `+refs/heads/${STATE_BRANCH}:${ref}`], {
    cwd: repoRoot,
    encoding: 'utf-8',
    env: gitNoPromptEnv(cLocaleEnv()),
    timeout: GIT_NETWORK_TIMEOUT_MS,
    maxBuffer: FORGE_CLI_MAX_BUFFER,
  });
  if (result.error) throw new Error(`git fetch ${STATE_BRANCH}: ${result.error.message}`);
  if (result.status !== 0) {
    if (/couldn't find remote ref/i.test(result.stderr)) return null;
    throw new Error(`git fetch ${STATE_BRANCH}: ${result.stderr.trim()}`);
  }
  return git(repoRoot, ['rev-parse', ref]);
};

export type PushResult = { status: 'pushed' | 'unchanged' | 'empty'; commit: string | null; files: number };

export type PushOptions = {
  /** Maximum retry attempts after a lost push race (default: 3). */
  maxRetries?: number;
  /** Test hook invoked right before each `git push` attempt (0-indexed). */
  onBeforePush?: (attempt: number) => void;
};

type TreeEntry = { hash: string; rel: string };

const writeTree = (repoRoot: string, entries: TreeEntry[]): string => {
  const indexFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-state-')), 'index');
  try {
    const env = { GIT_INDEX_FILE: indexFile };
    const lines = entries.map(({ hash, rel }) => `100644 ${hash}\t${rel}\n`);
    git(repoRoot, ['update-index', '--add', '--index-info'], env, lines.join(''));
    return git(repoRoot, ['write-tree'], env);
  } finally {
    fs.rmSync(path.dirname(indexFile), { recursive: true, force: true });
  }
};

const buildStateTree = (repoRoot: string, files: string[]): string =>
  writeTree(repoRoot, hashFiles(repoRoot, files).map((hash, i) => ({ hash, rel: files[i]! })));

const damagedFiles = (repoRoot: string, tip: string): string[] =>
  treeEntries(repoRoot, tip).flatMap(({ rel }) => (MERGED_JSON_FILES.includes(rel) && isMalformedJson(blobContent(repoRoot, `${tip}:${rel}`)) ? [rel] : []));

/**
 * Records what this disk now shares with the branch: `tip`, or, when files on it are damaged, a local commit that
 * holds instead the copy of each that the disk did take in, on the commit `takenFrom` names. With the damaged tip
 * as the base, the next merge could not tell an entry this disk is behind on from one it changed or deleted.
 */
const recordBase = (repoRoot: string, tip: string, damaged: string[], takenFrom: (rel: string) => string | null): string => {
  let base = tip;
  if (damaged.length > 0) {
    const taken = damaged.flatMap((rel) => {
      const from = takenFrom(rel);
      return from ? treeEntries(repoRoot, from).filter((e) => e.rel === rel) : [];
    });
    const tree = writeTree(repoRoot, [...treeEntries(repoRoot, tip).filter(({ rel }) => !damaged.includes(rel)), ...taken]);
    // The identity is given here because a pull must work where none is configured.
    base = git(repoRoot, ['-c', 'user.name=blackhole', '-c', 'user.email=blackhole@localhost', 'commit-tree', tree, '-m', 'merge base']);
  }
  writeBaseTip(repoRoot, base);
  return base;
};

const lastParsingTip = (repoRoot: string, tip: string, rel: string): string | null =>
  git(repoRoot, ['rev-list', tip, '--', rel])
    .split('\n')
    .filter(Boolean)
    .find((commit) => treeEntries(repoRoot, commit).some((e) => e.rel === rel) && !isMalformedJson(blobContent(repoRoot, `${commit}:${rel}`))) ?? null;

/**
 * Refuses a state file that would publish damage over the branch: one that does not parse, or a queue
 * or ledger emptied while `parent` still holds entries. A malformed copy on `parent` is no bar to a local
 * one, which `mergeLocalWithRemote` joined with the last good copy, but with none here the push would drop the file, so it is refused too.
 */
const refuseDamagedState = (repoRoot: string, parent: string | null): void => {
  const entityKeys: Record<string, 'issues' | 'findings'> = { [QUEUE_STATE_FILE]: 'issues', [LEDGER_STATE_FILE]: 'findings' };
  for (const rel of MERGED_JSON_FILES) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      // `restoreMergedFiles` brought back every parsable copy, so one still missing is damaged on `parent`.
      if (!parent || !treeEntries(repoRoot, parent).some((e) => e.rel === rel)) continue;
      const good = lastParsingTip(repoRoot, parent, rel);
      const repair = good ? `restore it with \`git show ${good}:${rel} > ${rel}\`` : 'write it again';
      throw new Error(`refusing to push: ${rel} is missing here and malformed on ${STATE_BRANCH}; ${repair}`);
    }
    let local: unknown;
    try {
      local = readJsonFile(abs, rel);
    } catch (err) {
      throw new Error(`refusing to push malformed local ${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const entityKey = entityKeys[rel];
    if (!entityKey || !parent || countObjEntities(local, entityKey) > 0) continue;
    const spec = `${parent}:${rel}`;
    if (!treeEntries(repoRoot, parent).some((e) => e.rel === rel)) continue;
    const content = blobContent(repoRoot, spec);
    const held = isMalformedJson(content) ? 0 : countObjEntities(JSON.parse(content.toString('utf-8')), entityKey);
    if (held > 0) throw new Error(`refusing to push ${rel}: ${entityKey} count would collapse to zero (was ${held} on ${STATE_BRANCH})`);
  }
};

/**
 * Commits the current state files on top of the remote tip and pushes them (fast-forward only).
 * When the remote tip has moved since the last pull/push or while a `git push` was
 * being refused, fetches the latest remote tip, runs a deterministic entity-level JSON merge
 * for `.blackhole/queue.json`, `.blackhole/findings-ledger.json` and the two decision files, validates the queue and ledger
 * with `state-write-guard.ts`, takes the other files changed only on the remote, and retries up to `maxRetries` (default 3) times.
 */
export const pushState = (
  repoRoot: string,
  message: string,
  remote = 'origin',
  options: PushOptions = {},
): PushResult => {
  const initialFiles = listStateFiles(repoRoot);
  if (initialFiles.length === 0) return { status: 'empty', commit: null, files: 0 };

  const maxRetries = options.maxRetries ?? DEFAULT_MAX_PUSH_RETRIES;
  let baseTip = readBaseTip(repoRoot);
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const parent = fetchStateTip(repoRoot, remote);
    // With no recorded base (a worktree that never ran pullState) the remote is assumed to hold
    // state this one has not seen, so merge rather than overwrite it.
    const diverged = parent !== null && (attempt > 0 || baseTip === null || parent !== baseTip);
    if (parent) {
      refuseSymlinkedState(repoRoot, parent);
      restoreMergedFiles(repoRoot, parent);
    }
    if (diverged && parent) {
      mergeLocalWithRemote(repoRoot, baseTip, parent);
      // Recorded before the push: the disk now holds the remote's changes, and if this push fails the
      // next one must not read them as local edits.
      baseTip = recordBase(repoRoot, parent, damagedFiles(repoRoot, parent), (rel) => lastParsingTip(repoRoot, parent, rel));
    }

    refuseDamagedState(repoRoot, parent);
    const files = listStateFiles(repoRoot);
    const tree = buildStateTree(repoRoot, files);
    if (parent && git(repoRoot, ['rev-parse', `${parent}^{tree}`]) === tree) {
      writeBaseTip(repoRoot, parent);
      return { status: 'unchanged', commit: parent, files: files.length };
    }

    const commit = git(repoRoot, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message]);
    options.onBeforePush?.(attempt);

    const push = spawnSync('git', ['push', '--quiet', remote, `${commit}:refs/heads/${STATE_BRANCH}`], {
      cwd: repoRoot,
      encoding: 'utf-8',
      env: gitNoPromptEnv(cLocaleEnv()),
      timeout: GIT_NETWORK_TIMEOUT_MS,
      maxBuffer: FORGE_CLI_MAX_BUFFER,
    });
    if (push.error) throw new Error(`git push ${STATE_BRANCH}: ${push.error.message}`);
    if (push.status === 0) {
      git(repoRoot, ['update-ref', `refs/remotes/${remote}/${STATE_BRANCH}`, commit]);
      writeBaseTip(repoRoot, commit);
      return { status: 'pushed', commit, files: files.length };
    }

    const stderr = push.stderr.trim();
    // A refusal is a lost race only when the branch moved since it was read, or another push holds its lock; the server
    // words the former in several ways.
    const isLocked = REF_LOCK_RE.test(stderr);
    if (!isLocked && fetchStateTip(repoRoot, remote) === parent) {
      throw new Error(`git push --quiet ${remote} ${commit}:refs/heads/${STATE_BRANCH}: ${stderr}`);
    }
    lastError = new Error(`git push ${STATE_BRANCH} rejected after ${attempt + 1} attempt(s): ${stderr}`);
    if (isLocked && attempt < maxRetries) Bun.sleepSync(REF_LOCK_WAIT_MS * 2 ** attempt);
  }

  throw lastError ?? new Error(`git push ${STATE_BRANCH} failed after ${maxRetries} retries`);
};

/** A state file the tip holds malformed, with the newest commit where it parses, if any. */
export type MalformedBlob = { rel: string; goodTip: string | null };

export type PullResult =
  | { status: 'absent' }
  | { status: 'restored'; commit: string; written: string[]; unchanged: number; malformed?: MalformedBlob[] }
  | { status: 'conflict'; commit: string; differing: string[] };

/**
 * Restores state files from the remote tip. A local file that differs from the branch is never
 * overwritten unless `force` is set: the disk may hold newer state than the last push. A malformed
 * JSON state file on the tip is never installed, forced or not; it is returned in `malformed`, and the
 * next push merges the local copy with the last good one and publishes the result.
 */
export const pullState = (repoRoot: string, options: { force?: boolean; remote?: string } = {}): PullResult => {
  const tip = fetchStateTip(repoRoot, options.remote ?? 'origin');
  if (!tip) return { status: 'absent' };

  // The tip is immutable, so its files are read in one batch before taking the lock.
  const entries = treeEntries(repoRoot, tip);
  const contents = readBlobs(repoRoot, entries.map(({ rel }) => `${tip}:${rel}`));
  const remote = entries.map(({ rel }, i) => ({ rel, content: contents[i]! }));
  const logRel = `${STATE_DIR}/${DECISIONS_LOG}`;
  // Local lines of the append-only log survive every pull, so a longer log is never a conflict.
  const kept = (rel: string, content: Buffer): Buffer => {
    const abs = path.join(repoRoot, rel);
    return rel === logRel && fs.existsSync(abs) ? Buffer.from(mergeAppendOnlyLog(fs.readFileSync(abs, 'utf-8'), content.toString('utf-8'))) : content;
  };
  // The disk is compared and written as one step against the writers of the decision files.
  return withDecisionsLock(path.join(repoRoot, STATE_DIR), (): PullResult => {
    const read = remote.map(({ rel, content }) => ({ rel, content: kept(rel, content) }));
    const unusable = new Set(read.filter(({ rel, content }) => isDamagedCopy(rel, content)).map(({ rel }) => rel));
    const blobs = read.filter(({ rel }) => !unusable.has(rel));
    const differing = blobs
      .filter(({ rel, content }) => {
        if (rel === logRel) return false;
        const abs = path.join(repoRoot, rel);
        return fs.existsSync(abs) && !fs.readFileSync(abs).equals(content);
      })
      .map(({ rel }) => rel);
    if (differing.length > 0 && !options.force) return { status: 'conflict', commit: tip, differing };

    const written: string[] = [];
    for (const { rel, content } of blobs) {
      const abs = path.join(repoRoot, rel);
      if (fs.existsSync(abs) && fs.readFileSync(abs).equals(content)) continue;
      writeAtomic(abs, content);
      written.push(rel);
    }
    const previous = readBaseTip(repoRoot);
    recordBase(repoRoot, tip, [...unusable], () => previous);
    const malformed = [...unusable].map((rel) => ({ rel, goodTip: lastParsingTip(repoRoot, tip, rel) }));
    return { status: 'restored', commit: tip, written, unchanged: blobs.length - written.length, ...(malformed.length ? { malformed } : {}) };
  });
};

const blobContent = (repoRoot: string, spec: string): Buffer => {
  const result = spawnSync('git', ['cat-file', 'blob', spec], { cwd: repoRoot, maxBuffer: FORGE_CLI_MAX_BUFFER });
  // Output past the buffer is cut off with status 0 and `error` set: never return the partial blob.
  if (result.error) throw new Error(`git cat-file ${spec}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`git cat-file ${spec}: ${result.stderr.toString().trim()}`);
  return result.stdout;
};

/**
 * Reads git blobs in a single `git cat-file --batch` invocation, returning raw `Buffer` contents
 * in the same order as `specs`.
 */
export const readBlobs = (repoRoot: string, specs: readonly string[]): Buffer[] => {
  if (specs.length === 0) return [];
  for (const spec of specs) {
    if (spec.includes('\n') || spec.includes('\r')) {
      throw new Error(`git cat-file --batch: spec contains newline: ${JSON.stringify(spec)}`);
    }
  }
  const result = spawnSync('git', ['cat-file', '--batch'], {
    cwd: repoRoot,
    input: Buffer.from(`${specs.join('\n')}\n`, 'utf-8'),
    maxBuffer: FORGE_CLI_MAX_BUFFER,
  });
  // Output past the buffer is cut off with status 0 and `error` set: never return partial blobs.
  if (result.error) throw new Error(`git cat-file --batch: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`git cat-file --batch: ${result.stderr.toString().trim()}`);

  const stdout = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? '');
  const blobs: Buffer[] = [];
  let offset = 0;

  for (const spec of specs) {
    const headerEnd = stdout.indexOf(0x0a, offset);
    if (headerEnd === -1) {
      throw new Error(`git cat-file --batch: ${spec}: unexpected end of output reading header`);
    }
    const header = stdout.subarray(offset, headerEnd).toString('utf-8');
    offset = headerEnd + 1;

    if (header === `${spec} missing`) {
      throw new Error(`git cat-file --batch: ${spec}: missing`);
    }
    const match = /^([0-9a-f]+) (\S+) (\d+)$/.exec(header);
    if (!match) {
      throw new Error(`git cat-file --batch: ${spec}: unexpected header ${JSON.stringify(header)}`);
    }
    const [, , type, sizeStr] = match;
    if (type !== 'blob') {
      throw new Error(`git cat-file --batch: ${spec}: expected blob, got ${type}`);
    }
    const size = Number(sizeStr);
    if (!Number.isSafeInteger(size) || size < 0 || offset + size + 1 > stdout.length) {
      throw new Error(`git cat-file --batch: ${spec}: truncated output (expected ${size} bytes)`);
    }
    if (stdout[offset + size] !== 0x0a) {
      throw new Error(`git cat-file --batch: ${spec}: missing trailing newline after blob payload`);
    }
    blobs.push(Buffer.from(stdout.subarray(offset, offset + size)));
    offset += size + 1;
  }

  if (offset !== stdout.length) {
    throw new Error(`git cat-file --batch: unexpected trailing bytes (${stdout.length - offset} unread)`);
  }
  return blobs;
};
