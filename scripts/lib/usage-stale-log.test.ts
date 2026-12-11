import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import {
  USAGE_STALE_LOG_FILE,
  USAGE_STALE_MAX_LINES,
  USAGE_STALE_WINDOW_DAYS,
  appendUsageStaleAbort,
  readUsageStaleLog,
  usageStaleLogPathFor,
} from './usage-stale-log.ts';

describe('usage-stale-aborts.jsonl', () => {
  test('usageStaleLogPathFor resolves beside config or history path', () => {
    expect(usageStaleLogPathFor('/repo/.blackhole/config.json')).toBe(
      path.join('/repo/.blackhole', USAGE_STALE_LOG_FILE),
    );
    expect(usageStaleLogPathFor('/repo/.blackhole/usage-history.jsonl')).toBe(
      path.join('/repo/.blackhole', USAGE_STALE_LOG_FILE),
    );
  });

  test('appends sanitized stale-abort records and prunes entries older than 30 days', () => {
    const dir = makeTempDir('usage-stale-log');
    try {
      const file = path.join(dir, USAGE_STALE_LOG_FILE);
      const nowMs = Date.parse('2026-12-10T12:00:00.000Z');
      const oldMs = nowMs - (USAGE_STALE_WINDOW_DAYS + 1) * 24 * 60 * 60 * 1000;
      const recentMs = nowMs - 2 * 24 * 60 * 60 * 1000;

      fs.writeFileSync(
        file,
        [
          JSON.stringify({
            at: new Date(oldMs).toISOString(),
            age_seconds: 900,
            max_age_seconds: 600,
            reason: 'usage file stale (900s > 600s)',
            host: 'claude',
          }),
          '{not-valid-json',
          JSON.stringify({
            at: new Date(recentMs).toISOString(),
            age_seconds: 720,
            max_age_seconds: 600,
            reason: 'usage file stale (720s > 600s)',
            host: 'claude',
          }),
        ].join('\n') + '\n',
      );

      appendUsageStaleAbort(
        file,
        {
          at: new Date(nowMs).toISOString(),
          age_seconds: 650,
          max_age_seconds: 600,
          reason: 'usage file stale (650s > 600s)',
          host: 'cursor',
        },
        nowMs,
      );

      const records = readUsageStaleLog(file);
      expect(records).toHaveLength(2);
      expect(records[0].age_seconds).toBe(720);
      expect(records[1]).toEqual({
        at: '2026-12-10T12:00:00.000Z',
        age_seconds: 650,
        max_age_seconds: 600,
        reason: 'usage file stale (650s > 600s)',
        host: 'cursor',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('caps total lines at USAGE_STALE_MAX_LINES', () => {
    const dir = makeTempDir('usage-stale-cap');
    try {
      const file = path.join(dir, USAGE_STALE_LOG_FILE);
      const baseMs = Date.parse('2026-12-10T00:00:00.000Z');
      const existing = Array.from({ length: USAGE_STALE_MAX_LINES + 5 }, (_, i) =>
        JSON.stringify({
          at: new Date(baseMs + i * 1000).toISOString(),
          age_seconds: 601 + i,
          max_age_seconds: 600,
          reason: `usage file stale (${601 + i}s > 600s)`,
          host: 'claude',
        }),
      ).join('\n');
      fs.writeFileSync(file, `${existing}\n`);

      appendUsageStaleAbort(
        file,
        {
          at: new Date(baseMs + (USAGE_STALE_MAX_LINES + 10) * 1000).toISOString(),
          age_seconds: 999,
          max_age_seconds: 600,
          reason: 'usage file stale (999s > 600s)',
          host: 'claude',
        },
        baseMs + (USAGE_STALE_MAX_LINES + 10) * 1000,
      );

      const records = readUsageStaleLog(file);
      expect(records).toHaveLength(USAGE_STALE_MAX_LINES);
      expect(records[records.length - 1].age_seconds).toBe(999);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
