import { spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { writeJsonAtomic } from './lib/campaign-status/record.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import type { GitRunner } from './claim.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { PUBLIC_SCHEMA_VERSIONS } from './lib/public-commands.ts';
import { isCampaignWorkerBranch } from './lib/campaign-branch.ts';
import { ownLanes, readLaneConfig } from './lib/lane.ts';
import {
  claimsOf,
  commandOfArgs,
  detectPeers,
  goneSessions,
  livePeers,
  liveProcessesFromPs,
  liveResumedSessionsFromPs,
  pidUnverifiedSessions,
  pidVerifiedSessions,
  SCAN_UNKNOWN,
  sessionClaims,
  sessionsReplacedOn,
  withForgeLeg,
  type ForgePeer,
  isHostSession,
  isPid,
  isSelf,
  isSessionId,
  ownerGoneAt,
  parseRecord,
  supersededSessions,
  PEER_ROLES,
  type DetectResult,
  type LiveProcessInfo,
  type PeerRecord,
  type PeerRole,
  type RegistryEntry,
  type ScanUnknown,
  type SelfIdentity,
} from './lib/peer-campaigns.ts';

// The peer campaign registry (ADR-057, `multitask-mode.md` § Peer campaign registry):
//
//   heartbeat --turn <n> [--host-session <id>]   write or refresh this session's record
//   detect [--issue <N> | --issues <a,b,c>]       print {verdict, reach, unreadable, peers[]} as JSON; read-only. --issue(s) add
//                                                 the forge leg for those issues, at most MAX_FORGE_ISSUES (reach "clone+forge",
//                                                 forge_peers[], forge_checked[], forge_failed[])
//   refresh [--session <id>] [--pid <n>] [--hook] update an existing record's host_pid on resume and clear its
//                                                 replaced_by; no-op when absent. --hook (SessionStart) also
//                                                 marks the other records on that process replaced_by this session
//   release                                       remove this session's record
//
// All take --campaign-dir (default ./.blackhole). Records live in
// `<git common dir>/blackhole/campaigns/<session>.json`, shared by every worktree of the clone and
// never pushed. This session's id is the host session id (`CLAUDE_CODE_SESSION_ID`) when the host
// sets one, so two sessions on one campaign dir keep two records; otherwise it lives in
// `<campaign dir>/.tmp/campaign-session.json`, shared by every session on that campaign dir. A
// host-scoped session writes `.tmp/campaign-last-session.json` instead, and a record left in this
// worktree by an earlier session of this campaign is superseded (`supersededSessions`), not a peer.
// Exit 0 on success; 1 when the git common dir cannot be resolved, or when heartbeat refuses a
// worktree, host or host session its peers could not read (nothing is written), when the record
// cannot be written (one line with the errno code), or when a campaign file cannot be read (one line
// naming it: heartbeat on `queue.json` or `config.json` still renews the record with its last claims
// or role and prints its usual line, detect on `config.json` prints no verdict); 2 on a usage error.

const USAGE =
  'Usage: bun run scripts/peer-campaigns.ts <heartbeat --turn <n> [--host-session <id>] | detect [--issue <n> | --issues <a,b,c>] | refresh [--session <id>] [--pid <n>] [--hook] | release> [--campaign-dir <dir>]';
/** The registry dir, relative to the git common dir. */
export const REGISTRY_DIR = path.join('blackhole', 'campaigns');
/** The env var carrying the host's own session id (Claude Code), used as this session's id when valid. */
export const HOST_SESSION_ENV = 'CLAUDE_CODE_SESSION_ID';
/** The env var carrying the host process id (Claude Code), recorded so a successor can tell a gone predecessor from a live peer. */
export const HOST_PID_ENV = 'CLAUDE_PID';
/** The last host-scoped session of this campaign dir (`{"session": "<id>"}`), relative to the campaign dir; never read as a token. */
export const LAST_SESSION_FILE = path.join('.tmp', 'campaign-last-session.json');
/** This session's id (`{"session": "<id>"}`) when the host sets none, relative to the campaign dir. */
export const SESSION_TOKEN_FILE = path.join('.tmp', 'campaign-session.json');

export type RegistryDeps = {
  /** `git -C <cwd> <args>`: exit status and trimmed stdout. */
  git: (cwd: string, args: string[]) => { status: number | null; stdout: string };
  hostname: () => string;
  nowMs: () => number;
  newSession: () => string;
  /** The host's own session id, or null when the host sets none. */
  hostSessionId: () => string | null;
  /** The host process id, or null when the host sets none. */
  hostPid: () => number | null;
  /** True while a process with this id exists on this host. */
  pidAlive: (pid: number) => boolean;
  /** True while a live process on this host is running this session id (e.g. a resumed session whose record still holds its old pid). */
  sessionAlive?: (session: string) => boolean | ScanUnknown;
  /** Live process metadata (start time, command line, zombie flag) for a same-host pid; null when there is no such process. */
  processInfo?: (pid: number) => LiveProcessInfo | null | ScanUnknown;
  /** The `ps` call behind the default `sessionAlive` and `processInfo` (`runPs`). */
  ps?: (args: string[]) => string | ScanUnknown | null;
};

/** The most `ps` output read; a busy host's full listing exceeds the default spawn buffer. */
export const PS_MAX_BUFFER = 64 * 1024 * 1024;

/** What a `ps` says when it has none of the options asked of it (BusyBox). */
const PS_REFUSED_OPTION = /\b(invalid|unrecognized) option\b/i;

/**
 * One `ps` call: its output, or `SCAN_UNKNOWN` when it failed, timed out or was truncated. `''` is
 * the answer of `ps -p` for a pid that is gone (exit 1 with no output at all). Null means this host
 * has no process scan (no `ps`, or one that refuses the options): that never changes by retrying, so
 * records live on the lease alone instead of staying unknown for good.
 */
export function runPs(args: string[], command = 'ps'): string | ScanUnknown | null {
  // Pin TZ=UTC and LC_ALL=C (as in keep-awake.ts identifyWith) so `lstart` parses identically across local timezones.
  const r = spawnSync(command, args, {
    encoding: 'utf-8',
    timeout: 2000,
    maxBuffer: PS_MAX_BUFFER,
    env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
  });
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return null;
  if (r.error || r.status === null) return SCAN_UNKNOWN;
  if (r.status === 0) return r.stdout;
  if (PS_REFUSED_OPTION.test(r.stderr)) return null;
  return r.status === 1 && !r.stdout && !r.stderr ? '' : SCAN_UNKNOWN;
}

type Ps = NonNullable<RegistryDeps['ps']>;

/** A full listing always holds `ps` itself, so an empty one is a failed scan. With no process scan (Windows, or `runPs` null) nothing is found. */
function scanLiveResumedSessions(ps: Ps = runPs): Set<string> | ScanUnknown {
  if (process.platform === 'win32') return new Set();
  const out = ps(['-ww', '-eo', 'pid=,stat=,args=']);
  if (out === null) return new Set();
  return out === SCAN_UNKNOWN || !out ? SCAN_UNKNOWN : liveResumedSessionsFromPs(out, process.pid);
}

function defaultSessionAlive(session: string): boolean | ScanUnknown {
  const live = scanLiveResumedSessions();
  return live === SCAN_UNKNOWN ? SCAN_UNKNOWN : live.has(session);
}

function scanLiveProcesses(ps: Ps = runPs): Map<number, LiveProcessInfo> | ScanUnknown {
  if (process.platform === 'win32') return new Map();
  const out = ps(['-ww', '-eo', 'pid=,stat=,lstart=,args=']);
  if (out === null) return new Map();
  return out === SCAN_UNKNOWN || !out ? SCAN_UNKNOWN : liveProcessesFromPs(out);
}

function defaultProcessInfo(pid: number, ps: Ps = runPs): LiveProcessInfo | null | ScanUnknown {
  if (process.platform === 'win32') return null;
  const out = ps(['-ww', '-p', String(pid), '-o', 'pid=,stat=,lstart=,args=']);
  if (out === null) return null;
  return out === SCAN_UNKNOWN ? SCAN_UNKNOWN : (liveProcessesFromPs(out).get(pid) ?? null);
}

/** The process `pid` through `deps`, without listing the whole host. */
function processAt(pid: number, deps: RegistryDeps): LiveProcessInfo | null | ScanUnknown {
  if (deps.processInfo === defaultProcessInfo) return defaultProcessInfo(pid, deps.ps);
  return deps.processInfo?.(pid) ?? null;
}

/** Memoizes the default process scan per registry pass; never spawns `ps` unless an expired record with a live pid is actually checked. */
function processInfoFor(deps: RegistryDeps): NonNullable<RegistryDeps['processInfo']> {
  const fn = deps.processInfo;
  if (!fn) return () => null;
  if (fn !== defaultProcessInfo) return fn;
  let cached: Map<number, LiveProcessInfo> | ScanUnknown | null = null;
  return (pid) => {
    cached ??= scanLiveProcesses(deps.ps);
    return cached === SCAN_UNKNOWN ? SCAN_UNKNOWN : (cached.get(pid) ?? null);
  };
}

/** Extracts optional `host_pid_started_at` and `host_pid_cmd` fields for a live same-host pid. */
function hostPidIdentityFields(pid: number | null, deps: RegistryDeps): Pick<PeerRecord, 'host_pid_started_at' | 'host_pid_cmd'> {
  if (pid === null) return {};
  const info = processAt(pid, deps);
  if (info === null || info === SCAN_UNKNOWN || info.zombie) return {};
  const cmd = commandOfArgs(info.args);
  return {
    ...(info.startedAtMs !== null ? { host_pid_started_at: new Date(info.startedAtMs).toISOString() } : {}),
    ...(cmd !== null ? { host_pid_cmd: cmd } : {}),
  };
}

/** Memoizes the default process scan per registry pass; never spawns `ps` unless a dead pid is actually checked. */
function sessionAliveFor(deps: RegistryDeps): NonNullable<RegistryDeps['sessionAlive']> {
  const fn = deps.sessionAlive;
  if (!fn) return () => false;
  if (fn !== defaultSessionAlive) return fn;
  let cached: Set<string> | ScanUnknown | null = null;
  return (session) => {
    cached ??= scanLiveResumedSessions(deps.ps);
    return cached === SCAN_UNKNOWN ? SCAN_UNKNOWN : cached.has(session);
  };
}

/** The real git, hostname, clock and UUID source; tests pass their own `RegistryDeps`. */
export const realDeps: RegistryDeps = {
  git: (cwd, args) => {
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
    return { status: r.status, stdout: (r.stdout ?? '').trim() };
  },
  hostname: () => os.hostname(),
  nowMs: () => Date.now(),
  newSession: () => randomUUID(),
  hostSessionId: () => process.env[HOST_SESSION_ENV] ?? null,
  hostPid: () => {
    const pid = Number(process.env[HOST_PID_ENV] ?? '');
    return isPid(pid) ? pid : null;
  },
  pidAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM: the process exists but belongs to another user.
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
  sessionAlive: defaultSessionAlive,
  processInfo: defaultProcessInfo,
  ps: runPs,
};

type Clone = { worktree: string; registry: string };

/**
 * A worktree path as a record carries it: forward slashes on Windows, where `realpath` gives
 * backslashes the record format refuses (git itself prints `C:/...`). Elsewhere a backslash is a
 * real file-name character, so the path is kept as is and heartbeat refuses it.
 */
export const recordedWorktree = (p: string, sep: string = path.sep): string => (sep === '\\' ? p.replaceAll('\\', '/') : p);

/** The absolute git common dir of the clone `cwd` sits in (shared by all its worktrees); null outside a git repo. */
export function gitCommonDir(cwd: string, git: RegistryDeps['git']): string | null {
  const common = git(cwd, ['rev-parse', '--git-common-dir']);
  return common.status === 0 && common.stdout ? path.resolve(cwd, common.stdout) : null;
}

/** The worktree toplevel and registry dir for a campaign dir, resolved from its parent; null outside a git repo. */
export function resolveClone(campaignDir: string, deps: RegistryDeps): Clone | null {
  const base = path.dirname(path.resolve(campaignDir));
  const top = deps.git(base, ['rev-parse', '--show-toplevel']);
  const common = gitCommonDir(base, deps.git);
  if (top.status !== 0 || !top.stdout || common === null) return null;
  return { worktree: recordedWorktree(fs.realpathSync(top.stdout)), registry: path.join(common, REGISTRY_DIR) };
}

/** A campaign file that exists but cannot be read: taken as absent, it would say "no claims" or "solo" for a session that has some. */
class CampaignFileUnreadable extends Error {}

/** A campaign file's JSON, or null when there is no such file. Throws `CampaignFileUnreadable` when it cannot be read. */
const readCampaignFile = (campaignDir: string, name: string): unknown => {
  const file = path.join(campaignDir, name);
  if (!fs.existsSync(file)) return null;
  try {
    return readJsonFile(file, file);
  } catch (error) {
    throw new CampaignFileUnreadable(error instanceof Error ? error.message : String(error));
  }
};

/** The session id a session file holds; null when it is absent or torn, which the next heartbeat heals by writing a new one. */
const readSessionFile = (campaignDir: string, name: string): string | null => {
  const file = path.join(campaignDir, name);
  if (!fs.existsSync(file)) return null;
  try {
    const session = (readJsonFile(file, file) as { session?: unknown } | null)?.session;
    return isSessionId(session) ? session : null;
  } catch {
    return null;
  }
};

/** This session's id from its token file; null when none was minted yet. */
export const readSessionToken = (campaignDir: string): string | null => readSessionFile(campaignDir, SESSION_TOKEN_FILE);

/**
 * This session's id: the host session id when the host sets a valid one (`hostScoped`), else the
 * campaign dir's token (null when none was minted yet). A host id that is set but unusable as a
 * file name falls back to the token with a `warning` for stderr.
 */
export function sessionIdentity(
  campaignDir: string,
  deps: RegistryDeps = realDeps,
): { session: string | null; hostScoped: boolean; warning: string | null } {
  const host = deps.hostSessionId();
  if (isSessionId(host)) return { session: host, hostScoped: true, warning: null };
  const warning = host
    ? `peer-campaigns: warning: ${HOST_SESSION_ENV} is not a usable session id (letters, digits, _ and -, 64 at most); using the campaign-dir token, so another session on this campaign dir stays unseen`
    : null;
  return { session: readSessionToken(campaignDir), hostScoped: false, warning };
}

/** Earlier sessions of this campaign in this worktree (`supersededSessions`). */
function predecessors(
  campaignDir: string,
  clone: Clone,
  session: string,
  hostScoped: boolean,
  records: PeerRecord[],
  deps: RegistryDeps,
  sessionAlive: NonNullable<RegistryDeps['sessionAlive']>,
): string[] {
  const own = records.find((r) => r.session === session);
  return supersededSessions(
    records,
    {
      session,
      worktree: clone.worktree,
      host: deps.hostname(),
      hostScoped,
      pid: deps.hostPid(),
      lastSession: readSessionFile(campaignDir, LAST_SESSION_FILE),
      startedAtMs: own ? Date.parse(own.started_at) : null,
    },
    deps.pidAlive,
    sessionAlive,
  );
}

/**
 * Every `*.json` entry of the registry (`*.json.tmp` writes in progress are skipped); `dirError`
 * when the dir exists but cannot be listed. Entries are `lstat`ed, never followed: anything but a
 * regular file (a directory, a symlink) has no text and keeps its own mtime, so it lapses like a
 * record does. An entry gone before its `lstat` (ENOENT) was released and is skipped; any other
 * `lstat` failure has no mtime, so it is dated `nowMs` and reads as a fresh unreadable entry.
 */
export function readRegistry(registry: string, nowMs: number = Date.now()): { entries: RegistryEntry[]; dirError: boolean } {
  if (!fs.existsSync(registry)) return { entries: [], dirError: false };
  let names: string[];
  try {
    names = fs.readdirSync(registry).filter((f) => f.endsWith('.json'));
  } catch {
    return { entries: [], dirError: true };
  }
  const entries = names.flatMap((file): RegistryEntry[] => {
    const full = path.join(registry, file);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(full);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      return [{ file, text: null, mtimeMs: nowMs }];
    }
    if (!stat.isFile()) return [{ file, text: null, mtimeMs: stat.mtimeMs }];
    try {
      return [{ file, text: fs.readFileSync(full, 'utf-8'), mtimeMs: stat.mtimeMs }];
    } catch {
      return [{ file, text: null, mtimeMs: stat.mtimeMs }];
    }
  });
  return { entries, dirError: false };
}

/** The parseable, correctly named records of a registry read, for heartbeat's own bookkeeping. */
const recordsOf = (entries: RegistryEntry[]): PeerRecord[] =>
  entries.flatMap((e) => {
    const r = e.text === null ? null : parseRecord(e.text);
    return r && `${r.session}.json` === e.file ? [r] : [];
  });

type Coordination = { role: PeerRole; manager_session: string | null };
const readCoordination = (campaignDir: string): Coordination => {
  const c = (readCampaignFile(campaignDir, 'config.json') as { usage_budget?: { coordination?: Record<string, unknown> } } | null)
    ?.usage_budget?.coordination;
  const role = PEER_ROLES.includes(c?.role as PeerRole) ? (c?.role as PeerRole) : 'solo';
  const manager = isHostSession(c?.manager_session) ? c.manager_session : null;
  return { role, manager_session: manager };
};

/** This session's identity. Read-only: an absent token matches no record by session, only by worktree. */
function selfIdentity(campaignDir: string, clone: Clone, entries: RegistryEntry[], deps: RegistryDeps, nowMs: number = deps.nowMs()): SelfIdentity {
  const id = sessionIdentity(campaignDir, deps);
  const session = id.session ?? '';
  const records = recordsOf(entries);
  const own = records.find((r) => r.session === session);
  const sessionAlive = sessionAliveFor(deps);
  const processInfo = processInfoFor(deps);
  const host = deps.hostname();
  return {
    session,
    worktree: clone.worktree,
    host,
    host_session: own?.host_session ?? null,
    manager_session: readCoordination(campaignDir).manager_session,
    superseded: predecessors(campaignDir, clone, session, id.hostScoped, records, deps, sessionAlive),
    gone: goneSessions(records, host, session, deps.pidAlive, sessionAlive),
    pid_verified: pidVerifiedSessions(records, host, session, nowMs, deps.pidAlive, processInfo, sessionAlive),
    pid_unverified: pidUnverifiedSessions(records, host, session, nowMs, deps.pidAlive, processInfo, sessionAlive),
  };
}

/** The `detect` verdict for a campaign dir, or null outside a git repo. Never writes. */
export function detectForCampaign(campaignDir: string, deps: RegistryDeps = realDeps): DetectResult | null {
  const clone = resolveClone(campaignDir, deps);
  if (!clone) return null;
  return detectIn(campaignDir, clone, deps);
}

/** True when the peer's recorded `campaign_dir` is `dir` (`path.resolve` equality; false when absent). Compared only, never opened. */
export const sameCampaignDir = (peer: { campaign_dir?: string }, dir: string): boolean =>
  peer.campaign_dir !== undefined && path.resolve(peer.campaign_dir) === path.resolve(dir);

/** `ownerGoneAt` over the sessions recorded for this campaign dir; nothing is proven outside a git repo. */
export function ownerGoneForCampaign(campaignDir: string, deps: RegistryDeps = realDeps): (at: number) => boolean {
  const clone = resolveClone(campaignDir, deps);
  const records = clone ? recordsOf(readRegistry(clone.registry, deps.nowMs()).entries).filter((r) => sameCampaignDir(r, campaignDir)) : [];
  return ownerGoneAt(records, deps.hostname(), deps.pidAlive, sessionAliveFor(deps));
}

/**
 * This session's id and the earlier sessions of this campaign it supersedes, and the issues their
 * records claim; both empty outside git or with no session id.
 */
export function ownViewForCampaign(campaignDir: string, deps: RegistryDeps = realDeps): { sessions: string[]; claims: number[] } {
  const clone = resolveClone(campaignDir, deps);
  if (!clone) return { sessions: [], claims: [] };
  const entries = readRegistry(clone.registry, deps.nowMs()).entries;
  const self = selfIdentity(campaignDir, clone, entries, deps);
  if (!self.session) return { sessions: [], claims: [] };
  const sessions = [self.session, ...self.superseded];
  const claims = recordsOf(entries).filter((r) => sessions.includes(r.session)).flatMap((r) => r.claims);
  return { sessions, claims: [...new Set(claims)].sort((a, b) => a - b) };
}

/** This session's id and the earlier sessions of this campaign it supersedes (`ownViewForCampaign`). */
export const ownSessionsForCampaign = (campaignDir: string, deps: RegistryDeps = realDeps): string[] => ownViewForCampaign(campaignDir, deps).sessions;

/** Runs a best-effort registry write: false when it was refused or hit a filesystem error, anything else rethrown. */
function bestEffort(write: () => boolean): boolean {
  try {
    return write();
  } catch (error) {
    if (error instanceof HeartbeatRefused) return false;
    const { code } = error as NodeJS.ErrnoException;
    if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) return false;
    throw error;
  }
}

/**
 * Refreshes this session's existing peer heartbeat in process without changing its turn number.
 * Returns false (and writes nothing) outside a git repo, when no session is registered, when the
 * session has no active record, or when the heartbeat cannot be written (refused or errno). A
 * campaign file that cannot be read is named on stderr; the record is still renewed (`heartbeat`).
 */
export function refreshHeartbeatForCampaign(campaignDir: string, deps: RegistryDeps = realDeps): boolean {
  return bestEffort(() => {
    const clone = resolveClone(campaignDir, deps);
    if (!clone) return false;
    const { session } = sessionIdentity(campaignDir, deps);
    if (!session) return false;
    const records = recordsOf(readRegistry(clone.registry, deps.nowMs()).entries);
    const own = records.find((r) => r.session === session);
    if (!own) return false;
    warnUnreadable(heartbeat(campaignDir, clone, own.turn, null, deps));
    return true;
  });
}

/**
 * Updates an existing registry record's `host_pid` in place when a session is resumed under a new
 * process id, preserving `turn`, `started_at`, `heartbeat_at`, `claims`, `role`, `manager_session`,
 * `host_session`, `worktree` and `campaign_dir`, and drops `replaced_by`, since the session runs
 * again. Never creates a record or mints a token, never modifies another host's record, and is a
 * no-op when no record exists, or `host_pid` already matches and there is no `replaced_by`.
 * Returns true only when the record was rewritten.
 */
export function refreshSessionPidForCampaign(
  campaignDir: string,
  deps: RegistryDeps = realDeps,
  opts: { session?: string | null; pid?: number | null } = {},
): boolean {
  return bestEffort(() => {
    const clone = resolveClone(campaignDir, deps);
    if (!clone) return false;
    const session = opts.session !== undefined ? opts.session : sessionIdentity(campaignDir, deps).session;
    if (!session || !isSessionId(session)) return false;
    const pid = opts.pid !== undefined ? opts.pid : deps.hostPid();
    if (!isPid(pid)) return false;
    const file = path.join(clone.registry, `${session}.json`);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (!stat.isFile()) return false;
    const text = fs.readFileSync(file, 'utf-8');
    const existing = parseRecord(text);
    if (!existing || existing.session !== session || existing.host !== deps.hostname()) return false;
    if (existing.host_pid === pid) {
      if (existing.replaced_by === undefined) return false;
      const { replaced_by: _cleared, ...raw } = JSON.parse(text) as Record<string, unknown>;
      writeJsonAtomic(file, raw);
      return true;
    }
    const { host_pid_started_at: _oldStart, host_pid_cmd: _oldCmd, replaced_by: _cleared, ...rest } = existing;
    writeJsonAtomic(file, { ...rest, host_pid: pid, ...hostPidIdentityFields(pid, deps) });
    return true;
  });
}

/** `deps` that looks each process up once, so one hook call spawns `ps` once at most. */
function lookingUpOnce(deps: RegistryDeps): RegistryDeps {
  const seen = new Map<number, LiveProcessInfo | null | ScanUnknown>();
  return {
    ...deps,
    processInfo: (pid) => {
      if (!seen.has(pid)) seen.set(pid, processAt(pid, deps));
      return seen.get(pid)!;
    },
  };
}

/** Writes `replaced_by: session` into the records `sessionsReplacedOn` lists, changing no other field. */
function markReplacedSessions(campaignDir: string, session: string, pid: number, deps: RegistryDeps): void {
  const clone = resolveClone(campaignDir, deps);
  if (!clone) return;
  const records = recordsOf(readRegistry(clone.registry, deps.nowMs()).entries);
  for (const replaced of sessionsReplacedOn(records, deps.hostname(), session, pid, (p) => processAt(p, deps))) {
    const file = path.join(clone.registry, `${replaced}.json`);
    // One record that cannot be rewritten (released meanwhile, read-only) does not stop the others.
    bestEffort(() => {
      writeJsonAtomic(file, { ...(JSON.parse(fs.readFileSync(file, 'utf-8')) as object), replaced_by: session });
      return true;
    });
  }
}

/** The SessionStart hook's work for `session` on process `pid`. Never throws: the hook stays silent. */
function startSessionOnProcess(campaignDir: string, session: string, pid: number | null, deps: RegistryDeps): void {
  if (!isPid(pid)) return;
  try {
    const once = lookingUpOnce(deps);
    markReplacedSessions(campaignDir, session, pid, once);
    refreshSessionPidForCampaign(campaignDir, once, { session, pid });
  } catch {
    // A failed hook leaves the records as they were; their lease still applies.
  }
}

/**
 * Registers this host-scoped session as a peer (turn 0 when it has no record, its turn kept when it
 * has one), so a session that writes campaign state is visible to `detect` without a separate
 * `heartbeat` step. Token mode writes nothing: the token is shared by every session on one campaign
 * dir, and a state write must not mint it. Same false-on-failure contract as `refreshHeartbeatForCampaign`.
 * `claim` adds that issue to this session's own claims (the capture points: `claim-labels.ts` at
 * dispatch, `record-review.ts` when it holds a PR); routing alone claims nothing.
 */
export function ensureHeartbeatForCampaign(campaignDir: string, deps: RegistryDeps = realDeps, opts: { claim?: number } = {}): boolean {
  return bestEffort(() => {
    const clone = resolveClone(campaignDir, deps);
    if (!clone) return false;
    const { session, hostScoped } = sessionIdentity(campaignDir, deps);
    if (!session || !hostScoped) return false;
    const own = recordsOf(readRegistry(clone.registry, deps.nowMs()).entries).find((r) => r.session === session);
    warnUnreadable(heartbeat(campaignDir, clone, own?.turn ?? 0, null, deps, opts.claim === undefined ? [] : [opts.claim]));
    return true;
  });
}

function detectIn(campaignDir: string, clone: Clone, deps: RegistryDeps): DetectResult {
  const nowMs = deps.nowMs();
  const { entries, dirError } = readRegistry(clone.registry, nowMs);
  return detectPeers(entries, selfIdentity(campaignDir, clone, entries, deps, nowMs), nowMs, { dirError });
}

/** A heartbeat whose record would not parse back: nothing is written. */
class HeartbeatRefused extends Error {}

/** A written heartbeat: its stdout line, and one message per campaign file that could not be read. */
type HeartbeatResult = { line: string; unreadable: string[] };

const unreadableText = (unreadable: string[]): string => unreadable.map((message) => `peer-campaigns: ${message}`).join('\n');

const warnUnreadable = ({ unreadable }: HeartbeatResult): void => {
  if (unreadable.length) console.error(unreadableText(unreadable));
};

/**
 * Writes this session's record. A campaign file that cannot be read never stops the write, since a
 * record left to lapse shows peers no session and no claims: the record then keeps the claims
 * (`queue.json`) or the role and manager (`config.json`) it already had, or those of the earlier
 * session it replaces, and the result names the file.
 */
function heartbeat(campaignDir: string, clone: Clone, turn: number, hostSession: string | null, deps: RegistryDeps, captured: number[] = []): HeartbeatResult {
  const host = deps.hostname();
  const probe = { version: 1, session: 'probe', worktree: clone.worktree, host, host_session: hostSession, host_pid: null, role: 'solo', manager_session: null, turn, started_at: new Date(0).toISOString(), heartbeat_at: new Date(0).toISOString(), claims: [], campaign_dir: path.resolve(campaignDir) };
  if (!parseRecord(JSON.stringify(probe))) {
    throw new HeartbeatRefused(
      `worktree ${JSON.stringify(clone.worktree)}, host ${JSON.stringify(host)} or --host-session cannot be recorded: peers would read the record as unreadable (no ", $, backtick, \\ or control characters)`,
    );
  }
  const unreadable: string[] = [];
  /** The value read, or undefined when the file cannot be read (null means there is no such file). */
  const readable = <T>(read: () => T): T | undefined => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof CampaignFileUnreadable)) throw error;
      unreadable.push(error.message);
      return undefined;
    }
  };
  const queue = readable(() => readCampaignFile(campaignDir, 'queue.json') as QueueJson | null);
  const coordination = readable(() => readCoordination(campaignDir));
  const id = sessionIdentity(campaignDir, deps);
  let session = id.session;
  if (!session) {
    session = deps.newSession();
    fs.mkdirSync(path.join(campaignDir, '.tmp'), { recursive: true });
    writeJsonAtomic(path.join(campaignDir, SESSION_TOKEN_FILE), { session });
  }
  fs.mkdirSync(clone.registry, { recursive: true });
  const nowMs = deps.nowMs();
  const records = recordsOf(readRegistry(clone.registry, nowMs).entries);
  const sessionAlive = sessionAliveFor(deps);
  const processInfo = processInfoFor(deps);
  const self: SelfIdentity = {
    session,
    worktree: clone.worktree,
    host,
    host_session: null,
    manager_session: null,
    superseded: predecessors(campaignDir, clone, session, id.hostScoped, records, deps, sessionAlive),
    gone: goneSessions(records, host, session, deps.pidAlive, sessionAlive),
    pid_verified: pidVerifiedSessions(records, host, session, nowMs, deps.pidAlive, processInfo, sessionAlive),
  };
  const own = records.find((r) => r.session === session);
  const now = new Date(nowMs).toISOString();
  const startedAt = own?.started_at ?? now;
  // Read before the loop below deletes a predecessor's file: its claims move into this record.
  const replaced = records.filter((r) => r.session !== session && isSelf(r, self));
  const inherited = replaced.flatMap((r) => r.claims);
  const claims =
    id.hostScoped || queue === undefined
      ? sessionClaims({
          queue,
          recorded: own?.claims ?? [],
          inherited,
          captured,
          // A token-mode session keeps a unit an older peer also claims, as `claimsOf` does.
          // An unchecked lapsed record keeps its units too: it may still be running them.
          liveRecords: id.hostScoped
            ? livePeers(records, { ...self, pid_verified: [...(self.pid_verified ?? []), ...pidUnverifiedSessions(records, host, session, nowMs, deps.pidAlive, processInfo, sessionAlive)] }, nowMs)
            : [],
          self: { session, started_at: startedAt },
        })
      : claimsOf(queue);
  const coordinated = coordination ?? own ?? replaced[0];
  // An earlier session of this campaign in this worktree (a lost token, or a host-scoped predecessor) is replaced.
  for (const r of replaced) fs.rmSync(path.join(clone.registry, `${r.session}.json`), { force: true });
  // A record on this host whose host process is gone (any worktree) is dead: removed, its claims not inherited.
  for (const gone of self.gone ?? []) fs.rmSync(path.join(clone.registry, `${gone}.json`), { force: true });
  const hostPid = deps.hostPid();
  const record: PeerRecord = {
    version: 1,
    session,
    worktree: clone.worktree,
    host,
    host_session: hostSession ?? own?.host_session ?? null,
    host_pid: hostPid,
    ...hostPidIdentityFields(hostPid, deps),
    role: coordinated?.role ?? 'solo',
    manager_session: coordinated?.manager_session ?? null,
    turn,
    started_at: startedAt,
    heartbeat_at: now,
    claims,
    campaign_dir: path.resolve(campaignDir),
  };
  writeJsonAtomic(path.join(clone.registry, `${session}.json`), record);
  // A host-scoped session records itself as this campaign dir's last session, for the next one's predecessor check.
  if (id.hostScoped && readSessionFile(campaignDir, LAST_SESSION_FILE) !== session) {
    fs.mkdirSync(path.join(campaignDir, '.tmp'), { recursive: true });
    writeJsonAtomic(path.join(campaignDir, LAST_SESSION_FILE), { session });
  }
  return { line: `Heartbeat: session ${session}, turn ${turn}, ${record.claims.length} claim${record.claims.length === 1 ? '' : 's'}.`, unreadable };
}

function release(campaignDir: string, clone: Clone, deps: RegistryDeps): string {
  const { session } = sessionIdentity(campaignDir, deps);
  const file = session ? path.join(clone.registry, `${session}.json`) : null;
  if (!file || !fs.existsSync(file)) return 'Release: no record for this session.';
  fs.rmSync(file, { force: true });
  return `Release: session ${session} removed from the registry.`;
}

type OptionalFlagResult = { ok: true; value: string | null } | { ok: false; err: string };

const optionalValue = (flags: Flags, key: string): OptionalFlagResult => {
  const raw = flags[key];
  if (raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, err: `--${key} requires a value.` };
  return { ok: true, value: raw };
};

const optionalNonEmpty = (flags: Flags, key: string): OptionalFlagResult => {
  const res = optionalValue(flags, key);
  if (!res.ok) return res;
  if (res.value !== null && !res.value.trim()) return { ok: false, err: `--${key} must not be empty.` };
  return res;
};

function readHookStdin(): string {
  if (process.stdin.isTTY) return '';
  try {
    return fs.readFileSync(0, 'utf-8');
  } catch {
    return '';
  }
}

function parseHookPayload(raw: string): { session: string | null; cwd: string | null } {
  if (!raw.trim()) return { session: null, cwd: null };
  try {
    const parsed = JSON.parse(raw) as { session_id?: unknown; cwd?: unknown };
    const session = isSessionId(parsed?.session_id) ? parsed.session_id : null;
    const cwd = typeof parsed?.cwd === 'string' && parsed.cwd.trim() ? parsed.cwd : null;
    return { session, cwd };
  } catch {
    return { session: null, cwd: null };
  }
}

/** Runs one subcommand; returns the exit code and the text for stdout or stderr. */
export function run(argv: string[], deps: RegistryDeps = realDeps, hookStdin?: string): { code: number; out?: string; err?: string } {
  const [sub, ...rest] = argv;
  const flags = parseFlags(rest);
  const known =
    sub === 'heartbeat'
      ? ['campaign-dir', 'turn', 'host-session']
      : sub === 'detect'
        ? ['campaign-dir', 'issue', 'issues']
        : sub === 'refresh'
          ? ['campaign-dir', 'session', 'pid', 'hook']
          : ['campaign-dir'];
  if (!['heartbeat', 'detect', 'refresh', 'release'].includes(sub ?? '') || unknownFlagKeys(flags, known).length) return { code: 2, err: USAGE };
  if (sub === 'refresh') {
    let isHook: boolean;
    try {
      isHook = booleanFlag(flags, 'hook');
    } catch (error) {
      return { code: 2, err: `${(error as Error).message}.\n${USAGE}` };
    }
    const failUsage = (message: string): { code: number; err?: string } => (isHook ? { code: 0 } : { code: 2, err: `${message}\n${USAGE}` });
    const sessionFlag = optionalValue(flags, 'session');
    if (!sessionFlag.ok) return failUsage(sessionFlag.err);
    if (sessionFlag.value !== null && !isSessionId(sessionFlag.value)) return failUsage('--session must be a valid session id.');
    const pidFlag = optionalValue(flags, 'pid');
    if (!pidFlag.ok) return failUsage(pidFlag.err);
    const parsedPid = pidFlag.value === null ? null : Number(pidFlag.value.trim());
    if (pidFlag.value !== null && (!pidFlag.value.trim() || !isPid(parsedPid))) return failUsage('--pid must be a positive whole number.');
    const campaignDirFlag = optionalNonEmpty(flags, 'campaign-dir');
    if (!campaignDirFlag.ok) return failUsage(campaignDirFlag.err);
    const hook = isHook ? parseHookPayload(hookStdin ?? readHookStdin()) : { session: null, cwd: null };
    const campaignDir = path.resolve(campaignDirFlag.value ?? (hook.cwd ? path.join(hook.cwd, '.blackhole') : '.blackhole'));
    if (isHook) {
      // Never fall back to the shared campaign-dir token file on hook start/resume: only refresh an explicit/host-scoped session.
      const hostSession = deps.hostSessionId();
      const session = sessionFlag.value ?? hook.session ?? (isSessionId(hostSession) ? hostSession : null);
      if (!session) return { code: 0 };
      startSessionOnProcess(campaignDir, session, parsedPid ?? deps.hostPid(), deps);
      return { code: 0 };
    }
    if (!resolveClone(campaignDir, deps)) return { code: 1, err: `peer-campaigns: cannot resolve the git common dir for ${campaignDir}` };
    const session = sessionFlag.value ?? undefined;
    const pid = parsedPid !== null ? parsedPid : undefined;
    const updated = refreshSessionPidForCampaign(campaignDir, deps, { ...(session !== undefined ? { session } : {}), ...(pid !== undefined ? { pid } : {}) });
    const resolvedSession = session ?? sessionIdentity(campaignDir, deps).session;
    const resolvedPid = pid ?? deps.hostPid();
    return { code: 0, out: updated ? `Refresh: session ${resolvedSession} pid updated to ${resolvedPid}.` : 'Refresh: no record updated.' };
  }
  const turnFlag = optionalValue(flags, 'turn');
  if (!turnFlag.ok) return { code: 2, err: `${turnFlag.err}\n${USAGE}` };
  const turn = turnFlag.value === null || !turnFlag.value.trim() ? Number.NaN : Number(turnFlag.value);
  const hostSessionFlag = optionalNonEmpty(flags, 'host-session');
  if (!hostSessionFlag.ok) return { code: 2, err: `${hostSessionFlag.err}\n${USAGE}` };
  if (sub === 'heartbeat' && (!Number.isInteger(turn) || turn < 0)) return { code: 2, err: `--turn must be a whole number.\n${USAGE}` };
  const campaignDirFlag = optionalNonEmpty(flags, 'campaign-dir');
  if (!campaignDirFlag.ok) return { code: 2, err: `${campaignDirFlag.err}\n${USAGE}` };
  const campaignDir = path.resolve(campaignDirFlag.value ?? '.blackhole');
  const clone = resolveClone(campaignDir, deps);
  if (!clone) return { code: 1, err: `peer-campaigns: cannot resolve the git common dir for ${campaignDir}` };
  const { warning } = sessionIdentity(campaignDir, deps);
  const result = runIn(sub as string, campaignDir, clone, turn, hostSessionFlag.value, deps);
  return warning ? { ...result, err: result.err ? `${warning}\n${result.err}` : warning } : result;
}

function runIn(sub: string, campaignDir: string, clone: Clone, turn: number, hostSession: string | null, deps: RegistryDeps): { code: number; out?: string; err?: string } {
  try {
    if (sub === 'heartbeat') {
      const { line, unreadable } = heartbeat(campaignDir, clone, turn, hostSession, deps);
      return unreadable.length ? { code: 1, out: line, err: unreadableText(unreadable) } : { code: 0, out: line };
    }
    if (sub === 'release') return { code: 0, out: release(campaignDir, clone, deps) };
    return { code: 0, out: JSON.stringify({ schema_version: PUBLIC_SCHEMA_VERSIONS['peer-campaigns'], ...detectIn(campaignDir, clone, deps) }, null, 2) };
  } catch (error) {
    if (error instanceof HeartbeatRefused || error instanceof CampaignFileUnreadable) return { code: 1, err: `peer-campaigns: ${error.message}` };
    const { code } = error as NodeJS.ErrnoException;
    if (sub === 'heartbeat' && typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) return { code: 1, err: `peer-campaigns: heartbeat could not be written (${code}): ${clone.registry}` };
    throw error;
  }
}

/** The most issues one forge leg probes (one forge read each, serial), so a caller's wave stays bounded. */
export const MAX_FORGE_ISSUES = 10;

/** The `--issue` / `--issues` values of a `detect` call: null when absent, 'invalid' when malformed or beyond `MAX_FORGE_ISSUES`. */
const issuesFlag = (flags: Flags): number[] | null | 'invalid' => {
  if (flags.issue === undefined && flags.issues === undefined) return null;
  const raw = [flags.issue, flags.issues].flatMap((v): Array<string | number> => (v === undefined ? [] : typeof v === 'string' ? v.split(',') : [Number.NaN]));
  const issues = raw.map((v) => (typeof v === 'string' && /^\d+$/.test(v.trim()) && Number(v) > 0 ? Number(v) : Number.NaN));
  return issues.length && issues.length <= MAX_FORGE_ISSUES && issues.every((n) => !Number.isNaN(n)) ? [...new Set(issues)] : 'invalid';
};

/** What the forge leg could not read for one issue, as the stderr note. */
const forgeNote = (issue: number, error: unknown): string =>
  `peer-campaigns: forge leg for #${issue} failed (${error instanceof Error ? error.message : String(error)}); verdict is never solo`;

/**
 * The forge leg for `issues`: each is probed with the claim guard (no write), so another lane's open
 * PR, `in-progress:*` label or recent issue branch is a peer. A forge failure on one issue never
 * reads as `solo`. Returns `result` widened to `clone+forge`, with one note per failed issue.
 */
export async function withForge(
  result: DetectResult,
  campaignDir: string,
  issues: number[],
  opts: { adapter?: ForgeAdapter; git?: GitRunner } = {},
): Promise<{ result: DetectResult; notes: string[] }> {
  const peers: ForgePeer[] = [];
  const failed: number[] = [];
  const notes: string[] = [];
  let probeFor: (issue: number) => Promise<void>;
  try {
    const configPath = path.join(campaignDir, 'config.json');
    const config = (fs.existsSync(configPath) ? readJsonFile(configPath, configPath) : {}) as { repo?: string; forge?: string; catchup?: unknown };
    if (!config.repo && !opts.adapter) throw new Error(`${configPath} has no "repo": the forge cannot be read.`);
    // Only this leg reads the forge: every other caller starts without the claim and adapter code.
    const { guardFor, probeIssue, readGuardContext, runGit } = await import('./claim.ts');
    const { adapterForCampaign } = await import('./lib/forge-adapter/for-campaign.ts');
    const adapter = opts.adapter ?? adapterForCampaign(campaignDir, { repo: config.repo as string, forge: config.forge as never });
    const { lane, leaseHours } = readLaneConfig(config);
    const git = opts.git ?? runGit;
    const guardContext = issues.length > 0 ? readGuardContext(campaignDir, git) : undefined;
    probeFor = async (issue) => {
      const { guard } = guardFor(campaignDir, issue, git, guardContext);
      // This campaign's own lane is never a peer: its label (ownLanes) and its `<lane>/issue-N` branches (filtered here, since the claim guard only knows one ownBranch).
      const own = { ...guard, ownLanes: [...ownLanes(lane)], branches: (guard.branches ?? []).filter((b) => !isCampaignWorkerBranch(b.ref, lane)) };
      const probe = await probeIssue(adapter, issue, own, { leaseHours });
      if (probe.verdict === 'HELD') peers.push({ issue, held_by: String((probe as { held_by?: unknown }).held_by ?? 'unknown') });
    };
  } catch (error) {
    probeFor = async () => {
      throw error;
    };
  }
  for (const issue of issues) {
    try {
      await probeFor(issue);
    } catch (error) {
      failed.push(issue);
      notes.push(forgeNote(issue, error));
    }
  }
  return { result: withForgeLeg(result, { checked: issues, peers, failed }), notes };
}

/** `run` plus the forge leg of `detect --issue <N>` / `--issues <a,b,c>`. Every other call is `run` unchanged. */
export async function runAsync(
  argv: string[],
  deps: RegistryDeps = realDeps,
  opts: { adapter?: ForgeAdapter; git?: GitRunner } = {},
): Promise<{ code: number; out?: string; err?: string }> {
  const [sub, ...rest] = argv;
  const flags = parseFlags(rest);
  const issues = sub === 'detect' ? issuesFlag(flags) : null;
  if (issues === 'invalid') return { code: 2, err: `--issue / --issues must be positive whole numbers, at most ${MAX_FORGE_ISSUES}.\n${USAGE}` };
  const base = run(argv, deps);
  if (issues === null || base.code !== 0 || !base.out) return base;
  const campaignDirFlag = optionalNonEmpty(flags, 'campaign-dir');
  if (!campaignDirFlag.ok) return { code: 2, err: `${campaignDirFlag.err}\n${USAGE}` };
  const campaignDir = path.resolve(campaignDirFlag.value ?? '.blackhole');
  const { result, notes } = await withForge(JSON.parse(base.out) as DetectResult, campaignDir, issues, opts);
  const err = [base.err, ...notes].filter(Boolean).join('\n');
  return { code: 0, out: JSON.stringify(result, null, 2), ...(err ? { err } : {}) };
}

if (import.meta.main) {
  const result = await runAsync(process.argv.slice(2));
  if (result.out) console.log(result.out);
  if (result.err) console.error(result.err);
  process.exit(result.code);
}
