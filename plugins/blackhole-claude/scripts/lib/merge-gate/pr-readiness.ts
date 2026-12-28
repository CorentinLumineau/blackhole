import * as rest from '../forge-adapter/github-rest.ts';
import type { LabelEvent, RestCheckRun, RestRunJob, RestWorkflowRunRow } from '../forge-adapter/github-rest.ts';
import type { ForgePr } from '../forge-adapter/types.ts';
import {
  approvalGap,
  attempt,
  githubApprovalReader,
  isFailed,
  isFresh,
  readApproval,
  type Approval,
  type ApprovalGap,
  type ApprovalReader,
  type Failed,
} from './pr-approval-freshness.ts';
import {
  evaluateGateSource,
  readGateSource,
  type GateEvaluation,
  type GateRun,
  type GateSource,
  type GateSourceReader,
  type ReadinessGate,
} from './pr-gate-source.ts';

// One call that says whether a PR can merge: head SHA, the gate workflow's run (or an explicit
// `absent`, never read as pending), labels, mergeability, owner-approval freshness and the reasons
// that block it. Read-only. `evaluateReadiness` is a pure function of what was read, so the verdict
// is the same whichever reader produced the rows (same shape as `ci-verdict.ts`).

export {
  approvalGap,
  isFresh,
  readApproval,
  type Approval,
  type ApprovalGap,
  type ApprovalReader,
  type Failed,
};
export {
  evaluateGateSource,
  readGateSource,
  type GateEvaluation,
  type GateRun,
  type GateSource,
  type GateSourceReader,
  type ReadinessGate,
};

export type PrReadiness = {
  pr: number;
  head_sha: string;
  /** The PR's base branch, empty when unreadable. */
  base_ref: string;
  gate_run: GateRun | 'absent';
  labels: string[];
  mergeable: boolean | null;
  owner_approved_fresh: boolean | null;
  blocking_reasons: string[];
};

/** The forge reads readiness needs; production wraps `github-rest.ts`, tests pass fixtures. */
export type ReadinessReader = {
  viewPr: (repo: string, pr: number) => ForgePr;
  listCheckRunsSnapshot: (repo: string, sha: string) => { check_runs: RestCheckRun[]; check_runs_total_count: number };
  listWorkflowRunsForSha: (repo: string, sha: string) => RestWorkflowRunRow[];
  listLabelEvents: (repo: string, pr: number) => LabelEvent[];
  listRunJobs: (repo: string, runId: number) => RestRunJob[];
  viewHeadArrivalTime: (repo: string, ref: string, sha: string) => string;
};

export const githubReadinessReader: ReadinessReader = {
  viewPr: rest.viewPr,
  listCheckRunsSnapshot: rest.listCheckRunsSnapshot,
  listWorkflowRunsForSha: rest.listWorkflowRunsForSha,
  listRunJobs: rest.listRunJobs,
  ...githubApprovalReader,
};

/** What was read for one PR; a read that failed is its message, never a throw. */
export type ReadinessInput = {
  pr: number;
  gate: ReadinessGate;
  prRow: ForgePr | Failed;
  gateSource: GateSource;
  approval: Approval;
};

export type OwnerApprovalEvaluation = { owner_approved_fresh: boolean | null; reasons: string[] };

/** Evaluates owner-gate label state and approval freshness for a PR. */
export const evaluateOwnerApproval = (
  labels: readonly string[],
  gate: Pick<ReadinessGate, 'approved_label' | 'pending_label'>,
  approval: Approval,
): OwnerApprovalEvaluation => {
  if (labels.includes(gate.approved_label)) {
    const fresh = isFresh(approval);
    return { owner_approved_fresh: fresh, reasons: fresh ? [] : ['owner-approval-stale'] };
  }
  if (labels.includes(gate.pending_label)) {
    return { owner_approved_fresh: false, reasons: ['owner-approval-missing'] };
  }
  return { owner_approved_fresh: null, reasons: [] };
};

const evaluateMergeable = (raw: ForgePr['mergeable']): { mergeable: boolean | null; reasons: string[] } => {
  const mergeable = typeof raw === 'boolean' ? raw : null;
  if (mergeable === false) return { mergeable, reasons: ['not-mergeable'] };
  if (mergeable === null) return { mergeable, reasons: ['mergeable-unknown'] };
  return { mergeable, reasons: [] };
};

export const evaluateReadiness = (input: ReadinessInput): PrReadiness => {
  const { pr, gate, prRow, gateSource, approval } = input;
  if (isFailed(prRow)) {
    // An unreadable PR cannot be confirmed open: nothing else is read about it.
    return { pr, head_sha: '', base_ref: '', gate_run: 'absent', labels: [], mergeable: null, owner_approved_fresh: null, blocking_reasons: ['pr-not-open'] };
  }
  const labels = prRow.labels ?? [];
  const prReasons = [...(prRow.state !== 'OPEN' ? ['pr-not-open'] : []), ...(prRow.draft ? ['draft'] : [])];
  const gateResult = evaluateGateSource(gateSource, gate);
  const mergeResult = evaluateMergeable(prRow.mergeable);
  const approvalResult = evaluateOwnerApproval(labels, gate, approval);
  return {
    pr,
    head_sha: prRow.headRefOid ?? '',
    base_ref: prRow.baseRefName ?? '',
    gate_run: gateResult.gate_run,
    labels,
    mergeable: mergeResult.mergeable,
    owner_approved_fresh: approvalResult.owner_approved_fresh,
    blocking_reasons: [...prReasons, ...gateResult.reasons, ...mergeResult.reasons, ...approvalResult.reasons],
  };
};

/** Reads one PR and evaluates it. Never throws: a failed read is a blocking reason. */
export const prReadiness = (
  { repo, pr, gate }: { repo: string; pr: number; gate: ReadinessGate },
  reader: ReadinessReader = githubReadinessReader,
): PrReadiness => {
  const prRow = attempt(() => reader.viewPr(repo, pr));
  if (isFailed(prRow)) return evaluateReadiness({ pr, gate, prRow, gateSource: prRow, approval: prRow });
  const gateSource = readGateSource(repo, prRow.headRefOid ?? '', gate, reader);
  const approval: Approval = (prRow.labels ?? []).includes(gate.approved_label)
    ? readApproval(repo, prRow, gate.approved_label, reader)
    : { labeledAt: null, headArrivedAt: '' };
  return evaluateReadiness({ pr, gate, prRow, gateSource, approval });
};
