import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { QueueIssue, QueueJson } from './campaign-status/types.ts';
import { LANE_LABEL_PREFIX, laneOfLabel } from './lane.ts';

// Peer campaign detection (ADR-057). Every campaign session keeps one heartbeat record in the
// clone's git common dir, so sessions in different worktrees of one clone see each other. This
// module is pure: registry entries, identity and the clock come in as arguments;
// `scripts/peer-campaigns.ts` does the git and file I/O.
//
// Reach is one clone. A peer in another clone or on another machine is invisible here, so a clean
// result says `reach: "clone"` instead of a bare `solo`; `withForgeLeg` widens the reach
// to `clone+forge` for the issues it probed. Detection fails closed: a recently
// written record that cannot be read or trusted counts as `unreadable`, never as no peer.

/** A record whose heartbeat is older than this is dead; the same 40 minutes as `multitask-mode.md` § Grant lease. */
export const PEER_LEASE_MINUTES = 40;
/** `PEER_LEASE_MINUTES` in milliseconds; also how far into the future a heartbeat may be dated (clock skew) and still be trusted. */
export const PEER_LEASE_MS = PEER_LEASE_MINUTES * 60_000;

/**
 * A process scan that failed, timed out or was truncated. It proves nothing either way: a record it
 * could not check is never treated as gone, superseded or verified.
 */
export const SCAN_UNKNOWN = 'unknown';
export type ScanUnknown = typeof SCAN_UNKNOWN;

/** The `usage_budget.coordination.role` values a record may carry. */
export const PEER_ROLES = ['solo', 'manager', 'peer'] as const;
export type PeerRole = (typeof PEER_ROLES)[number];

export type PeerRecord = {
  version: 1;
  session: string;
  /** Absolute toplevel of the worktree the campaign runs in. */
  worktree: string;
  host: string;
  /** The host's cross-session message id, when the host has a transport; else null. */
  host_session: string | null;
  /** The host process id (`CLAUDE_PID`), so a later session in this worktree can tell a gone predecessor from a live peer; null when unknown or in a record written before it existed. */
  host_pid: number | null;
  /** ISO start time of `host_pid` when recorded, used to reject a reused pid; absent when unknown or in older records. */
  host_pid_started_at?: string;
  /** Executable name of `host_pid` when recorded, paired with `host_pid_started_at` to reject a reused pid; absent when unknown or in older records. */
  host_pid_cmd?: string;
  role: PeerRole;
  manager_session: string | null;
  turn: number;
  started_at: string;
  heartbeat_at: string;
  /** The units this session itself holds (`sessionClaims`); in token mode, the queue-wide `claimsOf`. */
  claims: number[];
  /** The resolved campaign dir this record was written for; absent in a record an older plugin wrote. */
  campaign_dir?: string;
  /**
   * The session that started on this record's host process after it (`refresh --hook`): the process
   * no longer speaks for this record, so no process check keeps it past its lease. Absent again once
   * this session heartbeats or refreshes.
   */
  replaced_by?: string;
};

/** One `*.json` file of the registry dir: its name, its text (null when it could not be read) and its mtime. */
export type RegistryEntry = { file: string; text: string | null; mtimeMs: number };

/** Who "self" is: a record matching `session` or listed in `superseded`. */
export type SelfIdentity = {
  session: string;
  worktree: string;
  host: string;
  host_session: string | null;
  manager_session: string | null;
  /** Earlier sessions of this same campaign (`supersededSessions`), read as self, never as peers. */
  superseded: string[];
  /** Records on this host whose host process is gone (`goneSessions`): no peer, whatever their worktree. Absent reads as none. */
  gone?: string[];
  /** Same-host records past their lease whose recorded host process is alive and verified to be the recorded session (`pidVerifiedSessions`). Absent reads as none. */
  pid_verified?: string[];
  /** Same-host records past their lease that the process scan could not check (`pidUnverifiedSessions`). Absent reads as none. */
  pid_unverified?: string[];
};

/** How a detected peer's liveness was established: within its heartbeat lease, or past its lease with its same-host process verified. */
export type PeerLiveness = 'lease' | 'pid-verified';

export type DetectedPeer = Pick<
  PeerRecord,
  'session' | 'worktree' | 'host' | 'host_session' | 'role' | 'manager_session' | 'turn' | 'heartbeat_at' | 'claims' | 'campaign_dir'
> & {
  heartbeat_age_minutes: number;
  /** Whether liveness came from a fresh heartbeat (`lease`) or from verifying a live same-host process past the lease (`pid-verified`). */
  liveness: PeerLiveness;
  /** The peer runs as `peer` of this session (its `manager_session` is my `host_session`). */
  names_me: boolean;
  /** Already coordinated with this session (its manager, its peer, or a peer of the same manager), so the gate does not ask about it. */
  coordinated: boolean;
};

/**
 * `unknown`: no readable live peer, but `unreadable` fresh entries or `unverified_sessions` might be
 * one; the gate treats it like a live peer. `unreadable_files` names the entries (sorted) so the
 * owner can remove them.
 */
export type DetectResult = {
  verdict: 'solo' | 'peers' | 'unknown';
  /** `clone+forge` once `withForgeLeg` has merged the forge leg for one issue. */
  reach: 'clone' | 'clone+forge';
  unreadable: number;
  unreadable_files: string[];
  peers: DetectedPeer[];
  /** Lapsed same-host sessions the process scan could not check (sorted); present only when there are some. */
  unverified_sessions?: string[];
  /** Present only after the forge leg ran (`detect --issue`): the issues another lane holds on the forge. */
  forge_peers?: ForgePeer[];
  /** Present after the forge leg: every issue it probed, and the subset whose forge read failed. */
  forge_checked?: number[];
  forge_failed?: number[];
};

/** An issue the forge shows another actor working: `held_by` is the claim guard's `open-pr`, `branch:<ref>` or lane label name. */
export type ForgePeer = { issue: number; held_by: string };

/**
 * Merges the forge leg of the probed issues. A hold in any issue makes `peers`; with no hold, a failed
 * read of any issue makes `unknown` (only a clone-level `peers` or `unknown` is kept as is), so an
 * unreadable forge is never a clean `solo`.
 */
export function withForgeLeg(result: DetectResult, leg: { checked: number[]; peers: ForgePeer[]; failed: number[] }): DetectResult {
  const verdict = result.verdict !== 'solo' ? result.verdict : leg.peers.length ? 'peers' : leg.failed.length ? 'unknown' : 'solo';
  return { ...result, verdict, reach: 'clone+forge', forge_peers: leg.peers, forge_checked: leg.checked, forge_failed: leg.failed };
}

/** True when some record may be a live peer that `peers` does not list: an unreadable entry or an unchecked session. */
export const peersUndetermined = (d: Pick<DetectResult, 'unreadable' | 'unverified_sessions'> | null | undefined): boolean =>
  (d?.unreadable ?? 0) > 0 || (d?.unverified_sessions?.length ?? 0) > 0;

/** Stands for the registry dir itself in `unreadable_files` when it cannot be listed. */
export const REGISTRY_DIR_UNREADABLE = '(registry dir)';

// The worktree and host reach the gate only inside a double-quoted `--evidence "<row value>"`
// argument, so they may not carry what a double quote does not neutralise: `"`, `$`, a backtick,
// `\` or a control character. Session ids become file names and option text, so they stay
// strict. Git prints Windows toplevels with forward slashes (`C:/...`).
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const HOST_SESSION = /^[A-Za-z0-9._:-]{1,128}$/;
const HOST = /^[^\x00-\x20\x7f"$`\\]{1,253}$/;
const CMD_NAME = /^[^\x00-\x20\x7f"$`\\]{1,128}$/;
const WORKTREE = /^(?:\/|[A-Za-z]:\/)[^\x00-\x1f\x7f"$`\\]{0,4095}$/;

/** True for a session id usable as a registry file name: letters, digits, `_` and `-`, 64 at most. */
export const isSessionId = (v: unknown): v is string => typeof v === 'string' && SESSION_ID.test(v);
/** True for a host cross-session id (or a configured `manager_session`) safe to print in a gate option. */
export const isHostSession = (v: unknown): v is string => typeof v === 'string' && HOST_SESSION.test(v);

const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isNullable = (v: unknown, ok: (x: unknown) => boolean): boolean => v === null || ok(v);
const isIssueNumber = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
/** True for a process id: a positive integer. */
export const isPid = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/** A record file's text, or null when it is torn, foreign, version-skewed or carries an unsafe string. Never throws. */
export function parseRecord(text: string): PeerRecord | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const valid =
    r.version === 1 &&
    isSessionId(r.session) &&
    typeof r.worktree === 'string' &&
    WORKTREE.test(r.worktree) &&
    typeof r.host === 'string' &&
    HOST.test(r.host) &&
    isNullable(r.host_session, isHostSession) &&
    (r.host_pid === undefined || isNullable(r.host_pid, isPid)) &&
    (r.host_pid_started_at === undefined || isNullable(r.host_pid_started_at, isIso)) &&
    (r.host_pid_cmd === undefined || isNullable(r.host_pid_cmd, (v) => typeof v === 'string' && CMD_NAME.test(v))) &&
    PEER_ROLES.includes(r.role as PeerRole) &&
    isNullable(r.manager_session, isHostSession) &&
    Number.isInteger(r.turn) &&
    isIso(r.started_at) &&
    isIso(r.heartbeat_at) &&
    Array.isArray(r.claims) &&
    r.claims.every(isIssueNumber) &&
    (r.campaign_dir === undefined || (typeof r.campaign_dir === 'string' && WORKTREE.test(r.campaign_dir))) &&
    (r.replaced_by === undefined || isNullable(r.replaced_by, isSessionId));
  if (!valid) return null;
  return {
    version: 1,
    session: r.session as string,
    worktree: r.worktree as string,
    host: r.host as string,
    host_session: r.host_session as string | null,
    host_pid: (r.host_pid ?? null) as number | null,
    ...(typeof r.host_pid_started_at === 'string' ? { host_pid_started_at: r.host_pid_started_at } : {}),
    ...(typeof r.host_pid_cmd === 'string' ? { host_pid_cmd: r.host_pid_cmd } : {}),
    role: r.role as PeerRole,
    manager_session: r.manager_session as string | null,
    turn: r.turn as number,
    started_at: r.started_at as string,
    heartbeat_at: r.heartbeat_at as string,
    claims: r.claims as number[],
    ...(r.campaign_dir === undefined ? {} : { campaign_dir: r.campaign_dir as string }),
    ...(typeof r.replaced_by === 'string' ? { replaced_by: r.replaced_by } : {}),
  };
}

/** True for this session's record or an earlier session of this campaign (`supersededSessions`). */
export const isSelf = (r: PeerRecord, self: SelfIdentity): boolean => r.session === self.session || self.superseded.includes(r.session);

/** What `supersededSessions` knows about this session. */
export type SuccessorView = {
  session: string;
  worktree: string;
  host: string;
  /**
   * The id comes from the host session, not from the campaign dir's shared token, so two sessions
   * on one campaign dir differ and a same-worktree record may be another live session's.
   */
  hostScoped: boolean;
  /** This session's host process id, or null when unknown. */
  pid: number | null;
  /** The campaign dir's last host-scoped session (`.tmp/campaign-last-session.json`), or null. */
  lastSession: string | null;
  /** When this session's own record started, or null before its first heartbeat. */
  startedAtMs: number | null;
};

/** Whether a live process on this host is running this session id. */
type SessionProbe = (session: string) => boolean | ScanUnknown;

/**
 * Whether `r`'s recorded host process is proven gone on `host`: its pid no longer exists and no
 * live process on this host is running `r.session` (a resumed session keeps its session id under a
 * new pid until its record is refreshed). A record without a pid or from another host is never
 * proven gone.
 */
const isRecordHostGone = (
  r: Pick<PeerRecord, 'host' | 'host_pid'> & { session?: string },
  host: string,
  pidAlive: (pid: number) => boolean,
  sessionAlive: SessionProbe,
): boolean => r.host === host && r.host_pid !== null && !pidAlive(r.host_pid) && (r.session === undefined || sessionAlive(r.session) === false);

const PS_LINE = /^\s*(\d+)\s+(\S+)\s+(.*)$/;
const PS_LSTART_LINE = /^\s*(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;
const RESUME_FLAG_ID = /(?:^|\s)(?:--resume|--session-id)(?:=|\s+)(['"]?)([A-Za-z0-9_][A-Za-z0-9_-]{0,63})\1(?=\s|$)/g;
const CLAUDE_SHORT_RESUME_ID = /(?:^|\s)-r(?:=|\s+)(['"]?)([A-Za-z0-9_][A-Za-z0-9_-]{0,63})\1(?=\s|$)/g;
const FORK_SESSION_FLAG = /(?:^|\s)--fork-session(?=\s|$)/;

/** Allowed rounding/jitter window between `ps lstart` (1s precision) and a recorded process start or heartbeat timestamp. */
export const PID_START_TOLERANCE_MS = 2_000;

/** Metadata for one live process on this host, parsed from `ps`. */
export type LiveProcessInfo = {
  pid: number;
  /** Process birth time in epoch ms (`ps lstart`), or null when unavailable. */
  startedAtMs: number | null;
  /** Full command line (`ps args`). */
  args: string;
  /** True for a zombie (`stat` starting with `Z`). */
  zombie?: boolean;
};

const baseName = (tok: string | undefined): string => (tok ? tok.replace(/^.*\//, '').replace(/\.exe$/i, '') : '');

/** Splits `ps args` and unwraps a leading `env [VAR=VAL|-i|-0]* [--]` wrapper. */
const unwrapEnvTokens = (args: string): string[] => {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  let i = 0;
  if (baseName(tokens[0]) === 'env') {
    i = 1;
    while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!) || tokens[i] === '-i' || tokens[i] === '-0')) i += 1;
    if (tokens[i] === '--') i += 1;
  }
  return tokens.slice(i);
};

const isClaudeProcess = (args: string): boolean => {
  const tokens = unwrapEnvTokens(args);
  const cmd = baseName(tokens[0]);
  if (cmd === 'claude') return true;
  return (cmd === 'node' || cmd === 'bun') && baseName(tokens[1]) === 'claude';
};

/**
 * Normalised executable name of a `ps args` line (unwrapping `env`), returning `'claude'` for any
 * Claude CLI invocation and the executable basename otherwise. Returns null when empty or unsafe.
 */
export function commandOfArgs(args: string): string | null {
  if (isClaudeProcess(args)) return 'claude';
  const cmd = baseName(unwrapEnvTokens(args)[0]);
  return cmd && CMD_NAME.test(cmd) ? cmd : null;
}

/**
 * True when `args` explicitly runs `session` via `--resume`, `--session-id`, or (`claude`) `-r`.
 * Returns false when `--fork-session` is present: a forked session runs a new session id even
 * though its command line still names the ancestor session it forked from.
 */
export function processArgsNamesSession(args: string, session: string): boolean {
  if (FORK_SESSION_FLAG.test(args)) return false;
  for (const hit of args.matchAll(RESUME_FLAG_ID)) {
    if (hit[2] === session) return true;
  }
  if (isClaudeProcess(args)) {
    for (const hit of args.matchAll(CLAUDE_SHORT_RESUME_ID)) {
      if (hit[2] === session) return true;
    }
  }
  return false;
}

/**
 * Parses `TZ=UTC LC_ALL=C ps -ww -eo pid=,stat=,lstart=,args=` into a map of pid → process info.
 * Skips `excludePid` and unparseable lines.
 */
export function liveProcessesFromPs(psOutput: string, excludePid?: number): Map<number, LiveProcessInfo> {
  const out = new Map<number, LiveProcessInfo>();
  for (const line of psOutput.split('\n')) {
    const m = PS_LSTART_LINE.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (!isPid(pid) || pid === excludePid) continue;
    const stat = m[2]!;
    const parsedStart = Date.parse(`${m[3]!} UTC`);
    const args = m[4]!;
    out.set(pid, {
      pid,
      startedAtMs: Number.isNaN(parsedStart) ? null : parsedStart,
      args,
      zombie: stat.startsWith('Z'),
    });
  }
  return out;
}

/** Whether a process started at `startedAtMs` is the one recorded as started at `recorded`. */
const startsAt = (startedAtMs: number, recorded: string): boolean => Math.abs(startedAtMs - Date.parse(recorded)) <= PID_START_TOLERANCE_MS;

/**
 * Whether `proc` (the process currently holding `r.host_pid`) is verified to be the recorded
 * session rather than a reused pid belonging to another process:
 * - must exist and not be a zombie;
 * - either its command line explicitly carries `r.session`,
 * - or its command matches (`r.host_pid_cmd` when recorded, else `claude` for legacy records) and
 *   its start time matches (`r.host_pid_started_at` within `PID_START_TOLERANCE_MS` when recorded,
 *   else at or before `r.heartbeat_at + PID_START_TOLERANCE_MS`).
 */
export function isHostProcessVerified(
  r: Pick<PeerRecord, 'session' | 'heartbeat_at' | 'host_pid_started_at' | 'host_pid_cmd'>,
  proc: LiveProcessInfo | null | undefined,
): boolean {
  if (!proc || proc.zombie) return false;
  if (processArgsNamesSession(proc.args, r.session)) return true;
  const cmd = commandOfArgs(proc.args);
  const cmdMatches = r.host_pid_cmd !== undefined ? cmd === r.host_pid_cmd : isClaudeProcess(proc.args);
  if (!cmdMatches || proc.startedAtMs === null) return false;
  if (r.host_pid_started_at !== undefined) {
    return startsAt(proc.startedAtMs, r.host_pid_started_at);
  }
  return proc.startedAtMs <= Date.parse(r.heartbeat_at) + PID_START_TOLERANCE_MS;
}

/**
 * Session ids currently running in live (non-zombie) processes on this host, parsed from
 * `ps -eo pid=,stat=,args=`. Matches `--resume <id>` and `--session-id <id>` on any process, and
 * `-r <id>` on a `claude` process (never `grep -r` or `rm -r`). Skips `excludePid` so the caller
 * never matches itself.
 */
export function liveResumedSessionsFromPs(psOutput: string, excludePid?: number): Set<string> {
  const live = new Set<string>();
  for (const line of psOutput.split('\n')) {
    const m = PS_LINE.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const stat = m[2]!;
    const args = m[3]!;
    if (pid === excludePid || stat.startsWith('Z') || FORK_SESSION_FLAG.test(args)) continue;
    for (const hit of args.matchAll(RESUME_FLAG_ID)) {
      if (isSessionId(hit[2])) live.add(hit[2]);
    }
    if (isClaudeProcess(args)) {
      for (const hit of args.matchAll(CLAUDE_SHORT_RESUME_ID)) {
        if (isSessionId(hit[2])) live.add(hit[2]);
      }
    }
  }
  return live;
}

/**
 * The records in this worktree on this host that are this campaign's own earlier sessions (a
 * resume in a new session, `/clear`, `--fork-session` after the old one exited, a lost token),
 * not a peer. With a recorded host pid: superseded when it is this same host process or that
 * process is gone and the session id is not running under another process, so a live host-scoped
 * session (including one resumed under a new pid) is always a peer. Without one: for a token id,
 * always (the campaign before its token was lost); for a host-scoped id, only when it is the
 * campaign dir's `lastSession` and did not heartbeat after this session's first heartbeat, so a
 * live token-mode session's record stays a peer (and a dead one lapses with its lease).
 */
export function supersededSessions(
  records: PeerRecord[],
  me: SuccessorView,
  pidAlive: (pid: number) => boolean,
  sessionAlive: SessionProbe = () => false,
): string[] {
  return records
    .filter((r) => r.session !== me.session && r.worktree === me.worktree && r.host === me.host)
    .filter((r) =>
      r.host_pid !== null
        ? r.host_pid === me.pid || (!pidAlive(r.host_pid) && sessionAlive(r.session) === false)
        : !me.hostScoped || (r.session === me.lastSession && (me.startedAtMs === null || Date.parse(r.heartbeat_at) <= me.startedAtMs)),
    )
    .map((r) => r.session);
}

/**
 * The records on this host whose recorded host process no longer exists and whose session id is
 * not running under another process, in any worktree: their session is over, so the lease does not
 * hold a peer for it. A record without a pid, from another host or from `selfSession` is never
 * listed (fail closed: it keeps today's lease behaviour).
 */
export function goneSessions(
  records: PeerRecord[],
  host: string,
  selfSession: string,
  pidAlive: (pid: number) => boolean,
  sessionAlive: SessionProbe = () => false,
): string[] {
  return records.filter((r) => r.session !== selfSession && isRecordHostGone(r, host, pidAlive, sessionAlive)).map((r) => r.session);
}

type LapsedProbes = {
  nowMs: number;
  pidAlive: (pid: number) => boolean;
  processInfo: (pid: number) => LiveProcessInfo | null | ScanUnknown;
  sessionAlive: SessionProbe;
  leaseMs: number;
};

/**
 * Same-host records of other sessions past their lease, sorted by what their processes show: true
 * when the recorded host process or another process running the session is found, `SCAN_UNKNOWN`
 * when neither is found and a scan that could have found it did not run. Others are left out.
 */
function lapsedChecks(records: PeerRecord[], host: string, selfSession: string, p: LapsedProbes): Map<string, true | ScanUnknown> {
  const out = new Map<string, true | ScanUnknown>();
  for (const r of records) {
    if (r.session === selfSession || r.host !== host || r.host_pid === null) continue;
    if (r.replaced_by !== undefined) continue;
    if (tooFuture(r, p.nowMs) || p.nowMs - Date.parse(r.heartbeat_at) <= p.leaseMs) continue;
    const info = p.pidAlive(r.host_pid) ? p.processInfo(r.host_pid) : null;
    if (info !== SCAN_UNKNOWN && isHostProcessVerified(r, info)) {
      out.set(r.session, true);
      continue;
    }
    const running = p.sessionAlive(r.session);
    if (running === true) out.set(r.session, true);
    else if (info === SCAN_UNKNOWN || running === SCAN_UNKNOWN) out.set(r.session, SCAN_UNKNOWN);
  }
  return out;
}

const sessionsWith = (checks: Map<string, true | ScanUnknown>, wanted: true | ScanUnknown): string[] =>
  [...checks].filter(([, found]) => found === wanted).map(([session]) => session);

/**
 * Same-host records past their lease whose recorded host process is still alive and verified to be
 * the recorded session (either `r.host_pid` passes `isHostProcessVerified`, or a live process on
 * this host is running `r.session` via `sessionAlive`). Records without a `host_pid`, from another
 * host, or from `selfSession` are never listed and keep pure lease behaviour.
 */
export function pidVerifiedSessions(
  records: PeerRecord[],
  host: string,
  selfSession: string,
  nowMs: number,
  pidAlive: (pid: number) => boolean,
  processInfo: LapsedProbes['processInfo'],
  sessionAlive: SessionProbe = () => false,
  leaseMs = PEER_LEASE_MS,
): string[] {
  return sessionsWith(lapsedChecks(records, host, selfSession, { nowMs, pidAlive, processInfo, sessionAlive, leaseMs }), true);
}

/** The records `pidVerifiedSessions` could neither verify nor rule out because a process scan is `SCAN_UNKNOWN`. */
export function pidUnverifiedSessions(
  records: PeerRecord[],
  host: string,
  selfSession: string,
  nowMs: number,
  pidAlive: (pid: number) => boolean,
  processInfo: LapsedProbes['processInfo'],
  sessionAlive: SessionProbe = () => false,
  leaseMs = PEER_LEASE_MS,
): string[] {
  return sessionsWith(lapsedChecks(records, host, selfSession, { nowMs, pidAlive, processInfo, sessionAlive, leaseMs }), SCAN_UNKNOWN);
}

/**
 * The records of this host that `session`, now running on process `pid`, replaced there: every other
 * one holding that pid. A record with a recorded start time counts only when the process is shown to
 * have it, so a lookup that finds nothing or is `SCAN_UNKNOWN` leaves it alone.
 */
export function sessionsReplacedOn(
  records: PeerRecord[],
  host: string,
  session: string,
  pid: number,
  processInfo: LapsedProbes['processInfo'],
): string[] {
  const isThatProcess = (recorded: string): boolean => {
    const proc = processInfo(pid);
    return proc !== null && proc !== SCAN_UNKNOWN && !proc.zombie && proc.startedAtMs !== null && startsAt(proc.startedAtMs, recorded);
  };
  return records
    .filter((r) => r.session !== session && r.host === host && r.host_pid === pid && r.replaced_by !== session)
    .filter((r) => r.host_pid_started_at === undefined || isThatProcess(r.host_pid_started_at))
    .map((r) => r.session);
}

/** A heartbeat dated more than one lease ahead is not trusted (capped at now + lease). */
const tooFuture = (r: PeerRecord, nowMs: number): boolean => Date.parse(r.heartbeat_at) - nowMs > PEER_LEASE_MS;

/** Records of other sessions whose heartbeat is within the lease (or whose same-host process is verified alive past the lease via `self.pid_verified`), dated no further ahead than one lease, minus those whose host process is gone (`self.gone`). */
export function livePeers(records: PeerRecord[], self: SelfIdentity, nowMs: number, leaseMs = PEER_LEASE_MS): PeerRecord[] {
  return records.filter(
    (r) =>
      !isSelf(r, self) &&
      !self.gone?.includes(r.session) &&
      !tooFuture(r, nowMs) &&
      (nowMs - Date.parse(r.heartbeat_at) <= leaseMs || (self.pid_verified?.includes(r.session) ?? false)),
  );
}

/**
 * Whether every one of `records` that was running at `at` is proven gone: its host process no longer exists and its
 * session id is not running under another process. False when none was running then, or one has no process id to
 * check, since neither proves anything. A replaced session of a live process (`/clear`) or a session resumed under
 * another pid is not gone.
 */
export function ownerGoneAt(
  records: (Pick<PeerRecord, 'started_at' | 'heartbeat_at' | 'host' | 'host_pid'> & { session?: string })[],
  host: string,
  pidAlive: (pid: number) => boolean,
  sessionAlive: SessionProbe = () => false,
): (at: number) => boolean {
  return (at) => {
    const running = records.filter((r) => Date.parse(r.started_at) <= at && at - Date.parse(r.heartbeat_at) <= PEER_LEASE_MS);
    return running.length > 0 && running.every((r) => isRecordHostGone(r, host, pidAlive, sessionAlive));
  };
}

/**
 * The note forge-sync writes on an entry held for a live peer: `another session: <session id>`.
 * Such an entry is the peer's, so `claimsOf` never claims it back.
 */
export const ANOTHER_SESSION = 'another session:';

/** Issue number (as a queue key) → the live peer session that claims it. */
export function peerClaims(peers: Pick<PeerRecord, 'session' | 'claims'>[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of peers) for (const n of p.claims) out[String(n)] = p.session;
  return out;
}

/**
 * Issue number (as a queue key) → the own-lane `in-progress:<lane>` label on an entry this campaign
 * never moved: no PR, no dispatch stamp, phase absent or `handle`, no initiative milestone, and no
 * claim in `own` (this session's records). Such a label is a same-lane session's claim, which may
 * publish no record this clone can read (a linked worktree with no queue). A claim this campaign
 * wrote outlives a step (the entry returns to `ready` with a later phase) or comes from
 * `initiative-claim.ts`, so neither counts. Another lane's label is not counted: forge-sync holds it
 * as `another lane:`. `wave-plan` drops a label whose claim was left behind (`isClaimAbandoned`); the label itself leaves with the label lease
 * (`findStaleOwnClaims`).
 */
export function labelClaims(issues: Record<string, QueueIssue>, lanes: ReadonlySet<string>, own: readonly number[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, e] of Object.entries(issues)) {
    const moved = typeof e.pr === 'number' || Boolean(e.dispatch) || (e.phase !== undefined && e.phase !== 'handle') || e.initiative !== undefined;
    if (DONE_STATUSES.includes(e.status ?? '') || moved || own.includes(Number(key))) continue;
    const label = (e.labels ?? []).find((l) => l.startsWith(LANE_LABEL_PREFIX) && lanes.has(laneOfLabel(l) ?? ''));
    if (label) out[key] = label;
  }
  return out;
}

/** True for a queue note holding the entry for a live peer (`ANOTHER_SESSION`). */
export const isPeerHold = (notes: string | null | undefined): boolean => (notes ?? '').startsWith(`${ANOTHER_SESSION} `);

/** What this session claims: every non-done queue entry that is `in-flight`, or carries a PR and is not held for a peer. */
export function claimsOf(queue: QueueJson | null): number[] {
  return Object.entries(queue?.issues ?? {})
    .filter(([, e]) => !DONE_STATUSES.includes(e.status ?? '') && (e.status === 'in-flight' || ((e.pr ?? null) !== null && !isPeerHold(e.notes))))
    .map(([n]) => Number(n))
    .filter(isIssueNumber)
    .sort((a, b) => a - b);
}

/** True when record `a` started before `b`: `started_at` first, then session id, so two sessions never both win. */
const startedBefore = (a: Pick<PeerRecord, 'session' | 'started_at'>, b: Pick<PeerRecord, 'session' | 'started_at'>): boolean => {
  const delta = Date.parse(a.started_at) - Date.parse(b.started_at);
  return delta !== 0 ? delta < 0 : a.session < b.session;
};

/**
 * The units a host-scoped session publishes as its own: what it recorded, inherited from a
 * superseded predecessor or just captured, kept only while the queue entry exists, is not done and is
 * not held for a peer, minus a unit a live older record also claims. A unit no live record claims is
 * published by no session (orphans stay unpublished, ADR-057). An `undefined` queue could not be read:
 * it drops no unit, since publishing none would offer this session's units to its peers.
 */
export function sessionClaims(input: {
  queue: QueueJson | null | undefined;
  recorded: number[];
  inherited: number[];
  captured: number[];
  liveRecords: PeerRecord[];
  self: Pick<PeerRecord, 'session' | 'started_at'>;
}): number[] {
  const entries = input.queue?.issues ?? {};
  const older = input.liveRecords.filter((r) => startedBefore(r, input.self));
  const own = new Set([...input.recorded, ...input.inherited, ...input.captured]);
  const heldInQueue = (n: number): boolean => {
    const e = entries[String(n)];
    return e !== undefined && !DONE_STATUSES.includes(e.status ?? '') && !isPeerHold(e.notes);
  };
  return [...own]
    .filter((n) => (input.queue === undefined || heldInQueue(n)) && !older.some((r) => r.claims.includes(n)))
    .sort((a, b) => a - b);
}

/** Within one lease of now, either way: an mtime further ahead is as untrusted as one further back. */
const fresh = (mtimeMs: number, nowMs: number): boolean => Math.abs(nowMs - mtimeMs) <= PEER_LEASE_MS;

/**
 * Splits registry entries into readable records and the unreadable file names. An entry that is
 * not a regular file (text null), does not parse, is not named `<session>.json`, or carries a
 * heartbeat dated beyond now + lease is unreadable while its mtime is fresh; outside that window it
 * is dead like any expired record, so no entry holds the gate forever. This session's own file is
 * never counted: its next heartbeat rewrites it.
 */
function readEntries(entries: RegistryEntry[], self: SelfIdentity, nowMs: number): { records: PeerRecord[]; unreadable: string[] } {
  const records: PeerRecord[] = [];
  const unreadable: string[] = [];
  for (const e of entries) {
    const r = e.text === null ? null : parseRecord(e.text);
    if (r && `${r.session}.json` === e.file && !tooFuture(r, nowMs)) records.push(r);
    else if (e.file !== `${self.session}.json` && fresh(e.mtimeMs, nowMs)) unreadable.push(e.file);
  }
  return { records, unreadable: unreadable.sort() };
}

/** The `detect` verdict: live peers with their age and coordination, plus the unreadable count (an unreadable dir counts one). */
export function detectPeers(entries: RegistryEntry[], self: SelfIdentity, nowMs: number, { dirError = false } = {}): DetectResult {
  const read = readEntries(entries, self, nowMs);
  const unreadable_files = dirError ? [REGISTRY_DIR_UNREADABLE, ...read.unreadable] : read.unreadable;
  const unreadable = unreadable_files.length;
  const peers = livePeers(read.records, self, nowMs).map((r): DetectedPeer => {
    const names_me = self.host_session !== null && r.manager_session === self.host_session;
    const joined = self.manager_session !== null && r.host_session === self.manager_session;
    const sibling = self.manager_session !== null && r.manager_session === self.manager_session;
    const liveness: PeerLiveness = nowMs - Date.parse(r.heartbeat_at) <= PEER_LEASE_MS ? 'lease' : 'pid-verified';
    return {
      session: r.session,
      worktree: r.worktree,
      host: r.host,
      host_session: r.host_session,
      role: r.role,
      manager_session: r.manager_session,
      turn: r.turn,
      heartbeat_at: r.heartbeat_at,
      heartbeat_age_minutes: Math.max(0, Math.round((nowMs - Date.parse(r.heartbeat_at)) / 60_000)),
      liveness,
      claims: r.claims,
      ...(r.campaign_dir === undefined ? {} : { campaign_dir: r.campaign_dir }),
      names_me,
      coordinated: names_me || joined || sibling,
    };
  });
  const unverified = read.records
    .filter((r) => !isSelf(r, self) && !self.gone?.includes(r.session) && self.pid_unverified?.includes(r.session))
    .map((r) => r.session)
    .sort();
  return {
    verdict: peers.length ? 'peers' : unreadable || unverified.length ? 'unknown' : 'solo',
    reach: 'clone',
    unreadable,
    unreadable_files,
    peers,
    ...(unverified.length ? { unverified_sessions: unverified } : {}),
  };
}

/**
 * The `host_session` "Join as peer" would write as `manager_session`: a live manager's own id,
 * else the manager a live peer already follows, else a solo peer's id. Ties go by session id,
 * never by directory order. Null when no peer can be joined.
 */
export function joinTarget(peers: DetectedPeer[]): string | null {
  const sorted = [...peers].sort((a, b) => a.session.localeCompare(b.session));
  return (
    sorted.find((p) => p.role === 'manager' && p.host_session)?.host_session ??
    sorted.find((p) => p.role === 'peer' && p.manager_session)?.manager_session ??
    sorted.find((p) => p.host_session)?.host_session ??
    null
  );
}
