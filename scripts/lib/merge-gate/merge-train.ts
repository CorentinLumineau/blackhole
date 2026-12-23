import type { CommitSummary } from '../forge-adapter/github-rest.ts';
import { ciVerdict, readHeadChecks, type CiVerdict, type HeadChecksReader, type TargetHealthPolicy } from './ci-verdict.ts';
import { assertPreMergeBase } from './merge-base.ts';
import { NEEDS_CHEF_LABEL } from '../campaign-status/queue.ts';
import { hasNeedsChefLabel } from './merge-risk.ts';
import type { PrReadiness } from './pr-readiness.ts';

// The pure half of the file-backed merge train (`scripts/merge-train.ts` wires it): the queue-file
// shape and validation, the per-PR classification, and the state transitions after a merge attempt.
// Every function takes the clock and the forge reads as arguments, so none of it touches I/O.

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
const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

const parsePr = (raw: unknown, index: number, nowIso: string): TrainPr => {
  const e = (raw ?? {}) as Record<string, unknown>;
  const where = `prs[${index}]`;
  if (typeof e.pr !== 'number' || !Number.isInteger(e.pr) || e.pr <= 0) throw new Error(`${where}.pr must be a positive integer`);
  const status = e.status ?? 'queued';
  if (!(QUEUE_STATUSES as readonly unknown[]).includes(status)) throw new Error(`${where}.status must be one of ${QUEUE_STATUSES.join(', ')}`);
  for (const key of ['gate_timeout_reruns', 'rebases', 'transient_reruns', 'unconfirmed_attempts'] as const) {
    if (e[key] !== undefined && !isCount(e[key])) throw new Error(`${where}.${key} must be a non-negative integer`);
  }
  for (const key of ['gate_absent_since', 'expiring_block_since'] as const) {
    if (e[key] != null && !isIso(e[key])) throw new Error(`${where}.${key} must be an ISO8601 string or null`);
  }
  if (e.last_class != null && !CLASSES.includes(e.last_class as TrainClass)) throw new Error(`${where}.last_class must be one of ${CLASSES.join(', ')} or null`);
  if (e.stacked_into != null && (typeof e.stacked_into !== 'string' || e.stacked_into === '')) throw new Error(`${where}.stacked_into must be a non-empty string`);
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

/** The queue file's parsed content with every optional field defaulted; throws a reason on an invalid file. */
export const parseQueue = (raw: unknown, nowIso: string): TrainQueue => {
  const q = (raw ?? {}) as Record<string, unknown>;
  if (q.version !== 1) throw new Error('queue file version must be 1');
  if (typeof q.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(q.repo)) throw new Error('queue file repo must be "owner/name"');
  const cmd = q.merge_command;
  if (!Array.isArray(cmd) || cmd.length === 0 || !cmd.every((a) => typeof a === 'string')) {
    throw new Error('queue file merge_command must be a non-empty array of strings');
  }
  const stuck = q.stuck_after_minutes ?? DEFAULT_STUCK_AFTER_MINUTES;
  if (typeof stuck !== 'number' || !(stuck > 0)) throw new Error('queue file stuck_after_minutes must be a positive number');
  const drift = q.drift_exit_code ?? DEFAULT_DRIFT_EXIT_CODE;
  if (typeof drift !== 'number' || !Number.isInteger(drift) || drift <= 0 || drift > 255) throw new Error('queue file drift_exit_code must be an integer in 1..255');
  const transient = q.transient_exit_code ?? null;
  if (transient !== null) {
    if (typeof transient !== 'number' || !Number.isInteger(transient) || transient <= 0 || transient > 255) {
      throw new Error('queue file transient_exit_code must be an integer in 1..255 or null');
    }
    if (transient === drift || transient === GATE_TIMEOUT_EXIT_CODE) {
      throw new Error(`queue file transient_exit_code (${transient}) must not collide with drift_exit_code (${drift}) or gate timeout (${GATE_TIMEOUT_EXIT_CODE})`);
    }
  }
  const target = q.target_branch ?? DEFAULT_TARGET_BRANCH;
  if (typeof target !== 'string' || target === '') throw new Error('queue file target_branch must be a non-empty string');
  if (!Array.isArray(q.prs)) throw new Error('queue file prs must be an array');
  const prs = q.prs.map((p, i) => parsePr(p, i, nowIso));
  if (new Set(prs.map((p) => p.pr)).size !== prs.length) throw new Error('queue file prs must not repeat a PR number');
  return {
    version: 1,
    repo: q.repo,
    merge_command: cmd as string[],
    stuck_after_minutes: stuck,
    drift_exit_code: drift,
    transient_exit_code: transient,
    target_branch: target,
    prs,
    refreshed_at: isIso(q.refreshed_at) ? q.refreshed_at : nowIso,
  };
};

export type TargetBlock = { state: 'red' | 'pending' | 'unreadable'; reason: string };

/**
 * Why no PR may merge into `branch` right now, or null. Under `strict` (default) only a green tip
 * passes; under `red_only` a pending verdict is allowed while red and failed reads still block, and so
 * does a pending that comes from `missing_config` (a required check that never ran: mistyped or never
 * registered), which no amount of waiting turns green.
 */
export const targetHealthBlock = (branch: string, health: CiVerdict | Error, policy: TargetHealthPolicy = 'strict'): TargetBlock | null => {
  if (health instanceof Error) return { state: 'unreadable', reason: `${branch} checks unreadable: ${health.message}` };
  if (health.verdict === 'green') return null;
  if (policy === 'red_only' && health.verdict === 'pending' && !health.missing_config) return null;
  const names = health.verdict === 'red' ? health.failing : health.pending;
  const config = health.missing_config ? ` (missing_config ${health.missing_config}: no required check ran on the tip)` : '';
  return { state: health.verdict, reason: `${branch} checks ${health.verdict}${names.length ? `: ${names.join(', ')}` : ''}${config}` };
};

/** True when `files` is non-empty and every file matches at least one glob in `ignoredPaths`. */
export const allPathsIgnored = (files: readonly string[], ignoredPaths: readonly string[]): boolean => {
  if (files.length === 0 || ignoredPaths.length === 0) return false;
  const globs = ignoredPaths.map((p) => new Bun.Glob(p));
  return files.every((f) => globs.some((g) => g.match(f)));
};

export type TargetHealthReader = HeadChecksReader & {
  viewBranchHeadSha: (repo: string, branch: string) => string;
  viewCommitSummary: (repo: string, sha: string) => CommitSummary;
};

/**
 * Evaluates target-branch check health. When `required` is non-empty and absent on the tip, walks
 * back through recent commits that touched only `ignoredPaths` (bounded at `MAX_TARGET_WALKBACK_COMMITS`).
 * Fails closed on red checks, unreadable responses, truncated commit file lists, or non-ignored commits.
 */
export const evaluateTargetHealth = (
  { repo, branch, required, ignored, ignoredPaths = [], gateWorkflows = [] }: { repo: string; branch: string; required: readonly string[]; ignored: readonly string[]; ignoredPaths?: readonly string[]; gateWorkflows?: readonly string[] },
  reader: TargetHealthReader,
): CiVerdict => {
  const judgeSha = (sha: string): { verdict: CiVerdict; hasRequired: boolean } => {
    const checks = readHeadChecks(repo, sha, reader, { requiredChecks: required, gateWorkflows, ignoredChecks: ignored });
    const onTip = required.filter((name) => checks.some((c) => c.name === name));
    if (onTip.length > 0 || required.length === 0) {
      return { verdict: ciVerdict(checks, { requiredChecks: onTip, ignoredChecks: [...ignored] }), hasRequired: true };
    }
    const verdict = ciVerdict(checks, { requiredChecks: [...required], ignoredChecks: [...ignored] });
    return {
      verdict: verdict.verdict === 'red' ? verdict : { ...verdict, verdict: 'pending', missing_config: 'merge_ready.required_checks' },
      hasRequired: false,
    };
  };

  let sha = reader.viewBranchHeadSha(repo, branch);
  let current = judgeSha(sha);
  if (current.hasRequired || current.verdict.verdict === 'red' || ignoredPaths.length === 0) return current.verdict;

  for (let depth = 0; depth < MAX_TARGET_WALKBACK_COMMITS; depth++) {
    const commit = reader.viewCommitSummary(repo, sha);
    if (commit.filesTruncated || !allPathsIgnored(commit.files, ignoredPaths) || commit.parentShas.length === 0) {
      return current.verdict;
    }
    sha = commit.parentShas[0];
    current = judgeSha(sha);
    if (current.hasRequired || current.verdict.verdict === 'red') return current.verdict;
  }
  return current.verdict;
};

export type Classification = { class: TrainClass; reason: string; gate_absent_since: string | null };

/** A gate run that finished with one of these conclusions lets the PR merge. */
const PASSING = new Set(['success', 'neutral']);
const SHA = /^[0-9a-f]{40}$/;

/**
 * Where one queued PR stands. A draft is `waiting`: a merge attempt on it would block the entry until
 * its head changes. `ready` needs a passing gate run, no failed non-gate check, a
 * known-mergeable PR without the `needs-chef` hold whose base passes `assertPreMergeBase`, and, when it
 * carries the owner gate's pending label, a fresh owner approval. Absent gate runs, pending non-ignored
 * checks, truncated check snapshots, and unreadable check snapshots are `waiting` until
 * `stuckAfterMinutes` have passed since first observed (`gate_absent_since`), then `stuck`.
 * An unknown mergeability (`mergeable: null`) is `waiting`, never `blocked`.
 */
export const classifyPr = (
  readiness: PrReadiness,
  entry: Pick<TrainPr, 'gate_absent_since' | 'stacked_into'>,
  ctx: { gated: boolean; now: Date; stuckAfterMinutes: number; targetBranch: string },
): Classification => {
  const done = (cls: TrainClass, reason: string, since: string | null = null): Classification => ({ class: cls, reason, gate_absent_since: since });
  const timedWait = (waitingReason: string, stuckPrefix: string): Classification => {
    const since = entry.gate_absent_since ?? ctx.now.toISOString();
    const minutes = (ctx.now.getTime() - Date.parse(since)) / 60_000;
    return minutes > ctx.stuckAfterMinutes
      ? done('stuck', `${stuckPrefix} for ${Math.floor(minutes)} min`, since)
      : done('waiting', waitingReason, since);
  };
  if (readiness.blocking_reasons.includes('pr-not-open')) return done('blocked', 'pr-not-open');
  if (readiness.mergeable === false) return done('blocked', 'not-mergeable');
  if (hasNeedsChefLabel(readiness.labels)) return done('blocked', NEEDS_CHEF_LABEL);
  const base = assertPreMergeBase({ baseRefName: readiness.base_ref, targetBranch: ctx.targetBranch, stackedInto: entry.stacked_into });
  if (!base.ok) return done('blocked', base.reason as string);
  if (readiness.blocking_reasons.includes('draft')) return done('waiting', 'draft');
  if (readiness.blocking_reasons.includes('checks-truncated')) return timedWait('checks truncated', 'checks truncated');
  if (readiness.blocking_reasons.includes('checks-unreadable')) return timedWait('checks unreadable', 'checks unreadable');
  const gate = readiness.gate_run;
  if (gate === 'absent') return timedWait('gate run absent', 'gate run absent');
  if (gate.status !== 'completed') return done('waiting', `gate run ${gate.status}`);
  if (!PASSING.has(gate.conclusion ?? '')) return done('blocked', `gate-${gate.conclusion ?? 'unknown'}`);
  const failedChecks = readiness.blocking_reasons.find((r) => r.startsWith('checks-failed:'));
  if (failedChecks !== undefined) return done('blocked', failedChecks);
  if (readiness.blocking_reasons.includes('checks-pending')) return timedWait('checks pending', 'checks pending');
  if (readiness.mergeable === null) return done('waiting', 'mergeable-unknown');
  if (ctx.gated && readiness.owner_approved_fresh !== true) return done('blocked', 'owner-approval-not-fresh');
  if (!SHA.test(readiness.head_sha)) return done('blocked', 'head-sha-unreadable');
  return done('ready', 'gate passed');
};

/** Records a classification on the entry, returning the updated copy. */
export const withClassification = (entry: TrainPr, c: Classification): TrainPr => ({
  ...entry,
  gate_absent_since: c.gate_absent_since,
  last_class: c.class,
  last_reason: c.reason,
});

/** The merge command with `{pr}` and `{head}` replaced; both values are validated first, since the command is spawned without a shell. */
export const substituteMergeArgv = (template: string[], pr: number, head: string): string[] => {
  if (!Number.isInteger(pr) || pr <= 0) throw new Error(`refusing to substitute PR ${String(pr)}`);
  if (!SHA.test(head)) throw new Error(`refusing to substitute head ${JSON.stringify(head)}: not a 40-hex sha`);
  return template.map((arg) => arg.split('{pr}').join(String(pr)).split('{head}').join(head));
};

export type MergeAttempt = { status: number; stderr: string };
export type StepAction = 'merged' | 'rebased' | 'rerun' | 'none';
export type Outcome = { entry: TrainPr; action: StepAction };

const STDERR_TAIL_CHARS = 400;
const tail = (s: string): string => s.trim().slice(-STDERR_TAIL_CHARS);

/** The blocked entry; `expiringSince` is the time of a block that waiting can clear. */
const blockEntry = (entry: TrainPr, reason: string, expiringSince: string | null = null): TrainPr => ({
  ...entry,
  status: 'blocked',
  last_class: 'blocked',
  last_reason: reason,
  expiring_block_since: expiringSince,
});

/**
 * A blocked entry back in the queue for one attempt once an expiring block is `windowMinutes` old, else
 * the entry itself. Its counters stay at their limit, so a PR refused again waits out another window
 * instead of taking a full round of reruns. `merging_head` stays too, to notice a new head.
 */
export const releaseExpiredBlock = (entry: TrainPr, now: Date, windowMinutes: number): TrainPr => {
  if (entry.status !== 'blocked' || entry.expiring_block_since === null) return entry;
  if (now.getTime() - Date.parse(entry.expiring_block_since) < windowMinutes * 60_000) return entry;
  return { ...entry, status: 'queued' };
};

/**
 * The ready PR to attempt: queue order, but a retry of an expired block goes after every other PR, the
 * one blocked longest ago first. Otherwise a PR that is always refused would take every step.
 */
export const nextReady = (ready: readonly number[], prs: readonly TrainPr[]): number | undefined => {
  const since = (pr: number): string => prs.find((p) => p.pr === pr)?.expiring_block_since ?? '';
  return [...ready].sort((a, b) => (since(a) < since(b) ? -1 : since(a) > since(b) ? 1 : 0))[0];
};

/** A blocked entry back in the queue with every counter cleared: its PR has a new head. */
export const releaseForNewHead = (entry: TrainPr): TrainPr => ({
  ...entry,
  status: 'queued',
  merging_head: null,
  gate_absent_since: null,
  gate_timeout_reruns: 0,
  rebases: 0,
  transient_reruns: 0,
  unconfirmed_attempts: 0,
  expiring_block_since: null,
});

/** The entry whose attempt was recorded but whose PR is still open: retried up to the limit, then blocked. */
export const applyUnconfirmedAttempt = (entry: TrainPr, nowIso: string): TrainPr => {
  const attempts = entry.unconfirmed_attempts + 1;
  const counted = { ...entry, unconfirmed_attempts: attempts };
  if (attempts > MAX_UNCONFIRMED_RERUNS) {
    return blockEntry(counted, `merge attempted ${attempts} times, landing never confirmed`, nowIso);
  }
  return { ...counted, status: 'queued', merging_head: null };
};

/** The entry after a merge attempt that did not (or could not be confirmed to) land. `rebase` is the one forge write a drift may cause. */
export const applyMergeExit = (
  entry: TrainPr,
  attempt: MergeAttempt,
  ctx: { driftExitCode: number; transientExitCode?: number | null; gated: boolean; nowIso: string; rebase: (head: string) => { ok: boolean; detail: string } },
): Outcome => {
  const block = (reason: string, expiringSince: string | null = null): Outcome => ({ entry: blockEntry(entry, reason, expiringSince), action: 'none' });
  if (attempt.status === GATE_TIMEOUT_EXIT_CODE) {
    if (entry.gate_timeout_reruns >= MAX_GATE_TIMEOUT_RERUNS) return block('gate timed out again after a rerun');
    return {
      entry: { ...entry, status: 'queued', merging_head: null, gate_timeout_reruns: entry.gate_timeout_reruns + 1, last_reason: 'gate timeout, rerun queued' },
      action: 'rerun',
    };
  }
  if (attempt.status === ctx.driftExitCode) {
    if (ctx.gated) return block('base drift on an owner-gated PR; a rebase would void its approval');
    if (entry.rebases >= MAX_REBASES) return block('base drifted again after a rebase');
    const rebased = ctx.rebase(entry.merging_head ?? '');
    if (!rebased.ok) return block(`rebase failed: ${rebased.detail}`);
    return { entry: { ...entry, status: 'queued', merging_head: null, rebases: entry.rebases + 1, last_reason: 'rebased after base drift' }, action: 'rebased' };
  }
  if (ctx.transientExitCode != null && attempt.status === ctx.transientExitCode) {
    const detail = tail(attempt.stderr);
    if (entry.transient_reruns >= MAX_TRANSIENT_RERUNS) {
      return block(
        detail
          ? `transient refusal (exit ${attempt.status}) persisted after ${entry.transient_reruns} reruns: ${detail}`
          : `transient refusal (exit ${attempt.status}) persisted after ${entry.transient_reruns} reruns`,
        ctx.nowIso,
      );
    }
    return {
      entry: {
        ...entry,
        status: 'queued',
        merging_head: null,
        transient_reruns: entry.transient_reruns + 1,
        last_reason: detail ? `transient refusal (exit ${attempt.status}): ${detail}` : `transient refusal (exit ${attempt.status}), re-queued`,
      },
      action: 'rerun',
    };
  }
  return block(`merge command exit ${attempt.status}: ${tail(attempt.stderr)}`);
};

/** The entry once the forge confirms its PR landed. */
export const markMerged = (entry: TrainPr, nowIso: string): TrainPr => ({ ...entry, status: 'merged', merged_at: nowIso, merging_head: null, last_reason: 'merged' });
