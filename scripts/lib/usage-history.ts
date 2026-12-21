import * as path from 'path';
import { readJsonl, writeJsonlCapped } from './fs.ts';
import { MAX_LINES } from './pace-log.ts';
import { SAME_WINDOW_SECONDS, type WeeklyReading } from './usage-budget.ts';

// Weekly usage readings over time (.blackhole/usage-history.jsonl, blackhole-state.md § Paths):
// usage-probe.ts appends each normalized reading, one per `observed_at`, newest MAX_LINES kept,
// the same cap as pace-log.jsonl. The status page reads it for the pace verdict
// (usage-budget.ts `weeklyPace`). Local only, never on the state branch.

export const USAGE_HISTORY_FILE = 'usage-history.jsonl';

/** The usage history beside `configPath`, where usage-probe.ts writes it and every cache reader looks for it. */
export const usageHistoryPathFor = (configPath: string): string => path.join(path.dirname(configPath), USAGE_HISTORY_FILE);

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isReading = (v: unknown): v is WeeklyReading =>
  typeof v === 'object' && v !== null && isCount((v as WeeklyReading).observed_at) && isCount((v as WeeklyReading).used_percentage) && isCount((v as WeeklyReading).resets_at);

/** The readings in file order (oldest first); a missing file is no history. */
export const readUsageHistory = (filePath: string): WeeklyReading[] => readJsonl(filePath, isReading);

/** Adds `reading`, replacing any earlier one with the same `observed_at`, sorted by time. */
export const appendUsageReading = (filePath: string, reading: WeeklyReading): void => {
  const kept = readUsageHistory(filePath).filter((r) => r.observed_at !== reading.observed_at);
  writeJsonlCapped(filePath, [...kept, reading].sort((a, b) => a.observed_at - b.observed_at), MAX_LINES);
};

/**
 * The weekly windows of the readings observed within `leaseSeconds` of `now` whose reset is still
 * ahead, one `resets_at` per window, ascending. Resets within `SAME_WINDOW_SECONDS` are one window
 * (one account's reset jitters between probes), so two entries mean two accounts read usage here.
 */
export const liveAccountWindows = (readings: WeeklyReading[], now: number, leaseSeconds: number): number[] => {
  const live = readings.filter((r) => r.observed_at >= now - leaseSeconds && r.resets_at > now).map((r) => r.resets_at).sort((a, b) => a - b);
  return live.reduce<number[]>((windows, reset) => (windows.length && reset - windows[windows.length - 1] < SAME_WINDOW_SECONDS ? windows : [...windows, reset]), []);
};
