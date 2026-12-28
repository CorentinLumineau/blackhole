import { mapRestCheckRun, mapRestStatus, suiteProducers, type RestCheckRun, type RestStatus, type RestWorkflowRunRow } from '../forge-adapter/github-rest.ts';
import type { ForgeCheck } from '../forge-adapter/types.ts';
import { PASSING, gateCheck, withoutCancelledDuplicates, withoutSupersededRuns } from './check-dedup.ts';
import {
  CANCELLED_CLEARS_KEY,
  IGNORED_CHECKS_KEY,
  IGNORED_PATHS_KEY,
  REQUIRED_CHECKS_KEY,
  TARGET_HEALTH_POLICY_KEY,
  TARGET_REQUIRED_CHECKS_KEY,
  cancelledClearsOnLaterSkipFromConfig,
  ignoredChecksFromConfig,
  ignoredPathsFromConfig,
  isIgnoredCheck,
  requiredChecksFromConfig,
  targetHealthPolicyFromConfig,
  targetRequiredChecksFromConfig,
  type TargetHealthPolicy,
} from './merge-ready-config.ts';

export {
  CANCELLED_CLEARS_KEY,
  IGNORED_CHECKS_KEY,
  IGNORED_PATHS_KEY,
  PASSING,
  REQUIRED_CHECKS_KEY,
  TARGET_HEALTH_POLICY_KEY,
  TARGET_REQUIRED_CHECKS_KEY,
  cancelledClearsOnLaterSkipFromConfig,
  gateCheck,
  ignoredChecksFromConfig,
  ignoredPathsFromConfig,
  isIgnoredCheck,
  requiredChecksFromConfig,
  targetHealthPolicyFromConfig,
  targetRequiredChecksFromConfig,
  withoutCancelledDuplicates,
  withoutSupersededRuns,
  type TargetHealthPolicy,
};

// CI verdict for the merge gate (phase-loop.md § Merge protocol step 2, ADR-050). A pure function
// of a checks snapshot, so the same verdict comes out whether the snapshot was polled with `gh`,
// read over REST, returned by the GitHub MCP tools, or re-read after a PR-event wake.

export type CiVerdict = {
  verdict: 'green' | 'red' | 'pending';
  failing: string[];
  pending: string[];
  ignored: string[];
  /**
   * Set when no required list is configured and a gating check was SKIPPED (the skip cannot be told from a path-filtered one);
   * the verdict is then at least pending. The target's read also sets it, to the key whose check did not run there (`evaluateTargetHealth`).
   */
  missing_config?: typeof REQUIRED_CHECKS_KEY | typeof TARGET_REQUIRED_CHECKS_KEY;
};

/** A queued placeholder `checksFromSnapshot` adds when the snapshot proves rows are missing, so the verdict is at least pending and names why. */
const placeholder = (name: string): ForgeCheck => ({ name, status: 'QUEUED', conclusion: null });

const validateNonNegativeCounts = (counts: readonly (readonly [string, unknown])[]): void => {
  for (const [key, value] of counts) {
    if (value !== undefined && !(Number.isInteger(value) && (value as number) >= 0)) {
      throw new Error(`checks snapshot ${key} must be a non-negative integer`);
    }
  }
};

const truncationPlaceholder = (list: string, fetched: number, total: number): ForgeCheck | null =>
  total > fetched ? placeholder(`${list} truncated: ${fetched} of ${total} fetched, read every page`) : null;

const missingRowPlaceholders = (
  checkRuns: RestCheckRun[] | undefined,
  statuses: RestStatus[] | undefined,
  mappedStatuses: ForgeCheck[],
  totalCount: unknown,
  checkRunsTotalCount: unknown,
  state: unknown,
): ForgeCheck[] => {
  const extra: ForgeCheck[] = [];
  if (typeof checkRunsTotalCount === 'number') {
    const truncated = truncationPlaceholder('check_runs', checkRuns?.length ?? 0, checkRunsTotalCount);
    if (truncated) extra.push(truncated);
  } else if (typeof totalCount === 'number') {
    if (checkRuns && statuses) {
      extra.push(placeholder('checks snapshot holds check_runs and statuses under one bare total_count: set check_runs_total_count to the check-runs total_count'));
    } else {
      const truncated = truncationPlaceholder(checkRuns ? 'check_runs' : 'statuses', checkRuns ? checkRuns.length : mappedStatuses.length, totalCount);
      if (truncated) extra.push(truncated);
    }
  }
  const allPass = mappedStatuses.every((c) => c.status === 'COMPLETED' && c.conclusion === 'SUCCESS');
  if (typeof state === 'string' && state !== 'success' && allPass && !(state === 'pending' && mappedStatuses.length === 0)) {
    extra.push(placeholder(`statuses combined state is ${state} but every listed status passes: read every status page`));
  }
  return extra;
};

/**
 * Accepts a REST or MCP check-runs payload, a combined-status payload, both merged, or ForgeCheck[].
 * `runs` is the head's `actions/runs` payload, the producer source `withoutSupersededRuns` needs.
 *
 * Both payloads carry a `total_count` (the check-runs one counts every run, while its default page is
 * 30 rows), and a merge keeps only one of them, so a snapshot is checked for missing rows:
 * - only `check_runs`, or only `statuses`: a `total_count` above the rows listed is a partial read;
 * - both lists: the check-runs count comes from an explicit `check_runs_total_count`, judged the same
 *   way. A bare `total_count` there is pending whatever its value: nothing tells which payload it came
 *   from, and a statuses count can equal a truncated check-runs page;
 * - a combined-status `state` other than `success` while every listed status passes means a status
 *   page holding the non-passing one was not read (`pending` with no statuses is no signal).
 * Each case adds a queued placeholder, so `ciVerdict` reports it in `pending` and never returns green.
 */
export const checksFromSnapshot = (snapshot: unknown, runs?: unknown): ForgeCheck[] => {
  const suites = runs === undefined ? undefined : suiteProducers(runs);
  if (Array.isArray(snapshot)) return snapshot as ForgeCheck[];
  if (snapshot === null || typeof snapshot !== 'object') throw new Error('checks snapshot must be an object or an array');
  const { check_runs, statuses, total_count, check_runs_total_count, state } =
    snapshot as { check_runs?: RestCheckRun[]; statuses?: RestStatus[]; total_count?: unknown; check_runs_total_count?: unknown; state?: unknown };
  if (!check_runs && !statuses) throw new Error('checks snapshot has neither check_runs nor statuses');
  validateNonNegativeCounts([['total_count', total_count], ['check_runs_total_count', check_runs_total_count]]);
  const mappedStatuses = (statuses ?? []).map(mapRestStatus);
  const checks = [...(check_runs ?? []).map((row) => mapRestCheckRun(row, suites)), ...mappedStatuses];
  return [...checks, ...missingRowPlaceholders(check_runs, statuses, mappedStatuses, total_count, check_runs_total_count, state)];
};

export type CiVerdictOptions = {
  /**
   * Evidence checks that must have run and passed, matched by exact check name as the forge reports
   * it (a GitHub check-run `name`, or a Gitea/GitHub commit-status `context` such as
   * `ci-main / ci-report (pull_request)`). Missing, queued or SKIPPED is pending; any other completed
   * conclusion than SUCCESS is red.
   *
   * Without a list the gate fails closed: a SKIPPED gating check cannot be told from a path-filtered
   * one, so it is pending and the result carries `missing_config`. The CLI fills this from
   * `merge_ready.required_checks` (`requiredChecksFromConfig`) unless `--required` is given.
   */
  requiredChecks?: string[];
  /** `merge_ready.ignored_checks` patterns (`isIgnoredCheck`); a matching check never gates and is listed in `ignored`, unless also in `requiredChecks`. */
  ignoredChecks?: string[];
};

export type HeadChecksOptions = {
  /** Required check names; each one, like a gate job, needs its own success to lose a cancelled run. */
  requiredChecks?: readonly string[];
  /** `decisions.owner_gate` gate workflows (`gateCheck`). */
  gateWorkflows?: readonly string[];
  /** `merge_ready.ignored_checks` patterns. */
  ignoredChecks?: readonly string[];
  /** `cancelledClearsOnLaterSkipFromConfig` names. */
  clearsOnLaterSkip?: readonly string[];
};

/**
 * The checks of a head as `ciVerdict` should judge them: `checksFromSnapshot` with the producers of
 * `runs`, less the cancelled duplicates (`withoutCancelledDuplicates`). `suiteProducers` proves only
 * push runs that list no PR and pull_request runs of one PR, so any other cancelled run stays red.
 */
export const headChecks = (snapshot: unknown, runs?: unknown, { requiredChecks = [], gateWorkflows = [], clearsOnLaterSkip }: HeadChecksOptions = {}): ForgeCheck[] => {
  const checks = checksFromSnapshot(snapshot, runs);
  const rows = (runs as { workflow_runs: RestWorkflowRunRow[] } | undefined)?.workflow_runs ?? [];
  const isGate = gateCheck(gateWorkflows);
  return withoutCancelledDuplicates(checks, rows, (name) => isGate(name) || requiredChecks.includes(name), clearsOnLaterSkip);
};

export type HeadChecksReader = {
  listCheckRunsSnapshot: (repo: string, sha: string) => { check_runs: RestCheckRun[]; check_runs_total_count: number };
  listWorkflowRunsForSha: (repo: string, sha: string) => RestWorkflowRunRow[];
};

export type AsyncHeadChecksReader = {
  listCheckRunsSnapshot: (repo: string, sha: string) => Promise<{ check_runs: RestCheckRun[]; check_runs_total_count: number }> | { check_runs: RestCheckRun[]; check_runs_total_count: number };
  listWorkflowRunsForSha: (repo: string, sha: string) => Promise<RestWorkflowRunRow[]> | RestWorkflowRunRow[];
};

const needsWorkflowRuns = (snapshot: unknown, options: HeadChecksOptions): boolean => {
  const gates = (name: string) => !isIgnoredCheck(name, options.ignoredChecks) || !!options.requiredChecks?.includes(name);
  return checksFromSnapshot(snapshot).some((c) => c.status === 'COMPLETED' && !PASSING.has(c.conclusion ?? '') && gates(c.name));
};

const logWorkflowRunsReadError = (error: unknown): void => {
  console.error(`readHeadChecks: workflow-runs read failed (${(error as Error).message}); every check run is judged on its own`);
};

/**
 * `headChecks` read from the forge. The runs are read only when a completed check that gates did not
 * pass, the one case they can change; an unreadable runs read proves no producer, so failures stay.
 */
export const readHeadChecks = (repo: string, sha: string, reader: HeadChecksReader, options: HeadChecksOptions = {}): ForgeCheck[] => {
  const snapshot = reader.listCheckRunsSnapshot(repo, sha);
  let runs: { workflow_runs: RestWorkflowRunRow[] } | undefined;
  if (needsWorkflowRuns(snapshot, options)) {
    try {
      runs = { workflow_runs: reader.listWorkflowRunsForSha(repo, sha) };
    } catch (error) {
      logWorkflowRunsReadError(error);
    }
  }
  return headChecks(snapshot, runs, options);
};

/** Async counterpart to `readHeadChecks`. */
export const readHeadChecksAsync = async (repo: string, sha: string, reader: AsyncHeadChecksReader, options: HeadChecksOptions = {}): Promise<ForgeCheck[]> => {
  const snapshot = await reader.listCheckRunsSnapshot(repo, sha);
  let runs: { workflow_runs: RestWorkflowRunRow[] } | undefined;
  if (needsWorkflowRuns(snapshot, options)) {
    try {
      runs = { workflow_runs: await reader.listWorkflowRunsForSha(repo, sha) };
    } catch (error) {
      logWorkflowRunsReadError(error);
    }
  }
  return headChecks(snapshot, runs, options);
};

export const ciVerdict = (allChecks: ForgeCheck[], options: CiVerdictOptions = {}): CiVerdict => {
  const checks = withoutSupersededRuns(allChecks);
  const isIgnored = (name: string) => !options.requiredChecks?.includes(name) && isIgnoredCheck(name, options.ignoredChecks);
  const ignored = checks.filter((c) => isIgnored(c.name)).map((c) => c.name);
  const gating = checks.filter((c) => !isIgnored(c.name));
  const pending = gating.filter((c) => c.status !== 'COMPLETED').map((c) => c.name);
  const failing = gating
    .filter((c) => c.status === 'COMPLETED' && !PASSING.has(c.conclusion ?? ''))
    .map((c) => c.name);
  for (const name of options.requiredChecks ?? []) {
    const matches = checks.filter((c) => c.name === name);
    const done = matches.filter((c) => c.status === 'COMPLETED' && c.conclusion !== 'SKIPPED');
    if (done.some((c) => c.conclusion !== 'SUCCESS')) {
      if (!failing.includes(name)) failing.push(name);
    } else if (done.length === 0 && !pending.includes(name)) {
      pending.push(name);
    }
  }
  const skippedGating = gating.filter((c) => c.status === 'COMPLETED' && c.conclusion === 'SKIPPED').map((c) => c.name);
  const missingConfig = (options.requiredChecks ?? []).length === 0 && failing.length === 0 && skippedGating.length > 0;
  if (missingConfig) for (const name of skippedGating) if (!pending.includes(name)) pending.push(name);
  // A set where nothing executed (no gating check, or every one SKIPPED) proves no testing, so it is
  // pending, never a pass.
  const executed = gating.some((c) => c.status === 'COMPLETED' && c.conclusion !== 'SKIPPED');
  const verdict = failing.length > 0 ? 'red' : pending.length > 0 || !executed ? 'pending' : 'green';
  return missingConfig ? { verdict, failing, pending, ignored, missing_config: REQUIRED_CHECKS_KEY } : { verdict, failing, pending, ignored };
};

/** Pending reason for the unconfigured fail-closed case; null when the verdict carries no `missing_config`. */
export const unconfiguredPendingMessage = (checks: ForgeCheck[], options: CiVerdictOptions): string | null => {
  const result = ciVerdict(checks, options);
  if (!result.missing_config) return null;
  const skipped = withoutSupersededRuns(checks)
    .filter((c) => !isIgnoredCheck(c.name, options.ignoredChecks) && c.status === 'COMPLETED' && c.conclusion === 'SKIPPED')
    .map((c) => c.name);
  return `ci-verdict: pending, ${REQUIRED_CHECKS_KEY} is not configured and ${skipped.length} gating check(s) were SKIPPED: ${skipped.join(', ')}. ` +
    `Set ${REQUIRED_CHECKS_KEY} to the evidence check(s) to resolve it.`;
};
