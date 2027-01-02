import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS, PROBE_SOURCES, RATE_WINDOW_NAMES, readRateLimits, resolveRateLimitCachePath } from './rate-limit-cache.ts';

const NOW = 1_800_000_000;
const HOUR = 3600;
const DAY = 24 * HOUR;
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const win = (used: number, elapsed: number, length: number) => ({ used_percentage: used, resets_at: NOW + length - elapsed });
const limits = (weekly: [number, number], fiveHour: [number, number]) => ({
  seven_day: win(weekly[0], weekly[1], 7 * DAY),
  five_hour: win(fiveHour[0], fiveHour[1], 5 * HOUR),
});

const cacheFile = (content: unknown, ageSeconds = 0): string => {
  const dir = makeTempDir('rate-limit-cache');
  tempDirs.push(dir);
  const file = path.join(dir, 'rate-limits.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  const t = new Date((NOW - ageSeconds) * 1000);
  fs.utimesSync(file, t, t);
  return file;
};

describe('readRateLimits', () => {
  test('reads rate_limits from a cached statusline payload', () => {
    const file = cacheFile({ model: {}, rate_limits: limits([50, DAY], [10, HOUR]) });
    expect(readRateLimits(file, NOW, 600).limits?.seven_day?.used_percentage).toBe(50);
  });

  test('a stale cache is unavailable, with its age in the reason', () => {
    const r = readRateLimits(cacheFile({ rate_limits: limits([50, DAY], [10, HOUR]) }, 3600), NOW, 600);
    expect(r.limits).toBeNull();
    expect(r.reason).toContain('stale');
  });

  test('a missing file, malformed JSON, or a payload with no windows is unavailable', () => {
    expect(readRateLimits('/nonexistent/rate-limits.json', NOW, 600).limits).toBeNull();
    expect(readRateLimits(cacheFile('{not json'), NOW, 600).limits).toBeNull();
    expect(readRateLimits(cacheFile({ rate_limits: {} }), NOW, 600).limits).toBeNull();
  });

  test('a window whose resets_at has passed is dropped, as Claude Code does', () => {
    const file = cacheFile({ rate_limits: { five_hour: { used_percentage: 90, resets_at: NOW - 1 }, seven_day: win(10, DAY, 7 * DAY) } });
    expect(readRateLimits(file, NOW, 600).limits?.five_hour).toBeUndefined();
  });

  test('a probe-written payload reports origin probe and the file mtime as observedAt', () => {
    const file = cacheFile({ rate_limits: limits([50, DAY], [10, HOUR]), source: 'rate_limit_event' }, 30);
    expect(readRateLimits(file, NOW, 600)).toMatchObject({ origin: 'probe', observedAt: NOW - 30 });
  });

  test('an oauth_usage payload reports origin probe', () => {
    const file = cacheFile({ rate_limits: limits([50, DAY], [10, HOUR]), source: 'oauth_usage' }, 30);
    expect(readRateLimits(file, NOW, 600)).toMatchObject({ origin: 'probe', observedAt: NOW - 30 });
  });

  test('ccd_get_usage and claude_cli_usage payloads report origin probe', () => {
    for (const source of ['ccd_get_usage', 'claude_cli_usage']) {
      const file = cacheFile({ rate_limits: limits([50, DAY], [10, HOUR]), source }, 30);
      expect(readRateLimits(file, NOW, 600)).toMatchObject({ origin: 'probe', observedAt: NOW - 30 });
    }
    expect([...PROBE_SOURCES].sort()).toEqual(['ccd_get_usage', 'claude_cli_usage', 'oauth_usage', 'rate_limit_event']);
  });

  test('a statusline payload reports origin statusline', () => {
    const file = cacheFile({ rate_limits: limits([50, DAY], [10, HOUR]) });
    expect(readRateLimits(file, NOW, 600)).toMatchObject({ origin: 'statusline', observedAt: NOW });
  });

  test('validates observed_at when present and falls back to file mtime when absent', () => {
    const withObserved = cacheFile(
      { rate_limits: { ...limits([50, DAY], [10, HOUR]), seven_day_opus: win(12, DAY, 7 * DAY) }, source: 'statusline', observed_at: NOW - 45 },
      0,
    );
    const reading = readRateLimits(withObserved, NOW, 600);
    expect(reading).toMatchObject({ origin: 'statusline', observedAt: NOW - 45 });
    expect(reading.limits?.five_hour?.used_percentage).toBe(10);
    expect(reading.limits?.seven_day?.used_percentage).toBe(50);

    // Stale observed_at is rejected even when file mtime is fresh
    const staleObserved = cacheFile({ rate_limits: limits([50, DAY], [10, HOUR]), source: 'statusline', observed_at: NOW - 601 }, 0);
    const staleReading = readRateLimits(staleObserved, NOW, 600);
    expect(staleReading.limits).toBeNull();
    expect(staleReading.reason).toContain('stale');

    // Invalid observed_at is rejected
    for (const bad of ['2026-01-01', null, -5, 0]) {
      const badFile = cacheFile({ rate_limits: limits([50, DAY], [10, HOUR]), observed_at: bad }, 0);
      const r = readRateLimits(badFile, NOW, 600);
      expect(r).toMatchObject({ limits: null, observedAt: null, origin: null });
      expect(r.reason).toContain('invalid observed_at');
    }
  });

  test('any failure carries no observedAt and no origin', () => {
    for (const r of [readRateLimits('/nonexistent/x.json', NOW, 600), readRateLimits(cacheFile('{no'), NOW, 600), readRateLimits(cacheFile({ rate_limits: {} }), NOW, 600)]) {
      expect(r).toMatchObject({ limits: null, observedAt: null, origin: null });
    }
  });
});

describe('RATE_WINDOW_NAMES', () => {
  test('lists the two windows the cache carries', () => {
    expect([...RATE_WINDOW_NAMES]).toEqual(['five_hour', 'seven_day']);
  });
});

describe('resolveRateLimitCachePath', () => {
  test('defaults under the home directory, and honours resource_policy.pace.cache_path', () => {
    expect(resolveRateLimitCachePath({}, {})).toBe(path.join(os.homedir(), '.claude', 'cache', 'rate-limits.json'));
    expect(resolveRateLimitCachePath({ resource_policy: { pace: { cache_path: '/x/y.json' } } })).toBe('/x/y.json');
  });

  test('CLAUDE_CONFIG_DIR selects the default cache directory; cache_path still wins', () => {
    const env = { CLAUDE_CONFIG_DIR: '/x' };
    expect(resolveRateLimitCachePath({}, env)).toBe(path.join('/x', 'cache', 'rate-limits.json'));
    expect(resolveRateLimitCachePath({ resource_policy: { pace: { cache_path: '/c.json' } } }, env)).toBe('/c.json');
  });

  test('an empty or unset CLAUDE_CONFIG_DIR falls back to ~/.claude', () => {
    const home = path.join(os.homedir(), '.claude', 'cache', 'rate-limits.json');
    expect(resolveRateLimitCachePath({}, { CLAUDE_CONFIG_DIR: '' })).toBe(home);
    expect(resolveRateLimitCachePath({}, {})).toBe(home);
  });
});

describe('layering', () => {
  const read = (name: string) => fs.readFileSync(path.join(import.meta.dir, name), 'utf-8');

  test('neither the cache reader nor the pace gate imports usage-source', () => {
    expect(read('rate-limit-cache.ts')).not.toContain('usage-source');
    expect(read('pace-gate.ts')).not.toContain('usage-source');
  });

  test('the cache reader has no relative import', () => {
    expect(read('rate-limit-cache.ts')).not.toMatch(/from '\.{1,2}\//);
  });

  test('exports DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS (600) and usage-source/budget/launch-config-rows do not import pace-gate', () => {
    expect(DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS).toBe(600);
    expect(read('usage-source.ts')).not.toContain('pace-gate');
    expect(fs.readFileSync(path.join(import.meta.dir, 'campaign-status', 'budget.ts'), 'utf-8')).not.toContain('pace-gate');
    expect(fs.readFileSync(path.join(import.meta.dir, 'campaign-status', 'launch-config-rows.ts'), 'utf-8')).not.toContain('pace-gate');
  });
});
