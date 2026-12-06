import { describe, expect, test } from 'bun:test';
import { DEFAULT_FIVE_HOUR_TARGET_PCT, DEFAULT_WEEKLY_TARGET_PCT, WEEK_HOURS, computeFiveHourLine, computePaceFloor, lineReachesAt } from './pace-floor.ts';

const at = (month: number, day: number, hour = 0, minute = 0, second = 0): number => Date.UTC(2026, month - 1, day, hour, minute, second) / 1000;
const NOV = 11;
// Week reset Tue 2026-11-24 10:00Z: the week runs Tue 17 Nov 10:00Z to Tue 24 Nov 10:00Z.
const RESET = at(NOV, 24, 10);
const START = RESET - 7 * 86400;
const floor = (now: number, extra: Partial<Parameters<typeof computePaceFloor>[0]> = {}) =>
  computePaceFloor({ now, resetsAt: RESET, usedPct: 0, ...extra });

describe('computePaceFloor linear schedule', () => {
  test('defaults: 90 percent weekly over 168 hours, 80 percent for a 5-hour window', () => {
    expect(DEFAULT_WEEKLY_TARGET_PCT).toBe(90);
    expect(DEFAULT_FIVE_HOUR_TARGET_PCT).toBe(80);
    expect(WEEK_HOURS).toBe(168);
  });

  test('week start is 0, the reset is the target, the midpoint is half of it', () => {
    expect(floor(START)).toMatchObject({ elapsed_h: 0, floor_pct: 0, target_pct: 90 });
    expect(floor(RESET)).toMatchObject({ elapsed_h: 168, floor_pct: 90, target_pct: 90 });
    expect(floor(START + 84 * 3600)).toMatchObject({ elapsed_h: 84, floor_pct: 45 });
  });

  test('weeklyTargetPct scales the floor and is echoed as target_pct', () => {
    expect(floor(RESET, { weeklyTargetPct: 50 })).toMatchObject({ floor_pct: 50, target_pct: 50 });
    expect(floor(START + 84 * 3600, { weeklyTargetPct: 60 }).floor_pct).toBe(30);
  });

  test('weekend hours count: the floor strictly rises Sat 21 to Mon 23', () => {
    const values = [at(NOV, 21, 6), at(NOV, 21, 18), at(NOV, 22, 12), at(NOV, 23, 0)].map((n) => floor(n).floor_pct);
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeGreaterThan(values[i - 1]);
  });

  test('issue 1293 example: Wed 18 Nov 13:00Z of a Sat 21 Nov 20:00Z reset', () => {
    const resetsAt = at(NOV, 21, 20);
    expect(computePaceFloor({ now: at(NOV, 18, 13), resetsAt, usedPct: 54 })).toEqual({ floor_pct: 47.68, elapsed_h: 89, target_pct: 90, shortfall_pct: 0 });
  });

  test('now outside the week clamps to 0 before and the target after', () => {
    expect(floor(START - 5 * 86400)).toMatchObject({ elapsed_h: 0, floor_pct: 0 });
    expect(floor(RESET + 3 * 86400)).toMatchObject({ elapsed_h: 168, floor_pct: 90 });
  });

  test('shortfall is the floor minus the used percent, never negative', () => {
    expect(floor(START + 84 * 3600, { usedPct: 25 }).shortfall_pct).toBe(20);
    expect(floor(START + 84 * 3600, { usedPct: 70 }).shortfall_pct).toBe(0);
  });
});

describe('weekly line on the issue table (reset Wed 04:59Z)', () => {
  const reset = at(12, 9, 4, 59);
  const line = (hours: number) => computePaceFloor({ now: reset - (168 - hours) * 3600, resetsAt: reset, usedPct: 47 }).floor_pct;
  test.each([[0, 0], [24, 12.86], [72, 38.57], [107, 57.32], [144, 77.14], [167, 89.46]])('%i h elapsed is line %f', (hours, expected) => {
    expect(line(hours)).toBe(expected);
  });
});

describe('computeFiveHourLine', () => {
  const resetsAt = at(12, 6, 18);
  const lineAt = (hour: number, minute: number, usedPct = 0, targetPct?: number) =>
    computeFiveHourLine({ now: at(12, 6, hour, minute), resetsAt, usedPct, ...(targetPct === undefined ? {} : { targetPct }) });
  test.each([[13, 0, 0], [14, 15, 20], [15, 30, 40], [17, 0, 64], [17, 59, 79.73]])('%i:%i is line %f of 80', (h, m, expected) => {
    expect(lineAt(h, m).line_pct).toBe(expected);
  });
  test('gap, target echo and clamping outside the window', () => {
    expect(lineAt(15, 30, 30)).toMatchObject({ elapsed_min: 150, target_pct: 80, gap_pct: 10 });
    expect(lineAt(15, 30, 45).gap_pct).toBe(0);
    expect(lineAt(12, 0).line_pct).toBe(0);
    expect(lineAt(19, 0).line_pct).toBe(80);
    expect(lineAt(15, 30, 0, 100).line_pct).toBe(50);
  });
  test('a bad target throws', () => {
    expect(() => lineAt(15, 0, 0, 0)).toThrow('targetPct');
  });
});

describe('lineReachesAt', () => {
  test('the epoch second a line starting at windowStart over lengthS reaches a used share plus the gap', () => {
    expect(lineReachesAt({ windowStart: 1000, lengthSeconds: 168 * 3600, targetPct: 90, usedPct: 47, gapPct: 1 })).toBe(Math.ceil(1000 + (48 / 90) * 168 * 3600));
  });
});

describe('computePaceFloor input validation', () => {
  test.each([
    ['non-finite now', { now: Number.NaN }],
    ['non-finite resetsAt', { resetsAt: Number.POSITIVE_INFINITY }],
    ['usedPct above 100', { usedPct: 101 }],
    ['negative usedPct', { usedPct: -1 }],
    ['zero weeklyTargetPct', { weeklyTargetPct: 0 }],
    ['weeklyTargetPct above 100', { weeklyTargetPct: 101 }],
    ['NaN weeklyTargetPct', { weeklyTargetPct: Number.NaN }],
  ])('throws on %s', (_label, bad) => {
    expect(() => computePaceFloor({ now: RESET, resetsAt: RESET, usedPct: 0, ...bad })).toThrow(Error);
  });
});
