import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { withDirMutex } from './file-lock.ts';
import { readTextIfPresent, writeJsonAtomic } from './fs.ts';

// Cross-session worker-slot lock. Two campaign sessions on one account and one workstation share a
// 5-hour quota and the host's RAM, so their worker caps are one pool. The pool is one JSON file in
// a directory outside any repo, keyed by account and host, so every clone and worktree of every
// session sees the same slots. A slot is leased: a session that crashes leaves its slot behind and
// it is reclaimed once the lease lapses. Mutations run under `withDirMutex` (`file-lock.ts`).

/** Default lease, the same 40 minutes as a peer-campaign heartbeat (`peer-campaigns.ts`). */
export const DEFAULT_SLOT_LEASE_MINUTES = 40;

/** One held worker slot: which session runs which repo issue, until its lease lapses. */
export type Slot = {
  session: string;
  repo: string;
  issue: number;
  /** ISO time the slot was first taken. */
  since: string;
  /** ISO time after which any session may reclaim the slot. */
  lease_until: string;
  /** Length of the lease that ends at `lease_until`; absent in a slot an older release wrote. */
  lease_minutes?: number;
};

/** The on-disk shape of one account@host slot file. */
export type SlotFile = { version: 1; slots: Slot[] };

/** Longest lease assumed for a slot that does not record its own, so a long one is not reclaimed early. */
const UNRECORDED_LEASE_CEILING_MINUTES = 24 * 60;

/** How far ahead of this reading a writer's clock may have run and its lease still be trusted. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** Outcome of `acquireSlot`: the slot taken (null at cap), the live and the reclaimed slots. */
export type AcquireResult = { acquired: boolean; slot: Slot | null; cap: number; live: Slot[]; reclaimed: Slot[] };

const isSlot = (v: unknown): v is Slot => {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.session === 'string' &&
    typeof s.repo === 'string' &&
    Number.isInteger(s.issue) &&
    typeof s.since === 'string' &&
    typeof s.lease_until === 'string' &&
    !Number.isNaN(Date.parse(s.lease_until)) &&
    (s.lease_minutes === undefined || Number.isInteger(s.lease_minutes))
  );
};

/** The slots a file's text holds; a torn or foreign file holds none (its slots lapse with their lease elsewhere). */
export const parseSlotFile = (text: string): Slot[] => {
  try {
    const v = JSON.parse(text) as { slots?: unknown };
    return Array.isArray(v.slots) ? v.slots.filter(isSlot) : [];
  } catch {
    return [];
  }
};

const sanitize = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);

/** The account identity: `BLACKHOLE_ACCOUNT`, else a short hash of the Claude config dir (one dir is one account). */
export const accountKey = (env: NodeJS.ProcessEnv = process.env): string =>
  sanitize(env.BLACKHOLE_ACCOUNT ?? crypto.createHash('sha256').update(env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')).digest('hex').slice(0, 12));

/** The shared directory, outside any repo: `BLACKHOLE_SLOTS_DIR`, else under the XDG state dir. */
export const defaultSlotsDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env.BLACKHOLE_SLOTS_DIR ?? path.join(env.XDG_STATE_HOME ?? path.join(os.homedir(), '.local', 'state'), 'blackhole', 'worker-slots');

/** Where and for whom slots are kept: shared directory, account key and host name. */
export type SlotStore = { dir: string; account: string; host: string };

/** The slot store for this process: each override wins, else the directory, account and host derive from `env` and the OS. */
export const resolveStore = (overrides: Partial<SlotStore> = {}, env: NodeJS.ProcessEnv = process.env): SlotStore => ({
  dir: overrides.dir ?? defaultSlotsDir(env),
  account: sanitize(overrides.account ?? accountKey(env)),
  host: sanitize(overrides.host ?? os.hostname()),
});

const key = (s: SlotStore): string => `${s.account}@${s.host}`;
const filePath = (s: SlotStore): string => path.join(s.dir, `${key(s)}.json`);
const mutexPath = (s: SlotStore): string => path.join(s.dir, `${key(s)}.lock`);

/** Slots whose lease has not lapsed at `nowMs`. A lease ending further off than its own length was dated by a clock running ahead. */
export const liveSlots = (slots: Slot[], nowMs: number): Slot[] =>
  slots.filter((s) => {
    const left = Date.parse(s.lease_until) - nowMs;
    return left > 0 && left <= (s.lease_minutes ?? UNRECORDED_LEASE_CEILING_MINUTES) * 60_000 + CLOCK_SKEW_MS;
  });

const readSlots = (s: SlotStore): Slot[] => {
  const text = readTextIfPresent(filePath(s));
  return text === null ? [] : parseSlotFile(text);
};

const writeSlots = (s: SlotStore, slots: Slot[]): void => {
  writeJsonAtomic(
    filePath(s),
    { version: 1, slots } satisfies SlotFile,
    { trailingNewline: false, pidScopedTmp: true },
  );
};

const same = (a: Slot, b: { session: string; repo: string; issue: number }): boolean =>
  a.session === b.session && a.repo === b.repo && a.issue === b.issue;

/**
 * Takes a slot for `(session, repo, issue)` unless `cap` live slots are already held. Taking a slot
 * the caller already holds renews its lease and keeps its `since`. Lapsed slots are dropped (and
 * returned as `reclaimed`) whatever the outcome.
 */
export function acquireSlot(
  store: SlotStore,
  req: { session: string; repo: string; issue: number; cap: number; leaseMinutes?: number },
  nowMs: number = Date.now(),
): AcquireResult {
  return withDirMutex(mutexPath(store), () => {
    const all = readSlots(store);
    const live = liveSlots(all, nowMs);
    const reclaimed = all.filter((s) => !live.includes(s));
    const mine = live.find((s) => same(s, req));
    const leaseMinutes = req.leaseMinutes ?? DEFAULT_SLOT_LEASE_MINUTES;
    const leaseUntil = new Date(nowMs + leaseMinutes * 60_000).toISOString();
    if (!mine && live.length >= req.cap) {
      if (reclaimed.length) writeSlots(store, live);
      return { acquired: false, slot: null, cap: req.cap, live, reclaimed };
    }
    const slot: Slot = { session: req.session, repo: req.repo, issue: req.issue, since: mine?.since ?? new Date(nowMs).toISOString(), lease_until: leaseUntil, lease_minutes: leaseMinutes };
    const next = [...live.filter((s) => s !== mine), slot];
    writeSlots(store, next);
    return { acquired: true, slot, cap: req.cap, live: next, reclaimed };
  });
}

/** Drops the caller's slots: the one `(repo, issue)` when given, else every slot of `session`. Returns what was released. */
export function releaseSlots(store: SlotStore, req: { session: string; repo?: string; issue?: number }, nowMs: number = Date.now()): Slot[] {
  return withDirMutex(mutexPath(store), () => {
    const live = liveSlots(readSlots(store), nowMs);
    const match = (s: Slot): boolean => s.session === req.session && (req.repo === undefined || req.issue === undefined || same(s, { session: req.session, repo: req.repo, issue: req.issue }));
    const released = live.filter(match);
    writeSlots(store, live.filter((s) => !match(s)));
    return released;
  });
}

/** Read-only view: the live slots and the lapsed ones a later acquire would reclaim. */
export function slotStatus(store: SlotStore, nowMs: number = Date.now()): { key: string; live: Slot[]; expired: Slot[] } {
  const all = readSlots(store);
  const live = liveSlots(all, nowMs);
  return { key: key(store), live, expired: all.filter((s) => !live.includes(s)) };
}

/**
 * Every account's slots in `dir`, read-only. The slot files are named `<account>@<host>.json`; another host's name (a shared
 * home directory) is given as a hash, since a status page may be published. A missing dir has no slots.
 */
export function slotsByAccount(dir: string = defaultSlotsDir(), nowMs: number = Date.now(), host: string = sanitize(os.hostname())): Array<{ account: string; host: string; held: number; sessions: number; lapsed: number }> {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f.includes('@')).sort().flatMap((f) => {
    const [account, on] = [f.slice(0, f.indexOf('@')), f.slice(f.indexOf('@') + 1, -'.json'.length)];
    const { live, expired } = slotStatus({ dir, account, host: on }, nowMs);
    if (!live.length && !expired.length) return [];
    return [{ account, host: on === host ? 'this host' : `host ${crypto.createHash('sha256').update(on).digest('hex').slice(0, 8)}`, held: live.length, sessions: new Set(live.map((s) => s.session)).size, lapsed: expired.length }];
  });
}

/** Lowers a spawn-round worker count to the slots left under `cap`; `null` cap changes nothing. */
export const capWorkersBySlots = (workers: number, cap: number | null, live: number): { workers: number; applied: boolean; reason: string | null } => {
  if (cap === null) return { workers, applied: false, reason: null };
  const free = Math.max(0, cap - live);
  if (free >= workers) return { workers, applied: false, reason: null };
  return { workers: free, applied: true, reason: `worker slots: ${live} of ${cap} held across sessions, workers ${workers} -> ${free}` };
};

/**
 * The `--slot-cap` / `--slots-dir` pair the spawn-round gates take: the cap and the live slots now
 * held. Fails open like `--ci-capacity`: a missing flag, a bad cap or an unreadable dir returns a
 * null reading (the count stays as it was), with a warning when something was asked for and failed.
 */
export function readSlotPressure(capFlag: string | true | undefined, dirFlag: string | true | undefined, nowMs: number = Date.now()): { cap: number | null; live: number; warning: string | null } {
  if (capFlag === undefined) return { cap: null, live: 0, warning: null };
  const cap = Number(capFlag);
  if (typeof capFlag !== 'string' || !Number.isInteger(cap) || cap < 1) return { cap: null, live: 0, warning: '--slot-cap must be a positive integer; worker slots ignored' };
  try {
    const store = resolveStore(typeof dirFlag === 'string' ? { dir: dirFlag } : {});
    return { cap, live: slotStatus(store, nowMs).live.length, warning: null };
  } catch (error) {
    return { cap: null, live: 0, warning: `worker slots unreadable (${error instanceof Error ? error.message : String(error)}); ignored` };
  }
}
