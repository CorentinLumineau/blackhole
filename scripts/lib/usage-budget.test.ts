import { describe, expect, test } from 'bun:test';
import { findUnregisteredConfigKeys, flattenConfigKeys, parseConfigTemplateKeys } from '../checks/config-registration.check.ts';
import * as fs from 'fs';
import * as path from 'path';
import { root } from './build/paths.ts';
import type { RateLimits } from './rate-limit-cache.ts';
import { DEFAULT_USAGE_BUDGET, forecastWeekly, resolveUsageBudget, weeklyPace, workersAllowed, type UsageBudgetConfig, type WeeklyReading } from './usage-budget.ts';

const NOW = 1_800_000_000;
const HOUR = 3600;
const budget: UsageBudgetConfig = { ...DEFAULT_USAGE_BUDGET, enabled: true };
const usage = (five: number | null, week: number | null, fiveResetsIn = 4 * HOUR): RateLimits => ({
  ...(five === null ? {} : { five_hour: { used_percentage: five, resets_at: NOW + fiveResetsIn } }),
  ...(week === null ? {} : { seven_day: { used_percentage: week, resets_at: NOW + 3 * 24 * HOUR } }),
});
const decide = (u: RateLimits | null) => workersAllowed(u, NOW, budget, 3);

describe('workersAllowed verdicts and boundaries', () => {
  const rows: [string, number, number, string][] = [
    ['5h 84.9 is GO', 84.9, 10, 'GO'],
    ['5h 85 is NO-SPAWN', 85, 10, 'NO-SPAWN'],
    ['5h 89.9 is NO-SPAWN', 89.9, 10, 'NO-SPAWN'],
    ['5h 90 is STOP-WORKERS', 90, 10, 'STOP-WORKERS'],
    ['weekly 91.9 is GO', 10, 91.9, 'GO'],
    ['weekly 92 is NO-NEW-STARTS', 10, 92, 'NO-NEW-STARTS'],
    ['weekly 94.9 is NO-NEW-STARTS', 10, 94.9, 'NO-NEW-STARTS'],
    ['weekly 95 is STOP-CAMPAIGN', 10, 95, 'STOP-CAMPAIGN'],
    ['STOP-CAMPAIGN beats STOP-WORKERS', 95, 95, 'STOP-CAMPAIGN'],
    ['STOP-WORKERS beats NO-SPAWN and NO-NEW-STARTS', 90, 93, 'STOP-WORKERS'],
    ['NO-SPAWN beats NO-NEW-STARTS (weekly 93% with five-hour 87% gives NO-SPAWN)', 87, 93, 'NO-SPAWN'],
  ];
  for (const [name, five, week, verdict] of rows) {
    test(name, () => {
      expect(decide(usage(five, week)).verdict).toBe(verdict as never);
    });
  }

  test('every blocking verdict allows zero workers with ADR-148 wake_at rules', () => {
    const noSpawn = decide(usage(85, 10));
    expect(noSpawn.workers).toBe(0);
    expect(noSpawn.wake_at).toBe(NOW + 4 * HOUR);
    const noNew = decide(usage(10, 92));
    expect(noNew.workers).toBe(0);
    expect(noNew.wake_at).toBe(NOW + 3 * 24 * HOUR);
    const stopCampaign = decide(usage(10, 95));
    expect(stopCampaign.workers).toBe(0);
    expect(stopCampaign.wake_at).toBeNull();
    const stop = decide(usage(90, 10));
    expect(stop.workers).toBe(0);
    expect(stop.wake_at).toBe(NOW + 4 * HOUR);
  });

  test('with enabled: false, stop lines still apply and GO returns parallelMax without sizing', () => {
    const off: UsageBudgetConfig = { ...DEFAULT_USAGE_BUDGET, enabled: false };
    // Even with five-hour 80% (where sizing would pick 1), enabled: false returns parallelMax (4)
    expect(workersAllowed(usage(80, 10), NOW, off, 4)).toMatchObject({ verdict: 'GO', workers: 4, wake_at: null, weekly_fit: null });
    expect(workersAllowed(usage(87, 93), NOW, off, 4)).toMatchObject({ verdict: 'NO-SPAWN', workers: 0, wake_at: NOW + 4 * HOUR });
    expect(workersAllowed(usage(90, 10), NOW, off, 4)).toMatchObject({ verdict: 'STOP-WORKERS', workers: 0, wake_at: NOW + 4 * HOUR });
    expect(workersAllowed(usage(10, 93), NOW, off, 4)).toMatchObject({ verdict: 'NO-NEW-STARTS', workers: 0, wake_at: NOW + 3 * 24 * HOUR });
    expect(workersAllowed(usage(10, 95), NOW, off, 4)).toMatchObject({ verdict: 'STOP-CAMPAIGN', workers: 0, wake_at: null });
  });

  test('with enabled: true and weekly target_at_reset, PACE-WAIT at the weekly first line keeps its later weekly-reset wake over five-hour NO-SPAWN', () => {
    const paced = resolveUsageBudget({ usage_budget: { enabled: true, weekly: { target_at_reset: 90, no_new_starts_at: 92, stop_campaign_at: 95 } } });
    const r = workersAllowed(usage(87, 93), NOW, paced, 4);
    expect(r).toMatchObject({ verdict: 'PACE-WAIT', workers: 0, wake_at: NOW + 3 * 24 * HOUR });
  });

  test('with enabled: false and weekly target_at_reset set, weekly pacing stays off (NO-NEW-STARTS / NO-SPAWN, never PACE-WAIT)', () => {
    const offWithTarget = resolveUsageBudget({ usage_budget: { enabled: false, weekly: { target_at_reset: 60 } } });
    expect(workersAllowed(usage(10, 93), NOW, offWithTarget, 4)).toMatchObject({
      verdict: 'NO-NEW-STARTS',
      workers: 0,
      wake_at: NOW + 3 * 24 * HOUR,
      weekly_fit: null,
    });
    expect(workersAllowed(usage(87, 93), NOW, offWithTarget, 4)).toMatchObject({
      verdict: 'NO-SPAWN',
      workers: 0,
      wake_at: NOW + 4 * HOUR,
      weekly_fit: null,
    });
    expect(workersAllowed(usage(10, 50), NOW, offWithTarget, 4)).toMatchObject({
      verdict: 'GO',
      workers: 4,
      wake_at: null,
      weekly_fit: null,
    });
  });
});

describe('GO worker count', () => {
  test('sizes to the headroom per hour minus the orchestrator, per worker rate', () => {
    // (90-10)/4 = 20 %/h; (20-6)/7 = 2
    expect(decide(usage(10, 10))).toMatchObject({ verdict: 'GO', workers: 2, hours_to_reset: 4 });
  });
  test('clamps to 1 when the formula is below 1', () => {
    expect(decide(usage(84, 10)).workers).toBe(1);
  });
  test('clamps to parallelMax when the formula is above it', () => {
    expect(workersAllowed(usage(0, 0, 5 * HOUR), NOW, budget, 1).workers).toBe(1);
    expect(workersAllowed(usage(0, 0, 900), NOW, budget, 4).workers).toBe(4);
  });
  for (const secondsLeft of [1, 899]) {
    test(`hours_to_reset is floored at 15 minutes (${secondsLeft}s left)`, () => {
      const r = workersAllowed(usage(10, 10, secondsLeft), NOW, budget, 4);
      expect(r.hours_to_reset).toBe(0.25);
      expect(r.workers).toBe(4);
    });
  }
});

describe('unavailable usage fails open with a reason', () => {
  test('usage null', () => {
    expect(decide(null)).toMatchObject({ verdict: 'unavailable', workers: 3, wake_at: null, hours_to_reset: null });
    expect(decide(null).reasons[0]).toContain('usage unavailable');
  });
  test('neither window current', () => {
    expect(decide({ five_hour: { used_percentage: 5, resets_at: NOW - 1 } }).verdict).toBe('unavailable');
  });
});

describe('weekly-only usage (no five_hour window) gates on the weekly rules alone', () => {
  test('five_hour window already past resets_at is treated as absent', () => {
    const r = decide(usage(95, 10, 0));
    expect(r.verdict).toBe('GO');
    expect(r.workers).toBe(3);
    expect(r.reasons.filter((l) => l.startsWith('five_hour absent'))).toHaveLength(1);
  });
  test('five_hour absent: the weekly lines still stop new starts and the campaign', () => {
    expect(decide(usage(null, 93)).verdict).toBe('NO-NEW-STARTS');
    expect(decide(usage(null, 95)).verdict).toBe('STOP-CAMPAIGN');
  });
  test('weekly absent skips weekly rules and says so', () => {
    const r = decide(usage(10, null));
    expect(r.verdict).toBe('GO');
    expect(r.reasons.join()).toContain('seven_day absent');
  });
  test('weekly window past its reset is ignored', () => {
    const r = decide({ five_hour: { used_percentage: 10, resets_at: NOW + HOUR }, seven_day: { used_percentage: 99, resets_at: NOW - 1 } });
    expect(r.verdict).toBe('GO');
  });
});

describe('resolveUsageBudget', () => {
  test('usage_budget.windows is validated with the rest of the block', () => {
    expect(resolveUsageBudget({ usage_budget: { windows: ['seven_day'] } }).windows).toEqual(['seven_day']);
    expect(() => resolveUsageBudget({ usage_budget: { windows: 'seven_day' } })).toThrow('usage_budget.windows');
  });
  test('absent block gives the defaults with enabled false', () => {
    expect(resolveUsageBudget({})).toEqual(DEFAULT_USAGE_BUDGET);
    expect(DEFAULT_USAGE_BUDGET.enabled).toBe(false);
  });
  test('overrides merge per key', () => {
    const r = resolveUsageBudget({ usage_budget: { enabled: true, five_hour: { no_spawn_at: 70 } } });
    expect(r.enabled).toBe(true);
    expect(r.five_hour).toEqual({ no_spawn_at: 70, stop_workers_at: 90 });
  });
  test('missing-line rule derives the omitted line with default or gap without mutating what the owner wrote (ADR-148)', () => {
    expect(resolveUsageBudget({ usage_budget: { weekly: { stop_campaign_at: 90 } } }).weekly).toEqual({ no_new_starts_at: 87, stop_campaign_at: 90, target_at_reset: null });
    expect(resolveUsageBudget({ usage_budget: { weekly: { stop_campaign_at: 98 } } }).weekly).toEqual({ no_new_starts_at: 92, stop_campaign_at: 98, target_at_reset: null });
    expect(resolveUsageBudget({ usage_budget: { weekly: { no_new_starts_at: 80 } } }).weekly).toEqual({ no_new_starts_at: 80, stop_campaign_at: 95, target_at_reset: null });
    expect(resolveUsageBudget({ usage_budget: { weekly: { no_new_starts_at: 95 } } }).weekly).toEqual({ no_new_starts_at: 95, stop_campaign_at: 98, target_at_reset: null });
    expect(resolveUsageBudget({ usage_budget: { weekly: { no_new_starts_at: 98 } } }).weekly).toEqual({ no_new_starts_at: 98, stop_campaign_at: 100, target_at_reset: null });
    expect(resolveUsageBudget({ usage_budget: { five_hour: { no_spawn_at: 90 } } }).five_hour).toEqual({ no_spawn_at: 90, stop_workers_at: 95 });
    expect(resolveUsageBudget({ usage_budget: { five_hour: { no_spawn_at: 97 } } }).five_hour).toEqual({ no_spawn_at: 97, stop_workers_at: 100 });
    expect(resolveUsageBudget({ usage_budget: { five_hour: { stop_workers_at: 80 } } }).five_hour).toEqual({ no_spawn_at: 75, stop_workers_at: 80 });
    expect(resolveUsageBudget({ usage_budget: { five_hour: { stop_workers_at: 95 } } }).five_hour).toEqual({ no_spawn_at: 85, stop_workers_at: 95 });
    expect(resolveUsageBudget({ usage_budget: { five_hour: { stop_workers_at: 3 } } }).five_hour).toEqual({ no_spawn_at: 0, stop_workers_at: 3 });
  });
  const invalid: [string, Record<string, unknown>, string][] = [
    ['usage_budget not an object', { usage_budget: 3 }, 'usage_budget must be an object'],
    ['enabled not boolean', { usage_budget: { enabled: 'yes' } }, 'usage_budget.enabled'],
    ['no_spawn_at zero', { usage_budget: { five_hour: { no_spawn_at: 0 } } }, 'usage_budget.five_hour.no_spawn_at'],
    ['stop_workers_at above 100', { usage_budget: { five_hour: { stop_workers_at: 101 } } }, 'usage_budget.five_hour.stop_workers_at'],
    ['no_spawn_at not below stop_workers_at', { usage_budget: { five_hour: { no_spawn_at: 90, stop_workers_at: 90 } } }, 'usage_budget.five_hour.no_spawn_at must be less'],
    ['no_spawn_at 100 leaves no room for stop_workers_at', { usage_budget: { five_hour: { no_spawn_at: 100 } } }, 'usage_budget.five_hour.no_spawn_at must be less'],
    ['no_new_starts_at wrong type', { usage_budget: { weekly: { no_new_starts_at: '78' } } }, 'usage_budget.weekly.no_new_starts_at'],
    ['no_new_starts_at not below stop_campaign_at', { usage_budget: { weekly: { no_new_starts_at: 95, stop_campaign_at: 95 } } }, 'usage_budget.weekly.no_new_starts_at must be less'],
    ['no_new_starts_at 100 leaves no room for stop_campaign_at', { usage_budget: { weekly: { no_new_starts_at: 100 } } }, 'usage_budget.weekly.no_new_starts_at must be less'],
    ['stop_campaign_at above 100', { usage_budget: { weekly: { stop_campaign_at: 120 } } }, 'usage_budget.weekly.stop_campaign_at'],
    ['unknown role', { usage_budget: { coordination: { role: 'boss' } } }, 'usage_budget.coordination.role'],
    ['peer without manager_session', { usage_budget: { coordination: { role: 'peer' } } }, 'usage_budget.coordination.manager_session'],
    ['peer with empty manager_session', { usage_budget: { coordination: { role: 'peer', manager_session: '' } } }, 'usage_budget.coordination.manager_session'],
    ['section not an object', { usage_budget: { five_hour: [] } }, 'usage_budget.five_hour must be an object'],
  ];
  for (const [name, config, path] of invalid) {
    test(`throws with the key path: ${name}`, () => {
      expect(() => resolveUsageBudget(config)).toThrow(path);
    });
  }
  test('a peer with a manager_session is valid', () => {
    expect(resolveUsageBudget({ usage_budget: { coordination: { role: 'peer', manager_session: 's1' } } }).coordination.role).toBe('peer');
  });
});

describe('forecastWeekly', () => {
  const weekly = budget.weekly;
  const none = { pct_per_hour: null, reaches_at_pct: { no_new_starts_at: null, stop_campaign_at: null } };
  test('0 and 1 samples give nothing', () => {
    expect(forecastWeekly([], NOW, weekly)).toEqual(none);
    expect(forecastWeekly([{ at: NOW, used_percentage: 10 }], NOW, weekly)).toEqual(none);
  });
  test('2 samples extrapolate linearly to each threshold', () => {
    // 1 pct/h, 50% now: 92 in 42h, 95 in 45h
    const f = forecastWeekly([{ at: NOW - HOUR, used_percentage: 49 }, { at: NOW, used_percentage: 50 }], NOW, weekly);
    expect(f.pct_per_hour).toBeCloseTo(1, 6);
    expect(f.reaches_at_pct.no_new_starts_at).toBe(NOW + 42 * HOUR);
    expect(f.reaches_at_pct.stop_campaign_at).toBe(NOW + 45 * HOUR);
  });
  test('a flat or falling slope gives nothing', () => {
    expect(forecastWeekly([{ at: NOW - HOUR, used_percentage: 50 }, { at: NOW, used_percentage: 50 }], NOW, weekly)).toEqual(none);
    expect(forecastWeekly([{ at: NOW - HOUR, used_percentage: 60 }, { at: NOW, used_percentage: 50 }], NOW, weekly)).toEqual(none);
  });
  test('samples at one instant give nothing', () => {
    expect(forecastWeekly([{ at: NOW, used_percentage: 1 }, { at: NOW, used_percentage: 2 }], NOW, weekly)).toEqual(none);
  });
  test('an already-crossed threshold is null while the other still projects', () => {
    const f = forecastWeekly([{ at: NOW - HOUR, used_percentage: 92 }, { at: NOW, used_percentage: 93 }], NOW, weekly);
    expect(f.reaches_at_pct.no_new_starts_at).toBeNull();
    expect(f.reaches_at_pct.stop_campaign_at).toBe(NOW + 2 * HOUR);
  });
});

describe('config registration of the usage_budget block (V-CONFIG-02)', () => {
  const full = {
    usage_budget: {
      enabled: true,
      five_hour: { no_spawn_at: 85, stop_workers_at: 90 },
      weekly: { no_new_starts_at: 92, stop_campaign_at: 95 },
      coordination: { role: 'solo', manager_session: null },
    },
  };
  const keys = flattenConfigKeys(full);
  const template = fs.readFileSync(path.join(root, 'src', 'references', 'config-template.md'), 'utf-8');

  test('every leaf is registered in config-template.md', () => {
    expect(keys.length).toBe(7);
    expect(findUnregisteredConfigKeys(keys, parseConfigTemplateKeys(template))).toEqual([]);
  });
  test('removing any one row makes a leaf unregistered', () => {
    for (const key of keys) {
      const without = template.split('\n').filter((l) => !l.startsWith(`| \`${key}\` |`)).join('\n');
      expect(findUnregisteredConfigKeys(keys, parseConfigTemplateKeys(without))).toEqual([key]);
    }
  });
  test('the resolved default matches the documented shape', () => {
    expect(resolveUsageBudget(full)).toEqual({ ...DEFAULT_USAGE_BUDGET, enabled: true });
  });
});

describe('GO worker count is clamped to parallelMax', () => {
  test('clamps to parallelMax', () => {
    // formula would exceed the cap on a 15-minute window; parallelMax 2 caps it
    expect(workersAllowed(usage(0, 0, 900), NOW, budget, 2).workers).toBe(2);
    expect(workersAllowed(usage(0, 0, 900), NOW, budget, 4).workers).toBe(4);
  });
});


describe('a leftover usage_budget.max_workers is ignored', () => {
  test('does not cap or raise the worker count: parallelMax is the only ceiling', () => {
    const leftoverLow = { ...budget, max_workers: 1 } as typeof budget & { max_workers: number };
    const leftoverHigh = { ...budget, max_workers: 8 } as typeof budget & { max_workers: number };
    expect(workersAllowed(usage(0, 0, 900), NOW, leftoverLow, 4).workers).toBe(4);
    expect(workersAllowed(usage(0, 0, 900), NOW, leftoverHigh, 2).workers).toBe(2);
  });

  test('resolveUsageBudget does not read max_workers from config.json', () => {
    const resolved = resolveUsageBudget({ usage_budget: { enabled: true, max_workers: 1 }, parallel_max: 4 });
    expect('max_workers' in resolved).toBe(false);
    expect(workersAllowed(usage(0, 0, 900), NOW, resolved, 4).workers).toBe(4);
    const raised = resolveUsageBudget({ usage_budget: { enabled: true, max_workers: 8 }, parallel_max: 2 });
    expect(workersAllowed(usage(0, 0, 900), NOW, raised, 2).workers).toBe(2);
  });
});

describe('a leftover usage_budget.rates is ignored', () => {
  test('resolveUsageBudget ignores retired rates keys regardless of value or type and keeps fixed DEFAULT_USAGE_BUDGET.rates', () => {
    const cases: Record<string, unknown>[] = [
      { usage_budget: { rates: { orchestrator_pct_per_hour: 1, worker_pct_per_hour: 2, orchestrator_weekly_pct_per_hour: 0.5, worker_weekly_pct_per_hour: 0.8 } } },
      { usage_budget: { rates: { orchestrator_pct_per_hour: 0, worker_pct_per_hour: -1, orchestrator_weekly_pct_per_hour: '1', worker_weekly_pct_per_hour: null } } },
      { usage_budget: { rates: [] } },
      { usage_budget: { rates: 'legacy' } },
    ];
    for (const cfg of cases) {
      expect(resolveUsageBudget(cfg).rates).toEqual({
        orchestrator_pct_per_hour: 6,
        worker_pct_per_hour: 7,
        orchestrator_weekly_pct_per_hour: 0.1,
        worker_weekly_pct_per_hour: 0.15,
      });
    }
  });

  test('workersAllowed sizes with the fixed rates even when config.json sets custom rates, while measured weekly rates still override', () => {
    const resolved = resolveUsageBudget({
      usage_budget: {
        enabled: true,
        weekly: { target_at_reset: 100 },
        rates: { orchestrator_pct_per_hour: 1, worker_pct_per_hour: 1, orchestrator_weekly_pct_per_hour: 0.01, worker_weekly_pct_per_hour: 0.01 },
      },
    });
    // 5-hour leg uses fixed 6/7: (90-10)/4 = 20 %/h; (20-6)/7 = 2 (custom 1/1 would give 19 -> 4)
    expect(workersAllowed(usage(10, 10), NOW, resolved, 4)).toMatchObject({ verdict: 'GO', workers: 2 });
    // Weekly leg uses fixed 0.1/0.15: 90% at 100h -> 0.1 %/h -> 0 workers (PACE-WAIT)
    const weekOnly90 = { seven_day: { used_percentage: 90, resets_at: NOW + 100 * HOUR } };
    expect(workersAllowed(weekOnly90, NOW, resolved, 9).verdict).toBe('PACE-WAIT');
    // Measured weekly rates still override the fixed weekly starting estimates
    expect(
      workersAllowed(weekOnly90, NOW, resolved, 9, { orchestrator_weekly_pct_per_hour: 0.01, worker_weekly_pct_per_hour: 0.02 }),
    ).toMatchObject({ verdict: 'GO', workers: 4 });
  });
});


describe('weekly pacing to target_at_reset', () => {
  const target = (t: number, extra: Record<string, unknown> = {}): UsageBudgetConfig =>
    resolveUsageBudget({ usage_budget: { enabled: true, weekly: { target_at_reset: t }, ...extra } });
  // weekly-only usage (the plan with no five-hour window)
  const weekOnly = (used: number, hoursToReset: number): RateLimits => ({
    seven_day: { used_percentage: used, resets_at: NOW + Math.round(hoursToReset * HOUR) },
  });
  const both = (five: number, week: number, weekHours: number): RateLimits => ({
    five_hour: { used_percentage: five, resets_at: NOW + 4 * HOUR },
    seven_day: { used_percentage: week, resets_at: NOW + weekHours * HOUR },
  });
  const rows: [string, RateLimits, UsageBudgetConfig, string, number][] = [
    // shipped defaults 0.1 + 0.15/worker: (79/110 - 0.1)/0.15 = 4.12 -> 4
    ['owner case: seven_day only, 21% at 110h, target 100, shipped defaults -> GO', weekOnly(21, 110), target(100), 'GO', 4],
    // 0.05% left over the 15-minute floor = 0.2 %/h < one worker's 0.25 -> wait for the reset
    ['near the target at 1h -> PACE-WAIT', weekOnly(99.95, 1), target(100), 'PACE-WAIT', 0],
    // under pace: (50/10 - 0.1)/0.15 = 32.6 -> clamped to parallelMax 4
    ['under pace clamps to parallelMax', weekOnly(50, 10), target(100), 'GO', 4],
    // over pace with default rates: 10/100 = 0.1 %/h, all of it the orchestrator's -> nothing fits
    ['over pace with default rates -> PACE-WAIT', weekOnly(90, 100), target(100), 'PACE-WAIT', 0],
    // 5h leg gives 2 (see GO worker count), weekly leg gives 4 -> min 2
    ['min() picks the five_hour fit when it is smaller', both(10, 21, 110), target(100), 'GO', 2],
    // 5h leg gives 2, weekly leg (30/100 - 0.1)/0.15 = 1.33 -> 1
    ['min() picks the weekly fit when it is smaller', both(10, 70, 100), target(100), 'GO', 1],
    // 5h leg gives 2, weekly fit 0 -> PACE-WAIT, never STOP-CAMPAIGN
    ['weekly fit below 1 with a five_hour window -> PACE-WAIT', both(10, 90, 100), target(100), 'PACE-WAIT', 0],
    ['reaching the target is STOP-CAMPAIGN (stop_campaign_at defaults to target)', weekOnly(90, 10), target(90), 'STOP-CAMPAIGN', 0],
  ];
  for (const [name, u, b, verdict, workers] of rows) {
    test(name, () => {
      const r = workersAllowed(u, NOW, b, 4);
      expect(r.verdict).toBe(verdict as never);
      expect(r.workers).toBe(workers);
    });
  }

  test('PACE-WAIT wake_at is the first second one worker fits again', () => {
    const b = target(100);
    const u = weekOnly(90, 100);
    const r = workersAllowed(u, NOW, b, 9);
    // one worker needs 0.1 + 0.15 = 0.25 %/h: 10 / 0.25 = 40 h before the reset
    const expected = Math.ceil(NOW + 100 * HOUR - 40 * HOUR);
    expect(r.wake_at).toBe(expected);
    expect(workersAllowed(u, r.wake_at as number, b, 9)).toMatchObject({ verdict: 'GO', workers: 1 });
    expect(workersAllowed(u, (r.wake_at as number) - 60, b, 9).verdict).toBe('PACE-WAIT');
  });
  test('PACE-WAIT when no worker fits before the 15-minute floor wakes at the weekly reset', () => {
    expect(workersAllowed(weekOnly(99.95, 1), NOW, target(100), 9).wake_at).toBe(NOW + HOUR);
  });
  test('PACE-WAIT past an explicit no_new_starts_at above the target wakes at the weekly reset', () => {
    const b = target(90, { weekly: { target_at_reset: 90, no_new_starts_at: 95, stop_campaign_at: 100 } });
    expect(workersAllowed(weekOnly(96, 10), NOW, b, 9)).toMatchObject({ verdict: 'PACE-WAIT', wake_at: NOW + 10 * HOUR });
  });
  test('hours to the weekly reset are floored at 15 minutes', () => {
    // fixed defaults 0.1 + 0.15/worker: 0.075% left over 0.25h = 0.3 %/h -> (0.3-0.1)/0.15 = 1.33 -> 1 (no floor would give thousands)
    const r = workersAllowed({ seven_day: { used_percentage: 99.925, resets_at: NOW + 1 } }, NOW, target(100), 9);
    expect(r).toMatchObject({ verdict: 'GO', workers: 1, weekly_fit: 1, hours_to_reset: 0.25 });
  });
  test('five_hour absent skips the 5-hour legs with one reason line', () => {
    const r = workersAllowed(weekOnly(21, 110), NOW, target(100), 9);
    expect(r.reasons.filter((l) => l.includes('five_hour absent'))).toHaveLength(1);
    expect(r.weekly_fit).toBe(4);
  });
  test('five_hour absent and no target: GO capped at the ceiling, no weekly fit', () => {
    expect(workersAllowed(weekOnly(21, 110), NOW, budget, 3)).toMatchObject({ verdict: 'GO', workers: 3, weekly_fit: null });
  });
  test('seven_day absent with a target paces on the 5-hour leg alone', () => {
    const r = workersAllowed(usage(10, null), NOW, target(100), 3);
    expect(r).toMatchObject({ verdict: 'GO', workers: 2, weekly_fit: null });
    expect(r.reasons.join()).toContain('seven_day absent');
  });
  test('of two accounts with the same tokens left, the one with the nearer reset gets at least as many workers, until its hard stop', () => {
    const workers = (used: number, hours: number) => workersAllowed(weekOnly(used, hours), NOW, target(100), 99).workers;
    const hours = [150, 100, 50, 20, 5];
    for (const used of [20, 60, 90]) {
      const counts = hours.map((h) => workers(used, h));
      expect(counts).toEqual([...counts].sort((a, b) => a - b));
      expect(counts.at(-1)!).toBeGreaterThan(counts[0]);
    }
    expect(workersAllowed(weekOnly(80, 1), NOW, target(80), 99)).toMatchObject({ verdict: 'STOP-CAMPAIGN', workers: 0 });
  });
  test('weekly-only fit is clamped to parallelMax', () => {
    expect(workersAllowed(weekOnly(50, 10), NOW, target(100), 2).workers).toBe(2);
  });
  test('measured weekly rates win over the configured ones', () => {
    // configured defaults PACE-WAIT at 90% / 100h; measured 0.01 + 0.02 give (0.1 - 0.01)/0.02 = 4.5 -> 4
    const r = workersAllowed(weekOnly(90, 100), NOW, target(100), 9, { orchestrator_weekly_pct_per_hour: 0.01, worker_weekly_pct_per_hour: 0.02 });
    expect(r).toMatchObject({ verdict: 'GO', workers: 4 });
  });
  const badMeasured: [string, number][] = [['NaN', Number.NaN], ['0', 0], ['negative', -1], ['Infinity', Number.POSITIVE_INFINITY]];
  for (const [name, value] of badMeasured) {
    test(`an invalid measured rate (${name}) falls back to the configured rate with a reason`, () => {
      const r = workersAllowed(weekOnly(90, 100), NOW, target(100), 9, { orchestrator_weekly_pct_per_hour: value, worker_weekly_pct_per_hour: value });
      expect(r.verdict).toBe('PACE-WAIT');
      expect(r.reasons.filter((l) => l.startsWith('measured ') && l.includes('configured rate used'))).toHaveLength(2);
    });
  }
  test('no target keeps weekly_fit null', () => {
    expect(decide(usage(10, 10)).weekly_fit).toBeNull();
  });
});

describe('resolveUsageBudget weekly target keys', () => {
  test('target absent keeps the new weekly defaults (92/95)', () => {
    expect(resolveUsageBudget({}).weekly).toEqual({ no_new_starts_at: 92, stop_campaign_at: 95, target_at_reset: null });
  });
  test('target set with enabled: true moves both unset weekly lines to the target', () => {
    expect(resolveUsageBudget({ usage_budget: { enabled: true, weekly: { target_at_reset: 100 } } }).weekly).toEqual({
      no_new_starts_at: 100,
      stop_campaign_at: 100,
      target_at_reset: 100,
    });
  });
  test('target set with enabled: false keeps the missing-line rule defaults (92/95)', () => {
    expect(resolveUsageBudget({ usage_budget: { enabled: false, weekly: { target_at_reset: 100 } } }).weekly).toEqual({
      no_new_starts_at: 92,
      stop_campaign_at: 95,
      target_at_reset: 100,
    });
  });
  test('equal weekly lines stay valid whenever target_at_reset is set, even with enabled: false or omitted (ADR-148)', () => {
    for (const base of [{ enabled: false }, {}]) {
      expect(resolveUsageBudget({ usage_budget: { ...base, weekly: { target_at_reset: 80, no_new_starts_at: 80, stop_campaign_at: 80 } } }).weekly).toEqual({
        no_new_starts_at: 80,
        stop_campaign_at: 80,
        target_at_reset: 80,
      });
      // Missing-line rule derives stop_campaign_at: 100 from no_new_starts_at: 100; equal lines stay valid with a target.
      expect(resolveUsageBudget({ usage_budget: { ...base, weekly: { target_at_reset: 100, no_new_starts_at: 100 } } }).weekly).toEqual({
        no_new_starts_at: 100,
        stop_campaign_at: 100,
        target_at_reset: 100,
      });
      expect(() =>
        resolveUsageBudget({ usage_budget: { ...base, weekly: { target_at_reset: 80, no_new_starts_at: 90, stop_campaign_at: 80 } } }),
      ).toThrow('usage_budget.weekly.no_new_starts_at must be at most');
    }
  });
  test('explicit weekly lines win over the target', () => {
    const w = resolveUsageBudget({ usage_budget: { enabled: true, weekly: { target_at_reset: 90, no_new_starts_at: 95, stop_campaign_at: 100 } } }).weekly;
    expect(w).toEqual({ no_new_starts_at: 95, stop_campaign_at: 100, target_at_reset: 90 });
  });
  test('an explicit target_at_reset null is the same as absent', () => {
    expect(resolveUsageBudget({ usage_budget: { weekly: { target_at_reset: null } } })).toEqual(DEFAULT_USAGE_BUDGET);
  });
  test('weekly rate defaults are the 0.1 / 0.15 starting points', () => {
    const r = resolveUsageBudget({}).rates;
    expect(r.orchestrator_weekly_pct_per_hour).toBe(0.1);
    expect(r.worker_weekly_pct_per_hour).toBe(0.15);
  });
  const invalid: [string, Record<string, unknown>, string][] = [
    ['target zero', { usage_budget: { weekly: { target_at_reset: 0 } } }, 'usage_budget.weekly.target_at_reset'],
    ['target above 100', { usage_budget: { weekly: { target_at_reset: 101 } } }, 'usage_budget.weekly.target_at_reset'],
    ['stop_campaign_at below the target', { usage_budget: { enabled: true, weekly: { target_at_reset: 100, stop_campaign_at: 80 } } }, 'usage_budget.weekly.stop_campaign_at must be >= usage_budget.weekly.target_at_reset'],
    ['no_new_starts_at below the target', { usage_budget: { enabled: true, weekly: { target_at_reset: 100, no_new_starts_at: 78 } } }, 'usage_budget.weekly.no_new_starts_at must be >= usage_budget.weekly.target_at_reset'],
    ['no_new_starts_at above stop_campaign_at with a target', { usage_budget: { enabled: true, weekly: { target_at_reset: 90, no_new_starts_at: 100, stop_campaign_at: 95 } } }, 'usage_budget.weekly.no_new_starts_at must be at most'],
  ];
  for (const [name, config, p] of invalid) {
    test(`throws with the key path: ${name}`, () => {
      expect(() => resolveUsageBudget(config)).toThrow(p);
    });
  }
  test('target_at_reset is registered in config-template.md', () => {
    const template = fs.readFileSync(path.join(root, 'src', 'references', 'config-template.md'), 'utf-8');
    const keys = flattenConfigKeys({
      usage_budget: { weekly: { target_at_reset: 100 } },
    });
    expect(keys.length).toBe(1);
    expect(findUnregisteredConfigKeys(keys, parseConfigTemplateKeys(template))).toEqual([]);
  });
});

describe('weeklyPace', () => {
  // The 2026-11-17 run: 21% at 05:54Z, 36% at 10:14Z, weekly reset Sat 21 Nov 20:00Z, target 100.
  const RESET = 1_795_291_200;
  const T1 = Date.parse('2026-11-17T05:54:00Z') / 1000;
  const T2 = Date.parse('2026-11-17T10:14:00Z') / 1000;
  const real: WeeklyReading[] = [
    { observed_at: T1, used_percentage: 21, resets_at: RESET },
    { observed_at: T2, used_percentage: 36, resets_at: RESET },
  ];

  test('the real 2026-11-17 readings: decelerate, about 3.5%/h now vs 0.6%/h needed, 12 points over the line', () => {
    const p = weeklyPace(real, T2, 100);
    expect(p.verdict).toBe('decelerate');
    // Only the newest reading is in the 3h window, so the two newest give the rate: 15 points in 4h20m.
    expect(p.recent_pct_per_hour).toBeCloseTo(15 / (260 / 60), 6);
    // 64 points left over 105h46m.
    expect(p.required_pct_per_hour).toBeCloseTo(64 / ((RESET - T2) / HOUR), 6);
    expect(p.required_pct_per_hour!).toBeGreaterThan(0.6);
    expect(p.required_pct_per_hour!).toBeLessThan(0.61);
    // The line from 21% at 05:54 to 100% at the reset stands at 24.1% at 10:14.
    expect(p.points_vs_line).toBeCloseTo(36 - (21 + (79 * (T2 - T1)) / (RESET - T1)), 6);
    expect(p.reason).toBeNull();
  });

  test('within 15% of the required rate is on track; below 0.85x is accelerate', () => {
    // 50% at now, 50h to the reset, target 100: 1 %/h needed.
    const at = (rate: number): WeeklyReading[] => [
      { observed_at: NOW - 2 * HOUR, used_percentage: 50 - 2 * rate, resets_at: NOW + 50 * HOUR },
      { observed_at: NOW, used_percentage: 50, resets_at: NOW + 50 * HOUR },
    ];
    expect(weeklyPace(at(1.14), NOW, 100).verdict).toBe('on track');
    expect(weeklyPace(at(0.86), NOW, 100).verdict).toBe('on track');
    expect(weeklyPace(at(1.16), NOW, 100).verdict).toBe('decelerate');
    expect(weeklyPace(at(0.84), NOW, 100).verdict).toBe('accelerate');
    expect(weeklyPace(at(0), NOW, 100)).toMatchObject({ verdict: 'accelerate', recent_pct_per_hour: 0 });
  });

  test('the rate is the slope over the readings in the last N hours, not the whole history', () => {
    const resets_at = NOW + 50 * HOUR;
    const history: WeeklyReading[] = [
      { observed_at: NOW - 10 * HOUR, used_percentage: 10, resets_at },
      { observed_at: NOW - 2 * HOUR, used_percentage: 48, resets_at },
      { observed_at: NOW - HOUR, used_percentage: 49, resets_at },
      { observed_at: NOW, used_percentage: 50, resets_at },
    ];
    expect(weeklyPace(history, NOW, 100).recent_pct_per_hour).toBeCloseTo(1, 6);
    // A 12h window takes the early burst in.
    expect(weeklyPace(history, NOW, 100, 12).recent_pct_per_hour!).toBeGreaterThan(2);
    // The line starts at the first reading of the window: 10% at -10h to 100% at +50h stands at 25% now.
    expect(weeklyPace(history, NOW, 100).points_vs_line).toBeCloseTo(25, 6);
  });

  test('readings of an earlier weekly window are ignored, and the order of the history does not matter', () => {
    const old = { observed_at: NOW - 30 * HOUR, used_percentage: 95, resets_at: NOW - 20 * HOUR };
    const resets_at = NOW + 50 * HOUR;
    const cur = [
      { observed_at: NOW, used_percentage: 50, resets_at },
      { observed_at: NOW - HOUR, used_percentage: 49, resets_at },
    ];
    const p = weeklyPace([cur[0], old, cur[1]], NOW, 100);
    expect(p.recent_pct_per_hour).toBeCloseTo(1, 6);
    expect(p.points_vs_line).toBeCloseTo(0, 6);
  });

  test('unknown, with a reason, without a target, with fewer than two readings, or past the reset', () => {
    expect(weeklyPace(real, T2, null)).toEqual({ verdict: 'unknown', recent_pct_per_hour: null, required_pct_per_hour: null, points_vs_line: null, reason: 'no weekly target_at_reset' });
    expect(weeklyPace(real.slice(1), T2, 100)).toMatchObject({ verdict: 'unknown', reason: 'fewer than 2 weekly readings in this window' });
    expect(weeklyPace([], T2, 100)).toMatchObject({ verdict: 'unknown', reason: 'fewer than 2 weekly readings in this window' });
    expect(weeklyPace(real, RESET, 100)).toMatchObject({ verdict: 'unknown', reason: 'the weekly window has reset' });
  });
});
