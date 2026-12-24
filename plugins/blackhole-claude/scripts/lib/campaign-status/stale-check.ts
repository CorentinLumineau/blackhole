import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile, writeJsonAtomic } from '../fs.ts';
import { scriptCommand } from '../script-command.ts';
import { statusPageEnabled } from './staleness.ts';
import type { ConfigSummaryInput } from './types.ts';

/** The files holding the recorded facts the status page shows: a write to any of them puts the page out of date. */
export const STATE_FILES = [
  'queue.json',
  'findings-ledger.json',
  'owner-decisions.json',
  'pending-decisions.json',
  'config.json',
  'campaign-checkpoint.md',
] as const;

/** The last-refresh record, per machine and never committed (`.blackhole/*` is ignored). */
export const REFRESH_RECORD = 'status-refresh.json';

/** The one refresh command the gate prints; the full procedure branches per harness in `status-page.md`. */
export const REFRESH_COMMAND =
  `${scriptCommand('campaign-status.ts')} --db-batch .blackhole/.tmp/status-batch --versions .blackhole/.tmp/status-versions`;

/** `checkStale`'s verdict: whether the page is stale, whether it is disabled in config, the reason line it prints, and the state files newer than the record. */
export type StaleCheck = { stale: boolean; disabled: boolean; reason: string; newer: string[] };

/** Reads `config.json`'s `status_page.enabled` flag; defaults to true when absent or unreadable. */
function isStatusPageEnabled(campaignDir: string): boolean {
  const file = path.join(campaignDir, 'config.json');
  if (!fs.existsSync(file)) return true;
  try {
    const raw = readJsonFile(file, 'config.json');
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return true;
    return statusPageEnabled(raw as ConfigSummaryInput);
  } catch {
    return true;
  }
}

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
  if (!isStatusPageEnabled(campaignDir)) {
    return { stale: false, disabled: true, reason: 'status page disabled (status_page.enabled: false)', newer: [] };
  }
  const last = readLastRefresh(campaignDir);
  if (last === null) return { stale: true, disabled: false, reason: 'status page never refreshed (no readable status-refresh.json)', newer: [] };
  const newer = STATE_FILES.filter((name) => {
    const file = path.join(campaignDir, name);
    return fs.existsSync(file) && Math.floor(fs.statSync(file).mtimeMs) > last;
  });
  if (!newer.length) return { stale: false, disabled: false, reason: 'status page is current', newer };
  const details = newer.map((name) => `${name} ${fs.statSync(path.join(campaignDir, name)).mtime.toISOString()}`).join(', ');
  return { stale: true, disabled: false, reason: `status page refreshed ${new Date(last).toISOString()}, state changed since: ${details}`, newer: [...newer] };
}

/**
 * Records `file`'s mtime as the refresh time, not the clock: a state write landing between the
 * batch build and its apply stays newer than the record, so the gate still fires. A missing
 * `file` throws before anything is written.
 */
export function recordRefresh(campaignDir: string, file: string): string {
  const refreshedAt = fs.statSync(file).mtime.toISOString();
  const target = path.join(campaignDir, REFRESH_RECORD);
  writeJsonAtomic(target, { refreshed_at: refreshedAt }, { indent: 0, ensureDir: true });
  return refreshedAt;
}
