import type { OwnerGateConfig } from '../campaign-status/owner-gate.ts';
import * as rest from '../forge-adapter/github-rest.ts';
import type { RestCheckRun, RestRunJob, RestWorkflowRunRow } from '../forge-adapter/github-rest.ts';
import type { ForgeCheck } from '../forge-adapter/types.ts';
import {
  PASSING as CHECK_PASSING,
  checksFromSnapshot,
  ciVerdict,
  gateCheck,
  isIgnoredCheck,
  withoutCancelledDuplicates,
  withoutSupersededRuns,
} from './ci-verdict.ts';
import { attempt, isFailed, type Failed } from './pr-approval-freshness.ts';

// Gate-source reading (check-runs primary path and HTTP 403 workflow-runs + jobs fallback)
// and uniform gate-source verdict evaluation used by `pr-readiness.ts`.

/** What readiness needs of the gate: `owner_gate` with its `gate_workflow` present, plus optional extra gate workflows and ignored check patterns. */
export type ReadinessGate = OwnerGateConfig & { gate_workflow: string; gate_workflows?: string[]; ignored_checks?: string[]; cancelled_clears_on_later_skip?: string[] };

export type GateRun = { status: 'queued' | 'in_progress' | 'completed'; conclusion: string | null };

/** Check runs, or the workflow-run rows of the 403 fallback, or the failure. */
export type GateSource =
  | { kind: 'check-runs'; snapshot: { check_runs: RestCheckRun[]; check_runs_total_count: number }; runs?: RestWorkflowRunRow[] }
  /** `jobs` holds the jobs of failing runs, and of a gate workflow's runs when one completed non-passing (including cancelled), by run id; a run with no entry is judged by its own conclusion. */
  | { kind: 'workflow-runs'; runs: RestWorkflowRunRow[]; jobs?: Map<number, RestRunJob[]> }
  | Failed;

export type GateSourceReader = {
  listCheckRunsSnapshot: (repo: string, sha: string) => { check_runs: RestCheckRun[]; check_runs_total_count: number };
  listWorkflowRunsForSha: (repo: string, sha: string) => RestWorkflowRunRow[];
  listRunJobs: (repo: string, runId: number) => RestRunJob[];
};

export type GateEvaluation = { gate_run: GateRun | 'absent'; reasons: string[] };

/** A skipped gate run never ran the gate: ci-verdict.ts reads it as pending, so it is not passing here. */
const PASSING = new Set(['success', 'neutral']);
/** Completed job conclusions that cannot replace an older failing job (matching `check-dedup.ts`). */
const NON_EXECUTED_JOB = new Set(['neutral', 'skipped', 'cancelled']);

/** The gate's run among several rows: a run still going wins, then the first non-skipped failure, then skipped, else the first. */
const worstRun = (rows: GateRun[]): GateRun | 'absent' =>
  rows.find((r) => r.status !== 'completed') ??
  rows.find((r) => r.conclusion !== 'skipped' && !PASSING.has(r.conclusion ?? '')) ??
  rows.find((r) => !PASSING.has(r.conclusion ?? '')) ??
  rows[0] ??
  'absent';

const gateWorkflowsOf = (gate: ReadinessGate): string[] => {
  const out = [gate.gate_workflow];
  for (const w of gate.gate_workflows ?? []) {
    if (!out.includes(w)) out.push(w);
  }
  return out;
};

/** Whether a name is the gate's (`gateCheck` for checks, `gateRun` for workflow runs). */
type IsGate = (name: string) => boolean;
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

const isCancelled = (run: RestWorkflowRunRow): boolean => run.conclusion === 'cancelled';

const isNonPassingCompleted = (run: RestWorkflowRunRow): boolean =>
  run.status === 'completed' && !CHECK_PASSING.has((run.conclusion ?? '').toUpperCase());

/** Drops superseded non-cancelled failures; uncovered CANCELLED checks stay so cancelled-duplicate / job coverage remain authoritative. */
const withoutSupersededNonCancelled = (checks: ForgeCheck[]): ForgeCheck[] => {
  const kept = new Set(withoutSupersededRuns(checks));
  return checks.filter((c) => c.conclusion === 'CANCELLED' || kept.has(c));
};

const runJobsOf = (run: RestWorkflowRunRow, jobs?: Map<number, RestRunJob[]>): RestRunJob[] | undefined =>
  typeof run.id === 'number' ? jobs?.get(run.id) : undefined;

const hasExecutedJobs = (run: RestWorkflowRunRow, jobs?: Map<number, RestRunJob[]>): boolean => {
  const list = runJobsOf(run, jobs);
  return !!list?.length && list.every((j) => j.status !== 'completed' || (j.conclusion !== null && !NON_EXECUTED_JOB.has(j.conclusion)));
};

/**
 * Reflects a passing completed run's fetched jobs on the run row itself: an empty job list or any
 * pending, failed, or skipped job downgrades the run so it neither reports `success` nor supersedes
 * an earlier failure.
 */
const effectiveRun = (run: RestWorkflowRunRow, jobs?: Map<number, RestRunJob[]>): RestWorkflowRunRow => {
  if (run.status !== 'completed' || !PASSING.has(run.conclusion ?? '')) return run;
  const list = runJobsOf(run, jobs);
  if (list === undefined) return run;
  if (list.length === 0) return { ...run, conclusion: 'skipped' };
  const worst = worstRun(
    list.map((j) => ({ status: j.status.toLowerCase() as GateRun['status'], conclusion: j.conclusion ? j.conclusion.toLowerCase() : null })),
  );
  if (worst === 'absent' || (worst.status === 'completed' && PASSING.has(worst.conclusion ?? ''))) return run;
  return { ...run, status: worst.status, conclusion: worst.conclusion };
};

/**
 * The gate's runs as checks, without superseded older failures or a cancelled one that a successful
 * run of its producer covers. A run's own success says nothing about its jobs, so both cancelled
 * and failed runs are checked by jobs: a cancelled run needs a successful run of its producer that
 * ran every job of it and skipped none; a passing run with fetched jobs that skipped or failed a
 * job is downgraded via `effectiveRun` and cannot supersede earlier failures; a failed run is
 * superseded only when newer executed runs of its proved producer supersede every failed and
 * skipped job of it via `withoutSupersededRuns` (or, when the failed run recorded no non-passing
 * job — e.g. startup failure — a newer run whose jobs all executed supersedes it). Jobs that were
 * not read cover or supersede nothing.
 */
const gateChecksFromRuns = (runs: readonly RestWorkflowRunRow[], workflow: string, jobs?: Map<number, RestRunJob[]>): ForgeCheck[] => {
  const own = runs.filter((r) => r.name === workflow);
  const effectiveOwn = own.map((r) => effectiveRun(r, jobs));
  const suites = rest.suiteProducers({ workflow_runs: own });
  const runChecks = checksFromRuns(effectiveOwn);
  const keptRunChecks = new Set(withoutSupersededRuns(runChecks));
  const jobChecksByRun = new Map<RestWorkflowRunRow, ForgeCheck[]>();
  const allJobChecks: ForgeCheck[] = [];
  for (let i = 0; i < own.length; i++) {
    const r = own[i];
    const eff = effectiveOwn[i];
    const rJobs = runJobsOf(r, jobs);
    if (!rJobs) continue;
    const mapped = rJobs.map((j) =>
      rest.mapRestCheckRun(
        { id: r.id, name: j.name, status: j.status, conclusion: j.conclusion, started_at: r.run_started_at, check_suite: { id: r.check_suite_id } },
        suites,
      ),
    );
    jobChecksByRun.set(r, mapped);
    if (eff.status !== 'completed' || !NON_EXECUTED_JOB.has(eff.conclusion ?? '')) {
      allJobChecks.push(...mapped);
    }
  }
  const keptJobChecks = new Set(withoutSupersededRuns(allJobChecks));

  const isCoveredCancelled = (cancelled: RestWorkflowRunRow): boolean => {
    const producer = typeof cancelled.check_suite_id === 'number' ? suites.get(cancelled.check_suite_id) : undefined;
    const wantedJobs = runJobsOf(cancelled, jobs);
    if (producer === undefined || wantedJobs === undefined) return false;
    const names = wantedJobs.map((j) => j.name);
    return own.some((r) => {
      if (r.conclusion !== 'success' || typeof r.check_suite_id !== 'number' || suites.get(r.check_suite_id) !== producer) return false;
      const rJobs = runJobsOf(r, jobs);
      return !!rJobs?.length && rJobs.every((j) => PASSING.has(j.conclusion ?? '')) && names.every((n) => rJobs.some((j) => j.name === n));
    });
  };

  const isSupersededFailure = (run: RestWorkflowRunRow, index: number): boolean => {
    if (keptRunChecks.has(runChecks[index])) return false;
    const mappedJobs = jobChecksByRun.get(run);
    if (mappedJobs === undefined || mappedJobs.some((c) => c.status !== 'COMPLETED')) return false;
    const skippedCovered = mappedJobs
      .filter((c) => c.conclusion === 'SKIPPED')
      .every((s) => {
        const probe: ForgeCheck = { ...s, conclusion: 'FAILURE' };
        return !withoutSupersededRuns([probe, ...allJobChecks]).includes(probe);
      });
    if (!skippedCovered) return false;
    const failedJobs = mappedJobs.filter((c) => !CHECK_PASSING.has(c.conclusion ?? ''));
    if (failedJobs.length > 0) return failedJobs.every((c) => !keptJobChecks.has(c));
    const candidates = [runChecks[index], ...runChecks.filter((_c, j) => j !== index && hasExecutedJobs(own[j], jobs))];
    return !withoutSupersededRuns(candidates).includes(runChecks[index]);
  };

  return runChecks.filter((_c, i) => {
    const eff = effectiveOwn[i];
    if (isCancelled(eff)) return !isCoveredCancelled(own[i]);
    if (isNonPassingCompleted(eff)) return !isSupersededFailure(own[i], i);
    return true;
  });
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
  clearsOnLaterSkip?: readonly string[],
): ForgeCheck[] => {
  // The gate's successes stay in: one of them can prove that a non-gate name is unexpanded.
  const live = withoutSupersededRuns(withoutCancelledDuplicates(checks, runs, isGate, clearsOnLaterSkip).filter((c) => !isGate(c.name)));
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

type NormalizedGateSource = {
  checks: ForgeCheck[];
  agg: { gate_run: GateRun | 'absent'; hasAbsent: boolean };
  isGate: IsGate;
  truncated: boolean;
  runs: readonly RestWorkflowRunRow[] | undefined;
  jobs: Map<number, RestRunJob[]> | undefined;
};

const normalizeGateSource = (gateSource: Exclude<GateSource, Failed>, workflows: readonly string[]): NormalizedGateSource => {
  if (gateSource.kind === 'check-runs') {
    const { check_runs, check_runs_total_count } = gateSource.snapshot;
    const checks = checksFromSnapshot(gateSource.snapshot, gateSource.runs && { workflow_runs: gateSource.runs });
    const live = withoutSupersededNonCancelled(withoutCancelledDuplicates(checks, gateSource.runs ?? [], () => true));
    const agg = aggregateGateRuns(workflows.map((w) => gateFromChecks(live, gateCheck([w]))));
    // A page short of its total may hold the gate run: absence is not proven.
    return { checks, agg, isGate: gateCheck(workflows), truncated: check_runs_total_count > check_runs.length, runs: gateSource.runs, jobs: undefined };
  }
  const { runs, jobs } = gateSource;
  const checks = checksFromRuns(runs);
  const agg = aggregateGateRuns(workflows.map((w) => gateFromChecks(gateChecksFromRuns(runs, w, jobs), gateRun([w]))));
  return { checks, agg, isGate: gateRun(workflows), truncated: false, runs, jobs };
};

const gateRunReason = (gate_run: GateRun | 'absent'): string[] => {
  if (gate_run === 'absent') return [];
  if (gate_run.status !== 'completed' || gate_run.conclusion === 'skipped') return ['gate-pending'];
  if (!PASSING.has(gate_run.conclusion ?? '')) return [`gate-failed:${gate_run.conclusion ?? 'unknown'}`];
  return [];
};

/** Evaluates a check-runs or 403 workflow-runs gate source uniformly into `gate_run` and blocking reasons. */
export const evaluateGateSource = (gateSource: GateSource, gate: ReadinessGate): GateEvaluation => {
  if (isFailed(gateSource)) return { gate_run: 'absent', reasons: ['checks-unreadable'] };
  const workflows = gateWorkflowsOf(gate);
  const ignoredChecks = gate.ignored_checks ?? [];
  const { checks, agg, isGate, truncated, runs, jobs } = normalizeGateSource(gateSource, workflows);
  const reasons: string[] = [];
  if (truncated) {
    reasons.push('checks-truncated');
  } else {
    if (agg.hasAbsent) reasons.push('gate-absent');
    if (hasOtherPending(checks, isGate, ignoredChecks)) reasons.push('checks-pending');
    const failed = failedNonGate(checks, isGate, ignoredChecks, runs, gate.cancelled_clears_on_later_skip).filter(
      (c) => !jobs || !onlyIgnoredJobsFailed(jobs.get(c.runId ?? -1) ?? [], ignoredChecks),
    );
    reasons.push(...failedReason(failed));
  }
  reasons.push(...gateRunReason(agg.gate_run));
  return { gate_run: agg.gate_run, reasons };
};

const isForbidden = (error: string): boolean => /HTTP 403/.test(error);

const readFallbackJobs = (
  repo: string,
  runs: RestWorkflowRunRow[],
  gate: ReadinessGate,
  reader: Pick<GateSourceReader, 'listRunJobs'>,
): Map<number, RestRunJob[]> => {
  // `ignored_checks` names jobs too, which a run's name does not show. Unreadable jobs excuse nothing.
  const jobs = new Map<number, RestRunJob[]>();
  const ignored = gate.ignored_checks ?? [];
  const workflows = gateWorkflowsOf(gate);
  const failing = ignored.length > 0 ? failedNonGate(checksFromRuns(runs), gateRun(workflows), ignored, runs).map((c) => c.runId) : [];
  const gateRuns = workflows.map((w) => runs.filter((r) => r.name === w)).filter((own) => own.some((r) => isCancelled(r) || isNonPassingCompleted(r))).flat();
  for (const runId of new Set([...failing, ...gateRuns.map((r) => r.id)])) {
    if (runId === undefined) continue;
    const read = attempt(() => reader.listRunJobs(repo, runId));
    if (!isFailed(read)) jobs.set(runId, read);
  }
  return jobs;
};

const readWorkflowRunsFallback = (
  repo: string,
  sha: string,
  gate: ReadinessGate,
  reader: Pick<GateSourceReader, 'listWorkflowRunsForSha' | 'listRunJobs'>,
): GateSource => {
  const runs = attempt(() => reader.listWorkflowRunsForSha(repo, sha));
  if (isFailed(runs)) return runs;
  return { kind: 'workflow-runs', runs, jobs: readFallbackJobs(repo, runs, gate, reader) };
};

/** Reads check runs for `sha`, falling back to workflow runs + job inspection on HTTP 403. */
export const readGateSource = (repo: string, sha: string, gate: ReadinessGate, reader: GateSourceReader): GateSource => {
  const checkRuns = attempt(() => reader.listCheckRunsSnapshot(repo, sha));
  if (isFailed(checkRuns)) {
    return isForbidden(checkRuns.error) ? readWorkflowRunsFallback(repo, sha, gate, reader) : checkRuns;
  }
  // Read only when something failed. Without the producers no run replaces another, so a failure stays.
  const checks = checksFromSnapshot(checkRuns);
  const isGate = gateCheck(gateWorkflowsOf(gate));
  const nonPassingGate = checks.some((c) => c.status === 'COMPLETED' && !CHECK_PASSING.has(c.conclusion ?? '') && isGate(c.name));
  const runs = nonPassingGate || failedNonGate(checks, isGate, gate.ignored_checks ?? []).length > 0 ? attempt(() => reader.listWorkflowRunsForSha(repo, sha)) : undefined;
  return { kind: 'check-runs', snapshot: checkRuns, runs: runs === undefined || isFailed(runs) ? undefined : runs };
};
