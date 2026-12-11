import { describe, expect, test } from 'bun:test';
import { DEFAULT_CATCHUP, applyOverrides, floorBudget, readPacing, resolveCatchup, workersAtFloor } from './catchup.ts';
import { resolveUsageBudget } from './usage-budget.ts';
import type { UsageReport } from './usage-source.ts';

const NOW = Date.UTC(2026, 10, 13, 9, 30) / 1000; // Fri 13 Nov 2026 09:30Z
const RESET = Date.UTC(2026, 10, 16, 9, 30) / 1000; // Mon 16 Nov 2026 09:30Z
const HOUR = 3600;
const budget = resolveUsageBudget({});
const preset = DEFAULT_CATCHUP;
const limits = (week: number | null, five: number | null) => ({
  ...(week === null ? {} : { seven_day: { used_percentage: week, resets_at: RESET } }),
  ...(five === null ? {} : { five_hour: { used_percentage: five, resets_at: NOW + 2 * HOUR } }),
});

describe('resolveCatchup', () => {
  test('the empty block is the defaults', () => {
    expect(resolveCatchup({})).toEqual({ weekly_target_pct: 90, five_hour_target_pct: 80, five_hour: { no_spawn_at: 75, stop_workers_at: 80 }, lane: null });
  });
  test('a partial block merges over the defaults', () => {
    const c = resolveCatchup({ catchup: { weekly_target_pct: 60, five_hour: { no_spawn_at: 60 }, lane: 'acct-b' } });
    expect(c).toMatchObject({ weekly_target_pct: 60, lane: 'acct-b' });
    expect(c.five_hour).toEqual({ no_spawn_at: 60, stop_workers_at: 80 });
  });
  test('usage_budget.weekly.target_at_reset never reaches the preset', () => {
    expect(resolveCatchup({ usage_budget: { weekly: { target_at_reset: 98 } } })).toEqual(resolveCatchup({}));
  });
  test('five_hour_target_pct is registered, validated and defaults to 80', () => {
    expect(resolveCatchup({ catchup: { five_hour_target_pct: 70 } }).five_hour_target_pct).toBe(70);
    expect(() => resolveCatchup({ catchup: { five_hour_target_pct: 101 } })).toThrow('catchup.five_hour_target_pct');
  });
  test.each([
    [{ catchup: 3 }, 'catchup must be an object'],
    [{ catchup: { weekly_target_pct: 0 } }, 'catchup.weekly_target_pct'],
    [{ catchup: { weekly_target_pct: 101 } }, 'catchup.weekly_target_pct'],
    [{ catchup: { weekly_target_pct: 'x' } }, 'catchup.weekly_target_pct'],
    [{ catchup: { five_hour: 'x' } }, 'catchup.five_hour must be an object'],
    [{ catchup: { five_hour: { no_spawn_at: 80, stop_workers_at: 80 } } }, 'catchup.five_hour.no_spawn_at must be less than'],
    [{ catchup: { lane: 'Bad Lane' } }, 'catchup.lane'],
  ])('%j throws naming the key path', (config, message) => {
    expect(() => resolveCatchup(config as Record<string, unknown>)).toThrow(message);
  });
  const PCT_MESSAGE =
    'catchup.pct_per_weekday was removed (ADR-054 amendment): the pace floor is now linear over all 168 h of the week. Delete it and set catchup.weekly_target_pct instead (a number in (0, 100], default 90; the old 17.5 x 5 weekdays equals 87.5).';
  const HOUR_MESSAGE = 'catchup.day_end_hour was removed (ADR-054 amendment): the pace floor no longer follows working days. Delete it from config.json.';
  test.each([
    ['pct_per_weekday', 17.5, PCT_MESSAGE],
    ['pct_per_weekday', null, PCT_MESSAGE],
    ['day_end_hour', 18, HOUR_MESSAGE],
    ['day_end_hour', null, HOUR_MESSAGE],
  ])('removed key %s=%j is rejected with the exact message (regression for 1293)', (key, value, message) => {
    expect(() => resolveCatchup({ catchup: { [key]: value } })).toThrow(new Error(message));
  });
  test('with both removed keys present the first reported is pct_per_weekday', () => {
    expect(() => resolveCatchup({ catchup: { day_end_hour: 18, pct_per_weekday: 17.5 } })).toThrow(new Error(PCT_MESSAGE));
  });
});

describe('applyOverrides', () => {
  test('an inverted 5h pair throws', () => {
    expect(() => applyOverrides(preset, { stop_workers_at: 70, no_spawn_at: 75 })).toThrow('--no-spawn-at must be less than --stop-workers-at');
  });
  test('a valid override leaves the preset untouched', () => {
    const before = structuredClone(preset);
    const next = applyOverrides(preset, { no_spawn_at: 60, lane: 'b' });
    expect(next.five_hour).toEqual({ no_spawn_at: 60, stop_workers_at: 80 });
    expect(next.lane).toBe('b');
    expect(preset).toEqual(before);
  });
  test('target overrides replace the preset targets for that call only', () => {
    const next = applyOverrides(preset, { weekly_target_pct: 100, five_hour_target_pct: 95 });
    expect(next).toMatchObject({ weekly_target_pct: 100, five_hour_target_pct: 95 });
    expect(preset).toMatchObject({ weekly_target_pct: 90, five_hour_target_pct: 80 });
    expect(applyOverrides(preset, {})).toEqual(preset);
    expect(() => applyOverrides(preset, { weekly_target_pct: 0 })).toThrow('--weekly-target');
    expect(() => applyOverrides(preset, { five_hour_target_pct: 101 })).toThrow('--five-hour-target');
  });
  test('a bad floor or lane throws', () => {
    expect(() => applyOverrides(preset, { floor_pct: 101 })).toThrow('--floor');
    expect(() => applyOverrides(preset, { lane: 'No Good' })).toThrow('--lane');
  });
});

describe('floorBudget', () => {
  test('forces the gate on with both weekly lines at the floor', () => {
    const b = floorBudget(resolveUsageBudget({ usage_budget: { weekly: { target_at_reset: 50 } } }), preset, 87.5);
    expect(b.enabled).toBe(true);
    expect(b.weekly).toEqual({ no_new_starts_at: 87.5, stop_campaign_at: 87.5, target_at_reset: null });
    expect(b.five_hour).toEqual({ no_spawn_at: 75, stop_workers_at: 80 });
    expect(b.rates).toEqual(budget.rates);
  });
});

// NOW is 96 h into the week: the 90% weekly line stands at 51.43. The 5-hour window resets in 2 h, so
// 180 of 300 minutes are elapsed and the 80% line stands at 48.
const WEEK_LINE = 51.43;
const FIVE_LINE = 48;
const FLOOR = 87.5;
const hasWake = (v: { wake_at: number | null }): number => {
  expect(v.wake_at).not.toBeNull();
  return v.wake_at as number;
};
const run = (week: number, five: number | null, max = 4) => workersAtFloor(limits(week, five), NOW, budget, max, WEEK_LINE, preset);

describe('workersAtFloor: the issue examples', () => {
  test('A: weekly 40 under the 51.43 line, 5h 30 under 48: runs to close the gap', () => {
    const v = run(40, 30);
    expect(v.verdict).toBe('GO');
    expect(v.workers).toBeGreaterThanOrEqual(1);
  });
  test('B: weekly 60 is ahead of the line: nothing spawns, a wake is armed for when the line passes 61', () => {
    const v = run(60, 30);
    expect(v).toMatchObject({ verdict: 'PACE-WAIT', workers: 0 });
    const weekStart = RESET - 168 * HOUR;
    expect(hasWake(v)).toBe(Math.ceil(weekStart + (61 / 90) * 168 * HOUR));
  });
  test('C: a quiet week (weekly 10 under 51.43) goes to parallel_max', () => {
    expect(run(10, 5)).toMatchObject({ verdict: 'GO', workers: 4 });
  });
  test('D: weekly under the line but 5h 50 ahead of 48: waits for the 5h line to reach 51, before the window reset', () => {
    const v = run(40, 50);
    expect(v).toMatchObject({ verdict: 'PACE-WAIT', workers: 0 });
    const windowStart = NOW - 3 * HOUR;
    expect(hasWake(v)).toBe(Math.ceil(windowStart + (51 / 80) * 300 * 60));
    expect(hasWake(v)).toBeLessThan(NOW + 2 * HOUR);
  });
  test('D: the smaller gap binds the worker count', () => {
    expect(run(10, 47).workers).toBe(1);
  });
  test('E: a plan with no five_hour window is gated by the weekly line alone, no flag', () => {
    expect(run(40, null)).toMatchObject({ verdict: 'GO' });
    expect(run(40, null).workers).toBeGreaterThanOrEqual(1);
    expect(run(60, null)).toMatchObject({ verdict: 'PACE-WAIT', workers: 0 });
  });
});

describe('workersAtFloor with a pinned --floor', () => {
  // 148 h elapsed: the 90% line stands at 79.29, above the pinned 70.
  const pinned = (used: number) => workersAtFloor({ seven_day: { used_percentage: used, resets_at: NOW + 20 * HOUR } }, NOW, budget, 4, 70, preset, {}, null, true);
  test('usage within a point of a constant floor is STOP-CAMPAIGN, never a wake at now', () => {
    const v = pinned(69.5);
    expect(v).toMatchObject({ verdict: 'STOP-CAMPAIGN', wake_at: null, workers: 0 });
    expect(v.reasons[0]).toContain('pinned floor 70%');
  });
  test('a pinned floor with room above the usage still runs', () => {
    expect(pinned(40).verdict).toBe('GO');
  });
  test('a floor equal to the preset line (not pinned) still waits for the rising line', () => {
    const v = workersAtFloor({ seven_day: { used_percentage: 79, resets_at: NOW + 20 * HOUR } }, NOW, budget, 4, 79.29, preset);
    expect(v.verdict).toBe('PACE-WAIT');
    expect(v.wake_at).toBeGreaterThan(NOW);
  });
  test('a floor computed 6 minutes earlier, passed without the marker, waits for the rising line', () => {
    const stale = 78.8; // the line stood here 6 minutes ago; it is 79.29 now
    const reading = { seven_day: { used_percentage: 78.5, resets_at: NOW + 20 * HOUR } };
    const v = workersAtFloor(reading, NOW, budget, 4, stale, preset);
    expect(v.verdict).toBe('PACE-WAIT');
    expect(v.wake_at).toBeGreaterThan(NOW);
    expect(workersAtFloor(reading, NOW, budget, 4, stale, preset, {}, null, true).verdict).toBe('STOP-CAMPAIGN');
  });
});

describe('workersAtFloor', () => {
  test('a waiting run past the weekly reset reserve has no wake: the line never reaches the used share', () => {
    expect(run(95, 5)).toMatchObject({ verdict: 'STOP-CAMPAIGN', wake_at: null });
  });
  test('an exhausted 5h gap waits for the window reset at the latest', () => {
    const v = workersAtFloor({ seven_day: { used_percentage: 10, resets_at: RESET }, five_hour: { used_percentage: 79, resets_at: NOW + 600 } }, NOW, budget, 4, WEEK_LINE, preset);
    expect(v.verdict).toBe('PACE-WAIT');
    expect(hasWake(v)).toBeLessThanOrEqual(NOW + 600);
  });
  test('the 5h caps still come from the preset', () => {
    const late = { seven_day: { used_percentage: 10, resets_at: RESET }, five_hour: { used_percentage: 76, resets_at: NOW + 1800 } }; // line 72 at 270 min: ahead
    const wide = { ...preset, five_hour_target_pct: 100 }; // line 90
    expect(workersAtFloor(late, NOW, budget, 4, WEEK_LINE, wide).verdict).toBe('PACE-WAIT');
    expect(workersAtFloor({ ...late, five_hour: { used_percentage: 81, resets_at: NOW + 1800 } }, NOW, budget, 4, WEEK_LINE, wide).verdict).toBe('STOP-WORKERS');
  });
  test('a 5h NO-SPAWN under catchup waits for the five-hour reset instead of idling with no wake', () => {
    const late = { seven_day: { used_percentage: 10, resets_at: RESET }, five_hour: { used_percentage: 76, resets_at: NOW + 1800 } };
    const wide = { ...preset, five_hour_target_pct: 100 };
    const v = workersAtFloor(late, NOW, budget, 4, WEEK_LINE, wide);
    expect(v).toMatchObject({ verdict: 'PACE-WAIT', workers: 0, wake_at: NOW + 1800 });
    expect(v.reasons[0]).toContain('five_hour');
    expect(v.reasons[0]).toContain('waiting for the five-hour reset');
  });
  test('a disabled base budget still gates', () => {
    const off = resolveUsageBudget({ usage_budget: { enabled: false } });
    expect(workersAtFloor(limits(40, 30), NOW, off, 4, WEEK_LINE, preset).verdict).toBe('GO');
    expect(workersAtFloor(limits(60, 30), NOW, off, 4, WEEK_LINE, preset).verdict).toBe('PACE-WAIT');
  });
  test('the default 78% no-new-starts line does not end a run below the floor', () => {
    expect(workersAtFloor(limits(80, 40), NOW, budget, 4, FLOOR, preset).verdict).toBe('GO');
  });
  test('unreadable, expired and five-hour-only readings skip, weekly-only goes', () => {
    expect(workersAtFloor(null, NOW, budget, 4, FLOOR, preset, {}, 'no cache')).toMatchObject({ verdict: 'SKIP', workers: 0 });
    expect(workersAtFloor(null, NOW, budget, 4, FLOOR, preset).reasons[0]).toContain('fail-closed');
    const expired = { seven_day: { used_percentage: 10, resets_at: NOW - 1 } };
    expect(workersAtFloor(expired, NOW, budget, 4, FLOOR, preset).verdict).toBe('SKIP');
    const fiveOnly = workersAtFloor(limits(null, 40), NOW, budget, 4, FLOOR, preset);
    expect(fiveOnly.verdict).toBe('SKIP');
    expect(fiveOnly.reasons[0]).toContain('seven_day');
    expect(workersAtFloor(limits(70, null), NOW, budget, 4, FLOOR, preset).verdict).toBe('GO');
  });
});

const report = (over: Partial<UsageReport>): UsageReport => ({
  plan: 'max',
  windows: [],
  extra_usage: null,
  source: 'usage-file',
  provider: 'usage-file',
  read_at: NOW,
  reason: null,
  ...over,
});

describe('readPacing', () => {
  const both = (week: number, five: number) => report({ windows: [{ name: 'seven_day', used_pct: week, resets_at: RESET }, { name: 'five_hour', used_pct: five, resets_at: NOW + 2 * HOUR }] });
  test('target_at_reset null or set does not matter: the floor is linear to weekly_target_pct (default 90)', () => {
    const p = readPacing(both(1.63, 5.12), preset, NOW);
    expect(p).toMatchObject({ status: 'ok', floor_pct: 51.43, elapsed_h: 96, target_pct: 90, shortfall_pct: 49.8, used_pct: 1.63, five_hour_pct: 5.12 });
    expect(readPacing(both(1.63, 5.12), resolveCatchup({ usage_budget: { weekly: { target_at_reset: 60 } } }), NOW).floor_pct).toBe(51.43);
  });
  test('the 5h line and gap come from the reading, 80% by default', () => {
    expect(readPacing(both(30, 40), preset, NOW)).toMatchObject({ five_hour_line_pct: 48, five_hour_gap_pct: 8, five_hour_target_pct: 80, five_hour_elapsed_min: 180 });
  });
  test('no five_hour window: the 5h fields are null and the weekly line stands alone', () => {
    const p = readPacing(report({ windows: [{ name: 'seven_day', used_pct: 40, resets_at: RESET }] }), preset, NOW);
    expect(p).toMatchObject({ status: 'ok', floor_pct: 51.43, five_hour_pct: null, five_hour_line_pct: null, five_hour_gap_pct: null });
  });
  test('no source is unreadable', () => {
    expect(readPacing(report({ source: 'none', reason: 'cache stale' }), preset, NOW)).toMatchObject({ status: 'unreadable', floor_pct: null, elapsed_h: null, target_pct: null, reason: 'cache stale' });
  });
  test('plan none and five-hour-only are no-weekly', () => {
    expect(readPacing(report({ plan: 'none' }), preset, NOW)).toMatchObject({ status: 'no-weekly', reason: 'no plan limits' });
    const five = readPacing(report({ windows: [{ name: 'five_hour', used_pct: 40, resets_at: NOW + HOUR }] }), preset, NOW);
    expect(five).toMatchObject({ status: 'no-weekly', five_hour_pct: 40 });
  });
  test('an invocation override moves both lines; the next call without it uses the defaults', () => {
    const r = report({ windows: [{ name: 'seven_day', used_pct: 50, resets_at: RESET }, { name: 'five_hour', used_pct: 10, resets_at: NOW + 2 * HOUR }] });
    const over = readPacing(r, applyOverrides(preset, { weekly_target_pct: 100, five_hour_target_pct: 95 }), NOW);
    expect(over).toMatchObject({ floor_pct: 57.14, target_pct: 100, five_hour_line_pct: 57, five_hour_target_pct: 95 });
    expect(readPacing(r, preset, NOW)).toMatchObject({ floor_pct: 51.43, five_hour_line_pct: 48 });
  });
});

describe('workersAtFloor autoscaling (parallelMax: null)', () => {
  test('autoscales past 4 from the smaller 5h/weekly gap when parallelMax is null', () => {
    // 1 h left on 5h window (240/300 min elapsed -> 64% line); used 10% -> gap 54 -> 7 workers; weekly gap 41.43 -> 276 workers.
    const reading = { seven_day: { used_percentage: 10, resets_at: RESET }, five_hour: { used_percentage: 10, resets_at: NOW + HOUR } };
    const auto = workersAtFloor(reading, NOW, budget, null, WEEK_LINE, preset);
    expect(auto).toMatchObject({ verdict: 'GO', workers: 7 });
    expect(auto.reasons[0]).toContain('; autoscaled)');

    const capped = workersAtFloor(reading, NOW, budget, 4, WEEK_LINE, preset);
    expect(capped).toMatchObject({ verdict: 'GO', workers: 4 });
    expect(capped.reasons[0]).toContain('capped at 4');
  });

  test('weekly-only plan autoscales from the weekly gap when parallelMax is null', () => {
    const auto = workersAtFloor(limits(40, null), NOW, budget, null, WEEK_LINE, preset);
    // weekGap = 11.43; floor(11.43 / 0.15) = 76
    expect(auto).toMatchObject({ verdict: 'GO', workers: 76 });
    expect(auto.reasons[0]).toContain('; autoscaled)');

    const capped = workersAtFloor(limits(40, null), NOW, budget, 4, WEEK_LINE, preset);
    expect(capped).toMatchObject({ verdict: 'GO', workers: 4 });
    expect(capped.reasons[0]).toContain('capped at 4');
  });
});
