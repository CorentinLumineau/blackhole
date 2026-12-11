import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { usageSourceFor } from './usage-source.ts';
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

  test('usageSourceFor appends one sanitized abort record beside usage-history.jsonl on stale usage file', () => {
    const dir = makeTempDir('usage-source-stale-log');
    try {
      const now = 1_760_000_000;
      const usageFile = path.join(dir, 'usage.json');
      fs.writeFileSync(
        usageFile,
        JSON.stringify({
          windows: [{ name: 'seven_day', used_pct: 40, resets_at: now + 3600 }],
        }),
      );
      fs.utimesSync(usageFile, now - 700, now - 700);
      const historyPath = path.join(dir, 'usage-history.jsonl');
      const source = usageSourceFor('claude', { usage_budget: { rate_limit_cache: path.join(dir, 'missing.json') } }, { usageFile, historyPath });
      expect(source.report(now).reason).toBe('usage file stale (700s > 600s)');
      // Second call at the same `now` hits memoization and does not duplicate the abort record.
      expect(source.read(now).reason).toBe('usage file stale (700s > 600s)');
      const logPath = path.join(dir, USAGE_STALE_LOG_FILE);
      expect(fs.existsSync(logPath)).toBe(true);
      const lines = fs.readFileSync(logPath, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines).toEqual([
        {
          at: new Date(now * 1000).toISOString(),
          age_seconds: 700,
          max_age_seconds: 600,
          reason: 'usage file stale (700s > 600s)',
          host: 'claude',
        },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
