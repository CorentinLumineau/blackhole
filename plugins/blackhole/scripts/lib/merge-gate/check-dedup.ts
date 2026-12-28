import { suiteProducers, type RestWorkflowRunRow } from '../forge-adapter/github-rest.ts';
import type { ForgeCheck } from '../forge-adapter/types.ts';

// Deduplication filters for check runs on a single head SHA: supersession across workflow suites
// (`withoutSupersededRuns`) and concurrency-cancelled duplicates (`withoutCancelledDuplicates`).

export const PASSING = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
/** Completed conclusions that cannot replace an older run (`withoutSupersededRuns`). */
const NOT_EXECUTED = new Set(['NEUTRAL', 'SKIPPED', 'CANCELLED']);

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
export const gateCheck = (workflows: readonly string[]) => (name: string): boolean =>
  workflows.some((w) => name === w || name.startsWith(`${w} / `));

/**
 * Whether `name` is what a job shows when cancelled before its name was expanded: an expression, raw
 * or with `${{` stripped by the forge and quoting a job in `ran`, or the bare name of the reusable
 * call or matrix whose expanded jobs are in `ran`. Requires at least one job in `ran` (an
 * all-skipped workflow run has `conclusion: 'success'` on GitHub Actions with zero successful jobs).
 */
const isUnexpandedName = (name: string, ran: readonly string[]): boolean =>
  ran.length > 0 &&
  (name.includes('${{') ||
    ran.some((job) => job.startsWith(`${name} / `) || job.startsWith(`${name} (`) || (/&&|\|\|/.test(name) && name.includes(`'${job}'`))));

/**
 * Drops CANCELLED checks of a producer that also ran to success on this head, when a suite whose
 * workflow run concluded `success` settles that job: a successful check of the same name, or, for a
 * name no check there passed or skipped, a successful check showing it is an unexpanded name
 * (`isUnexpandedName`). Concurrency cancels duplicate runs in either id order. Failures are
 * untouched. For a `sameJob` name (the gate, a required check) only a success of that very name counts.
 *
 * A skip proves nothing by default: a newer event's job-level `if:` can leave out a job the cancelled
 * event still needed. Only a name in `clearsOnLaterSkip` is cleared by one, and only a later one,
 * higher in both `suiteId` and `runId`: a re-run of an older suite mints higher run ids.
 */
export const withoutCancelledDuplicates = (
  checks: readonly ForgeCheck[],
  runs: readonly RestWorkflowRunRow[],
  sameJob: (name: string) => boolean = () => false,
  clearsOnLaterSkip: readonly string[] = [],
): ForgeCheck[] => {
  const suites = suiteProducers({ workflow_runs: runs });
  const succeededSuites = new Set<number>();
  const succeeded = new Set<string>();
  for (const r of runs) {
    if (r.conclusion !== 'success' || typeof r.check_suite_id !== 'number') continue;
    const producer = suites.get(r.check_suite_id);
    if (producer === undefined) continue;
    succeededSuites.add(r.check_suite_id);
    succeeded.add(producer);
  }
  const isSettled = ({ name, producer, suiteId, runId }: ForgeCheck): boolean => {
    const own = checks.filter((c) => c.producer === producer && c.suiteId !== undefined && succeededSuites.has(c.suiteId));
    const siblings = own.filter((c) => c.name === name);
    if (siblings.some((c) => c.conclusion === 'SUCCESS')) return true;
    if (sameJob(name)) return false;
    const skipped = siblings.filter((c) => c.conclusion === 'SKIPPED');
    if (skipped.length > 0) {
      return clearsOnLaterSkip.includes(name) &&
        skipped.some((c) => (c.suiteId ?? 0) > (suiteId ?? Infinity) && (c.runId ?? 0) > (runId ?? Infinity));
    }
    return isUnexpandedName(name, own.filter((c) => c.conclusion === 'SUCCESS').map((c) => c.name));
  };
  return checks.filter((c) => !(c.conclusion === 'CANCELLED' && c.producer !== undefined && succeeded.has(c.producer) && isSettled(c)));
};
