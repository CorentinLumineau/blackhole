import { describe, expect, test } from 'bun:test';
import { DEFAULT_CATCHUP, floorBudget, readPacing, workersAtFloor } from '../catchup.ts';
import type { RateLimits } from '../rate-limit-cache.ts';
import { DEFAULT_USAGE_BUDGET } from '../usage-budget.ts';
import { buildBudgetPanel, NOT_PROBED } from './budget.ts';
import { budgetRow, pacingRow } from './launch-budget-rows.ts';
import { gateCards, MAX_CONSEQUENCE_CHARS } from './launch-summary.ts';
import type { BudgetPanel } from './types.ts';

const NOW = Date.parse('2026-11-13T09:30:00.000Z') / 1000;
const HOUR = 3600;

const panel = (config: Record<string, unknown>, limits: RateLimits | null): BudgetPanel =>
  limits ? buildBudgetPanel({ limits, reason: null, ageSeconds: 0, now: NOW, config }) : { ...NOT_PROBED, reason: 'no --usage given' };

describe('the Budget row', () => {
  const on = (extra: Record<string, unknown> = {}) => ({ parallel_max: 3, usage_budget: { enabled: true, ...extra } });
  const usage = (five: number, week: number): RateLimits => ({
    five_hour: { used_percentage: five, resets_at: NOW + 2 * HOUR },
    seven_day: { used_percentage: week, resets_at: NOW + 48 * HOUR },
  });
  const cases: Array<{ name: string; config: Record<string, unknown>; usage: RateLimits | null; value: string[]; consequence: RegExp }> = [
    { name: 'sizing off (lines active)', config: { parallel_max: 3 }, usage: usage(40, 50), value: ['GO', '3 workers (parallel_max)'], consequence: /3 workers start now; spawning stops at 5h 85%, the campaign at weekly 95%\./ },
    { name: 'GO', config: on(), usage: usage(10, 20), value: ['GO', 'workers allowed'], consequence: /starts? now/ },
    { name: 'NO-SPAWN', config: on(), usage: usage(86, 20), value: ['NO-SPAWN', '0 workers allowed'], consequence: /No new worker/ },
    { name: 'STOP-WORKERS (reset time shown)', config: on(), usage: usage(91, 20), value: ['STOP-WORKERS', '0 workers allowed'], consequence: /Fri 13 Nov 11:30 UTC/ },
    { name: 'NO-NEW-STARTS', config: on(), usage: usage(10, 93), value: ['NO-NEW-STARTS'], consequence: /No new chain/ },
    { name: 'STOP-CAMPAIGN', config: on(), usage: usage(10, 95), value: ['STOP-CAMPAIGN'], consequence: /drains and stops/ },
    { name: 'usage null: not probed, parallel_max', config: on(), usage: null, value: ['not probed', '3 workers (parallel_max)'], consequence: /usage not probed.*up to 3 workers \(parallel_max\)/ },
    { name: 'invalid usage_budget: unavailable, never a throw', config: { parallel_max: 3, usage_budget: { enabled: 'yes' } }, usage: usage(10, 20), value: ['unavailable', '3 workers (parallel_max)'], consequence: /invalid/ },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const row = budgetRow(panel(c.config, c.usage), c.config);
      for (const part of c.value) expect(row.value).toContain(part);
      // The four stop thresholds are always carried.
      expect(row.value).toContain('stops 5h 85/90%');
      expect(row.value).toContain('weekly 92/95%');
      if (c.usage) {
        expect(row.value).toContain(`5h ${c.usage.five_hour?.used_percentage}%`);
        expect(row.value).toContain(`weekly ${c.usage.seven_day?.used_percentage}%`);
      }
      expect(row.consequence).toMatch(c.consequence);
      expect(row.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
    });
  }

  test('a run-context worker cap lowers the workers the row shows, and says why', () => {
    const off = { parallel_max: 3 };
    expect(budgetRow(NOT_PROBED, off, undefined, null, 1).value).toContain('1 worker (worktree cap; parallel_max 3)');
    const go = budgetRow(panel(on(), usage(10, 20)), on(), undefined, null, 1);
    expect(go.value).toContain('1 worker allowed (worktree cap)');
    expect(budgetRow(NOT_PROBED, off).value).toContain('3 workers (parallel_max)');
  });

  test('a weekly-only plan drops the 5-hour stop from the GO line and the row', () => {
    const weeklyOnly = panel(on(), { seven_day: { used_percentage: 20, resets_at: NOW + 48 * HOUR } });
    expect(weeklyOnly.windows).toEqual(['seven_day']);
    const row = budgetRow(weeklyOnly, on());
    expect(row.value).toStartWith('GO · weekly 20%');
    expect(row.value).toContain('stops weekly 92/95%');
    expect(row.value).not.toContain('5h');
    expect(row.consequence).toMatch(/starts? now; the campaign stops at weekly 95%\.$/);
    expect(row.consequence).not.toContain('spawning stops at 5h');
    // With both windows the 5-hour stop stays on the line.
    expect(budgetRow(panel(on(), usage(10, 20)), on()).consequence).toContain('spawning stops at 5h 85%');
  });

  test('a configured weekly-only plan reads weekly-only before any reading, and keeps the not-probed reason', () => {
    const config = on({ windows: ['seven_day'] });
    const row = budgetRow({ ...NOT_PROBED, reason: 'cursor: no readable usage source' }, config);
    expect(row.value).toContain('not probed: cursor: no readable usage source');
    expect(row.value).toContain('stops weekly 92/95%');
    expect(row.value).not.toContain('5h');
  });

  test('PACE-WAIT names the wait for the weekly target', () => {
    const config = on({ weekly: { target_at_reset: 50 } });
    const b = panel(config, { five_hour: { used_percentage: 10, resets_at: NOW + HOUR }, seven_day: { used_percentage: 20, resets_at: NOW + 160 * HOUR } });
    expect(b.verdict).toBe('PACE-WAIT');
    const row = budgetRow(b, config);
    expect(row.value).toContain('target 50% at weekly reset');
    expect(row.consequence).toBe('The campaign waits until a worker fits the pace that lands on the weekly target at the reset.');
  });

  test('with sizing off, the Budget row omits the weekly target since weekly pacing is inactive', () => {
    const config = { parallel_max: 3, usage_budget: { enabled: false, weekly: { target_at_reset: 80 } } };
    const row = budgetRow(panel(config, usage(10, 20)), config);
    expect(row.value).not.toContain('target 80% at weekly reset');
  });

  test('a flat weekly reading says there is no weekly trend yet', () => {
    const row = budgetRow(panel(on(), usage(10, 0)), on());
    expect(row.value).toContain('no weekly trend yet');
    expect(row.value).not.toContain('forecast ');
  });

  test('a weekly window gives a forecast; without one the row says so', () => {
    // 50% used with 3.5 of 7 days left: 0.6%/h, the 95% stop about 75.6h out (Mon 16 Nov 13:06 UTC).
    const week = { used_percentage: 50, resets_at: NOW + 84 * HOUR };
    const withForecast = budgetRow(panel(on(), { five_hour: { used_percentage: 10, resets_at: NOW + HOUR }, seven_day: week }), on());
    expect(withForecast.value).toContain('forecast 0.6%/h, weekly stop Mon 16 Nov 13:06 UTC');
    const noWeek = budgetRow(panel(on(), { five_hour: { used_percentage: 10, resets_at: NOW + HOUR } }), on());
    expect(noWeek.value).toContain('no forecast yet');
  });
});

describe('the Budget row without a usage limit', () => {
  const usage: RateLimits = { five_hour: { used_percentage: 10, resets_at: NOW + 2 * HOUR }, seven_day: { used_percentage: 20, resets_at: NOW + 48 * HOUR } };
  const budgetCard = (config: Record<string, unknown>, limits: RateLimits | null) => {
    const row = budgetRow(panel(config, limits), config);
    const q = gateCards([row], { printOnly: false })[0].questions[0];
    return { row, q };
  };
  const limitless = [
    { name: 'invalid usage_budget', config: { parallel_max: 3, usage_budget: { enabled: 'yes' } }, limits: usage, reason: /usage_budget is invalid/ },
    { name: 'enabled but not probed', config: { parallel_max: 3, usage_budget: { enabled: true } }, limits: null, reason: /usage not probed/ },
    { name: 'absent usage_budget and not probed', config: { parallel_max: 3 }, limits: null, reason: /usage not probed/ },
  ];
  for (const c of limitless) {
    test(`${c.name}: the consequence opens with "No usage limit:" and keeps the reason and worker count`, () => {
      const { row, q } = budgetCard(c.config, c.limits);
      expect(row.consequence).toStartWith('No usage limit:');
      expect(row.consequence).toMatch(c.reason);
      expect(row.consequence).toMatch(/up to 3 workers \(parallel_max\)/);
      expect(row.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
      expect(q.question).toStartWith('Budget: No usage limit:');
    });
    test(`${c.name}: Set usage caps comes first and Run with no limit is a labelled choice, never Accept`, () => {
      const { q } = budgetCard(c.config, c.limits);
      expect(q.options.map((o) => o.label)).toEqual(['Set usage caps', 'Run with no limit']);
      for (const o of q.options) expect(o.description.length).toBeGreaterThan(0);
    });
  }
  test('a probed reading with no current window enforces nothing and reads as no limit', () => {
    const config = { parallel_max: 3, usage_budget: { enabled: true } };
    const b = panel(config, {});
    expect(b.verdict).toBe('unavailable');
    const { row, q } = budgetCard(config, {});
    expect(row.consequence).toStartWith('No usage limit: no current usage window');
    expect(row.consequence).toMatch(/up to 3 workers \(parallel_max\)/);
    expect(q.options.map((o) => o.label)).toEqual(['Set usage caps', 'Run with no limit']);
  });
  test('Run with no limit says it leaves usage_budget as it is', () => {
    const { q } = budgetCard({ parallel_max: 3 }, null);
    expect(q.options[1].description).toContain('as it is');
    expect(q.options[1].description).not.toContain('pacing off');
  });
  test('a probed reading with enabled: false still enforces the stop lines and stays Accept / Adjust (ADR-148)', () => {
    const { row, q } = budgetCard({ parallel_max: 3 }, usage);
    expect(row.consequence).not.toContain('No usage limit');
    expect(row.consequence).toContain('spawning stops at 5h 85%, the campaign at weekly 95%');
    expect(q.options.map((o) => o.label)).toEqual(['Accept', 'Adjust']);
  });
  test('a limit that is enforced stays Accept / Adjust', () => {
    const config = { parallel_max: 3, usage_budget: { enabled: true } };
    for (const l of [usage, { ...usage, five_hour: { used_percentage: 86, resets_at: NOW + 2 * HOUR } }, { ...usage, five_hour: { used_percentage: 91, resets_at: NOW + 2 * HOUR } }]) {
      const { row, q } = budgetCard(config, l);
      expect(row.consequence).not.toContain('No usage limit');
      expect(q.options.map((o) => o.label)).toEqual(['Accept', 'Adjust']);
    }
  });
  test('the Adjust text names the usage caps', () => {
    const q = gateCards([budgetRow(panel({ parallel_max: 3, usage_budget: { enabled: true } }, usage), { parallel_max: 3, usage_budget: { enabled: true } })], { printOnly: false })[0].questions[0];
    expect(q.options[1].description).toContain('usage caps');
  });
  test('catchup Budget is never "No usage limit"', () => {
    const row = budgetRow({ ...NOT_PROBED }, { parallel_max: 3 }, DEFAULT_USAGE_BUDGET);
    expect(row.consequence).not.toContain('No usage limit');
    expect(row.options).toBeUndefined();
  });

  test('catchup pinned floor reports STOP-CAMPAIGN while an unpinned rising floor reports PACE-WAIT (#3814)', () => {
    const config = { catchup: { weekly_target_pct: 90 } };
    const limits: RateLimits = { seven_day: { used_percentage: 40, resets_at: NOW + 100 * HOUR } };
    const budget = floorBudget(DEFAULT_USAGE_BUDGET, DEFAULT_CATCHUP, 40);

    const pinnedPanel = buildBudgetPanel({
      limits,
      reason: null,
      ageSeconds: 0,
      now: NOW,
      config,
      budget,
      catchup: { floor: 40, preset: DEFAULT_CATCHUP, parallelMax: null, pinned: true },
    });
    expect(pinnedPanel.verdict).toBe('STOP-CAMPAIGN');
    const pinnedRow = budgetRow(pinnedPanel, config, budget);
    expect(pinnedRow.value).toStartWith('STOP-CAMPAIGN ·');
    expect(pinnedRow.consequence).toContain('drains and stops');

    for (const pinned of [false, undefined] as const) {
      const risingPanel = buildBudgetPanel({
        limits,
        reason: null,
        ageSeconds: 0,
        now: NOW,
        config,
        budget,
        catchup: { floor: 40, preset: DEFAULT_CATCHUP, parallelMax: null, ...(pinned === undefined ? {} : { pinned }) },
      });
      expect(risingPanel.verdict).toBe('PACE-WAIT');
      expect(budgetRow(risingPanel, config, budget).value).toStartWith('PACE-WAIT ·');
    }
  });

  test('STOP-CAMPAIGN below the line says that no worker fits under it', () => {
    const stopped = (weekly: number): BudgetPanel => ({ ...NOT_PROBED, probed: true, reason: null, verdict: 'STOP-CAMPAIGN', workers_allowed: 0, weekly_pct: weekly, windows: ['seven_day'] });
    const budget = floorBudget(DEFAULT_USAGE_BUDGET, DEFAULT_CATCHUP, 40);
    const text = (weekly: number, pinned?: boolean) => budgetRow(stopped(weekly), {}, budget, null, null, pinned).consequence;
    expect(text(39.5, true)).toBe('The campaign drains and stops: weekly usage is 39.5% and no worker fits under the pinned 40% line.');
    expect(text(39.5)).toBe('The campaign drains and stops: weekly usage is 39.5% and no worker fits under the 40% line.');
    expect(text(40, true)).toBe('The campaign drains and stops: weekly usage is at or past 40%.');
  });
});

describe('the Pacing row of a catchup', () => {
  test('a pinned floor makes the Pacing row stop at the line, never wait for it to rise', () => {
    const consequence = (weekly: number, fiveHour: number | null, pinned: boolean) => {
      const windows = [
        { name: 'seven_day', used_pct: weekly, resets_at: NOW + 100 * HOUR },
        ...(fiveHour === null ? [] : [{ name: 'five_hour', used_pct: fiveHour, resets_at: NOW + HOUR }]),
      ];
      const report = { plan: 'max', windows, extra_usage: null, source: 'usage-file', provider: 'usage-file', read_at: NOW, reason: null } as Parameters<typeof readPacing>[0];
      return pacingRow({ preset: DEFAULT_CATCHUP, floorPct: 40, pacing: readPacing(report, DEFAULT_CATCHUP, NOW), budget: floorBudget(DEFAULT_USAGE_BUDGET, DEFAULT_CATCHUP, 40), pinned }).consequence;
    };
    const stops = 'The catchup stops at the pinned 40% line: no worker fits under it, and it never rises.';
    for (const weekly of [39.5, 40, 45]) expect(consequence(weekly, null, true)).toBe(stops);
    expect(consequence(40, 100, true)).toBe(stops);
    expect(consequence(30, null, true)).toContain('Spends up to 10 weekly points on backlog work, then stops at the pinned 40% line');
    expect(consequence(30, 100, true)).toBe('Usage leaves no room under the five-hour line: the catchup waits for that one, then stops at the pinned 40% line.');
    for (const five of [null, 100]) expect(consequence(30, five, true).length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
    expect(consequence(40, null, false)).toContain('waits for the line to rise');
    expect(consequence(39.5, null, false)).toContain('then waits at the line');
  });

  test('a pinned floor asks for the room the gate asks for, not for the rounded gap', () => {
    const preset = { ...DEFAULT_CATCHUP, five_hour_target_pct: 100 };
    const read = (floor: number, weekly: number, fiveHour?: { used: number; resetsAt: number }) => {
      const windows = [
        { name: 'seven_day', used_pct: weekly, resets_at: NOW + 100 * HOUR },
        ...(fiveHour ? [{ name: 'five_hour', used_pct: fiveHour.used, resets_at: fiveHour.resetsAt }] : []),
      ];
      const report = { plan: 'max', windows, extra_usage: null, source: 'usage-file', provider: 'usage-file', read_at: NOW, reason: null } as Parameters<typeof readPacing>[0];
      const budget = floorBudget(DEFAULT_USAGE_BUDGET, preset, floor);
      const limits = Object.fromEntries(windows.map((w) => [w.name, { used_percentage: w.used_pct, resets_at: w.resets_at }])) as Parameters<typeof workersAtFloor>[0];
      return {
        verdict: workersAtFloor(limits, NOW, DEFAULT_USAGE_BUDGET, null, floor, preset, {}, null, true).verdict,
        text: pacingRow({ preset, floorPct: floor, pacing: readPacing(report, preset, NOW), budget, pinned: true }).consequence,
      };
    };
    // Each gap rounds to one point and is just under it.
    for (const [floor, weekly] of [[16.4, 15.4], [64.1, 63.1], [40, 39.004]]) {
      const { verdict, text } = read(floor, weekly);
      expect(verdict).toBe('STOP-CAMPAIGN');
      expect(text).toStartWith(`The catchup stops at the pinned ${floor}% line`);
    }
    const five = read(40, 30, { used: 15.4, resetsAt: NOW + 5 * HOUR - 2952 });
    expect(five.verdict).toBe('PACE-WAIT');
    expect(five.text).toStartWith('Usage leaves no room under the five-hour line');
    expect(read(40, 39)).toEqual({ verdict: 'GO', text: expect.stringContaining('Spends up to 1 weekly points') });
  });
});
