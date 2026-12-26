// Queue-file schema, constants, and validation for the file-backed merge train.

export const QUEUE_STATUSES = ['queued', 'merging', 'merged', 'dropped', 'blocked'] as const;
export type TrainStatus = (typeof QUEUE_STATUSES)[number];
export type TrainClass = 'ready' | 'waiting' | 'stuck' | 'blocked';

export type TrainPr = {
  pr: number;
  status: TrainStatus;
  first_seen_at: string;
  gate_absent_since: string | null;
  gate_timeout_reruns: number;
  rebases: number;
  transient_reruns: number;
  /** Merge attempts whose landing no later read confirmed while the PR stayed open. */
  unconfirmed_attempts: number;
  /**
   * When a block that waiting can clear was last set; null for a block only a new head clears. It stays
   * on the re-queued entry, where it orders the retries (`nextReady`).
   */
  expiring_block_since: string | null;
  last_class: TrainClass | null;
  last_reason: string | null;
  merging_head: string | null;
  merged_at: string | null;
  /** Stacked-merge opt-in for this PR: the base branch it may land into instead of `target_branch`. */
  stacked_into?: string;
};

export type TrainQueue = {
  version: 1;
  repo: string;
  merge_command: string[];
  stuck_after_minutes: number;
  drift_exit_code: number;
  transient_exit_code: number | null;
  /** The branch whose check health gates every merge. */
  target_branch: string;
  prs: TrainPr[];
  refreshed_at: string;
};

export const DEFAULT_STUCK_AFTER_MINUTES = 20;
export const DEFAULT_DRIFT_EXIT_CODE = 3;
export const DEFAULT_TARGET_BRANCH = 'main';
export const MAX_TARGET_WALKBACK_COMMITS = 10;
/** Exit code a merge command returns when its gate wait timed out (`timeout(1)` convention). */
export const GATE_TIMEOUT_EXIT_CODE = 124;
/** A merge command may be re-run once after a gate timeout, a branch rebased once after drift, and transient refusals re-queued up to 3 times. */
export const MAX_GATE_TIMEOUT_RERUNS = 1;
export const MAX_REBASES = 1;
export const MAX_TRANSIENT_RERUNS = 3;
/** A merge attempt that never landed is repeated this many times before the PR stops holding the train. */
export const MAX_UNCONFIRMED_RERUNS = 3;
/** A held queue lock older than this is reclaimed even when its pid is still alive. */
export const MERGE_TRAIN_LOCK_LEASE_MS = 10 * 60 * 1000;
/** A merge command is killed this long after it starts, a minute inside the lease, so the lock outlives it. */
export const MERGE_COMMAND_TIMEOUT_MS = MERGE_TRAIN_LOCK_LEASE_MS - 60 * 1000;

const CLASSES: readonly TrainClass[] = ['ready', 'waiting', 'stuck', 'blocked'];
const COUNT_KEYS = ['gate_timeout_reruns', 'rebases', 'transient_reruns', 'unconfirmed_attempts'] as const;
const TIMESTAMP_KEYS = ['gate_absent_since', 'expiring_block_since'] as const;

const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isExitCode = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 255;
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v !== '';

const assertPrCountersAndTimestamps = (e: Record<string, unknown>, where: string): void => {
  for (const key of COUNT_KEYS) {
    if (e[key] !== undefined && !isCount(e[key])) throw new Error(`${where}.${key} must be a non-negative integer`);
  }
  for (const key of TIMESTAMP_KEYS) {
    if (e[key] != null && !isIso(e[key])) throw new Error(`${where}.${key} must be an ISO8601 string or null`);
  }
};

const parsePr = (raw: unknown, index: number, nowIso: string): TrainPr => {
  const e = (raw ?? {}) as Record<string, unknown>;
  const where = `prs[${index}]`;
  if (typeof e.pr !== 'number' || !Number.isInteger(e.pr) || e.pr <= 0) throw new Error(`${where}.pr must be a positive integer`);
  const status = e.status ?? 'queued';
  if (!(QUEUE_STATUSES as readonly unknown[]).includes(status)) throw new Error(`${where}.status must be one of ${QUEUE_STATUSES.join(', ')}`);
  assertPrCountersAndTimestamps(e, where);
  if (e.last_class != null && !CLASSES.includes(e.last_class as TrainClass)) throw new Error(`${where}.last_class must be one of ${CLASSES.join(', ')} or null`);
  if (e.stacked_into != null && !isNonEmptyString(e.stacked_into)) throw new Error(`${where}.stacked_into must be a non-empty string`);
  return {
    pr: e.pr,
    ...(typeof e.stacked_into === 'string' ? { stacked_into: e.stacked_into } : {}),
    status: status as TrainStatus,
    first_seen_at: isIso(e.first_seen_at) ? e.first_seen_at : nowIso,
    gate_absent_since: (e.gate_absent_since as string | null | undefined) ?? null,
    gate_timeout_reruns: (e.gate_timeout_reruns as number | undefined) ?? 0,
    rebases: (e.rebases as number | undefined) ?? 0,
    transient_reruns: (e.transient_reruns as number | undefined) ?? 0,
    unconfirmed_attempts: (e.unconfirmed_attempts as number | undefined) ?? 0,
    expiring_block_since: (e.expiring_block_since as string | null | undefined) ?? null,
    last_class: (e.last_class as TrainClass | null | undefined) ?? null,
    last_reason: typeof e.last_reason === 'string' ? e.last_reason : null,
    merging_head: typeof e.merging_head === 'string' ? e.merging_head : null,
    merged_at: isIso(e.merged_at) ? e.merged_at : null,
  };
};

const parseQueueHeader = (q: Record<string, unknown>): { repo: string; merge_command: string[]; stuck_after_minutes: number } => {
  if (q.version !== 1) throw new Error('queue file version must be 1');
  if (typeof q.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(q.repo)) throw new Error('queue file repo must be "owner/name"');
  const cmd = q.merge_command;
  if (!Array.isArray(cmd) || cmd.length === 0 || !cmd.every((a) => typeof a === 'string')) {
    throw new Error('queue file merge_command must be a non-empty array of strings');
  }
  const stuck = q.stuck_after_minutes ?? DEFAULT_STUCK_AFTER_MINUTES;
  if (typeof stuck !== 'number' || !(stuck > 0)) throw new Error('queue file stuck_after_minutes must be a positive number');
  return { repo: q.repo, merge_command: cmd, stuck_after_minutes: stuck };
};

const parseExitCodes = (q: Record<string, unknown>): { drift_exit_code: number; transient_exit_code: number | null } => {
  const drift = q.drift_exit_code ?? DEFAULT_DRIFT_EXIT_CODE;
  if (!isExitCode(drift)) throw new Error('queue file drift_exit_code must be an integer in 1..255');
  if (drift === GATE_TIMEOUT_EXIT_CODE) {
    throw new Error(`queue file drift_exit_code (${drift}) must not collide with gate timeout (${GATE_TIMEOUT_EXIT_CODE})`);
  }
  const transient = q.transient_exit_code ?? null;
  if (transient === null) return { drift_exit_code: drift, transient_exit_code: null };
  if (!isExitCode(transient)) throw new Error('queue file transient_exit_code must be an integer in 1..255 or null');
  if (transient === drift || transient === GATE_TIMEOUT_EXIT_CODE) {
    throw new Error(`queue file transient_exit_code (${transient}) must not collide with drift_exit_code (${drift}) or gate timeout (${GATE_TIMEOUT_EXIT_CODE})`);
  }
  return { drift_exit_code: drift, transient_exit_code: transient };
};

const parsePrList = (rawPrs: unknown, nowIso: string): TrainPr[] => {
  if (!Array.isArray(rawPrs)) throw new Error('queue file prs must be an array');
  const prs = rawPrs.map((p, i) => parsePr(p, i, nowIso));
  if (new Set(prs.map((p) => p.pr)).size !== prs.length) throw new Error('queue file prs must not repeat a PR number');
  return prs;
};

/** The queue file's parsed content with every optional field defaulted; throws a reason on an invalid file. */
export const parseQueue = (raw: unknown, nowIso: string): TrainQueue => {
  const q = (raw ?? {}) as Record<string, unknown>;
  const header = parseQueueHeader(q);
  const exitCodes = parseExitCodes(q);
  const target = q.target_branch ?? DEFAULT_TARGET_BRANCH;
  if (!isNonEmptyString(target)) throw new Error('queue file target_branch must be a non-empty string');
  const prs = parsePrList(q.prs, nowIso);
  return {
    version: 1,
    ...header,
    ...exitCodes,
    target_branch: target,
    prs,
    refreshed_at: isIso(q.refreshed_at) ? q.refreshed_at : nowIso,
  };
};
