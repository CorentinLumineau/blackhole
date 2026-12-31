import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'util';
import { readJsonFile } from './fs.ts';
import { parseFlags } from './argv-flags.ts';
import { GIT_REPO_ENV_VARS } from './git-env-guard.ts';
import { INITIATIVE_STATUSES, isActiveHoldNote, MILESTONE_STATUSES, NEEDS_CHEF_LABEL, QUEUE_PHASES, QUEUE_STATUSES } from './campaign-status/queue.ts';
import { logQueueDecisions, logRefusals } from './decision-events.ts';
import { drainError } from './drain-shape.ts';
import { briefError } from './initiative-brief.ts';
import { stopRulesError } from './stop-rules.ts';
import { isOutcomeReasonMissing, LEDGER_STATUSES, VERIFICATION_MODES } from './worker-json/constants.ts';
import { RECEIPT_FILE, readReceiptFile, receiptHolds, unitKeys } from './wave-receipt.ts';
import type { Receipt } from './wave-plan.ts';
import type { QueueJson } from './campaign-status/types.ts';
import { ledgerIdKey, ledgerIdNum } from './ledger-id.ts';
import { queueRefusals, type Refusal } from './lifecycle.ts';
import { checkStateWrite, detectStateKind } from './repo-state-kind.ts';

// Issue #489 — the write-protocol guard `blackhole-state.md` § Write protocol prescribes before
// every atomic install of a `.tmp` file over `queue.json`/`findings-ledger.json`. Replaces the
// bare `jq empty <file>` guard, which exits 0 on a zero-byte file: it detects malformed JSON,
// not *absent* JSON. A heredoc-authored `jq` program that failed to compile left a 0-byte `.tmp`
// file (shell redirects truncate before the command runs); `jq empty` passed it, and the
// campaign's entire `queue.json` (98 issue entries) was silently overwritten. This is the SSOT
// both the protocol doc and any script call site reference (V-INT-02, one definition).

export type StateWriteGuardResult = { ok: true } | { ok: false; reason: string; /** Set when the lifecycle does not declare a move the write makes. */ refusals?: Refusal[] };

export type StateWriteGuardParams = {
  /** The `.tmp` file about to be installed over `livePath`. */
  tmpPath: string;
  /** The live file `tmpPath` would replace, or `null`/a non-existent path for a first write. */
  livePath: string | null;
  /** Top-level key whose entries are counted — `issues` for queue.json, `findings` for the ledger. */
  entityKey: string;
  /** Explicit escape hatch for a legitimate shrink (an issue removed, a ledger rotated to
   *  archive/). Widens the non-regression check to allow a smaller-but-non-zero count; it never
   *  waives the zero-entity refusal below — a declared shrink is not a declared wipe. */
  allowShrink?: boolean;
  /** Set for a merge of two copies of the state, which can cross several declared edges at once and carries stamps
   *  that older receipts authorized: neither the transition table nor the wave receipt is judged. */
  allowJumps?: boolean;
};

type ContainerKind = 'array' | 'object';

const containerKind = (parsed: unknown, entityKey: string): ContainerKind | null => {
  if (typeof parsed !== 'object' || parsed === null || !(entityKey in parsed)) return null;
  const value = (parsed as Record<string, unknown>)[entityKey];
  if (Array.isArray(value)) return 'array';
  return typeof value === 'object' && value !== null ? 'object' : null;
};

const countEntities = (parsed: unknown, entityKey: string): number | null => {
  const kind = containerKind(parsed, entityKey);
  if (kind === null) return null;
  const value = (parsed as Record<string, unknown>)[entityKey] as object;
  return kind === 'array' ? (value as unknown[]).length : Object.keys(value).length;
};

// queue.json's entity key. Its entries carry the `status`/`phase` enums of `QUEUE_STATUSES` /
// `QUEUE_PHASES`; the ledger's `findings` carry the `LEDGER_STATUSES` status enum, checked by
// `ledgerEnumError`, and a `verification_mode` in `VERIFICATION_MODES`, checked by
// `ledgerVerificationModeError`.
const QUEUE_ENTITY_KEY = 'issues';
const LEDGER_ENTITY_KEY = 'findings';

const LEDGER_MIGRATE_REMEDY =
  'Legacy values are rewritten by scripts/migrate-ledger-schema.ts in the blackhole plugin (pass --ledger <abs path> for consumer ledgers)';

// The remedy for a queue written before the enums were enforced: legacy values (`done`,
// `in-review`, `excluded`, phase `loop`) have a documented mapping in `scripts/queue-migrate.ts`.
const QUEUE_MIGRATE_REMEDY =
  'Legacy values are migrated by scripts/queue-migrate.ts in the blackhole plugin (dry run by default, --apply to write; queue-dag.md § Legacy values)';

/** The first `issues` object key that is not a positive issue number, as a refusal reason. */
const queueKeyError = (entries: unknown): string | null => {
  if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) return null;
  const bad = Object.keys(entries).find((key) => !/^[1-9]\d*$/.test(key));
  return bad === undefined ? null : `queue key ${JSON.stringify(bad)} is not an issue number (positive integer)`;
};

/** The first queue entry whose `status` or `phase` is present but undocumented, as a refusal reason. */
const queueEnumError = (entries: unknown): string | null => {
  if (typeof entries !== 'object' || entries === null) return null;
  const fields: Array<[string, readonly string[]]> = [
    ['status', QUEUE_STATUSES],
    ['phase', QUEUE_PHASES],
  ];
  for (const [num, entry] of Object.entries(entries)) {
    if (typeof entry !== 'object' || entry === null) continue;
    for (const [field, allowed] of fields) {
      const value = (entry as Record<string, unknown>)[field];
      if (value === undefined || (typeof value === 'string' && allowed.includes(value))) continue;
      return `queue entry #${num} has ${field} ${JSON.stringify(value)} — valid values: ${allowed.join(', ')}. ${QUEUE_MIGRATE_REMEDY}`;
    }
  }
  return null;
};

/** The first entry that waits for the owner to accept its issue (`author-trust.ts`) and could run all the same, as a refusal reason. */
const acceptanceError = (entries: unknown): string | null => {
  for (const [num, raw] of Object.entries(asRecord(entries) ?? {})) {
    const entry = asRecord(raw);
    if (entry?.awaiting_acceptance !== true) continue;
    const runs = entry.dispatch ? 'has a dispatch stamp' : entry.status === 'ready' || entry.status === 'in-flight' ? `is ${entry.status}` : null;
    if (runs) return `queue entry #${num} ${runs} while its issue waits for the owner to accept it: only the forge sync clears awaiting_acceptance (trusted-authors.md)`;
  }
  return null;
};

export const GROUP_FIELDS = ['group_id', 'group_lead', 'group_members'] as const;

/**
 * The first queue entry whose grouping fields are incoherent, as a refusal reason. Judged on the written
 * queue, never on what changed: an entry that carries any group field, changed or not, and every member it
 * names must agree. Coherent: all three fields or none; a string `group_id`; two or more unique
 * positive-integer members, the entry itself and the lead among them; every member present with the same `group_id`,
 * `group_lead` and `group_members`. An entry with no group fields is judged only through the members that
 * name it, so a member that lost its fields, or a group dissolved on one side, is refused.
 */
export const groupError = (entries: unknown): string | null => {
  const queue = asRecord(entries);
  if (!queue) return null;
  for (const [num, raw] of Object.entries(queue)) {
    const entry = asRecord(raw);
    if (!entry || GROUP_FIELDS.every((f) => entry[f] === undefined)) continue;
    const fail = (why: string) => `queue entry #${num} has an incoherent group: ${why}`;
    const missing = GROUP_FIELDS.filter((f) => entry[f] === undefined);
    if (missing.length) return fail(`${missing.join(', ')} absent while the other group fields are set`);
    const { group_id: id, group_lead: lead, group_members: members } = entry;
    if (typeof id !== 'string' || id === '') return fail('group_id is not a non-empty string');
    if (!Array.isArray(members) || !members.every((m) => Number.isInteger(m) && (m as number) > 0)) return fail('group_members is not an array of positive issue numbers');
    if (new Set(members).size !== members.length) return fail('group_members has a duplicate');
    if (members.length < 2) return fail('a group has 2 or more members; a singleton carries no group fields');
    if (!members.includes(lead)) return fail(`group_lead ${JSON.stringify(lead)} is not in group_members`);
    if (!/^[1-9]\d*$/.test(num) || !members.includes(Number(num))) return fail(`entry #${num} is not in group_members`);
    for (const m of members as number[]) {
      const other = asRecord(queue[String(m)]);
      if (!other) return fail(`member #${m} is not in the queue`);
      if (other.group_id !== id) return fail(`member #${m} carries group_id ${JSON.stringify(other.group_id)}, not ${JSON.stringify(id)}`);
      if (!isDeepStrictEqual(other.group_lead, lead) || !isDeepStrictEqual(other.group_members, members)) {
        return fail(`member #${m} carries group_lead ${JSON.stringify(other.group_lead)} / group_members ${JSON.stringify(other.group_members)} that differ from #${num}'s`);
      }
    }
  }
  return null;
};

const isPositiveInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v !== '';

const isTimestamp = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/** The first malformed stop-rule field of an initiative (`stop-rules.ts`), as a refusal reason. */
const pauseError = (ini: Record<string, unknown>): string | null => {
  const badRules = ini.stop_rules === undefined ? null : stopRulesError(ini.stop_rules);
  if (badRules) return badRules;
  if (ini.status === 'paused' ? !isNonEmptyString(ini.pause_reason) : ini.pause_reason !== undefined) return 'pause_reason is not a non-empty string exactly while status is paused';
  if (ini.resumed_at !== undefined && !isTimestamp(ini.resumed_at)) return 'resumed_at is not a timestamp';
  const failed = ini.failed_prs;
  if (failed !== undefined && !(Array.isArray(failed) && failed.every((f) => isPositiveInt(asRecord(f)?.pr) && isTimestamp(asRecord(f)?.at)))) return 'failed_prs is not a list of {pr, at}';
  return null;
};

/** The first initiative milestone that is malformed, as a refusal reason. */
const milestoneShapeError = (name: string, raw: unknown, index: number, seen: Set<string>): string | null => {
  const m = asRecord(raw);
  if (!m) return `initiative ${JSON.stringify(name)} milestone #${index + 1} is not an object`;
  if (!isNonEmptyString(m.id)) return `initiative ${JSON.stringify(name)} milestone #${index + 1} id is not a non-empty string`;
  const at = `initiative ${JSON.stringify(name)} milestone ${JSON.stringify(m.id)}`;
  if (seen.has(m.id)) return `${at} id is duplicated`;
  seen.add(m.id);
  if (typeof m.status !== 'string' || !MILESTONE_STATUSES.includes(m.status)) return `${at} status ${JSON.stringify(m.status)} — valid values: ${MILESTONE_STATUSES.join(', ')}`;
  if (!Array.isArray(m.issues) || m.issues.length === 0) return `${at} issues is not a non-empty array`;
  if (!m.issues.every(isPositiveInt)) return `${at} issues has a non-positive-integer entry`;
  if (new Set(m.issues).size !== m.issues.length) return `${at} issues has a duplicate`;
  if (m.touch_paths !== undefined && !(Array.isArray(m.touch_paths) && m.touch_paths.every((p) => typeof p === 'string'))) return `${at} touch_paths is not an array of strings`;
  if (m.pr !== undefined && m.pr !== null && !isPositiveInt(m.pr)) return `${at} pr is not a positive integer or null`;
  if (m.depends_on !== undefined && !(Array.isArray(m.depends_on) && m.depends_on.every(isNonEmptyString))) return `${at} depends_on is not an array of milestone ids`;
  const badDrain = m.drain === undefined ? null : drainError(m.drain);
  if (badDrain) return `${at} ${badDrain}`;
  return null;
};

/** The first `depends_on` edge of `milestones` that names an unknown milestone or itself, or a cycle, as a reason. */
export const dependencyError = (milestones: Array<Record<string, unknown>>): string | null => {
  const edges = new Map<string, string[]>(milestones.map((m) => [m.id as string, (m.depends_on as string[] | undefined) ?? []]));
  for (const [id, deps] of edges) {
    for (const dep of deps) {
      if (dep === id) return `milestone ${JSON.stringify(id)} depends_on names itself`;
      if (!edges.has(dep)) return `milestone ${JSON.stringify(id)} depends_on names unknown milestone ${JSON.stringify(dep)}`;
    }
  }
  const state = new Map<string, 'open' | 'done'>();
  const cyclic = (id: string): boolean => {
    if (state.get(id) === 'done') return false;
    if (state.get(id) === 'open') return true;
    state.set(id, 'open');
    const found = (edges.get(id) ?? []).some(cyclic);
    state.set(id, 'done');
    return found;
  };
  return [...edges.keys()].some(cyclic) ? 'has a depends_on cycle' : null;
};

const milestoneGraphError = (name: string, milestones: Array<Record<string, unknown>>): string | null => {
  const reason = dependencyError(milestones);
  return reason && `initiative ${JSON.stringify(name)} ${reason}`;
};

/**
 * The first incoherence of the optional root-level `initiatives` section and of the entries' `initiative` /
 * `milestone_id` fields, as a refusal reason. Judged on the written queue, never on what changed, like `groupError`.
 * A queue with neither the section nor the fields is untouched. An entry carries both fields or neither, and both must
 * resolve to a milestone that lists the issue. The reverse is not judged: a milestone may list an issue that is absent
 * from the queue or not yet claimed, and an issue may be listed by several milestones of one initiative.
 */
export const initiativeError = (queueRoot: Record<string, unknown>): string | null => {
  const section = queueRoot.initiatives;
  const initiatives = new Map<string, Array<Record<string, unknown>>>();
  if (section !== undefined) {
    const all = asRecord(section);
    if (!all) return 'initiatives is not an object';
    for (const [name, raw] of Object.entries(all)) {
      const ini = asRecord(raw);
      if (!ini) return `initiative ${JSON.stringify(name)} is not an object`;
      if (!isNonEmptyString(ini.topic)) return `initiative ${JSON.stringify(name)} topic is not a non-empty string`;
      if (typeof ini.status !== 'string' || !INITIATIVE_STATUSES.includes(ini.status)) return `initiative ${JSON.stringify(name)} status ${JSON.stringify(ini.status)} — valid values: ${INITIATIVE_STATUSES.join(', ')}`;
      if (ini.plan_file !== undefined && !isNonEmptyString(ini.plan_file)) return `initiative ${JSON.stringify(name)} plan_file is not a non-empty string`;
      const badBrief = ini.brief === undefined ? null : briefError(ini.brief);
      if (badBrief) return `initiative ${JSON.stringify(name)} ${badBrief}`;
      if (ini.perpetual !== undefined && ini.perpetual !== true) return `initiative ${JSON.stringify(name)} perpetual is not true; leave it out instead`;
      const badPause = pauseError(ini);
      if (badPause) return `initiative ${JSON.stringify(name)} ${badPause}`;
      if (!Array.isArray(ini.milestones) || ini.milestones.length === 0) return `initiative ${JSON.stringify(name)} milestones is not a non-empty array`;
      const seen = new Set<string>();
      for (const [i, m] of ini.milestones.entries()) {
        const bad = milestoneShapeError(name, m, i, seen);
        if (bad) return bad;
      }
      const graph = milestoneGraphError(name, ini.milestones as Array<Record<string, unknown>>);
      if (graph) return graph;
      initiatives.set(name, ini.milestones as Array<Record<string, unknown>>);
    }
  }
  for (const [num, raw] of Object.entries(asRecord(queueRoot.issues) ?? {})) {
    const entry = asRecord(raw);
    if (!entry || (entry.initiative === undefined && entry.milestone_id === undefined)) continue;
    const fail = (why: string) => `queue entry #${num} ${why}`;
    if (entry.milestone_id === undefined) return fail('has initiative without milestone_id');
    if (entry.initiative === undefined) return fail('has milestone_id without initiative');
    if (section === undefined) return fail(`names initiative ${JSON.stringify(entry.initiative)} but the queue has no initiatives section`);
    const milestones = typeof entry.initiative === 'string' ? initiatives.get(entry.initiative) : undefined;
    if (!milestones) return fail(`names unknown initiative ${JSON.stringify(entry.initiative)}`);
    const milestone = milestones.find((m) => m.id === entry.milestone_id);
    if (!milestone) return fail(`names unknown milestone ${JSON.stringify(entry.milestone_id)} of initiative ${JSON.stringify(entry.initiative)}`);
    if (!(milestone.issues as number[]).includes(Number(num))) return fail(`is not listed by milestone ${JSON.stringify(entry.milestone_id)} of initiative ${JSON.stringify(entry.initiative)}`);
  }
  return null;
};

/** The live ledger rows keyed by `id`; empty when `live` is not an array. */
const liveRowsById = (live: unknown): Map<unknown, Record<string, unknown>> => {
  const rows = new Map<unknown, Record<string, unknown>>();
  if (Array.isArray(live)) {
    for (const row of live) {
      if (typeof row === 'object' && row !== null) rows.set((row as Record<string, unknown>).id, row as Record<string, unknown>);
    }
  }
  return rows;
};

/** The first ledger row whose `status` is out of enum and new or changed against the live row
 *  with the same `id`, as a refusal reason. An unchanged out-of-enum row passes, so a ledger
 *  holding legacy values stays writable and migratable. */
const ledgerEnumError = (candidate: unknown, live: unknown): string | null => {
  if (!Array.isArray(candidate)) return null;
  const liveRows = liveRowsById(live);
  for (const row of candidate) {
    if (typeof row !== 'object' || row === null) continue;
    const { id, status } = row as Record<string, unknown>;
    if (status === undefined || (typeof status === 'string' && (LEDGER_STATUSES as readonly string[]).includes(status))) continue;
    const prev = liveRows.get(id);
    if (prev && Object.is(prev.status, status)) continue;
    return `ledger entry ${String(id)} has status ${JSON.stringify(status)} — valid values: ${LEDGER_STATUSES.join(', ')}. ${LEDGER_MIGRATE_REMEDY}`;
  }
  return null;
};

/** The first ledger row whose `verification_mode` is present, outside `VERIFICATION_MODES` and new or
 *  changed against the live row with the same `id`, as a refusal reason. An absent key never drifts
 *  and an unchanged legacy value passes, so the ledger stays writable and migratable. */
const ledgerVerificationModeError = (candidate: unknown, live: unknown): string | null => {
  if (!Array.isArray(candidate)) return null;
  const liveRows = liveRowsById(live);
  for (const row of candidate) {
    if (typeof row !== 'object' || row === null || !('verification_mode' in row)) continue;
    const { id, verification_mode: mode } = row as Record<string, unknown>;
    if (typeof mode === 'string' && (VERIFICATION_MODES as readonly string[]).includes(mode)) continue;
    const prev = liveRows.get(id);
    if (prev && Object.is(prev.verification_mode, mode)) continue;
    return `ledger entry ${String(id)} has verification_mode ${JSON.stringify(mode)} — valid values: ${VERIFICATION_MODES.join(', ')}. ${LEDGER_MIGRATE_REMEDY}`;
  }
  return null;
};

/** The first ledger row with an outcome status and no valid one-line `reason` that is new or changed
 *  (status or reason) against the live row with the same `id`, as a refusal reason. An unchanged
 *  legacy reasonless row passes, so the ledger stays writable. */
const ledgerReasonError = (candidate: unknown, live: unknown): string | null => {
  if (!Array.isArray(candidate)) return null;
  const liveRows = liveRowsById(live);
  for (const row of candidate) {
    if (typeof row !== 'object' || row === null) continue;
    const { id, status, reason } = row as Record<string, unknown>;
    if (!isOutcomeReasonMissing(row)) continue;
    const prev = liveRows.get(id);
    if (prev && Object.is(prev.status, status) && Object.is(prev.reason, reason)) continue;
    return `ledger entry ${String(id)} has status ${JSON.stringify(status)} which requires a non-empty single-line reason; add a one-line "reason" to the row.`;
  }
  return null;
};

const rowsOf = (container: unknown, key: string): unknown[] => {
  const rows = asRecord(container)?.[key];
  return Array.isArray(rows) ? rows : [];
};

const countIds = (list: unknown[], keyOf: (row: unknown) => string | undefined): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const row of list) {
    const key = keyOf(row);
    if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
};

/** The first id that more rows hold than in the live ledger, and by how many rows. */
const addedDuplicate = (counts: Map<string, number>, liveCounts: Map<string, number>): [string, number] | undefined =>
  [...counts].find(([key, n]) => n > 1 && n > (liveCounts.get(key) ?? 0));

/** Ledger ids a write adds or reuses, as a refusal reason: an id held by more rows than in the live
 *  ledger, or a row the live ledger lacks whose `F-NNNNN` number is not below `next_id`. Rows already
 *  live are never judged, so a legacy ledger with duplicate ids or a lagging `next_id` stays writable. */
const ledgerIdError = (candidate: unknown, live: unknown): string | null => {
  const keyOf = (row: unknown): string | undefined => ledgerIdKey(asRecord(row)?.id);
  const tmpRows = rowsOf(candidate, LEDGER_ENTITY_KEY);
  const liveCounts = countIds(rowsOf(live, LEDGER_ENTITY_KEY), keyOf);
  const maxNum = Math.max(0, ...tmpRows.map((r) => ledgerIdNum(asRecord(r)?.id) ?? 0));
  const remedy = `number new rows from next_id and set next_id to the highest id + 1 (${maxNum + 1})`;
  const duplicate = addedDuplicate(countIds(tmpRows, keyOf), liveCounts);
  if (duplicate) return `ledger id ${duplicate[0]} is held by ${duplicate[1]} rows — ${remedy}.`;
  const nextId = asRecord(candidate)?.next_id;
  if (typeof nextId !== 'number') return null;
  for (const row of tmpRows) {
    const key = keyOf(row);
    const num = ledgerIdNum(asRecord(row)?.id);
    if (key === undefined || num === null || liveCounts.has(key) || num < nextId) continue;
    return `new ledger row ${String(asRecord(row)?.id)} is not below next_id ${nextId} — ${remedy}.`;
  }
  return null;
};

/** The same duplicate rule for `routing_decisions`. A `live` of null judges every row, which `main` prints as a warning when there is no live file. */
const routingIdError = (candidate: unknown, live: unknown): string | null => {
  const keyOf = (row: unknown): string | undefined => {
    const id = asRecord(row)?.id;
    return ledgerIdKey(typeof id === 'string' ? id.trim().replace(/^R-(?=\d+$)/i, '') : id);
  };
  const counts = countIds(rowsOf(candidate, 'routing_decisions'), keyOf);
  const duplicate = addedDuplicate(counts, countIds(rowsOf(live, 'routing_decisions'), keyOf));
  if (!duplicate) return null;
  const [key, n] = duplicate;
  const counter = asRecord(candidate)?.next_routing_id;
  const free = Math.max(typeof counter === 'number' ? counter : 0, ...[...counts.keys()].map((k) => (ledgerIdNum(k) ?? 0) + 1));
  const rowId = (num: number | string): string => `R-${String(num).padStart(5, '0')}`;
  const id = ledgerIdNum(key) === null ? key : rowId(key);
  return `routing_decisions id ${id} is held by ${n} rows — give the extra rows new ids from ${rowId(free)} on and set next_routing_id above the last one.`;
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

// The fields a forge-sync link of an entry's own PR writes: the PR number, the phase, `pr_facts` (the facts forge-sync derives from that PR),
// the review state, which the entry takes over from the other issues of that PR and loses for an earlier one, and the CI watch of an earlier one, which it loses too.
const ADVANCE_KEYS = ['pr', 'phase', 'pr_facts', 'last_review', 'review_iteration', 'ci_watch'];
// Fields the forge sync derives from the issue on every pass (`syncQueue`, `reconcile` in scripts/lib/forge-sync.ts).
// One missing here refuses every sync that changes it together with an advance.
const RECONCILE_KEYS = ['title', 'labels', 'milestone', 'size', 'ac_count', 'depends_on', 'landed_deps', 'pareto', 'touch_paths', 'touch_paths_stamp', 'epic_parent', 'kind', 'accepted_text'];
const FORGE_SYNC_EXEMPT_KEYS = [...ADVANCE_KEYS, ...RECONCILE_KEYS];

/** A pure forge-sync advance: an in-flight entry moving implement to review with its own `pr` (and the `pr_facts` and review state of that PR) while the sync may refresh forge metadata and set or clear its bare `needs-chef` note. Any other changed field makes it a bound transition. */
const isForgeSyncAdvance = (cur: Record<string, unknown>, prev: Record<string, unknown>): boolean => {
  const gainsPr = (prev.pr === undefined || prev.pr === null) && typeof cur.pr === 'number';
  if (!gainsPr || prev.phase !== 'implement' || cur.phase !== 'review') return false;
  const syncNote = (cur.notes === NEEDS_CHEF_LABEL && !isActiveHoldNote(prev.notes)) || (prev.notes === NEEDS_CHEF_LABEL && cur.notes === null);
  const rest = (e: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(e).filter(([k]) => !FORGE_SYNC_EXEMPT_KEYS.includes(k) && !(syncNote && k === 'notes')));
  return isDeepStrictEqual(rest(cur), rest(prev));
};

/** True when a non-lead group member rides its lead's receipt unit: `group_lead` names an entry whose unit lists
 *  this issue in `members`, and the entry's own `group_members` equals that list in sorted order (the writer in
 *  scripts/lib/record-group.ts sorts and dedups, the receipt keeps planner order). A member the unit omits holds nothing. */
const holdsAsGroupMember = (receipt: Receipt, receiptDir: string, num: string, entry: Record<string, unknown>): boolean => {
  const lead = entry.group_lead;
  if (typeof lead !== 'number' || String(lead) === num) return false;
  const leadKeys = unitKeys(receiptDir, lead, receipt);
  const members = receipt.units.find((u) => leadKeys.includes(u.id))?.members;
  if (!Array.isArray(members) || !members.includes(Number(num))) return false;
  return isDeepStrictEqual(entry.group_members, [...members].sort((a, b) => a - b));
};

/** The first queue entry whose candidate transition needs the wave receipt and is not authorized by it, as a refusal reason.
 *  Bound: a `dispatch` stamp gained or changed, an entry turning `in-flight`, a phase change while in-flight. Never bound: a
 *  stamp cleared, an entry leaving in-flight, an unchanged entry, a live value outside the enums (legacy), and a pure
 *  forge-sync advance (`isForgeSyncAdvance`). The caller skips the whole check on a first write (no live file). The receipt is
 *  `wave-receipt.json` in `receiptDir`; it is judged for integrity and membership, never freshness (`wave-plan.ts check` owns that). */
const receiptBindingError = (candidate: unknown, live: unknown, receiptDir: string): string | null => {
  const entries = asRecord(candidate);
  if (!entries) return null;
  const liveEntries = asRecord(live) ?? {};
  const receiptPath = path.join(receiptDir, RECEIPT_FILE);
  const remedy = `run scripts/wave-plan.ts check --proposal for it (receipt ${receiptPath})`;
  let loaded: ReturnType<typeof readReceiptFile> | undefined;
  const load = () => (loaded ??= readReceiptFile(receiptPath));
  const states = (QUEUE_STATUSES as readonly string[]);
  const phases = (QUEUE_PHASES as readonly string[]);

  for (const [num, raw] of Object.entries(entries)) {
    const cur = asRecord(raw);
    if (!cur) continue;
    const prev = asRecord(liveEntries[num]);
    const refuse = (transition: string, why: string) => `queue entry #${num} ${transition} without the wave receipt: ${why}; ${remedy}`;
    const holds = (role?: string, step?: string): string | null => {
      const r = load();
      if (!r.ok) return r.reason;
      let keys: string[];
      try {
        keys = unitKeys(receiptDir, num, r.receipt);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      if (receiptHolds(r.receipt, keys, role, step)) return null;
      if (role === undefined && holdsAsGroupMember(r.receipt, receiptDir, num, cur)) return null;
      return `the receipt holds no unit ${keys[0]}${role ? ` for role ${role} step ${step}` : ''}`;
    };

    const stamp = asRecord(cur.dispatch);
    if (stamp && !isDeepStrictEqual(cur.dispatch, prev?.dispatch)) {
      const r = load();
      const why = !r.ok
        ? r.reason
        : stamp.receipt_id !== r.receipt.receipt_id
          ? `dispatch stamp receipt_id ${JSON.stringify(stamp.receipt_id)} is not the receipt's ${r.receipt.receipt_id}`
          : holds(String(stamp.role), String(stamp.step));
      if (why) return refuse('gains a dispatch stamp', why);
    }

    if (cur.status !== 'in-flight') continue;
    const prevStatus = prev?.status;
    if (prev === undefined || (typeof prevStatus === 'string' && states.includes(prevStatus) && prevStatus !== 'in-flight')) {
      const why = holds();
      if (why) return refuse('turns in-flight', why);
    } else if (prevStatus === 'in-flight' && typeof prev?.phase === 'string' && phases.includes(prev.phase) && cur.phase !== prev.phase && !asRecord(prev.dispatch) && !isForgeSyncAdvance(cur, prev)) {
      const why = holds();
      if (why) return refuse(`changes phase ${prev.phase} to ${String(cur.phase)} while in-flight`, why);
    }
  }
  return null;
};

export type InstallStateFileParams = {
  livePath: string;
  archiveDir: string;
  /** Serialized candidate content, written verbatim to `<livePath>.tmp`. */
  content: string;
  entityKey: string;
  allowShrink?: boolean;
  /** Clock used for snapshot timestamps; defaults to `() => new Date()`. */
  now?: () => Date;
};

const DEFAULT_ARCHIVE_RETENTION = 2;

/** Snapshots kept per state file: `BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION` when a positive integer,
 *  else the default. Never below 1, so the pre-mutation snapshot always survives. */
export const resolveArchiveRetention = (env: NodeJS.ProcessEnv = process.env): number => {
  const raw = env.BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION;
  return raw !== undefined && /^[1-9]\d*$/.test(raw) ? Number(raw) : DEFAULT_ARCHIVE_RETENTION;
};

const gitIn = (cwd: string, args: string[]) => {
  const env = { ...process.env };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8', env });
};

/** Delete all but the newest `keep` `<base>-<ISO timestamp>.json` snapshots; ISO names sort by age.
 *  Tracked snapshots are removed with `git rm` (and the replacement snapshot staged) so tracked
 *  consumer checkouts are never left with unstaged deletions. Other archive content never matches. */
const pruneArchiveSnapshots = (archiveDir: string, base: string, keep: number, newestName?: string): void => {
  const pattern = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z\\.json$`);
  const snaps = fs.readdirSync(archiveDir).filter((name) => pattern.test(name)).sort();
  const toRemove = snaps.slice(0, Math.max(0, snaps.length - keep));
  if (toRemove.length === 0) return;

  const absDir = path.resolve(archiveDir);
  const listed = gitIn(absDir, ['ls-files', '-z', '--', ...toRemove]);
  const trackedSet =
    !listed.error && listed.status === 0
      ? new Set(listed.stdout.split('\0').filter(Boolean))
      : new Set<string>();
  const tracked = toRemove.filter((name) => trackedSet.has(name));
  let trackedRemoved = false;
  if (tracked.length > 0) {
    const removed = gitIn(absDir, ['rm', '-f', '-q', '--', ...tracked]);
    if (removed.error || removed.status !== 0) {
      for (const name of tracked) {
        const full = path.join(absDir, name);
        if (fs.existsSync(full)) fs.rmSync(full);
      }
    } else {
      trackedRemoved = true;
    }
  }
  for (const name of toRemove) {
    if (trackedSet.has(name)) continue;
    const full = path.join(absDir, name);
    if (fs.existsSync(full)) fs.rmSync(full);
  }
  if (trackedRemoved && newestName && !toRemove.includes(newestName) && fs.existsSync(path.join(absDir, newestName))) {
    gitIn(absDir, ['add', '--', newestName]);
  }
};

/** State files whose writer stays local-first: an owner decision or a parked question is recorded on disk
 *  even when the clone is behind origin. Only `decide-round.ts`'s `decide_publish: "direct"` opt-in gates
 *  freshness for them (its publish step reports `State: refused` with the pull instruction); by default a
 *  stale tracked clone writes both ungated. Exactly `owner-decisions.json` and
 *  `pending-decisions.json` (a literal: `pending-decisions.ts` imports this module); every other state file
 *  is guarded. */
const LOCAL_FIRST_STATE_FILES: ReadonlySet<string> = new Set(['owner-decisions.json', 'pending-decisions.json']);

/** Write protocol step 0 for the single install path every state writer shares: a tracked `.blackhole`
 *  that is behind `origin/<target_branch>` must not be rewritten. A `.blackhole` dir that is not in a
 *  git repo, or is untracked, passes (`checkStateWrite` reports it `local`). */
export const staleTrackedStateReason = (livePath: string): string | null => {
  if (LOCAL_FIRST_STATE_FILES.has(path.basename(livePath))) return null;
  const stateDir = path.dirname(path.resolve(livePath));
  if (path.basename(stateDir) !== '.blackhole') return null;
  const repoRoot = path.dirname(stateDir);
  let targetBranch = 'main';
  let repo = repoRoot;
  const kind = detectStateKind(repoRoot);
  const configPath = path.join(stateDir, 'config.json');
  // Only a missing config means the defaults above: compared with the wrong branch, a stale state file passes.
  if (kind === 'tracked' && fs.existsSync(configPath)) {
    try {
      const config = readJsonFile(configPath, 'config.json') as Record<string, unknown>;
      if (typeof config.target_branch === 'string' && config.target_branch) targetBranch = config.target_branch;
      if (typeof config.repo === 'string' && config.repo) repo = config.repo;
    } catch (error) {
      return `Refusing to write tracked .blackhole state in ${repoRoot}: its target branch is unknown (${error instanceof Error ? error.message : String(error)}).`;
    }
  }
  const check = checkStateWrite({ repo, path: repoRoot, targetBranch, kind });
  return check.ok ? null : check.message;
};

/** Write protocol steps 1-4: snapshot the live file (when one exists) into `archiveDir`, write the candidate to
 *  `<livePath>.<pid>.tmp`, validate it, then atomically install it. A refused candidate leaves the live
 *  file untouched and the `.tmp` removed. */
export const installStateFile = ({
  livePath,
  archiveDir,
  content,
  entityKey,
  allowShrink,
  now = () => new Date(),
}: InstallStateFileParams): StateWriteGuardResult => {
  const stale = staleTrackedStateReason(livePath);
  if (stale) return { ok: false, reason: stale };
  fs.mkdirSync(archiveDir, { recursive: true });
  const at = now();
  const timestamp = at.toISOString().replace(/[:.]/g, '-');
  const base = path.basename(livePath, path.extname(livePath));
  // A first write has nothing to snapshot yet.
  if (fs.existsSync(livePath)) {
    const newestName = `${base}-${timestamp}.json`;
    fs.copyFileSync(livePath, path.join(archiveDir, newestName));
    // Prune right after the copy, before validation, so a refused write keeps its snapshot.
    pruneArchiveSnapshots(archiveDir, base, resolveArchiveRetention(), newestName);
  }

  const tmpPath = `${livePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf-8');

  const validation = validateStateWrite({ tmpPath, livePath, entityKey, allowShrink });
  if (!validation.ok) {
    fs.rmSync(tmpPath);
    if (validation.refusals) logRefusals(path.dirname(livePath), validation.refusals, at);
    return validation;
  }

  const before = entityKey === QUEUE_ENTITY_KEY && fs.existsSync(livePath) ? (readJsonFile(livePath, livePath) as QueueJson) : null;
  fs.renameSync(tmpPath, livePath);
  if (before) logQueueDecisions(path.dirname(livePath), before, readJsonFile(livePath, livePath) as QueueJson, at);
  return { ok: true };
};

export const validateStateWrite = ({
  tmpPath,
  livePath,
  entityKey,
  allowShrink = false,
  allowJumps = false,
}: StateWriteGuardParams): StateWriteGuardResult => {
  // Non-trivial size — the guard `jq empty` cannot express. A 0-byte file is refused outright,
  // before it is even handed to a JSON parser.
  if (fs.statSync(tmpPath).size === 0) {
    return { ok: false, reason: `${tmpPath} is empty (0 bytes) — refusing to install over live state` };
  }

  let parsed: unknown;
  try {
    parsed = readJsonFile(tmpPath, tmpPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `malformed JSON: ${message}` };
  }

  const tmpCount = countEntities(parsed, entityKey);
  if (tmpCount === null) {
    return { ok: false, reason: `${tmpPath} is missing the required "${entityKey}" key or it is not an object/array` };
  }

  if (entityKey === QUEUE_ENTITY_KEY) {
    const entries = (parsed as Record<string, unknown>)[entityKey];
    const structureError = queueKeyError(entries) ?? queueEnumError(entries) ?? acceptanceError(entries);
    if (structureError) return { ok: false, reason: structureError };
  }

  const liveExists = livePath !== null && fs.existsSync(livePath);
  const liveParsed = liveExists ? readJsonFile(livePath as string, livePath as string) : null;

  if (entityKey === LEDGER_ENTITY_KEY) {
    const liveRows = (liveParsed as Record<string, unknown> | null)?.[entityKey];
    const statusError = ledgerEnumError((parsed as Record<string, unknown>)[entityKey], liveRows);
    if (statusError) return { ok: false, reason: statusError };
    const modeError = ledgerVerificationModeError((parsed as Record<string, unknown>)[entityKey], liveRows);
    if (modeError) return { ok: false, reason: modeError };
    const reasonError = ledgerReasonError((parsed as Record<string, unknown>)[entityKey], liveRows);
    if (reasonError) return { ok: false, reason: reasonError };
    const idError = liveExists ? (ledgerIdError(parsed, liveParsed) ?? routingIdError(parsed, liveParsed)) : null;
    if (idError) return { ok: false, reason: idError };
  }

  if (entityKey === QUEUE_ENTITY_KEY) {
    const groupProblem = groupError((parsed as Record<string, unknown>)[entityKey]);
    if (groupProblem) return { ok: false, reason: groupProblem };
    const initiativeProblem = initiativeError(parsed as Record<string, unknown>);
    if (initiativeProblem) return { ok: false, reason: initiativeProblem };
  }

  if (entityKey === QUEUE_ENTITY_KEY && liveExists && !allowJumps) {
    const refusals = queueRefusals(liveParsed, parsed);
    if (refusals.length) return { ok: false, reason: refusals.map((r) => r.reason).join('; '), refusals };
  }

  // A first write has no live state to advance and no live file whose directory holds a receipt.
  if (entityKey === QUEUE_ENTITY_KEY && liveExists && !allowJumps) {
    const bindingError = receiptBindingError(
      (parsed as Record<string, unknown>)[entityKey],
      (liveParsed as Record<string, unknown> | null)?.[entityKey],
      path.dirname(livePath as string),
    );
    if (bindingError) return { ok: false, reason: bindingError };
  }

  if (!liveExists) return { ok: true };

  const liveCount = countEntities(liveParsed, entityKey);
  if (liveCount === null) return { ok: true }; // live file itself is structurally degenerate — nothing to regress against

  // Counts alone cannot see an object rewritten into a same-size array (or the reverse), which
  // readers keyed on the live shape would then misread: the shape must not change.
  const liveKind = containerKind(liveParsed, entityKey);
  const tmpKind = containerKind(parsed, entityKey);
  if (liveKind !== tmpKind) {
    return {
      ok: false,
      reason: `${entityKey} container type would change from ${liveKind} to ${tmpKind} — a rewrite must keep the live file's shape`,
    };
  }

  // A full collapse to zero is refused even when the caller declared a shrink: the escape hatch
  // covers "one fewer issue", not "every issue gone at once" — the exact incident shape.
  if (tmpCount === 0 && liveCount > 0) {
    return { ok: false, reason: `${entityKey} count would collapse to zero (was ${liveCount}) — refusing even with allowShrink` };
  }

  if (tmpCount < liveCount && !allowShrink) {
    return {
      ok: false,
      reason: `${entityKey} count would regress from ${liveCount} to ${tmpCount} — pass allowShrink to confirm a deliberate removal`,
    };
  }

  return { ok: true };
};

// Issue #543 — CLI entrypoint so `blackhole-state.md` § Write protocol can cite a runnable
// command instead of a bare function name. Exit codes let a caller branch on the outcome:
//   0 — validation passed, safe to install the .tmp file over live state
//   1 — validation refused; the reason is printed to stderr
//   2 — malformed CLI usage (missing required flags)
const CHECK_ENTITY_KEYS: Record<string, string> = {
  'queue.json': QUEUE_ENTITY_KEY,
  'findings-ledger.json': LEDGER_ENTITY_KEY,
};

function parseCliArgs(argv: string[]): {
  tmp?: string;
  live?: string;
  check?: string;
  entityKey?: string;
  allowShrink: boolean;
} {
  const flags = parseFlags(argv);
  return {
    tmp: typeof flags.tmp === 'string' ? flags.tmp : undefined,
    live: typeof flags.live === 'string' ? flags.live : undefined,
    check: typeof flags.check === 'string' ? flags.check : undefined,
    entityKey: typeof flags['entity-key'] === 'string' ? flags['entity-key'] : undefined,
    allowShrink: flags['allow-shrink'] === true,
  };
}

function main(): number {
  const args = parseCliArgs(process.argv.slice(2));
  const { live, allowShrink } = args;
  // `--check <file>` validates an existing live state file; the entity key follows from its name.
  const checkKey = args.check ? CHECK_ENTITY_KEYS[path.basename(args.check)] : undefined;
  const tmp = args.check ?? args.tmp;
  const entityKey = args.check ? checkKey : args.entityKey;

  if (!tmp || !entityKey) {
    console.error(
      'Usage: bun run scripts/lib/state-write-guard.ts --tmp <path> --entity-key <key> [--live <path>] [--allow-shrink]\n' +
        '       bun run scripts/lib/state-write-guard.ts --check <queue.json|findings-ledger.json>',
    );
    return 2;
  }

  const result = validateStateWrite({
    tmpPath: tmp,
    livePath: live ?? null,
    entityKey,
    allowShrink,
  });

  if (!result.ok) {
    if (result.refusals && live) logRefusals(path.dirname(live), result.refusals);
    console.error(result.reason);
    return 1;
  }
  if (entityKey === LEDGER_ENTITY_KEY && !(live && fs.existsSync(live))) {
    const duplicate = routingIdError(readJsonFile(tmp, tmp), null);
    if (duplicate) console.error(`warning: ${duplicate}`);
  }
  // The caller installs with a plain `mv` next, which nothing sees: the decisions are logged here.
  if (entityKey === QUEUE_ENTITY_KEY && live && fs.existsSync(live)) logQueueDecisions(path.dirname(live), readJsonFile(live, live) as QueueJson, readJsonFile(tmp, tmp) as QueueJson);

  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
