import * as path from 'path';
import { readJsonl, writeJsonlCapped } from './fs.ts';
import { MAX_LINES } from './pace-log.ts';

// Usage-file staleness abort ledger (.blackhole/usage-stale-aborts.jsonl):
// Alongside pace-log.jsonl and usage-history.jsonl, usage-source.ts appends one sanitized JSON
// line whenever an explicit usage file fails closed as stale (`usage file stale`). Retains only
// records within a rolling 30-day window, capped at MAX_LINES, so the local-only ledger stays
// bounded in size and readable inside offline sandboxes.

export const USAGE_STALE_LOG_FILE = 'usage-stale-aborts.jsonl';
export const USAGE_STALE_WINDOW_DAYS = 30;
export const USAGE_STALE_WINDOW_MS = USAGE_STALE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
export const USAGE_STALE_MAX_LINES = MAX_LINES;

export type UsageStaleAbortRecord = {
  /** ISO-8601 UTC timestamp of the abort. */
  at: string;
  /** Observed staleness in seconds (`now - readAt`). */
  age_seconds: number;
  /** Configured freshness limit in seconds. */
  max_age_seconds: number;
  /** Exact fail-closed reason returned by `fileProvider` (e.g. `usage file stale (700s > 600s)`). */
  reason: string;
  /** Host adapter identifier (sanitized; never includes paths or credentials). */
  host: string;
};

/** The stale-abort ledger beside `configPath` (or `historyPath`). */
export const usageStaleLogPathFor = (configOrHistoryPath: string): string =>
  path.join(path.dirname(configOrHistoryPath), USAGE_STALE_LOG_FILE);

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const isUsageStaleAbortRecord = (v: unknown): v is UsageStaleAbortRecord => {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.at === 'string' &&
    !Number.isNaN(Date.parse(r.at)) &&
    isFiniteNumber(r.age_seconds) &&
    isFiniteNumber(r.max_age_seconds) &&
    typeof r.reason === 'string' &&
    r.reason.startsWith('usage file stale') &&
    typeof r.host === 'string'
  );
};

/** Reads all valid staleness abort records in file order; a missing file returns `[]`. */
export const readUsageStaleLog = (filePath: string): UsageStaleAbortRecord[] =>
  readJsonl(filePath, isUsageStaleAbortRecord);

/**
 * Appends `record` to `filePath`, pruning entries older than the rolling 30-day window relative
 * to `nowMs` and capping total lines at `USAGE_STALE_MAX_LINES`.
 */
export const appendUsageStaleAbort = (
  filePath: string,
  record: UsageStaleAbortRecord,
  nowMs: number = Date.parse(record.at) || Date.now(),
): void => {
  const cutoffMs = nowMs - USAGE_STALE_WINDOW_MS;
  const kept = readUsageStaleLog(filePath).filter((entry) => {
    const ts = Date.parse(entry.at);
    return !Number.isNaN(ts) && ts >= cutoffMs;
  });
  writeJsonlCapped(filePath, [...kept, record], USAGE_STALE_MAX_LINES);
};
