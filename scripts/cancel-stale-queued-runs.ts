import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import {
  DEFAULT_MIN_AGE_MS,
  MS_PER_HOUR,
  classifyQueuedRun,
  parseCreatedAtMs,
  shouldDeleteAfterCancelConflict,
  shouldFetchJobsForRun,
} from './lib/cancel-stale-queued-runs.ts';
import { runGhApi } from './lib/forge-adapter/cli.ts';
import { readOriginUrl, repoPathFromOrigin } from './lib/forge-detection.ts';

// Usage: bun run scripts/cancel-stale-queued-runs.ts [--repo owner/name] [--min-age-hours 24]
//   [--max-pages 5] (--dry-run | --apply)
// Lists queued workflow runs, fetches jobs only for queued runs at or past the age threshold, and
// classifies stuck (zero jobs, old) vs live. With --apply, tries cancel, then force-cancel, then
// DELETE when GitHub returns HTTP 409. Default is --dry-run.
const USAGE =
  'usage: cancel-stale-queued-runs.ts [--repo owner/name] [--min-age-hours <n>] [--max-pages <n>] (--dry-run | --apply)';

const fail = (message: string): never => {
  console.error(`cancel-stale-queued-runs: ${message}\n${USAGE}`);
  process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['repo', 'min-age-hours', 'max-pages', 'dry-run', 'apply']);
if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const dryRun = booleanFlag(flags, 'dry-run', fail);
const apply = booleanFlag(flags, 'apply', fail);
if (dryRun === apply) fail('pass exactly one of --dry-run or --apply');
if (flags.repo !== undefined && typeof flags.repo !== 'string') fail('--repo needs owner/name');
const minAgeHours =
  flags['min-age-hours'] === undefined
    ? DEFAULT_MIN_AGE_MS / MS_PER_HOUR
    : typeof flags['min-age-hours'] === 'string'
      ? Number(flags['min-age-hours'])
      : NaN;
if (!Number.isFinite(minAgeHours) || minAgeHours <= 0) fail('--min-age-hours needs a positive number');
const minAgeMs = Math.round(minAgeHours * MS_PER_HOUR);
const maxPages =
  flags['max-pages'] === undefined ? 5 : typeof flags['max-pages'] === 'string' ? Number(flags['max-pages']) : NaN;
if (!Number.isInteger(maxPages) || maxPages < 1) fail('--max-pages needs a positive integer');

const repoRoot = `${import.meta.dir}/..`;
const origin = readOriginUrl(repoRoot);
const repoFromOrigin = repoPathFromOrigin(origin)?.path ?? null;
const repo = typeof flags.repo === 'string' ? flags.repo : repoFromOrigin;
if (!repo) fail('could not resolve repo; pass --repo owner/name');

type WorkflowRunRow = { id: number; status: string; created_at: string; name?: string; head_branch?: string | null };

const jobCountForRun = (runId: number): number => {
  const result = runGhApi('GET', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `jobs for run ${runId} failed`);
  }
  const body = JSON.parse(result.stdout || '{}') as { jobs?: unknown[]; total_count?: number };
  if (typeof body.total_count === 'number') return body.total_count;
  return Array.isArray(body.jobs) ? body.jobs.length : 0;
};

type Remediation = 'cancelled' | 'force_cancelled' | 'deleted' | 'dry_run';

const remediateRun = (runId: number): Remediation => {
  if (dryRun) return 'dry_run';
  const cancelResult = runGhApi('POST', `repos/${repo}/actions/runs/${runId}/cancel`);
  if (cancelResult.status === 0) return 'cancelled';
  if (!shouldDeleteAfterCancelConflict(cancelResult.stderr)) {
    throw new Error(cancelResult.stderr.trim() || `cancel run ${runId} failed`);
  }
  const forceResult = runGhApi('POST', `repos/${repo}/actions/runs/${runId}/force-cancel`);
  if (forceResult.status === 0) return 'force_cancelled';
  if (!shouldDeleteAfterCancelConflict(forceResult.stderr)) {
    throw new Error(forceResult.stderr.trim() || `force-cancel run ${runId} failed`);
  }
  const del = runGhApi('DELETE', `repos/${repo}/actions/runs/${runId}`);
  if (del.status !== 0) throw new Error(del.stderr.trim() || `delete run ${runId} failed`);
  return 'deleted';
};

const nowMs = Date.now();

let runs: WorkflowRunRow[];
try {
  const listResult = runGhApi('GET', `repos/${repo}/actions/runs?status=queued&per_page=100&page=1`);
  if (listResult.status !== 0) throw new Error(listResult.stderr.trim() || 'list queued runs failed');
  runs = [];
  let page = 1;
  let batch: WorkflowRunRow[] = JSON.parse(listResult.stdout || '{}').workflow_runs ?? [];
  runs.push(...batch);
  while (batch.length === 100 && page < maxPages) {
    page += 1;
    const next = runGhApi('GET', `repos/${repo}/actions/runs?status=queued&per_page=100&page=${page}`);
    if (next.status !== 0) throw new Error(next.stderr.trim() || `list page ${page} failed`);
    batch = (JSON.parse(next.stdout || '{}') as { workflow_runs?: WorkflowRunRow[] }).workflow_runs ?? [];
    runs.push(...batch);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

let inspected = 0;
let stuck = 0;
let remediated = 0;

for (const run of runs) {
  const createdAtMs = parseCreatedAtMs(run.created_at);
  if (!shouldFetchJobsForRun({ status: run.status, createdAtMs }, nowMs, minAgeMs)) continue;
  inspected += 1;
  let jobCount: number;
  try {
    jobCount = jobCountForRun(run.id);
  } catch (error) {
    console.error(
      `cancel-stale-queued-runs: skip run ${run.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
    continue;
  }
  const kind = classifyQueuedRun({ status: run.status, createdAtMs, jobCount, nowMs, minAgeMs });
  if (kind !== 'stuck') continue;
  stuck += 1;
  const ageHours = createdAtMs === null ? '?' : ((nowMs - createdAtMs) / MS_PER_HOUR).toFixed(1);
  const line = {
    run_id: run.id,
    name: run.name ?? '',
    branch: run.head_branch ?? '',
    created_at: run.created_at,
    age_hours: ageHours,
    job_count: jobCount,
    action: dryRun ? 'would_remediate' : 'remediate',
  };
  console.log(JSON.stringify(line));
  try {
    const outcome = remediateRun(run.id);
    if (!dryRun && outcome !== 'dry_run') remediated += 1;
  } catch (error) {
    console.error(
      `cancel-stale-queued-runs: remediate run ${run.id} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

console.error(
  `cancel-stale-queued-runs: repo=${repo} queued_listed=${runs.length} inspected=${inspected} stuck=${stuck} remediated=${remediated} mode=${dryRun ? 'dry-run' : 'apply'}`,
);