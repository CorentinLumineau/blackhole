import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';

/** The state files whose change makes the status page out of date. */
export const STATE_FILES = ['queue.json', 'findings-ledger.json', 'owner-decisions.json'] as const;

/** The last-refresh record, per machine and never committed (`.blackhole/*` is ignored). */
export const REFRESH_RECORD = 'status-refresh.json';

/** The one refresh command the gate prints; the full procedure branches per harness in `status-page.md`. */
export const REFRESH_COMMAND =
  'bun run scripts/campaign-status.ts --db-batch .blackhole/.tmp/status-batch --versions .blackhole/.tmp/status-versions';

/** `checkStale`'s verdict: whether the page is stale, the reason line it prints, and the state files newer than the record. */
export type StaleCheck = { stale: boolean; reason: string; newer: string[] };

/** The recorded refresh time in epoch ms, or null when never recorded or the record is unreadable. */
export function readLastRefresh(campaignDir: string): number | null {
  const file = path.join(campaignDir, REFRESH_RECORD);
  if (!fs.existsSync(file)) return null;
  try {
    const at = Date.parse((readJsonFile(file, REFRESH_RECORD) as { refreshed_at?: unknown }).refreshed_at as string);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** Read-only: reports which state files changed after the last recorded refresh. */
export function checkStale(campaignDir: string): StaleCheck {
  const last = readLastRefresh(campaignDir);
  if (last === null) return { stale: true, reason: 'status page never refreshed (no readable status-refresh.json)', newer: [] };
  const newer = STATE_FILES.filter((name) => {
    const file = path.join(campaignDir, name);
    return fs.existsSync(file) && Math.floor(fs.statSync(file).mtimeMs) > last;
  });
  if (!newer.length) return { stale: false, reason: 'status page is current', newer };
  const details = newer.map((name) => `${name} ${fs.statSync(path.join(campaignDir, name)).mtime.toISOString()}`).join(', ');
  return { stale: true, reason: `status page refreshed ${new Date(last).toISOString()}, state changed since: ${details}`, newer: [...newer] };
}

/**
 * Records `file`'s mtime as the refresh time, not the clock: a state write landing between the
 * batch build and its apply stays newer than the record, so the gate still fires. A missing
 * `file` throws before anything is written.
 */
export function recordRefresh(campaignDir: string, file: string): string {
  const refreshedAt = fs.statSync(file).mtime.toISOString();
  const target = path.join(campaignDir, REFRESH_RECORD);
  fs.mkdirSync(campaignDir, { recursive: true });
  fs.writeFileSync(`${target}.tmp`, `${JSON.stringify({ refreshed_at: refreshedAt })}\n`);
  fs.renameSync(`${target}.tmp`, target);
  return refreshedAt;
}
