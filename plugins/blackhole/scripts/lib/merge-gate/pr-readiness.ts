import type { OwnerGateConfig } from '../campaign-status/owner-gate.ts';
import * as rest from '../forge-adapter/github-rest.ts';
import type { LabelEvent, RestCheckRun, RestRunJob, RestWorkflowRunRow } from '../forge-adapter/github-rest.ts';
import type { ForgeCheck, ForgePr } from '../forge-adapter/types.ts';
import { checksFromSnapshot, ciVerdict, isIgnoredCheck, withoutSupersededRuns } from './ci-verdict.ts';

// One call that says whether a PR can merge: head SHA, the gate workflow's run (or an explicit
// `absent`, never read as pending), labels, mergeability, owner-approval freshness and the reasons
// that block it. Read-only. `evaluateReadiness` is a pure function of what was read, so the verdict
// is the same whichever reader produced the rows (same shape as `ci-verdict.ts`).

/** What readiness needs of the gate: `owner_gate` with its `gate_workflow` present, plus optional extra gate workflows and ignored check patterns. */
export type ReadinessGate = OwnerGateConfig & { gate_workflow: string; gate_workflows?: string[]; ignored_checks?: string[] };

export type GateRun = { status: 'queued' | 'in_progress' | 'completed'; conclusion: string | null };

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

type ApprovalReader = Pick<ReadinessReader, 'listLabelEvents' | 'viewHeadArrivalTime'>;

export const githubReadinessReader: ReadinessReader = {
  viewPr: rest.viewPr,
  listCheckRunsSnapshot: rest.listCheckRunsSnapshot,
  listWorkflowRunsForSha: rest.listWorkflowRunsForSha,
  listLabelEvents: rest.listLabelEvents,
  listRunJobs: rest.listRunJobs,
  viewHeadArrivalTime: rest.viewHeadArrivalTime,
};

type Failed = { error: string };
const failed = (e: unknown): Failed => ({ error: e instanceof Error ? e.message : String(e) });
const isFailed = <T>(v: T | Failed): v is Failed => typeof v === 'object' && v !== null && 'error' in v && typeof (v as Failed).error === 'string';
const attempt = <T>(read: () => T): T | Failed => {
  try {
    return read();
  } catch (e) {
    return failed(e);
  }
};

/** Latest `labeled` event time of the approved label and the time the head reached its branch, or the failure. */
type Approval = { labeledAt: string | null; headArrivedAt: string } | Failed;

const readApproval = (repo: string, pr: ForgePr, label: string, reader: ApprovalReader): Approval =>
  attempt(() => {
    if (!pr.headRepo) throw new Error('head repository unknown');
    const times = reader.listLabelEvents(repo, pr.number).filter((e) => e.label === label).map((e) => e.created_at);
    return { labeledAt: times.sort().at(-1) ?? null, headArrivedAt: reader.viewHeadArrivalTime(pr.headRepo, pr.headRefName, pr.headRefOid ?? '') };
  });

/** Fresh only when labelled strictly after this head was in place (`headArrivalTime`); anything unreadable is stale. */
const isFresh = (approval: Approval): boolean =>
  !isFailed(approval) && approval.labeledAt !== null && Date.parse(approval.labeledAt) > Date.parse(approval.headArrivedAt);

/**
 * Why the merge train refuses the approved label of `pr`, `null` when the label covers its current head.
 * `undated`: a read failed, which a new label does not cure when the head repository is gone or closed
 * to this token.
 */
export type ApprovalGap = 'stale' | 'undated';
export const approvalGap = (repo: string, pr: ForgePr, label: string, reader: ApprovalReader = githubReadinessReader): ApprovalGap | null => {
  const approval = readApproval(repo, pr, label, reader);
  if (isFresh(approval)) return null;
  return isFailed(approval) ? 'undated' : 'stale';
};

/** What was read for one PR; a read that failed is its message, never a throw. */
export type ReadinessInput = {
  pr: number;
  gate: ReadinessGate;
  prRow: ForgePr | Failed;
  /** Check runs, or the workflow-run rows of the 403 fallback, or the failure. */
  gateSource:
    | { kind: 'check-runs'; snapshot: { check_runs: RestCheckRun[]; check_runs_total_count: number }; runs?: RestWorkflowRunRow[] }
    /** `jobs` holds the jobs of failing runs, and of the gate's runs when one is cancelled, by run id; a run with no entry is judged by its own conclusion. */
    | { kind: 'workflow-runs'; runs: RestWorkflowRunRow[]; jobs?: Map<number, RestRunJob[]> }
    | Failed;
  approval: Approval;
};

/** A skipped gate run never ran the gate: ci-verdict.ts reads it as pending, so it is not passing here. */
const PASSING = new Set(['success', 'neutral']);

/** The gate's run among several rows: a run still going wins, then the first non-passing one, else the first. */
const worstRun = (rows: GateRun[]): GateRun | 'absent' =>
  rows.find((r) => r.status !== 'completed') ?? rows.find((r) => !PASSING.has(r.conclusion ?? '')) ?? rows[0] ?? 'absent';

const gateWorkflowsOf = (gate: ReadinessGate): string[] => {
  const out = [gate.gate_workflow];
  for (const w of gate.gate_workflows ?? []) {
    if (!out.includes(w)) out.push(w);
  }
  return out;
};

/** Whether a name is the gate's: a check is named after its workflow and job, a workflow run after its workflow only. */
type IsGate = (name: string) => boolean;
const gateCheck = (workflows: readonly string[]): IsGate => (name) => workflows.some((w) => name === w || name.startsWith(`${w} / `));
const gateRun = (workflows: readonly string[]): IsGate => (name) => workflows.includes(name);

/** The head's workflow runs as checks, so `ci-verdict.ts` judges the fallback by the same rules. */
const checksFromRuns = (runs: RestWorkflowRunRow[]): ForgeCheck[] => {
  const suites = rest.suiteProducers({ workflow_runs: runs });
  return runs.map((r) =>
    rest.mapRestCheckRun(
      { id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, started_at: r.run_started_at, check_suite: { id: r.check_suite_id } },
      suites,
    ),
  );
};

/**
 * Drops CANCELLED checks of a producer that also ran to success on this head. Concurrency cancels
 * duplicate runs in either id order, and a cancelled job can carry a name no successful run has (an
 * unexpanded expression), so the match is by producer. A job that producer only ever skipped here
 * stays: its cancelled run is the one time it was meant to run. Failures are untouched. For the gate
 * (`sameJob`) a job of that name must have succeeded: a cancelled run that was doing more still blocks.
 */
const withoutCancelledDuplicates = (checks: readonly ForgeCheck[], runs: readonly RestWorkflowRunRow[], sameJob = false): ForgeCheck[] => {
  const suites = rest.suiteProducers({ workflow_runs: runs });
  const succeeded = new Set(runs.filter((r) => r.conclusion === 'success').map((r) => suites.get(r.check_suite_id ?? -1)));
  const wasRun = ({ name, producer }: ForgeCheck): boolean => {
    const siblings = checks.filter((c) => c.name === name && c.producer === producer).map((c) => c.conclusion);
    return siblings.includes('SUCCESS') || !(sameJob || siblings.includes('SKIPPED'));
  };
  return checks.filter((c) => !(c.conclusion === 'CANCELLED' && c.producer !== undefined && succeeded.has(c.producer) && wasRun(c)));
};

const isCancelled = (run: RestWorkflowRunRow): boolean => run.conclusion === 'cancelled';

/**
 * The gate's runs as checks, without a cancelled one that a successful run of its producer covers. A
 * run's own success says nothing about its jobs, so they are compared: the successful run must have
 * run every job of the cancelled one, if it had any yet, and skipped none. Jobs that were not read cover nothing.
 */
const gateChecksFromRuns = (runs: readonly RestWorkflowRunRow[], workflow: string, jobs?: Map<number, RestRunJob[]>): ForgeCheck[] => {
  const own = runs.filter((r) => r.name === workflow);
  const suites = rest.suiteProducers({ workflow_runs: own });
  const read = (r: RestWorkflowRunRow) => ({ producer: suites.get(r.check_suite_id ?? -1), jobs: jobs?.get(r.id ?? -1) });
  const isCovered = (cancelled: RestWorkflowRunRow): boolean => {
    const wanted = read(cancelled);
    if (wanted.producer === undefined || wanted.jobs === undefined) return false;
    const names = wanted.jobs.map((j) => j.name);
    return own.filter((r) => r.conclusion === 'success').map(read).some(
      (r) => r.producer === wanted.producer && !!r.jobs?.length && r.jobs.every((j) => PASSING.has(j.conclusion ?? '')) && names.every((n) => r.jobs?.some((j) => j.name === n)),
    );
  };
  return checksFromRuns(own.filter((r) => !(isCancelled(r) && isCovered(r))));
};

/** True when a run's jobs hold failures and `ignored_checks` covers every one of them. */
const onlyIgnoredJobsFailed = (jobs: readonly RestRunJob[], ignoredChecks: string[]): boolean => {
  const checks = jobs.map((j) => rest.mapRestCheckRun(j));
  return ciVerdict(checks).failing.length > 0 && ciVerdict(checks, { ignoredChecks }).failing.length === 0;
};

/** The non-gate checks that `ci-verdict.ts` counts as failing: ignored, replaced and duplicate-cancelled runs are out. */
const failedNonGate = (
  checks: readonly ForgeCheck[],
  isGate: IsGate,
  ignoredChecks: string[],
  runs: readonly RestWorkflowRunRow[] = [],
): ForgeCheck[] => {
  const nonGate = checks.filter((c) => !isGate(c.name));
  const live = withoutSupersededRuns(withoutCancelledDuplicates(nonGate, runs));
  return live.filter((c) => ciVerdict([c], { ignoredChecks }).failing.length > 0);
};

const hasOtherPending = (checks: readonly ForgeCheck[], isGate: IsGate, ignoredChecks: string[]): boolean =>
  checks.some((c) => !isIgnoredCheck(c.name, ignoredChecks) && !isGate(c.name) && c.status !== 'COMPLETED');

const failedReason = (failed: readonly ForgeCheck[]): string[] =>
  failed.length > 0 ? [`checks-failed:${[...new Set(failed.map((c) => c.name))].join(',')}`] : [];

const gateFromChecks = (checks: readonly ForgeCheck[], isGate: IsGate): GateRun | 'absent' =>
  worstRun(
    checks
      .filter((c) => isGate(c.name))
      .map((c) => ({ status: c.status.toLowerCase() as GateRun['status'], conclusion: c.conclusion ? c.conclusion.toLowerCase() : null })),
  );

const aggregateGateRuns = (runsByWorkflow: (GateRun | 'absent')[]): { gate_run: GateRun | 'absent'; hasAbsent: boolean } => {
  const present = runsByWorkflow.filter((r): r is GateRun => r !== 'absent');
  const hasAbsent = runsByWorkflow.some((r) => r === 'absent');
  if (present.length === 0) return { gate_run: 'absent', hasAbsent: true };
  const failed = present.find((r) => r.status === 'completed' && r.conclusion !== 'skipped' && !PASSING.has(r.conclusion ?? ''));
  if (failed) return { gate_run: failed, hasAbsent };
  const pending = present.find((r) => r.status !== 'completed' || r.conclusion === 'skipped');
  if (pending) return { gate_run: pending, hasAbsent };
  if (hasAbsent) return { gate_run: 'absent', hasAbsent: true };
  return { gate_run: worstRun(present), hasAbsent: false };
};

export const evaluateReadiness = (input: ReadinessInput): PrReadiness => {
  const { pr, gate, prRow, gateSource, approval } = input;
  if (isFailed(prRow)) {
    // An unreadable PR cannot be confirmed open: nothing else is read about it.
    return { pr, head_sha: '', base_ref: '', gate_run: 'absent', labels: [], mergeable: null, owner_approved_fresh: null, blocking_reasons: ['pr-not-open'] };
  }
  const reasons: string[] = [];
  const labels = prRow.labels ?? [];
  if (prRow.state !== 'OPEN') reasons.push('pr-not-open');
  if (prRow.draft) reasons.push('draft');

  const workflows = gateWorkflowsOf(gate);
  const ignoredChecks = gate.ignored_checks ?? [];
  let gate_run: GateRun | 'absent' = 'absent';
  if (isFailed(gateSource)) {
    reasons.push('checks-unreadable');
  } else if (gateSource.kind === 'check-runs') {
    const { check_runs, check_runs_total_count } = gateSource.snapshot;
    const checks = checksFromSnapshot(gateSource.snapshot, gateSource.runs && { workflow_runs: gateSource.runs });
    const live = withoutCancelledDuplicates(checks, gateSource.runs ?? [], true);
    const agg = aggregateGateRuns(workflows.map((w) => gateFromChecks(live, gateCheck([w]))));
    gate_run = agg.gate_run;
    // A page short of its total may hold the gate run: absence is not proven.
    const truncated = check_runs_total_count > check_runs.length;
    if (truncated) reasons.push('checks-truncated');
    else {
      if (agg.hasAbsent) reasons.push('gate-absent');
      if (hasOtherPending(checks, gateCheck(workflows), ignoredChecks)) reasons.push('checks-pending');
      reasons.push(...failedReason(failedNonGate(checks, gateCheck(workflows), ignoredChecks, gateSource.runs)));
    }
  } else {
    const { runs, jobs } = gateSource;
    const checks = checksFromRuns(runs);
    const agg = aggregateGateRuns(workflows.map((w) => gateFromChecks(gateChecksFromRuns(runs, w, jobs), gateRun([w]))));
    gate_run = agg.gate_run;
    if (agg.hasAbsent) reasons.push('gate-absent');
    if (hasOtherPending(checks, gateRun(workflows), ignoredChecks)) reasons.push('checks-pending');
    const failed = failedNonGate(checks, gateRun(workflows), ignoredChecks, runs);
    reasons.push(...failedReason(failed.filter((c) => !onlyIgnoredJobsFailed(jobs?.get(c.runId ?? -1) ?? [], ignoredChecks))));
  }
  if (gate_run !== 'absent') {
    if (gate_run.status !== 'completed' || gate_run.conclusion === 'skipped') reasons.push('gate-pending');
    else if (!PASSING.has(gate_run.conclusion ?? '')) reasons.push(`gate-failed:${gate_run.conclusion ?? 'unknown'}`);
  }

  const mergeable = typeof prRow.mergeable === 'boolean' ? prRow.mergeable : null;
  if (mergeable === false) reasons.push('not-mergeable');
  else if (mergeable === null) reasons.push('mergeable-unknown');

  const approved = labels.includes(gate.approved_label);
  let owner_approved_fresh: boolean | null = null;
  if (approved || labels.includes(gate.pending_label)) {
    if (!approved) {
      owner_approved_fresh = false;
      reasons.push('owner-approval-missing');
    } else {
      owner_approved_fresh = isFresh(approval);
      if (!owner_approved_fresh) reasons.push('owner-approval-stale');
    }
  }
  return { pr, head_sha: prRow.headRefOid ?? '', base_ref: prRow.baseRefName ?? '', gate_run, labels, mergeable, owner_approved_fresh, blocking_reasons: reasons };
};

const isForbidden = (error: string): boolean => /HTTP 403/.test(error);

/** Reads one PR and evaluates it. Never throws: a failed read is a blocking reason. */
export const prReadiness = (
  { repo, pr, gate }: { repo: string; pr: number; gate: ReadinessGate },
  reader: ReadinessReader = githubReadinessReader,
): PrReadiness => {
  const prRow = attempt(() => reader.viewPr(repo, pr));
  if (isFailed(prRow)) return evaluateReadiness({ pr, gate, prRow, gateSource: prRow, approval: prRow });
  const sha = prRow.headRefOid ?? '';
  let gateSource: ReadinessInput['gateSource'];
  const checkRuns = attempt(() => reader.listCheckRunsSnapshot(repo, sha));
  if (!isFailed(checkRuns)) {
    // Read only when something failed. Without the producers no run replaces another, so a failure stays.
    const checks = checksFromSnapshot(checkRuns);
    const isGate = gateCheck(gateWorkflowsOf(gate));
    const cancelledGate = checks.some((c) => c.conclusion === 'CANCELLED' && isGate(c.name));
    const runs = cancelledGate || failedNonGate(checks, isGate, gate.ignored_checks ?? []).length > 0 ? attempt(() => reader.listWorkflowRunsForSha(repo, sha)) : undefined;
    gateSource = { kind: 'check-runs', snapshot: checkRuns, runs: runs === undefined || isFailed(runs) ? undefined : runs };
  }
  else if (!isForbidden(checkRuns.error)) gateSource = checkRuns;
  else {
    const runs = attempt(() => reader.listWorkflowRunsForSha(repo, sha));
    if (isFailed(runs)) gateSource = runs;
    else {
      // `ignored_checks` names jobs too, which a run's name does not show. Unreadable jobs excuse nothing.
      const jobs = new Map<number, RestRunJob[]>();
      const ignored = gate.ignored_checks ?? [];
      const workflows = gateWorkflowsOf(gate);
      const failing = ignored.length > 0 ? failedNonGate(checksFromRuns(runs), gateRun(workflows), ignored, runs).map((c) => c.runId) : [];
      const gateRuns = workflows.map((w) => runs.filter((r) => r.name === w)).filter((own) => own.some(isCancelled)).flat();
      for (const runId of [...failing, ...gateRuns.map((r) => r.id)]) {
        if (runId === undefined) continue;
        const read = attempt(() => reader.listRunJobs(repo, runId));
        if (!isFailed(read)) jobs.set(runId, read);
      }
      gateSource = { kind: 'workflow-runs', runs, jobs };
    }
  }
  const approval: Approval = (prRow.labels ?? []).includes(gate.approved_label)
    ? readApproval(repo, prRow, gate.approved_label, reader)
    : { labeledAt: null, headArrivedAt: '' };
  return evaluateReadiness({ pr, gate, prRow, gateSource, approval });
};
