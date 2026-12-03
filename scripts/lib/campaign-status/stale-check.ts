import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';

/** The one last-refresh record, relative to the campaign directory (local, gitignored, per machine). */
export const REFRESH_RECORD_FILE = path.join('.tmp', 'status-refreshed.json');

/** Campaign state files whose write makes the status view out of date. */
export const STATE_FILES = ['queue.json', 'findings-ledger.json', 'owner-decisions.json'] as const;

export type StaleResult = { stale: boolean; refreshedAt: string | null; newer: string[] };

/** The recorded refresh time in ms; null when the record is absent, unparseable or carries no valid date. */
const readRefreshedMs = (campaignDir: string): { iso: string; ms: number } | null => {
  const file = path.join(campaignDir, REFRESH_RECORD_FILE);
  try {
    const iso = (readJsonFile(file, file) as { refreshed_at?: unknown } | null)?.refreshed_at;
    const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
    return Number.isNaN(ms) ? null : { iso: iso as string, ms };
  } catch {
    return null;
  }
};

/**
 * Pure read: which state files were written after the last recorded refresh. A campaign with no
 * usable record counts as never refreshed, so it is stale (the safe direction).
 */
export function checkStale(campaignDir: string): StaleResult {
  const refreshed = readRefreshedMs(campaignDir);
  if (!refreshed) return { stale: true, refreshedAt: null, newer: [] };
  const newer = STATE_FILES.filter((name) => {
    try {
      return fs.statSync(path.join(campaignDir, name)).mtimeMs > refreshed.ms;
    } catch {
      return false;
    }
  });
  return { stale: newer.length > 0, refreshedAt: refreshed.iso, newer: [...newer] };
}

/**
 * Records a completed refresh atomically (tmp file, then rename). A failed refresh writes
 * nothing, so the previous record keeps naming the last refresh that actually happened.
 */
export function recordRefresh(campaignDir: string, outcome: 'ok' | 'failed', nowIso: string): void {
  if (outcome !== 'ok') return;
  const file = path.join(campaignDir, REFRESH_RECORD_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ refreshed_at: nowIso }) + '\n');
  fs.renameSync(`${file}.tmp`, file);
}
