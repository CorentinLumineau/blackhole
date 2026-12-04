import type { PrSizing } from '../pr-sizing.ts';

// Batched verification at the merge gate (merge-gate.md § 9). Pure: the orchestrator reads the forge,
// builds the throwaway integration, runs the consumer gate and passes verdicts in; this module only
// decides who may batch and what a verdict entitles.

export type BatchCandidate = { pr: number; issue: number; head_sha: string; base: string; stacked_on?: number | null; eligible: boolean };
export type BatchPlan = { mode: 'batch' | 'per-pr'; members: number[]; excluded: { pr: number; reason: string }[]; reasons: string[] };
export type Verdict = 'green' | 'red' | 'pending';
export type BatchReceipt = { integration_base_sha: string; target_branch: string; batch_heads: Record<number, string>; members: number[] };
export type BatchSettlement = { merge: number[]; failing: number[]; verify_singly: number[]; pending: number[]; excluded: { pr: number; reason: string }[]; reason: string };
export type BatchGateDropout = { merge: number[]; reverify: number[]; reason: string };

/** A full git object id; anything else (empty, abbreviated, uppercase) is never a verifiable head. */
export const isHeadSha = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);

const KEY = 'wave_scheduling.pr_sizing';

/** Batching needs both opt-ins; `reasons` names each unmet key. */
export function resolveBatchVerify(sizing: PrSizing): { enabled: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (sizing.batch_verify !== true) reasons.push(`${KEY}.batch_verify is not true`);
  if (sizing.batch_gate_allows !== true) reasons.push(`${KEY}.batch_gate_allows is not true`);
  return { enabled: reasons.length === 0, reasons };
}

/** Why a candidate may not join a batch (`null` when it may): malformed head, ineligible, stacked, or off the target branch. */
export const exclusion = (c: BatchCandidate, target: string): string | null => {
  if (!isHeadSha(c.head_sha)) return 'head_sha is not a 40-hex SHA';
  if (!c.eligible) return 'not merge-eligible';
  if (c.stacked_on != null) return `stacked on #${c.stacked_on}`;
  if (c.base !== target) return `base ${c.base} is not ${target}`;
  return null;
};

/** `batch` only when both opt-ins hold and at least two candidates are eligible, on the target branch and unstacked; otherwise `per-pr` with empty `members`. */
export function planBatch(input: { sizing: PrSizing; target_branch: string; candidates: BatchCandidate[] }): BatchPlan {
  const { enabled, reasons } = resolveBatchVerify(input.sizing);
  if (!enabled) return { mode: 'per-pr', members: [], excluded: [], reasons };
  const members: number[] = [];
  const excluded: BatchPlan['excluded'] = [];
  for (const c of input.candidates) {
    const why = exclusion(c, input.target_branch);
    if (why === null) members.push(c.pr);
    else excluded.push({ pr: c.pr, reason: why });
  }
  if (members.length < 2) return { mode: 'per-pr', members: [], excluded, reasons: [`fewer than 2 batchable PRs (${members.length})`] };
  return { mode: 'batch', members, excluded, reasons: [] };
}

/** Receipt written after verify once; pins the `target_branch` tip the integration was built on. */
export function buildBatchReceipt(input: { integration_base_sha: string; target_branch: string; batch_heads: Record<number, string>; members: number[] }): BatchReceipt | { error: string } {
  if (!isHeadSha(input.integration_base_sha)) return { error: 'integration_base_sha is not a 40-hex SHA' };
  if (typeof input.target_branch !== 'string' || input.target_branch.length === 0) return { error: 'target_branch is required' };
  if (!Array.isArray(input.members) || input.members.length < 2) return { error: 'members must list at least two PR numbers' };
  if (!input.members.every((pr) => Number.isInteger(pr))) return { error: 'members must be PR numbers' };
  for (const pr of input.members) {
    if (!isHeadSha(input.batch_heads[pr])) return { error: `batch_heads[${pr}] is not a 40-hex SHA` };
  }
  return { integration_base_sha: input.integration_base_sha, target_branch: input.target_branch, batch_heads: { ...input.batch_heads }, members: [...input.members] };
}

const tag = (prs: number[]): string => prs.map((p) => `#${p}`).join(', ');

const voidForIntegrationBase = (members: BatchCandidate[], excluded: BatchSettlement['excluded'], integration_base_sha: string, target_branch_tip: string): BatchSettlement | null => {
  if (!isHeadSha(integration_base_sha) || !isHeadSha(target_branch_tip)) return null;
  if (target_branch_tip === integration_base_sha) return null;
  const all = members.map((m) => m.pr);
  return { merge: [], failing: [], verify_singly: all, pending: [], excluded, reason: `batch void, target_branch moved past integration base ${integration_base_sha.slice(0, 7)} (now ${target_branch_tip.slice(0, 7)})` };
};

/**
 * What the verdicts entitle. Members are re-filtered by the same `exclusion` as `planBatch` (an excluded
 * member never enters `merge`; fewer than two left means no batch, all to `excluded`). A green batch merges
 * its members only when every member's current head is a 40-hex SHA equal to the head the batch ran on, so a
 * verdict can never cover a head it did not run against. Any other outcome sends members to single
 * verification; `singles` then settles them, and a member is merged only on its own green single whose `single_heads` entry is a 40-hex SHA equal to the member's current head (a green single on another head goes back to `verify_singly`). The caller
 * passes the head read from the forge right before each call and merges pinned to it. `merge` keeps input order.
 */
export function settleBatch(input: { members: BatchCandidate[]; target_branch: string; batch: Verdict; batch_heads: Record<number, string>; integration_base_sha?: string; target_branch_tip?: string; singles?: Record<number, Verdict>; single_heads?: Record<number, string> }): BatchSettlement {
  const { target_branch, batch, batch_heads, integration_base_sha, target_branch_tip, singles = {}, single_heads = {} } = input;
  const excluded: BatchSettlement['excluded'] = [];
  const members = input.members.filter((m) => {
    const why = exclusion(m, target_branch);
    if (why !== null) excluded.push({ pr: m.pr, reason: why });
    return why === null;
  });
  if (members.length < 2) {
    for (const m of members) excluded.push({ pr: m.pr, reason: 'fewer than 2 batchable PRs' });
    return { merge: [], failing: [], verify_singly: [], pending: [], excluded, reason: 'no batch: per-PR path' };
  }
  if (integration_base_sha !== undefined && target_branch_tip !== undefined) {
    const baseVoid = voidForIntegrationBase(members, excluded, integration_base_sha, target_branch_tip);
    if (baseVoid !== null) return baseVoid;
  }
  const all = members.map((m) => m.pr);
  const headOf = new Map(members.map((m) => [m.pr, m.head_sha]));
  const moved = members.filter((m) => !isHeadSha(batch_heads[m.pr]) || batch_heads[m.pr] !== m.head_sha).map((m) => m.pr);

  if (batch === 'pending') return { merge: [], failing: [], verify_singly: [], pending: all, excluded, reason: 'batch verification pending' };
  if (batch === 'green' && moved.length === 0) return { merge: all, failing: [], verify_singly: [], pending: [], excluded, reason: 'batch green on every member head' };

  const merge: number[] = [];
  const failing: number[] = [];
  const pending: number[] = [];
  const verify_singly: number[] = [];
  for (const pr of all) {
    const v = singles[pr];
    if (v === 'green' && single_heads[pr] === headOf.get(pr) && isHeadSha(single_heads[pr])) merge.push(pr);
    else if (v === 'green') verify_singly.push(pr);
    else if (v === 'red') failing.push(pr);
    else if (v === 'pending') pending.push(pr);
    else verify_singly.push(pr);
  }
  const cause = batch === 'red' ? 'batch red' : `batch void, head moved on ${tag(moved)}`;
  const named = failing.length > 0 ? `; failing ${tag(failing)}` : '';
  return { merge, failing, verify_singly, pending, excluded, reason: `${cause}: verifying singly${named}` };
}

/**
 * A batch-settled member refused at per-PR gates (steps 0-0.8, LGTM, automerge hold): nothing not yet
 * merged may proceed on the batch verdict; the remainder is re-verified (or the orchestrator re-plans).
 */
export function dropoutAfterBatchVerdict(input: { batch_merge_order: number[]; dropped_pr: number; already_merged: number[] }): BatchGateDropout {
  const merged = new Set(input.already_merged);
  if (!input.batch_merge_order.includes(input.dropped_pr)) {
    return { merge: [], reverify: [], reason: `member #${input.dropped_pr} was not in the batch merge order` };
  }
  const reverify = input.batch_merge_order.filter((pr) => !merged.has(pr));
  return { merge: [], reverify, reason: `member #${input.dropped_pr} refused at per-PR gates: re-verify ${tag(reverify)}` };
}
