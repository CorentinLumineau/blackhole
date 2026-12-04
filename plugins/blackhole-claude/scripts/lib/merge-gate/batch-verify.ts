import type { PrSizing } from '../pr-sizing.ts';

// Batched verification at the merge gate (merge-gate.md § 9). Pure: the orchestrator reads the forge,
// builds the throwaway integration, runs the consumer gate and passes verdicts in; this module only
// decides who may batch and what a verdict entitles.

export type BatchCandidate = { pr: number; issue: number; head_sha: string; base: string; stacked_on?: number | null; eligible: boolean };
export type BatchPlan = { mode: 'batch' | 'per-pr'; members: number[]; excluded: { pr: number; reason: string }[]; reasons: string[] };
export type Verdict = 'green' | 'red' | 'pending';
export type BatchSettlement = { merge: number[]; failing: number[]; verify_singly: number[]; pending: number[]; reason: string };

const KEY = 'wave_scheduling.pr_sizing';

/** Batching needs both opt-ins; `reasons` names each unmet key. */
export function resolveBatchVerify(sizing: PrSizing): { enabled: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (sizing.batch_verify !== true) reasons.push(`${KEY}.batch_verify is not true`);
  if (sizing.batch_gate_allows !== true) reasons.push(`${KEY}.batch_gate_allows is not true`);
  return { enabled: reasons.length === 0, reasons };
}

const exclusion = (c: BatchCandidate, target: string): string | null => {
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

const tag = (prs: number[]): string => prs.map((p) => `#${p}`).join(', ');

/**
 * What the verdicts entitle. A green batch merges its members only when every member's current head
 * equals the head the batch ran on, so a verdict can never cover a head it did not run against.
 * Any other outcome sends members to single verification; `singles` then settles them, and a member
 * is merged only on its own green single. `merge` keeps the input order.
 */
export function settleBatch(input: { members: BatchCandidate[]; batch: Verdict; batch_heads: Record<number, string>; singles?: Record<number, Verdict> }): BatchSettlement {
  const { members, batch, batch_heads, singles = {} } = input;
  const all = members.map((m) => m.pr);
  const moved = members.filter((m) => batch_heads[m.pr] !== m.head_sha).map((m) => m.pr);

  if (batch === 'pending') return { merge: [], failing: [], verify_singly: [], pending: all, reason: 'batch verification pending' };
  if (batch === 'green' && moved.length === 0) return { merge: all, failing: [], verify_singly: [], pending: [], reason: 'batch green on every member head' };

  const merge: number[] = [];
  const failing: number[] = [];
  const pending: number[] = [];
  const verify_singly: number[] = [];
  for (const pr of all) {
    const v = singles[pr];
    if (v === 'green') merge.push(pr);
    else if (v === 'red') failing.push(pr);
    else if (v === 'pending') pending.push(pr);
    else verify_singly.push(pr);
  }
  const cause = batch === 'red' ? 'batch red' : `batch void, head moved on ${tag(moved)}`;
  const named = failing.length > 0 ? `; failing ${tag(failing)}` : '';
  return { merge, failing, verify_singly, pending, reason: `${cause}: verifying singly${named}` };
}
