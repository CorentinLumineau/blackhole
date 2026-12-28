// Per-PR classification, retry/expiry scheduling, and post-merge state transitions for the merge train.

import { NEEDS_CHEF_LABEL } from '../campaign-status/queue.ts';
import { assertPreMergeBase } from './merge-base.ts';
import { hasNeedsChefLabel } from './merge-risk.ts';
import {
  GATE_TIMEOUT_EXIT_CODE,
  MAX_GATE_TIMEOUT_RERUNS,
  MAX_REBASES,
  MAX_TRANSIENT_RERUNS,
  MAX_UNCONFIRMED_RERUNS,
  type TrainClass,
  type TrainPr,
} from './merge-train-schema.ts';
import type { PrReadiness } from './pr-readiness.ts';

export type Classification = { class: TrainClass; reason: string; gate_absent_since: string | null };

/** A gate run that finished with one of these conclusions lets the PR merge. */
const PASSING = new Set(['success', 'neutral']);
const SHA = /^[0-9a-f]{40}$/;

const TIMED_SNAPSHOT_REASONS: readonly [string, string][] = [
  ['checks-truncated', 'checks truncated'],
  ['checks-unreadable', 'checks unreadable'],
];

type ClassifyContext = { gated: boolean; now: Date; stuckAfterMinutes: number; targetBranch: string };

const classification = (cls: TrainClass, reason: string, since: string | null = null): Classification => ({
  class: cls,
  reason,
  gate_absent_since: since,
});

const timedWait = (
  entry: Pick<TrainPr, 'gate_absent_since'>,
  ctx: Pick<ClassifyContext, 'now' | 'stuckAfterMinutes'>,
  reason: string,
): Classification => {
  const since = entry.gate_absent_since ?? ctx.now.toISOString();
  const minutes = (ctx.now.getTime() - Date.parse(since)) / 60_000;
  return minutes > ctx.stuckAfterMinutes
    ? classification('stuck', `${reason} for ${Math.floor(minutes)} min`, since)
    : classification('waiting', reason, since);
};

const classifyPrPreconditions = (
  readiness: PrReadiness,
  entry: Pick<TrainPr, 'stacked_into'>,
  targetBranch: string,
): Classification | null => {
  if (readiness.blocking_reasons.includes('pr-not-open')) return classification('blocked', 'pr-not-open');
  if (readiness.mergeable === false) return classification('blocked', 'not-mergeable');
  if (hasNeedsChefLabel(readiness.labels)) return classification('blocked', NEEDS_CHEF_LABEL);
  const base = assertPreMergeBase({ baseRefName: readiness.base_ref, targetBranch, stackedInto: entry.stacked_into });
  if (!base.ok) return classification('blocked', base.reason as string);
  if (readiness.blocking_reasons.includes('draft')) return classification('waiting', 'draft');
  return null;
};

const classifyGateAndChecks = (
  readiness: PrReadiness,
  entry: Pick<TrainPr, 'gate_absent_since'>,
  ctx: Pick<ClassifyContext, 'now' | 'stuckAfterMinutes'>,
): Classification | null => {
  const snapshotReason = TIMED_SNAPSHOT_REASONS.find(([code]) => readiness.blocking_reasons.includes(code));
  if (snapshotReason !== undefined) return timedWait(entry, ctx, snapshotReason[1]);
  const gate = readiness.gate_run;
  if (gate === 'absent') return timedWait(entry, ctx, 'gate run absent');
  if (gate.status !== 'completed') return classification('waiting', `gate run ${gate.status}`);
  if (!PASSING.has(gate.conclusion ?? '')) return classification('blocked', `gate-${gate.conclusion ?? 'unknown'}`);
  return null;
};

const classifyPostGateChecks = (
  readiness: PrReadiness,
  entry: Pick<TrainPr, 'gate_absent_since'>,
  ctx: Pick<ClassifyContext, 'gated' | 'now' | 'stuckAfterMinutes'>,
): Classification | null => {
  const failedChecks = readiness.blocking_reasons.find((r) => r.startsWith('checks-failed:'));
  if (failedChecks !== undefined) return classification('blocked', failedChecks);
  if (readiness.blocking_reasons.includes('checks-pending')) return timedWait(entry, ctx, 'checks pending');
  if (readiness.mergeable === null) return classification('waiting', 'mergeable-unknown');
  const ownerApprovalBlock = readiness.blocking_reasons.find((r) => r.startsWith('owner-approval-'));
  if (ownerApprovalBlock !== undefined) return classification('blocked', ownerApprovalBlock);
  if (ctx.gated && readiness.owner_approved_fresh !== true) return classification('blocked', 'owner-approval-not-fresh');
  if (!SHA.test(readiness.head_sha)) return classification('blocked', 'head-sha-unreadable');
  return null;
};

/**
 * Where one queued PR stands. A draft is `waiting`: a merge attempt on it would block the entry until
 * its head changes. `ready` needs a passing gate run, no failed non-gate check, a
 * known-mergeable PR without the `needs-chef` hold whose base passes `assertPreMergeBase`, no
 * `owner-approval-*` blocking reason, and, when it carries the owner gate's pending label, a fresh
 * owner approval. Absent gate runs, pending non-ignored checks, truncated check snapshots, and
 * unreadable check snapshots are `waiting` until `stuckAfterMinutes` have passed since first observed
 * (`gate_absent_since`), then `stuck`. An unknown mergeability (`mergeable: null`) is `waiting`, never
 * `blocked`.
 */
export const classifyPr = (
  readiness: PrReadiness,
  entry: Pick<TrainPr, 'gate_absent_since' | 'stacked_into'>,
  ctx: ClassifyContext,
): Classification =>
  classifyPrPreconditions(readiness, entry, ctx.targetBranch) ??
  classifyGateAndChecks(readiness, entry, ctx) ??
  classifyPostGateChecks(readiness, entry, ctx) ??
  classification('ready', 'gate passed');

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

const blockedOutcome = (entry: TrainPr, reason: string, expiringSince: string | null = null): Outcome => ({
  entry: blockEntry(entry, reason, expiringSince),
  action: 'none',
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

type MergeExitContext = {
  driftExitCode: number;
  transientExitCode?: number | null;
  gated: boolean;
  nowIso: string;
  rebase: (head: string) => { ok: boolean; detail: string };
};

const applyGateTimeoutExit = (entry: TrainPr): Outcome => {
  if (entry.gate_timeout_reruns >= MAX_GATE_TIMEOUT_RERUNS) return blockedOutcome(entry, 'gate timed out again after a rerun');
  return {
    entry: { ...entry, status: 'queued', merging_head: null, gate_timeout_reruns: entry.gate_timeout_reruns + 1, last_reason: 'gate timeout, rerun queued' },
    action: 'rerun',
  };
};

const applyDriftExit = (entry: TrainPr, ctx: Pick<MergeExitContext, 'gated' | 'rebase'>): Outcome => {
  if (ctx.gated) return blockedOutcome(entry, 'base drift on an owner-gated PR; a rebase would void its approval');
  if (entry.rebases >= MAX_REBASES) return blockedOutcome(entry, 'base drifted again after a rebase');
  const rebased = ctx.rebase(entry.merging_head ?? '');
  if (!rebased.ok) return blockedOutcome(entry, `rebase failed: ${rebased.detail}`);
  return { entry: { ...entry, status: 'queued', merging_head: null, rebases: entry.rebases + 1, last_reason: 'rebased after base drift' }, action: 'rebased' };
};

const applyTransientExit = (entry: TrainPr, attempt: MergeAttempt, nowIso: string): Outcome => {
  const detail = tail(attempt.stderr);
  if (entry.transient_reruns >= MAX_TRANSIENT_RERUNS) {
    return blockedOutcome(
      entry,
      detail
        ? `transient refusal (exit ${attempt.status}) persisted after ${entry.transient_reruns} reruns: ${detail}`
        : `transient refusal (exit ${attempt.status}) persisted after ${entry.transient_reruns} reruns`,
      nowIso,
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
};

/** The entry after a merge attempt that did not (or could not be confirmed to) land. `rebase` is the one forge write a drift may cause. */
export const applyMergeExit = (entry: TrainPr, attempt: MergeAttempt, ctx: MergeExitContext): Outcome => {
  if (attempt.status === GATE_TIMEOUT_EXIT_CODE) return applyGateTimeoutExit(entry);
  if (attempt.status === ctx.driftExitCode) return applyDriftExit(entry, ctx);
  if (ctx.transientExitCode != null && attempt.status === ctx.transientExitCode) return applyTransientExit(entry, attempt, ctx.nowIso);
  return blockedOutcome(entry, `merge command exit ${attempt.status}: ${tail(attempt.stderr)}`);
};

/** The entry once the forge confirms its PR landed. */
export const markMerged = (entry: TrainPr, nowIso: string): TrainPr => ({ ...entry, status: 'merged', merged_at: nowIso, merging_head: null, last_reason: 'merged' });
