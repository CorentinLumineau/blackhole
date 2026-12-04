// Pure helpers for listing and remediating ghost queued workflow runs (queued, zero jobs, often
// uncancelable). The CLI in scripts/cancel-stale-queued-runs.ts fetches jobs only for queued runs
// already older than the age threshold so agents do not burn API budget on live queue depth.

export const MS_PER_HOUR = 60 * 60 * 1000;
export const DEFAULT_MIN_AGE_MS = 24 * MS_PER_HOUR;

export type QueuedRunClass = 'stuck' | 'live' | 'not_queued';

export const parseCreatedAtMs = (iso: string): number | null => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
};

/** True when a jobs lookup is worth one REST call: queued and at least minAgeMs old. */
export const shouldFetchJobsForRun = (
  run: { status: string; createdAtMs: number | null },
  nowMs: number,
  minAgeMs: number,
): boolean => {
  if (run.status !== 'queued') return false;
  if (run.createdAtMs === null) return false;
  return nowMs - run.createdAtMs >= minAgeMs;
};

/**
 * Stuck: queued, zero jobs, and older than minAgeMs. Live: waiting runners, too young, or still has
 * jobs. Anything not queued is not_queued (ignored by remediation).
 */
export const classifyQueuedRun = (input: {
  status: string;
  createdAtMs: number | null;
  jobCount: number;
  nowMs: number;
  minAgeMs: number;
}): QueuedRunClass => {
  if (input.status !== 'queued') return 'not_queued';
  if (input.jobCount > 0) return 'live';
  if (input.createdAtMs === null) return 'live';
  if (input.nowMs - input.createdAtMs < input.minAgeMs) return 'live';
  return 'stuck';
};

/** After cancel / force-cancel fails, GitHub returns 409 for uncancelable ghost runs — delete is next. */
export const shouldDeleteAfterCancelConflict = (stderr: string): boolean => /HTTP 409/.test(stderr);