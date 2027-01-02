import { isWorked } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';

// The self-expiring wait of an issue: a body line `Not before: YYYY-MM-DDTHH:MMZ`, alone on its line. The forge
// sync records it as the queue entry's `not_before`; every reader compares it with its own clock, so the issue is
// free once the time has passed, with no edit and no sync. Pure: no I/O, no clock.

/** How far ahead a line may reach. A later time has no effect until a sync finds it this near, so a mistyped one holds an issue for this long at most. */
export const NOT_BEFORE_MAX_DAYS = 14;
const MAX_AHEAD_MS = NOT_BEFORE_MAX_DAYS * 86_400_000;

// `$` with the `m` flag also matches before a carriage return.
const LINE = /^Not before: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z$/gm;

/** Epoch ms of `YYYY-MM-DDTHH:MM` in UTC, or null for a date the calendar does not have (`Date.parse` may roll one over). */
const utcMinute = (text: string): number | null => {
  const ms = Date.parse(`${text}:00.000Z`);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 16) !== text ? null : ms;
};

/** The latest time the body's lines name that is ahead of `nowMs` by at most `NOT_BEFORE_MAX_DAYS`, as written; null when none does. */
export function parseNotBefore(body: string, nowMs: number): string | null {
  let latest: { ms: number; text: string } | null = null;
  for (const [, text] of body.matchAll(LINE)) {
    const ms = utcMinute(text);
    if (ms === null || ms <= nowMs || ms - nowMs > MAX_AHEAD_MS) continue;
    if (latest === null || ms > latest.ms) latest = { ms, text: `${text}Z` };
  }
  return latest?.text ?? null;
}

/**
 * The time `entry` still waits for at `nowMs`, or null when it is free. Work under way is not taken back (`isWorked`);
 * a merged pull request is finished work, so the part it left open waits like any other issue.
 */
export const notBeforeHold = (entry: QueueIssue | undefined, nowMs: number): string | null => {
  if (entry?.not_before === undefined || Date.parse(entry.not_before) <= nowMs) return null;
  const open = entry.pr_facts?.state === 'merged' ? { ...entry, pr: null } : entry;
  return isWorked(open) ? null : entry.not_before;
};
