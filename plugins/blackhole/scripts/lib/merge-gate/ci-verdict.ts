import { mapRestCheckRun, mapRestStatus, suiteProducers, type RestCheckRun, type RestStatus, type RestWorkflowRunRow } from '../forge-adapter/github-rest.ts';
import type { ForgeCheck } from '../forge-adapter/types.ts';

// CI verdict for the merge gate (phase-loop.md § Merge protocol step 2, ADR-050). A pure function
// of a checks snapshot, so the same verdict comes out whether the snapshot was polled with `gh`,
// read over REST, returned by the GitHub MCP tools, or re-read after a PR-event wake.

export const REQUIRED_CHECKS_KEY = 'merge_ready.required_checks';

export type CiVerdict = {
  verdict: 'green' | 'red' | 'pending';
  failing: string[];
  pending: string[];
  ignored: string[];
  /** Set when no required list is configured and a gating check was SKIPPED (the skip cannot be told from a path-filtered one); the verdict is then at least pending. */
  missing_config?: typeof REQUIRED_CHECKS_KEY;
};

export const IGNORED_CHECKS_KEY = 'merge_ready.ignored_checks';

/**
 * True when a check name matches one of the campaign's `merge_ready.ignored_checks` patterns
 * (case-insensitive regular expressions). Nothing is ignored by default: which checks are noise is
 * the consumer repo's own policy (e.g. `["^Vercel"]` for preview deploys expected to fail).
 */
export function isIgnoredCheck(name: string, patterns: readonly string[] = []): boolean {
  return patterns.some((p) => new RegExp(p, 'i').test(name));
}

export const PASSING = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
/** Completed conclusions that cannot replace an older run (`withoutSupersededRuns`). */
const NOT_EXECUTED = new Set(['NEUTRAL', 'SKIPPED', 'CANCELLED']);

/** A queued placeholder `checksFromSnapshot` adds when the snapshot proves rows are missing, so the verdict is at least pending and names why. */
const placeholder = (name: string): ForgeCheck => ({ name, status: 'QUEUED', conclusion: null });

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
  for (const [key, value] of [['total_count', total_count], ['check_runs_total_count', check_runs_total_count]] as const) {
    if (value !== undefined && !(Number.isInteger(value) && (value as number) >= 0)) {
      throw new Error(`checks snapshot ${key} must be a non-negative integer`);
    }
  }
  const mappedStatuses = (statuses ?? []).map(mapRestStatus);
  const checks = [...(check_runs ?? []).map((row) => mapRestCheckRun(row, suites)), ...mappedStatuses];
  const truncated = (list: string, fetched: number, total: number) => {
    if (total > fetched) checks.push(placeholder(`${list} truncated: ${fetched} of ${total} fetched, read every page`));
  };
  if (typeof check_runs_total_count === 'number') {
    truncated('check_runs', check_runs?.length ?? 0, check_runs_total_count);
  } else if (typeof total_count === 'number') {
    if (check_runs && statuses) {
      checks.push(placeholder('checks snapshot holds check_runs and statuses under one bare total_count: set check_runs_total_count to the check-runs total_count'));
    } else {
      truncated(check_runs ? 'check_runs' : 'statuses', check_runs ? check_runs.length : mappedStatuses.length, total_count);
    }
  }
  const allPass = mappedStatuses.every((c) => c.status === 'COMPLETED' && c.conclusion === 'SUCCESS');
  if (typeof state === 'string' && state !== 'success' && allPass && !(state === 'pending' && mappedStatuses.length === 0)) {
    checks.push(placeholder(`statuses combined state is ${state} but every listed status passes: read every status page`));
  }
  return checks;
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
  /** `merge_ready.ignored_checks` patterns (`isIgnoredCheck`); a matching check never gates and is listed in `ignored`. */
  ignoredChecks?: string[];
};

/** Whether `producer` (`suiteProducers`) names a push run, which carries no PR, only a head sha. */
const isTipProducer = (producer: string): boolean => producer.split(':')[2] === 'push';

/** A start time is usable only when it parses to a moment after the epoch; the zero time of an unstarted run is not one. */
const startMs = (c: ForgeCheck): number => {
  const ms = c.startedAt ? Date.parse(c.startedAt) : NaN;
  return ms > 0 ? ms : NaN;
};

/**
 * Drops each COMPLETED run that did not pass (FAILURE, TIMED_OUT, ACTION_REQUIRED, STARTUP_FAILURE,
 * CANCELLED) when a newer run provably replaced it, and keeps every other entry, so the verdict judges
 * a head the way it would without the replaced run.
 *
 * A check name does not identify a producer (two workflows can share a job name, one workflow can run
 * on push and on pull_request, a commit status can be named like a check run), and even a shared
 * workflow, event and branch does not prove replacement (two PRs from one branch, dispatch runs with
 * different inputs, siblings in one suite). So a run only replaces another when both carry the same
 * `producer` (proved by `suiteProducers` for one pull_request run of one PR, or for one push run of one head sha) and `name`, and the newer
 * one has a strictly higher `suiteId` and `runId`, both server-assigned. A start time never orders
 * runs; it can only veto, when both starts are usable and the newer-by-id run started first. The
 * replacing run must be still running or have ended SUCCESS or failing: a newer NEUTRAL, SKIPPED or
 * CANCELLED run leaves the older run in place, so the verdict stays red (fail closed). A newer SUCCESS
 * from a different suite of the same proved producer supersedes an older FAILURE; that is the case
 * this exists for. A target-branch tip's push-run producer (no PR, one head sha) supersedes only an
 * older CANCELLED run, never a FAILURE: a push run cancelled by the next push is not a verdict, while
 * a failed tip stays red.
 *
 * Replacement is judged pairwise, not transitively against the original run. A failing run can itself
 * be replaced, so a chain is dropped link by link, and the start veto applies only to a link whose two
 * starts are both usable. A chain can therefore route around the veto: FAILURE run1 (start 11:05),
 * FAILURE run2 (start unusable), SUCCESS run3 (start 11:01) drops both failures and returns green,
 * although run3 replacing run1 directly would be vetoed. An unusable start never vetoes, so the veto
 * is a guard against a provably earlier run, not a proof of order. Anything unproved keeps every run:
 * red or pending, never a false green.
 */
export const withoutSupersededRuns = (checks: ForgeCheck[]): ForgeCheck[] => {
  const canReplace = (n: ForgeCheck): boolean =>
    n.status !== 'COMPLETED' || !NOT_EXECUTED.has(n.conclusion ?? '');
  const replaced = (c: ForgeCheck): boolean => {
    if (c.status !== 'COMPLETED' || PASSING.has(c.conclusion ?? '')) return false;
    const { producer, suiteId, runId } = c;
    if (typeof producer !== 'string' || typeof suiteId !== 'number' || typeof runId !== 'number') return false;
    if (isTipProducer(producer) && c.conclusion !== 'CANCELLED') return false;
    return checks.some((n) =>
      n !== c &&
      canReplace(n) &&
      n.producer === producer &&
      n.name === c.name &&
      typeof n.suiteId === 'number' && n.suiteId > suiteId &&
      typeof n.runId === 'number' && n.runId > runId &&
      !(startMs(n) < startMs(c)));
  };
  return checks.filter((c) => !replaced(c));
};

/** Whether a check is one of the gate `workflows`': a check is named after its workflow and job, a workflow run after its workflow only. */
export const gateCheck = (workflows: readonly string[]) => (name: string): boolean => workflows.some((w) => name === w || name.startsWith(`${w} / `));

/**
 * Whether `name` is what a job shows when cancelled before its name was expanded: an expression, raw
 * or with `${{` stripped by the forge and quoting a job in `ran`, or the bare name of the reusable
 * call or matrix whose expanded jobs are in `ran`.
 */
const isUnexpandedName = (name: string, ran: readonly string[]): boolean =>
  name.includes('${{') ||
  ran.some((job) => job.startsWith(`${name} / `) || job.startsWith(`${name} (`) || (/&&|\|\|/.test(name) && name.includes(`'${job}'`)));

/**
 * Drops CANCELLED checks of a producer that also ran to success on this head, when that job's own
 * success is proved: a successful check of the same name, or, for a name no check of that producer
 * passed or skipped, a successful check showing it is an unexpanded name (`isUnexpandedName`).
 * Concurrency cancels duplicate runs in either id order. Failures are untouched. For a `sameJob`
 * name (the gate, a required check) only a success of that very name counts.
 */
export const withoutCancelledDuplicates = (
  checks: readonly ForgeCheck[],
  runs: readonly RestWorkflowRunRow[],
  sameJob: (name: string) => boolean = () => false,
): ForgeCheck[] => {
  const suites = suiteProducers({ workflow_runs: runs });
  const succeeded = new Set(runs.filter((r) => r.conclusion === 'success').map((r) => suites.get(r.check_suite_id ?? -1)));
  const wasRun = ({ name, producer }: ForgeCheck): boolean => {
    const own = checks.filter((c) => c.producer === producer);
    const siblings = own.filter((c) => c.name === name).map((c) => c.conclusion);
    if (siblings.includes('SUCCESS')) return true;
    if (sameJob(name) || siblings.includes('SKIPPED')) return false;
    return isUnexpandedName(name, own.filter((c) => c.conclusion === 'SUCCESS').map((c) => c.name));
  };
  return checks.filter((c) => !(c.conclusion === 'CANCELLED' && c.producer !== undefined && succeeded.has(c.producer) && wasRun(c)));
};

export type HeadChecksOptions = {
  /** Required check names; each one, like a gate job, needs its own success to lose a cancelled run. */
  requiredChecks?: readonly string[];
  /** `decisions.owner_gate` gate workflows (`gateCheck`). */
  gateWorkflows?: readonly string[];
  /** `merge_ready.ignored_checks` patterns. */
  ignoredChecks?: readonly string[];
};

/**
 * The checks of a head as `ciVerdict` should judge them: `checksFromSnapshot` with the producers of
 * `runs`, less the cancelled duplicates (`withoutCancelledDuplicates`). `suiteProducers` proves only
 * push runs that list no PR and pull_request runs of one PR, so any other cancelled run stays red.
 */
export const headChecks = (snapshot: unknown, runs?: unknown, { requiredChecks = [], gateWorkflows = [] }: HeadChecksOptions = {}): ForgeCheck[] => {
  const checks = checksFromSnapshot(snapshot, runs);
  const rows = (runs as { workflow_runs: RestWorkflowRunRow[] } | undefined)?.workflow_runs ?? [];
  const isGate = gateCheck(gateWorkflows);
  return withoutCancelledDuplicates(checks, rows, (name) => isGate(name) || requiredChecks.includes(name));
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
      console.error(`readHeadChecks: workflow-runs read failed (${(error as Error).message}); every check run is judged on its own`);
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
      console.error(`readHeadChecks: workflow-runs read failed (${(error as Error).message}); every check run is judged on its own`);
    }
  }
  return headChecks(snapshot, runs, options);
};

export const ciVerdict = (allChecks: ForgeCheck[], options: CiVerdictOptions = {}): CiVerdict => {
  const checks = withoutSupersededRuns(allChecks);
  const isIgnored = (name: string) => isIgnoredCheck(name, options.ignoredChecks);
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

/** Reads `merge_ready.required_checks`; absent is an empty list, a wrong type throws (fail closed). */
export const requiredChecksFromConfig = (config: Record<string, unknown>): string[] => {
  const merge = config.merge_ready;
  if (merge === undefined) return [];
  const value = (merge as { required_checks?: unknown } | null)?.required_checks;
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((n) => typeof n !== 'string' || n === '')) {
    throw new Error('config merge_ready.required_checks must be an array of non-empty check names');
  }
  return value as string[];
};

/** Reads `merge_ready.ignored_checks`; absent is an empty list, a wrong type or an invalid pattern throws (fail closed). */
export const ignoredChecksFromConfig = (config: Record<string, unknown>): string[] => {
  const value = (config.merge_ready as { ignored_checks?: unknown } | null | undefined)?.ignored_checks;
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string' || p === '')) {
    throw new Error(`config ${IGNORED_CHECKS_KEY} must be an array of non-empty regular expressions`);
  }
  for (const p of value as string[]) {
    try {
      new RegExp(p, 'i');
    } catch {
      throw new Error(`config ${IGNORED_CHECKS_KEY}: invalid regular expression ${JSON.stringify(p)}`);
    }
  }
  return value as string[];
};

export const TARGET_HEALTH_POLICY_KEY = 'merge_ready.target_health_policy';
export type TargetHealthPolicy = 'strict' | 'red_only';
export const IGNORED_PATHS_KEY = 'merge_ready.ignored_paths';

/** Reads `merge_ready.target_health_policy`; defaults to `'strict'`, throws on any other value (fail closed). */
export const targetHealthPolicyFromConfig = (config: Record<string, unknown>): TargetHealthPolicy => {
  const value = (config.merge_ready as { target_health_policy?: unknown } | null | undefined)?.target_health_policy;
  if (value === undefined) return 'strict';
  if (value !== 'strict' && value !== 'red_only') {
    throw new Error(`config ${TARGET_HEALTH_POLICY_KEY} must be "strict" or "red_only"`);
  }
  return value;
};

/** Reads `merge_ready.ignored_paths`; absent is an empty list, a wrong type or empty glob throws (fail closed). */
export const ignoredPathsFromConfig = (config: Record<string, unknown>): string[] => {
  const value = (config.merge_ready as { ignored_paths?: unknown } | null | undefined)?.ignored_paths;
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string' || p.trim() === '')) {
    throw new Error(`config ${IGNORED_PATHS_KEY} must be an array of non-empty path globs`);
  }
  return (value as string[]).map((p) => p.trim());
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
