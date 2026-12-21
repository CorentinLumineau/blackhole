import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './test-fixtures.ts';
import { resolveUsageBudget, resolveUsageWindows, workersAllowed } from './usage-budget.ts';
import { UsageFileError } from './usage-normalize.ts';
import { readRecordedHost, resolveHost, usageSourceFor } from './usage-source.ts';

const NOW = 1_800_000_000;
const HOUR = 3600;
const both = { five_hour: { used_percentage: 40, resets_at: NOW + 2 * HOUR }, seven_day: { used_percentage: 30, resets_at: NOW + 90 * HOUR } };
const weeklyOnly = { seven_day: { used_percentage: 30, resets_at: NOW + 90 * HOUR } };

const writeCache = (dir: string, rateLimits: unknown): string => {
  const cache = path.join(dir, 'rate-limits.json');
  fs.writeFileSync(cache, JSON.stringify({ rate_limits: rateLimits }));
  fs.utimesSync(cache, NOW - 10, NOW - 10);
  return cache;
};
const cfg = (cache: string, usageBudget: Record<string, unknown> = { enabled: true }) => ({
  resource_policy: { pace: { cache_path: cache } },
  usage_budget: usageBudget,
});

describe('usageSourceFor', () => {
  test('claude reads the rate-limit cache and detects both windows', () => {
    withTempDir('usage-source', (dir) => {
      const reading = usageSourceFor('claude', cfg(writeCache(dir, both)), { historyPath: null }).read(NOW);
      expect(reading).toMatchObject({ source: 'rate-limit-cache', windows: ['five_hour', 'seven_day'], reason: null });
      expect(reading.limits).toEqual(both);
    });
  });

  test('claude with a weekly-only reading detects the weekly window alone', () => {
    withTempDir('usage-source', (dir) => {
      const reading = usageSourceFor('claude', cfg(writeCache(dir, weeklyOnly)), { historyPath: null }).read(NOW);
      expect(reading.windows).toEqual(['seven_day']);
      expect(reading.limits?.five_hour).toBeUndefined();
    });
  });

  test('both windows detected: both legs gate the verdict', () => {
    withTempDir('usage-source', (dir) => {
      const fiveHigh = cfg(writeCache(dir, { ...both, five_hour: { used_percentage: 91, resets_at: NOW + HOUR } }));
      expect(workersAllowed(usageSourceFor('claude', fiveHigh, { historyPath: null }).read(NOW).limits, NOW, resolveUsageBudget(fiveHigh), 4).verdict).toBe('STOP-WORKERS');
      const weekHigh = cfg(writeCache(dir, { ...both, seven_day: { used_percentage: 80, resets_at: NOW + 90 * HOUR } }));
      expect(workersAllowed(usageSourceFor('claude', weekHigh, { historyPath: null }).read(NOW).limits, NOW, resolveUsageBudget(weekHigh), 4).verdict).toBe('STOP-CAMPAIGN');
    });
  });

  test('weekly-only detected: no 5-hour leg, the weekly thresholds still gate', () => {
    withTempDir('usage-source', (dir) => {
      const config = cfg(writeCache(dir, weeklyOnly));
      const r = workersAllowed(usageSourceFor('claude', config, { historyPath: null }).read(NOW).limits, NOW, resolveUsageBudget(config), 4);
      expect(r.verdict).toBe('GO');
      expect(r.reasons.some((l) => l.includes('workers fit the five_hour headroom'))).toBe(false);
      const high = cfg(writeCache(dir, { seven_day: { used_percentage: 79, resets_at: NOW + 90 * HOUR } }));
      expect(workersAllowed(usageSourceFor('claude', high, { historyPath: null }).read(NOW).limits, NOW, resolveUsageBudget(high), 4).verdict).toBe('NO-NEW-STARTS');
    });
  });

  test('config windows override drops a window the reading carries', () => {
    withTempDir('usage-source', (dir) => {
      const reading = usageSourceFor('claude', cfg(writeCache(dir, both), { enabled: true, windows: ['seven_day'] }), { historyPath: null }).read(NOW);
      expect(reading.windows).toEqual(['seven_day']);
      expect(reading.limits).toEqual(weeklyOnly);
    });
  });

  test('an override leaving no detected window is unavailable with a reason', () => {
    withTempDir('usage-source', (dir) => {
      const reading = usageSourceFor('claude', cfg(writeCache(dir, weeklyOnly), { windows: ['five_hour'] }), { historyPath: null }).read(NOW);
      expect(reading).toMatchObject({ limits: null, windows: [] });
      expect(reading.reason).toContain('usage_budget.windows');
    });
  });

  test('claude with no cache is unavailable with the reader reason', () => {
    withTempDir('usage-source', (dir) => {
      const cache = path.join(dir, 'missing.json');
      expect(usageSourceFor('claude', cfg(cache), { historyPath: null }).read(NOW)).toEqual({
        source: 'rate-limit-cache',
        limits: null,
        windows: [],
        reason: `no rate-limit cache at ${cache}`,
      });
    });
  });

  test('cursor has no readable source: unavailable verdict with a stated reason, never GO', () => {
    withTempDir('usage-source', (dir) => {
      const config = cfg(writeCache(dir, both));
      const reading = usageSourceFor('cursor', config, { historyPath: null }).read(NOW);
      expect(reading).toMatchObject({ source: 'none', limits: null, windows: [] });
      expect(reading.reason).toContain('cursor');
      expect(workersAllowed(reading.limits, NOW, resolveUsageBudget(config), 4).verdict).toBe('unavailable');
    });
  });

  test('unknown host does not read a present Claude rate-limit cache and returns unavailable', () => {
    withTempDir('usage-source', (dir) => {
      const config = cfg(writeCache(dir, both));
      const source = usageSourceFor('unknown', config, { historyPath: null });
      expect(source.cachePath).toBeNull();
      const reading = source.read(NOW);
      expect(reading).toMatchObject({ source: 'none', limits: null, windows: [] });
      expect(reading.reason).toContain('unknown');
      expect(reading.reason).toContain('Claude cache');
      expect(workersAllowed(reading.limits, NOW, resolveUsageBudget(config), 4).verdict).toBe('unavailable');
    });
  });

  test('unknown host with no cache returns unavailable and never falls back to rate-limit cache', () => {
    withTempDir('usage-source', (dir) => {
      const reading = usageSourceFor('unknown', cfg(path.join(dir, 'missing.json')), { historyPath: null }).read(NOW);
      expect(reading).toMatchObject({ source: 'none', limits: null, windows: [] });
      expect(reading.reason).toMatch(/^host unknown:/);
    });
  });

  test('grokbot and generic do not read Claude cache, return unavailable with parallelMax, and accept explicit usageFile', () => {
    withTempDir('usage-source', (dir) => {
      const config = cfg(writeCache(dir, both));
      for (const host of ['grokbot', 'generic'] as const) {
        const source = usageSourceFor(host, config, { historyPath: null });
        expect(source.cachePath).toBeNull();
        const reading = source.read(NOW);
        expect(reading).toMatchObject({ source: 'none', limits: null, windows: [] });
        expect(reading.reason).toContain(host);
        const verdict = workersAllowed(reading.limits, NOW, resolveUsageBudget(config), 4);
        expect(verdict.verdict).toBe('unavailable');
        expect(verdict.workers).toBe(4);

        const usageFile = writeUsageFile(dir, { windows: fileWindows });
        const fromFile = usageSourceFor(host, config, { usageFile, historyPath: null }).read(NOW);
        expect(fromFile).toMatchObject({ source: 'usage-file', windows: ['five_hour', 'seven_day'], reason: null });
      }
    });
  });
});

describe('resolveUsageWindows', () => {
  test('absent or null is auto-detect', () => {
    expect(resolveUsageWindows({})).toBeNull();
    expect(resolveUsageWindows({ usage_budget: { windows: null } })).toBeNull();
  });
  test('rejects an unknown window or an empty list', () => {
    expect(() => resolveUsageWindows({ usage_budget: { windows: ['daily'] } })).toThrow('usage_budget.windows');
    expect(() => resolveUsageWindows({ usage_budget: { windows: [] } })).toThrow('usage_budget.windows');
  });
});

describe('host resolution', () => {
  test('the host recorded in run-context.json wins over the environment', () => {
    withTempDir('usage-source', (dir) => {
      fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ context: { host: { value: 'cursor', source: 'env' } } }));
      expect(readRecordedHost(dir)).toBe('cursor');
      expect(resolveHost(dir, { CLAUDECODE: '1' })).toBe('cursor');

      for (const host of ['grokbot', 'generic'] as const) {
        fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ context: { host: { value: host, source: 'agent' } } }));
        expect(readRecordedHost(dir)).toBe(host);
        expect(resolveHost(dir, { CLAUDECODE: '1' })).toBe(host);
      }
    });
  });
  test('no run-context.json falls back to the environment quietly', () => {
    withTempDir('usage-source', (dir) => {
      const errSpy = spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(readRecordedHost(dir)).toBeNull();
        expect(resolveHost(dir, { CLAUDECODE: '1' })).toBe('claude');
        expect(resolveHost(dir, {})).toBe('unknown');
        expect(errSpy).not.toHaveBeenCalled();
      } finally {
        errSpy.mockRestore();
      }
    });
  });

  test('corrupt run-context.json logs a stderr warning with path and error before falling back', () => {
    withTempDir('usage-source', (dir) => {
      const file = path.join(dir, 'run-context.json');
      fs.writeFileSync(file, '{not valid json');
      const errSpy = spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(readRecordedHost(dir)).toBeNull();
        expect(errSpy).toHaveBeenCalledTimes(1);
        const warning = String(errSpy.mock.calls[0][0]);
        expect(warning).toContain(file);
        expect(warning.toLowerCase()).toMatch(/json|parse|unexpected/);

        errSpy.mockClear();
        expect(resolveHost(dir, { CLAUDECODE: '1' })).toBe('claude');
        expect(errSpy).toHaveBeenCalledTimes(1);
      } finally {
        errSpy.mockRestore();
      }
    });
  });
});

const writeUsageFile = (dir: string, payload: unknown, mtime = NOW - 10): string => {
  const file = path.join(dir, 'usage.json');
  fs.writeFileSync(file, typeof payload === 'string' ? payload : JSON.stringify(payload));
  fs.utimesSync(file, mtime, mtime);
  return file;
};
const fileWindows = [
  { name: 'five_hour', used_pct: 40, resets_at: NOW + 2 * HOUR },
  { name: 'seven_day', used_pct: 30, resets_at: NOW + 90 * HOUR },
  { name: 'seven_day_opus', used_pct: 12, resets_at: NOW + 90 * HOUR },
];

describe('usageSourceFor provider chain', () => {
  test('an explicit file reports plan, every window and extra_usage; read() keeps the two gate windows', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { plan: 'max', extra_usage: { enabled: true, currency: 'USD' }, windows: fileWindows });
      const source = usageSourceFor('claude', cfg(path.join(dir, 'missing.json')), { usageFile, historyPath: null });
      expect(source.report(NOW)).toEqual({
        plan: 'max',
        windows: fileWindows,
        extra_usage: { enabled: true, currency: 'USD' },
        source: 'usage-file',
        provider: 'usage-file',
        read_at: NOW - 10,
        reason: null,
      });
      const reading = source.read(NOW);
      expect(reading).toMatchObject({ source: 'usage-file', windows: ['five_hour', 'seven_day'], reason: null });
      expect(reading.limits).toEqual(both);
    });
  });

  test('a desktop-shaped file converts utilization and an ISO reset', () => {
    withTempDir('usage-source', (dir) => {
      const iso = new Date((NOW + 90 * HOUR) * 1000).toISOString();
      const usageFile = writeUsageFile(dir, { seven_day: { utilization: 0.09, resetsAt: iso } });
      expect(usageSourceFor('claude', cfg('/none.json'), { usageFile, historyPath: null }).report(NOW).windows).toEqual([{ name: 'seven_day', used_pct: 9, resets_at: NOW + 90 * HOUR }]);
    });
  });

  test('plan none with no window is a valid reading: no limits, reason "no plan limits"', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { plan: 'none', windows: [] });
      const source = usageSourceFor('claude', cfg('/none.json'), { usageFile, historyPath: null });
      expect(source.report(NOW)).toMatchObject({ plan: 'none', windows: [], source: 'usage-file', reason: null });
      expect(source.read(NOW)).toEqual({ source: 'usage-file', limits: null, windows: [], reason: 'no plan limits' });
    });
  });

  test('a stale file fails closed: a fresh cache is never read in its place, the reason names the stale file', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { windows: fileWindows }, NOW - 700);
      const source = usageSourceFor('claude', cfg(writeCache(dir, weeklyOnly)), { usageFile, historyPath: null });
      const report = source.report(NOW);
      expect(report).toMatchObject({ source: 'none', provider: 'none', plan: 'unknown', windows: [], extra_usage: null, read_at: null });
      expect(report.reason).toMatch(/^usage file stale \(\d+s > 600s\)$/);
      const reading = source.read(NOW);
      expect(reading).toMatchObject({ limits: null, windows: [] });
      expect(reading.reason).toMatch(/^usage file stale /);
    });
  });

  test('a stale file and no cache: the reason is the stale file alone, the cache is not consulted', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { windows: fileWindows }, NOW - 700);
      const report = usageSourceFor('claude', cfg(path.join(dir, 'missing.json')), { usageFile, historyPath: null }).report(NOW);
      expect(report).toMatchObject({ source: 'none', provider: 'none', plan: 'unknown', windows: [], extra_usage: null, read_at: null });
      expect(report.reason).toMatch(/^usage file stale \(\d+s > 600s\)$/);
    });
  });

  test.each([
    ['observed_at', { windows: fileWindows, observed_at: NOW - 900 }],
    ['read_at', { windows: fileWindows, read_at: NOW - 900 }],
    ['matching read_at and observed_at', { windows: fileWindows, read_at: NOW - 900, observed_at: NOW - 900 }],
  ])('a freshly written file (mtime === now) with stale %s fails closed', (_label, payload) => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, payload, NOW);
      const source = usageSourceFor('claude', cfg(writeCache(dir, weeklyOnly)), { usageFile, historyPath: null });
      const report = source.report(NOW);
      expect(report).toMatchObject({ source: 'none', provider: 'none', plan: 'unknown', windows: [], extra_usage: null, read_at: null });
      expect(report.reason).toBe('usage file stale (900s > 600s)');
      const reading = source.read(NOW);
      expect(reading).toMatchObject({ limits: null, windows: [] });
      expect(reading.reason).toBe('usage file stale (900s > 600s)');
    });
  });

  test('a freshly written file with fresh observed_at reports that timestamp as read_at', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { windows: fileWindows, observed_at: NOW - 120 }, NOW);
      const report = usageSourceFor('claude', cfg(path.join(dir, 'missing.json')), { usageFile, historyPath: null }).report(NOW);
      expect(report).toMatchObject({ source: 'usage-file', provider: 'usage-file', read_at: NOW - 120, reason: null });
    });
  });

  test('a file with conflicting read_at and observed_at throws UsageFileError naming the path', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { windows: fileWindows, read_at: NOW - 10, observed_at: NOW - 120 }, NOW);
      expect(() => usageSourceFor('claude', cfg('/none.json'), { usageFile, historyPath: null }).report(NOW)).toThrow(UsageFileError);
      expect(() => usageSourceFor('claude', cfg('/none.json'), { usageFile, historyPath: null }).report(NOW)).toThrow(usageFile);
    });
  });

  test('a file whose windows are all past their reset fails the provider, the chain moves on', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { windows: [{ name: 'seven_day', used_pct: 5, resets_at: NOW - 1 }] });
      const report = usageSourceFor('claude', cfg(writeCache(dir, both)), { usageFile, historyPath: null }).report(NOW);
      expect(report.provider).toBe('statusline');
    });
  });

  test('a missing or malformed file throws UsageFileError naming the path', () => {
    withTempDir('usage-source', (dir) => {
      const missing = path.join(dir, 'nope.json');
      expect(() => usageSourceFor('claude', cfg('/none.json'), { usageFile: missing, historyPath: null }).report(NOW)).toThrow(UsageFileError);
      expect(() => usageSourceFor('claude', cfg('/none.json'), { usageFile: missing, historyPath: null }).report(NOW)).toThrow(missing);
      const bad = writeUsageFile(dir, '{not json');
      expect(() => usageSourceFor('claude', cfg('/none.json'), { usageFile: bad, historyPath: null }).read(NOW)).toThrow(bad);
      const noWindow = writeUsageFile(dir, { plan: 'max', windows: [] });
      expect(() => usageSourceFor('claude', cfg('/none.json'), { usageFile: noWindow, historyPath: null }).report(NOW)).toThrow(UsageFileError);
    });
  });

  test('a statusline cache reports provider statusline, plan unknown, read_at = the file mtime', () => {
    withTempDir('usage-source', (dir) => {
      const report = usageSourceFor('claude', cfg(writeCache(dir, both)), { historyPath: null }).report(NOW);
      expect(report).toMatchObject({
        plan: 'unknown',
        extra_usage: null,
        source: 'rate-limit-cache',
        provider: 'statusline',
        read_at: NOW - 10,
        reason: null,
      });
      expect(report.windows).toEqual([
        { name: 'five_hour', used_pct: 40, resets_at: NOW + 2 * HOUR },
        { name: 'seven_day', used_pct: 30, resets_at: NOW + 90 * HOUR },
      ]);
    });
  });

  test('a probe-written cache reports provider probe under source rate-limit-cache', () => {
    withTempDir('usage-source', (dir) => {
      const cache = path.join(dir, 'rate-limits.json');
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: both, source: 'rate_limit_event' }));
      fs.utimesSync(cache, NOW - 20, NOW - 20);
      expect(usageSourceFor('claude', cfg(cache), { historyPath: null }).report(NOW)).toMatchObject({ provider: 'probe', source: 'rate-limit-cache', read_at: NOW - 20 });
    });
  });

  test('cursor uses an explicit file; without one it reports none with the cursor reason', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { windows: fileWindows });
      expect(usageSourceFor('cursor', cfg('/none.json'), { usageFile, historyPath: null }).report(NOW)).toMatchObject({ source: 'usage-file' });
      const none = usageSourceFor('cursor', cfg('/none.json'), { historyPath: null }).report(NOW);
      expect(none).toMatchObject({ source: 'none', provider: 'none' });
      expect(none.reason).toContain('cursor');
    });
  });

  test('usage_budget.windows restricts read() only; the report still lists every window', () => {
    withTempDir('usage-source', (dir) => {
      const usageFile = writeUsageFile(dir, { windows: fileWindows });
      const source = usageSourceFor('claude', cfg('/none.json', { enabled: true, windows: ['seven_day'] }), { usageFile, historyPath: null });
      expect(source.read(NOW).windows).toEqual(['seven_day']);
      expect(source.report(NOW).windows.map((w) => w.name)).toEqual(['five_hour', 'seven_day', 'seven_day_opus']);
    });
  });

  describe('another account wrote the shared cache', () => {
    const writeHistory = (dir: string, readings: unknown[]): string => {
      const file = path.join(dir, 'usage-history.jsonl');
      fs.writeFileSync(file, readings.map((r) => JSON.stringify(r)).join('\n') + '\n');
      return file;
    };
    const ours = { observed_at: NOW - 600, used_percentage: 34, resets_at: NOW + 90 * HOUR };

    test('a cache whose weekly resets_at differs from the campaign last probe is refused', () => {
      withTempDir('usage-source', (dir) => {
        const other = { seven_day: { used_percentage: 26, resets_at: NOW + 109 * HOUR } };
        const historyPath = writeHistory(dir, [ours]);
        const source = usageSourceFor('claude', cfg(writeCache(dir, other)), { historyPath });
        const report = source.report(NOW);
        expect(report).toMatchObject({ source: 'none', windows: [] });
        expect(report.reason).toContain('another account');
        expect(source.read(NOW).limits).toBeNull();
      });
    });

    test('a weekly-less cache is refused while the campaign holds a current weekly probe', () => {
      withTempDir('usage-source', (dir) => {
        const historyPath = writeHistory(dir, [ours]);
        const fiveOnly = { five_hour: { used_percentage: 10, resets_at: NOW + HOUR } };
        expect(usageSourceFor('claude', cfg(writeCache(dir, fiveOnly)), { historyPath }).report(NOW).source).toBe('none');
      });
    });

    test('a cache matching the latest probe is read', () => {
      withTempDir('usage-source', (dir) => {
        const older = { observed_at: NOW - 9000, used_percentage: 20, resets_at: NOW - HOUR };
        const historyPath = writeHistory(dir, [older, ours]);
        expect(usageSourceFor('claude', cfg(writeCache(dir, weeklyOnly)), { historyPath }).report(NOW)).toMatchObject({ source: 'rate-limit-cache', reason: null });
      });
    });

    const weekAt = (resetsAt: number) => ({ seven_day: { used_percentage: 30, resets_at: resetsAt } });

    test('a cache within 900 s of the probe is read; 901 s away is refused', () => {
      withTempDir('usage-source', (dir) => {
        const historyPath = writeHistory(dir, [ours]);
        const at = (delta: number) => usageSourceFor('claude', cfg(writeCache(dir, weekAt(ours.resets_at + delta))), { historyPath }).report(NOW).source;
        // Literal seconds, not the constant, so a changed tolerance fails here.
        expect(at(900)).toBe('rate-limit-cache');
        expect(at(-900)).toBe('rate-limit-cache');
        expect(at(901)).toBe('none');
        expect(at(-901)).toBe('none');
      });
    });

    test('the newest probe by observed_at anchors the cache, wherever it sits in the file', () => {
      withTempDir('usage-source', (dir) => {
        // Two current probes on different weekly windows; the newest is neither first nor last in the file.
        const olderWeek = { observed_at: NOW - 7200, used_percentage: 20, resets_at: NOW + 60 * HOUR };
        const newest = { observed_at: NOW - 60, used_percentage: 34, resets_at: NOW + 90 * HOUR };
        const oldest = { observed_at: NOW - 9000, used_percentage: 15, resets_at: NOW + 60 * HOUR };
        const historyPath = writeHistory(dir, [olderWeek, newest, oldest]);
        const read = (resetsAt: number) => usageSourceFor('claude', cfg(writeCache(dir, weekAt(resetsAt))), { historyPath }).report(NOW).source;
        expect(read(newest.resets_at)).toBe('rate-limit-cache');
        expect(read(olderWeek.resets_at)).toBe('none');
      });
    });

    test('a past-reset last probe or no history leaves the cache unchecked', () => {
      withTempDir('usage-source', (dir) => {
        const other = { seven_day: { used_percentage: 26, resets_at: NOW + 109 * HOUR } };
        const past = writeHistory(dir, [{ observed_at: NOW - 9000, used_percentage: 90, resets_at: NOW - HOUR }]);
        expect(usageSourceFor('claude', cfg(writeCache(dir, other)), { historyPath: past }).report(NOW).source).toBe('rate-limit-cache');
        expect(usageSourceFor('claude', cfg(writeCache(dir, other)), { historyPath: path.join(dir, 'none.jsonl') }).report(NOW).source).toBe('rate-limit-cache');
      });
    });

    describe('rows keyed by account', () => {
      const envA = { BLACKHOLE_ACCOUNT: 'acct-a' };
      const rowA = { observed_at: NOW - 3000, used_percentage: 30, resets_at: NOW + 90 * HOUR, account: 'acct-a' };
      const rowB = { observed_at: NOW - 60, used_percentage: 26, resets_at: NOW + 109 * HOUR, account: 'acct-b' };
      const weekAtA = (resetsAt: number) => ({ seven_day: { used_percentage: 30, resets_at: resetsAt } });
      const readAs = (dir: string, rows: unknown[], cache: unknown) =>
        usageSourceFor('claude', cfg(writeCache(dir, cache)), { historyPath: writeHistory(dir, rows), env: envA }).report(NOW);

      test('the other account newest row does not refuse this account own cache', () => {
        withTempDir('usage-source', (dir) => {
          expect(readAs(dir, [rowA, rowB], weekAtA(rowA.resets_at))).toMatchObject({ source: 'rate-limit-cache', reason: null });
        });
      });

      test('the other account cache is refused for this account even when its row is newest', () => {
        withTempDir('usage-source', (dir) => {
          const report = readAs(dir, [rowA, rowB], weekAtA(rowB.resets_at));
          expect(report).toMatchObject({ source: 'none', windows: [] });
          expect(report.reason).toContain('another account');
        });
      });

      test('an own row suppresses a newer unkeyed row', () => {
        withTempDir('usage-source', (dir) => {
          const unkeyed = { observed_at: NOW - 30, used_percentage: 20, resets_at: NOW + 109 * HOUR };
          expect(readAs(dir, [rowA, unkeyed], weekAtA(rowA.resets_at)).source).toBe('rate-limit-cache');
          expect(readAs(dir, [rowA, unkeyed], weekAtA(unkeyed.resets_at)).source).toBe('none');
        });
      });

      test('unkeyed rows alone anchor as before, and another key rows never do', () => {
        withTempDir('usage-source', (dir) => {
          const unkeyed = { observed_at: NOW - 600, used_percentage: 34, resets_at: NOW + 90 * HOUR };
          expect(readAs(dir, [unkeyed], weekAtA(unkeyed.resets_at)).source).toBe('rate-limit-cache');
          expect(readAs(dir, [unkeyed], weekAtA(NOW + 109 * HOUR)).source).toBe('none');
          // Only account B has probed: nothing anchors this session, so the cache is read unchecked.
          expect(readAs(dir, [rowB], weekAtA(NOW + 90 * HOUR)).source).toBe('rate-limit-cache');
        });
      });

      test('an own newest row past its reset leaves the cache unchecked', () => {
        withTempDir('usage-source', (dir) => {
          const expired = { ...rowA, observed_at: NOW - 9000, resets_at: NOW - HOUR };
          expect(readAs(dir, [expired, rowB], weekAtA(NOW + 50 * HOUR)).source).toBe('rate-limit-cache');
        });
      });
    });
  });
});

describe('usageSourceFor antigravity host', () => {
  const payload = {
    windows: [
      { name: 'five_hour', used_pct: 40, resets_at: NOW + 2 * HOUR },
      { name: 'seven_day', used_pct: 30, resets_at: NOW + 90 * HOUR },
    ],
  };
  const runner = (stdout: string, stderr = '', ok = true, code = 0) => () => ({ ok, code, stdout, stderr });

  test('reads agy /usage and applies the same usage-budget verdicts as Claude', () => {
    withTempDir('usage-source-agy', (dir) => {
      const config = cfg(writeCache(dir, both));
      const source = usageSourceFor('antigravity', config, { historyPath: null, agyRunner: runner(JSON.stringify(payload)), env: {} });
      const reading = source.read(NOW);
      expect(reading).toMatchObject({ source: 'antigravity-cli', windows: ['five_hour', 'seven_day'], reason: null });
      expect(reading.limits?.five_hour).toEqual({ used_percentage: 40, resets_at: NOW + 2 * HOUR });
      expect(source.report(NOW)).toMatchObject({ source: 'antigravity-cli', provider: 'agy' });
      expect(workersAllowed(reading.limits, NOW, resolveUsageBudget(config), 4).verdict).toBe('GO');
    });
  });

  test('read and report at one now probe agy once; a different now probes again', () => {
    withTempDir('usage-source-agy', (dir) => {
      let probes = 0;
      const agyRunner = () => {
        probes++;
        return { ok: true, code: 0, stdout: JSON.stringify(payload), stderr: '' };
      };
      const source = usageSourceFor('antigravity', cfg(writeCache(dir, both)), { historyPath: null, agyRunner, env: {} });
      const reading = source.read(NOW);
      const report = source.report(NOW);
      expect(probes).toBe(1);
      expect(reading.limits?.seven_day?.used_percentage).toBe(report.windows.find((w) => w.name === 'seven_day')?.used_pct);
      source.report(NOW + 1);
      expect(probes).toBe(2);
    });
  });

  test('never falls through to a present Claude rate-limit cache', () => {
    withTempDir('usage-source-agy', (dir) => {
      const config = cfg(writeCache(dir, { five_hour: { used_percentage: 99, resets_at: NOW + 2 * HOUR }, seven_day: { used_percentage: 99, resets_at: NOW + 90 * HOUR } }));
      const reading = usageSourceFor('antigravity', config, {
        historyPath: null,
        agyRunner: runner(JSON.stringify(payload)),
        env: {},
      }).read(NOW);
      expect(reading.source).toBe('antigravity-cli');
      expect(reading.limits?.five_hour?.used_percentage).toBe(40);
    });
  });

  test('a missing or failed agy is unavailable, not a Claude cache reading', () => {
    withTempDir('usage-source-agy', (dir) => {
      const config = cfg(writeCache(dir, both));
      const reading = usageSourceFor('antigravity', config, {
        historyPath: null,
        agyRunner: runner('', 'agy: command not found', false, -1),
      }).read(NOW);
      expect(reading.limits).toBeNull();
      expect(reading.source).toBe('antigravity-cli');
      expect(reading.reason).toMatch(/antigravity/i);
      expect(workersAllowed(reading.limits, NOW, resolveUsageBudget(config), 4).verdict).toBe('unavailable');
    });
  });

  test('an exhausted 5-hour window from stderr is STOP-WORKERS, same as Claude', () => {
    withTempDir('usage-source-agy', (dir) => {
      const config = cfg(path.join(dir, 'missing.json'));
      const reading = usageSourceFor('antigravity', config, {
        historyPath: null,
        agyRunner: runner('', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 1h', false, 1),
      }).read(NOW);
      expect(reading.limits?.five_hour?.used_percentage).toBe(100);
      expect(workersAllowed(reading.limits, NOW, resolveUsageBudget(config), 4).verdict).toBe('STOP-WORKERS');
    });
  });

  test('agyGroup scopes two-group agy /usage payload to Gemini Models and fails closed on unknown group', () => {
    withTempDir('usage-source-agy-group', (dir) => {
      const config = cfg(path.join(dir, 'missing.json'));
      const twoGroup = JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.926508367061615, reset_time: NOW + 90 * HOUR },
                  { id: 'gemini-5h', window: '5h', remaining_fraction: 0.957330048084259, reset_time: NOW + 2 * HOUR },
                ],
              },
              {
                name: 'Claude and GPT models',
                buckets: [
                  { id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time: NOW + 90 * HOUR },
                ],
              },
            ],
          },
        },
      });
      const source = usageSourceFor('antigravity', config, {
        historyPath: null,
        agyRunner: runner(twoGroup),
        agyGroup: 'gemini',
      });
      const reading = source.read(NOW);
      expect(reading.reason).toBeNull();
      expect(reading.limits).toEqual({
        five_hour: { used_percentage: 4.27, resets_at: NOW + 2 * HOUR },
        seven_day: { used_percentage: 7.35, resets_at: NOW + 90 * HOUR },
      });
      expect(workersAllowed(reading.limits, NOW, resolveUsageBudget(config), 4).verdict).toBe('GO');
      const report = source.report(NOW);
      expect(report.groups).toEqual({
        'Gemini Models': [
          { name: 'five_hour', used_pct: 4.27, resets_at: NOW + 2 * HOUR },
          { name: 'seven_day', used_pct: 7.35, resets_at: NOW + 90 * HOUR },
        ],
        'Claude and GPT models': [
          { name: 'seven_day', used_pct: 100, resets_at: NOW + 90 * HOUR },
        ],
      });

      const fromEnv = usageSourceFor('antigravity', config, {
        historyPath: null,
        agyRunner: runner(twoGroup),
        env: { AGY_USAGE_GROUP: 'gemini' },
      }).read(NOW);
      expect(fromEnv.reason).toBeNull();
      expect(fromEnv.limits).toEqual({
        five_hour: { used_percentage: 4.27, resets_at: NOW + 2 * HOUR },
        seven_day: { used_percentage: 7.35, resets_at: NOW + 90 * HOUR },
      });

      const unknown = usageSourceFor('antigravity', config, {
        historyPath: null,
        agyRunner: runner(twoGroup),
        agyGroup: 'unknown-group',
      }).read(NOW);
      expect(unknown.limits).toBeNull();
      expect(unknown.reason).toContain('unknown-group');
    });
  });
});

describe('fileProvider usage-history.jsonl recording', () => {
  test('appends current seven_day reading when historyPath is non-null and deduplicates by observed_at', () => {
    withTempDir('usage-source-hist', (dir) => {
      const historyPath = path.join(dir, 'usage-history.jsonl');
      const usageFile = writeUsageFile(dir, { windows: fileWindows, read_at: NOW - 15 });
      const env = { BLACKHOLE_ACCOUNT: 'acct-a' };
      const first = usageSourceFor('claude', cfg('/none.json'), { usageFile, historyPath, env }).read(NOW);
      expect(first.source).toBe('usage-file');
      // Reading again with the same observed_at replaces instead of duplicating.
      usageSourceFor('claude', cfg('/none.json'), { usageFile, historyPath, env }).read(NOW + 5);
      const lines = fs.readFileSync(historyPath, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines).toEqual([{ observed_at: NOW - 15, used_percentage: 30, resets_at: NOW + 90 * HOUR, account: 'acct-a' }]);
    });
  });

  test('does not write history when historyPath is null, file is stale, or no current seven_day exists', () => {
    withTempDir('usage-source-hist', (dir) => {
      const historyPath = path.join(dir, 'usage-history.jsonl');
      // Stale file fails closed and writes nothing.
      const stale = writeUsageFile(dir, { windows: fileWindows }, NOW - 700);
      const staleRead = usageSourceFor('claude', cfg(writeCache(dir, both)), { usageFile: stale, historyPath }).read(NOW);
      expect(staleRead.limits).toBeNull();
      expect(staleRead.reason).toMatch(/^usage file stale /);
      expect(fs.existsSync(historyPath)).toBe(false);

      // No seven_day window writes nothing.
      const fiveOnly = writeUsageFile(dir, { windows: [{ name: 'five_hour', used_pct: 40, resets_at: NOW + 2 * HOUR }] });
      expect(usageSourceFor('claude', cfg('/none.json'), { usageFile: fiveOnly, historyPath }).read(NOW).windows).toEqual(['five_hour']);
      expect(fs.existsSync(historyPath)).toBe(false);

      // historyPath: null writes nothing.
      const fresh = writeUsageFile(dir, { windows: fileWindows });
      expect(usageSourceFor('claude', cfg('/none.json'), { usageFile: fresh, historyPath: null }).read(NOW).source).toBe('usage-file');
      expect(fs.existsSync(historyPath)).toBe(false);
    });
  });

  test('fails soft with a warning when the history target path cannot be written', () => {
    withTempDir('usage-source-unwritable', (dir) => {
      // A regular file where the parent directory would be makes mkdirSync/writeFileSync fail
      // deterministically on Linux, macOS, Windows, and under root (unlike chmod 0o555 on NTFS).
      const blocker = path.join(dir, 'not-a-dir');
      fs.writeFileSync(blocker, 'x');
      const historyPath = path.join(blocker, 'usage-history.jsonl');
      const usageFile = writeUsageFile(dir, { windows: fileWindows });
      const origErr = console.error;
      const errs: string[] = [];
      console.error = (...a: unknown[]) => errs.push(a.join(' '));
      try {
        const reading = usageSourceFor('claude', cfg('/none.json'), { usageFile, historyPath }).read(NOW);
        expect(reading.source).toBe('usage-file');
        expect(reading.limits?.seven_day?.used_percentage).toBe(30);
        expect(errs.some((e) => e.includes('usage-source: cannot append usage history'))).toBe(true);
      } finally {
        console.error = origErr;
      }
    });
  });
});

