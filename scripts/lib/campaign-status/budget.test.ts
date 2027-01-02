import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { budgetRows, buildBudgetPanel, NOT_PROBED, parallelMaxOf, readBudgetPanel, withoutHome } from './budget.ts';
import { appendUsageReading } from '../usage-history.ts';
import { formatDashboard } from './dashboard.ts';
import { buildStatusData } from './data.ts';
import { fixtureReport } from './data-fixture.ts';
import { renderStatusHtml } from './html.ts';

const NOW = 1_800_000_000; // 2027-01-15T08:00:00Z
const HOUR = 3600;
const WEEK = 7 * 24 * HOUR;
const enabled = (weekly: Record<string, unknown> = {}) => ({ parallel_max: 4, usage_budget: { enabled: true, weekly } });
const lines = (panel: ReturnType<typeof buildBudgetPanel>): string[] => budgetRows(panel).map((r) => `${r.key}: ${r.value}`);

describe('buildBudgetPanel', () => {
  it('weekly only (no five_hour window): no 5-hour row, weekly %, reset, workers and a forecast', () => {
    // Half the week gone at 48%: 48/84 = 0.5714 %/h, so 92% lands 77h out (before the reset, 84h out) and 95% lands 82.25h out (before the reset too).
    // At 47% over 84h (0.5595 %/h): 92% lands 80.43h out (before the reset), 95% lands 85.79h out (after the reset).
    const limits = { seven_day: { used_percentage: 47, resets_at: NOW + WEEK / 2 } };
    const panel = buildBudgetPanel({ limits, reason: null, ageSeconds: 120, now: NOW, config: enabled() });
    expect(panel.probed).toBe(true);
    expect(panel.five_hour_pct).toBeNull();
    expect(panel.weekly_pct).toBe(47);
    expect(panel.resets_at).toBe(new Date((NOW + WEEK / 2) * 1000).toISOString());
    // No target, no five_hour window: the weekly lines gate and parallel_max caps the round.
    expect(panel.verdict).toBe('GO');
    expect(panel.workers_allowed).toBe(4);
    expect(panel.windows).toEqual(['seven_day']);
    expect(panel.forecast?.pct_per_hour).toBeCloseTo(47 / 84, 6);
    expect(panel.forecast?.reaches.map((r) => [r.pct, r.at !== null])).toEqual([[92, true], [95, false]]);
    const text = lines(panel);
    expect(text.some((l) => l.startsWith('5-hour'))).toBe(false);
    expect(text).toContain('Weekly: 47% · resets Mon 18 Jan 20:00 UTC');
    expect(text).toContain('Forecast: weekly 95% not reached before the reset (0.56%/h)');
    expect(text.find((l) => l.startsWith('Forecast'))).toMatch(/^Forecast: weekly 92% reached around \w{3} \d{2} \w{3} \d{2}:\d{2} UTC \(0\.56%\/h\)$/);
    expect(text).toContain('Usage reading: 2 min old');
    expect(text).toContain('Usage windows: weekly (rate-limit-cache)');
  });

  it('weekly target: the weekly leg sizes the round and both lines collapse to one forecast row', () => {
    const limits = { seven_day: { used_percentage: 20, resets_at: NOW + 72 * HOUR } };
    const panel = buildBudgetPanel({ limits, reason: null, ageSeconds: 5, now: NOW, config: enabled({ target_at_reset: 90 }) });
    // (90-20)/72 = 0.972 %/h; (0.972-0.1)/0.15 = 5.8 -> 5, clamped to parallel_max 4.
    expect(panel.verdict).toBe('GO');
    expect(panel.workers_allowed).toBe(4);
    // 20% over 96h is 0.21%/h: 90% is not reached before the reset; both lines equal the target, so one row.
    expect(panel.forecast?.reaches).toEqual([{ pct: 90, at: null }]);
    expect(lines(panel)).toContain('Workers allowed: 4 (GO: 5 workers fit the weekly pace to 90% at reset)');
    expect(lines(panel).find((l) => l.startsWith('Forecast'))).toBe('Forecast: weekly 90% not reached before the reset (0.21%/h)');
  });

  it('both windows: the 5-hour row is shown with its reset', () => {
    const limits = { five_hour: { used_percentage: 30, resets_at: NOW + 2 * HOUR }, seven_day: { used_percentage: 10, resets_at: NOW + 100 * HOUR } };
    const panel = buildBudgetPanel({ limits, reason: null, ageSeconds: 0, now: NOW, config: enabled() });
    expect(panel.five_hour_pct).toBe(30);
    expect(lines(panel)).toContain('5-hour: 30% · resets Fri 15 Jan 10:00 UTC');
    expect(lines(panel)).toContain('Usage windows: 5-hour, weekly (rate-limit-cache)');
    expect(panel.verdict).toBe('GO');
  });

  it('usage_budget disabled / omitted: stop lines stay on, below them returns GO with parallel_max', () => {
    const limits = { seven_day: { used_percentage: 10, resets_at: NOW + 100 * HOUR } };
    const panel = buildBudgetPanel({ limits, reason: null, ageSeconds: 0, now: NOW, config: { parallel_max: 3 } });
    expect(panel).toMatchObject({ probed: true, weekly_pct: 10, verdict: 'GO', workers_allowed: 3 });
    const stopped = buildBudgetPanel({ limits: { seven_day: { used_percentage: 95, resets_at: NOW + 100 * HOUR } }, reason: null, ageSeconds: 0, now: NOW, config: { parallel_max: 3 } });
    expect(stopped).toMatchObject({ probed: true, weekly_pct: 95, verdict: 'STOP-CAMPAIGN', workers_allowed: 0 });
  });

  it('an invalid usage_budget block does not crash the page', () => {
    const limits = { seven_day: { used_percentage: 10, resets_at: NOW + 100 * HOUR } };
    const panel = buildBudgetPanel({ limits, reason: null, ageSeconds: 0, now: NOW, config: { usage_budget: { enabled: 'yes' } } });
    expect(panel.verdict).toBe('unavailable');
    expect(panel.verdict_reasons[0]).toMatch(/^usage_budget config invalid: usage_budget\.enabled must be a boolean/);
  });

  it('no usage record: "usage not probed" with the reason, every number null', () => {
    const panel = buildBudgetPanel({ limits: null, reason: 'no rate-limit cache at /x', ageSeconds: null, now: NOW, config: enabled() });
    expect(panel).toEqual({ ...NOT_PROBED, reason: 'no rate-limit cache at /x' });
    expect(lines(panel)).toEqual(['Usage: usage not probed — no rate-limit cache at /x', 'Pace: unknown — no usage reading']);
  });

  it('names a path in the home directory without the user, on the report and on the page', () => {
    const home = path.join(path.sep, 'home', 'ada');
    const cache = (user: string): string => path.join(path.sep, 'home', user, '.claude', 'cache', 'rate-limits.json');
    const at = (user: string) => buildBudgetPanel({ limits: null, reason: `no rate-limit cache at ${cache(user)}`, ageSeconds: null, now: NOW, config: enabled(), home });
    const shown = `no rate-limit cache at ${path.join('~', '.claude', 'cache', 'rate-limits.json')}`;
    expect(lines(at('ada'))[0]).toBe(`Usage: usage not probed — ${shown}`);

    const page = renderStatusHtml({ ...fixtureReport(), budget: at('ada') });
    expect(page).toContain(shown);
    expect(page).not.toContain(home);
    // Another directory whose name only starts like the home directory keeps its own path.
    expect(at('adam').reason).toBe(`no rate-limit cache at ${cache('adam')}`);
  });

  it('reads a home with a separator at its end, and leaves a home at the root alone', () => {
    const home = path.join(path.sep, 'home', 'ada');
    const file = path.join(home, 'x.json');
    expect(withoutHome(file, `${home}${path.sep}`)).toBe(path.join('~', 'x.json'));
    expect(withoutHome(file, path.sep)).toBe(file);
  });

  it('leaves out the home directory of the process when none is given', () => {
    const cache = path.join(os.homedir(), '.claude', 'cache', 'rate-limits.json');
    const panel = buildBudgetPanel({ limits: null, reason: `no rate-limit cache at ${cache}`, ageSeconds: null, now: NOW, config: enabled() });
    expect(panel.reason).toBe(`no rate-limit cache at ${path.join('~', '.claude', 'cache', 'rate-limits.json')}`);
  });
});

describe('a stale reading', () => {
  // The cache was written 4h 15m ago (Fri 15 Jan 03:45 UTC); the weekly window is half gone, so a 45% target's line is at 22.5% now.
  const STALE_AGE = 4 * HOUR + 15 * 60;
  const staleLimits = { seven_day: { used_percentage: 21, resets_at: NOW + WEEK / 2 } };

  it('shows the last weekly reading with its age and the target line for now, still not probed', () => {
    const panel = buildBudgetPanel({
      limits: null,
      reason: 'rate-limit cache stale (15300s > 600s)',
      ageSeconds: STALE_AGE,
      now: NOW,
      config: enabled({ target_at_reset: 45 }),
      stale: { limits: staleLimits, ageSeconds: STALE_AGE },
    });
    // Gating is unchanged: a stale reading is still not probed, with no verdict.
    expect(panel.probed).toBe(false);
    expect(panel.verdict).toBeNull();
    expect(panel.workers_allowed).toBeNull();
    expect(panel.stale).toEqual({ weekly_pct: 21, read_at: new Date((NOW - STALE_AGE) * 1000).toISOString(), age_seconds: STALE_AGE, target_line_pct: 22.5 });
    expect(lines(panel)).toEqual([
      'Usage: weekly 21% at Fri 15 Jan 03:45 UTC, 4h 15m old (stale); target line 22.5% now',
      'Weekly target: 45% at the weekly reset',
      'Pace: unknown — fewer than 2 weekly readings in this window',
    ]);
  });

  it('without a weekly target there is no target line', () => {
    const panel = buildBudgetPanel({ limits: null, reason: 'stale', ageSeconds: 700, now: NOW, config: enabled(), stale: { limits: staleLimits, ageSeconds: 700 } });
    expect(panel.stale?.target_line_pct).toBeNull();
    expect(lines(panel)).toEqual(['Usage: weekly 21% at Fri 15 Jan 07:48 UTC, 12m old (stale)', 'Pace: unknown — no weekly target_at_reset']);
  });

  it('a stale reading with no current weekly window falls back to "usage not probed"', () => {
    const fiveOnly = { five_hour: { used_percentage: 30, resets_at: NOW + HOUR } };
    const panel = buildBudgetPanel({ limits: null, reason: 'stale', ageSeconds: 700, now: NOW, config: enabled(), stale: { limits: fiveOnly, ageSeconds: 700 } });
    expect(panel.stale).toBeNull();
    expect(lines(panel)).toEqual(['Usage: usage not probed — stale', 'Pace: unknown — no usage reading']);
  });
});

describe('readBudgetPanel', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-panel-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reads the rate-limit cache the config names, with its age', () => {
    const cache = path.join(dir, 'rate-limits.json');
    fs.writeFileSync(cache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 21, resets_at: NOW + 50 * HOUR } } }));
    fs.utimesSync(cache, NOW - 90, NOW - 90);
    const panel = readBudgetPanel({ resource_policy: { pace: { cache_path: cache } } }, 'claude', NOW);
    expect(panel).toMatchObject({ probed: true, weekly_pct: 21, five_hour_pct: null, age_seconds: 90 });
  });

  it('no cache file: not probed', () => {
    const cache = path.join(dir, 'missing.json');
    const panel = readBudgetPanel({ resource_policy: { pace: { cache_path: cache } } }, 'claude', NOW);
    expect(panel.probed).toBe(false);
    // The system's temporary directory can lie in the home directory.
    const shown = withoutHome(`no rate-limit cache at ${cache}`);
    expect(panel.reason).toBe(shown);
    expect(panel.stale).toBeNull();
    expect(lines(panel)).toEqual([`Usage: usage not probed — ${shown}`, 'Pace: unknown — no usage reading']);
  });

  it('a cache past max_age_seconds: not probed, with the last reading and its age', () => {
    const cache = path.join(dir, 'rate-limits.json');
    fs.writeFileSync(cache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 21, resets_at: NOW + WEEK / 2 } } }));
    fs.utimesSync(cache, NOW - 15_300, NOW - 15_300);
    const panel = readBudgetPanel({ resource_policy: { pace: { cache_path: cache } }, usage_budget: { weekly: { target_at_reset: 45 } } }, 'claude', NOW);
    expect(panel.probed).toBe(false);
    expect(panel.reason).toBe('rate-limit cache stale (15300s > 600s)');
    expect(panel.stale).toMatchObject({ weekly_pct: 21, age_seconds: 15_300, target_line_pct: 22.5 });
    expect(lines(panel)[0]).toBe('Usage: weekly 21% at Fri 15 Jan 03:45 UTC, 4h 15m old (stale); target line 22.5% now');
  });

  it('a stale cache from another weekly window is not shown as this campaign\'s last reading', () => {
    const cache = path.join(dir, 'rate-limits.json');
    fs.writeFileSync(cache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 21, resets_at: NOW + WEEK / 2 } } }));
    fs.utimesSync(cache, NOW - 15_300, NOW - 15_300);
    const historyPath = path.join(dir, 'usage-history.jsonl');
    appendUsageReading(historyPath, { observed_at: NOW - 600, used_percentage: 34, resets_at: NOW + WEEK / 2 + 19 * HOUR });
    const panel = readBudgetPanel({ resource_policy: { pace: { cache_path: cache } } }, 'claude', NOW, historyPath);
    expect(panel.probed).toBe(false);
    expect(panel.stale).toBeNull();
  });

  it('keeps the stale weekly reading and target line when observed_at is older than mtime (#3801)', () => {
    const cache = path.join(dir, 'rate-limits.json');
    fs.writeFileSync(
      cache,
      JSON.stringify({
        rate_limits: { seven_day: { used_percentage: 21, resets_at: NOW + WEEK / 2 } },
        source: 'rate_limit_event',
        observed_at: NOW - 700,
      }),
    );
    fs.utimesSync(cache, NOW, NOW);
    const panel = readBudgetPanel(
      { resource_policy: { pace: { cache_path: cache } }, usage_budget: { weekly: { target_at_reset: 45 } } },
      'claude',
      NOW,
    );
    expect(panel.probed).toBe(false);
    expect(panel.reason).toBe('rate-limit cache stale (700s > 600s)');
    expect(panel.stale).toEqual({
      weekly_pct: 21,
      read_at: new Date((NOW - 700) * 1000).toISOString(),
      age_seconds: 700,
      target_line_pct: 22.5,
    });
    expect(lines(panel)[0]).toBe('Usage: weekly 21% at Fri 15 Jan 07:48 UTC, 12m old (stale); target line 22.5% now');
  });

  it('uses observed_at for ageSeconds so a sole history entry is deduplicated instead of fabricating ACCELERATE (#3801)', () => {
    const cache = path.join(dir, 'rate-limits.json');
    const reset = NOW + WEEK / 2;
    fs.writeFileSync(
      cache,
      JSON.stringify({
        rate_limits: { seven_day: { used_percentage: 36, resets_at: reset } },
        source: 'rate_limit_event',
        observed_at: NOW - 300,
      }),
    );
    fs.utimesSync(cache, NOW, NOW);
    const historyPath = path.join(dir, 'usage-history.jsonl');
    appendUsageReading(historyPath, { observed_at: NOW - 300, used_percentage: 36, resets_at: reset });
    const panel = readBudgetPanel(
      { resource_policy: { pace: { cache_path: cache } }, usage_budget: { weekly: { target_at_reset: 100 } } },
      'claude',
      NOW,
      historyPath,
    );
    expect(panel.probed).toBe(true);
    expect(panel.age_seconds).toBe(300);
    expect(panel.pace.verdict).toBe('unknown');
    expect(panel.pace.recent_pct_per_hour).toBeNull();
    expect(panel.pace.reason).toBe('fewer than 2 weekly readings in this window');
  });

  it('falls back to file mtime when observed_at is absent for both fresh and stale caches (#3801)', () => {
    const reset = NOW + WEEK / 2;
    const freshCache = path.join(dir, 'fresh-no-observed-at.json');
    fs.writeFileSync(freshCache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 36, resets_at: reset } } }));
    fs.utimesSync(freshCache, NOW - 180, NOW - 180);
    const historyPath = path.join(dir, 'usage-history.jsonl');
    appendUsageReading(historyPath, { observed_at: NOW - 180, used_percentage: 36, resets_at: reset });
    const fresh = readBudgetPanel(
      { resource_policy: { pace: { cache_path: freshCache } }, usage_budget: { weekly: { target_at_reset: 100 } } },
      'claude',
      NOW,
      historyPath,
    );
    expect(fresh.probed).toBe(true);
    expect(fresh.age_seconds).toBe(180);
    expect(fresh.pace.verdict).toBe('unknown');

    const staleCache = path.join(dir, 'stale-no-observed-at.json');
    fs.writeFileSync(staleCache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 21, resets_at: reset } } }));
    fs.utimesSync(staleCache, NOW - 900, NOW - 900);
    const stale = readBudgetPanel(
      { resource_policy: { pace: { cache_path: staleCache } }, usage_budget: { weekly: { target_at_reset: 45 } } },
      'claude',
      NOW,
    );
    expect(stale.probed).toBe(false);
    expect(stale.stale).toEqual({
      weekly_pct: 21,
      read_at: new Date((NOW - 900) * 1000).toISOString(),
      age_seconds: 900,
      target_line_pct: 22.5,
    });
  });

  it('cursor: not probed, with the reason no usage source is readable there', () => {
    const cache = path.join(dir, 'rate-limits.json');
    fs.writeFileSync(cache, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 21, resets_at: NOW + 50 * HOUR } } }));
    fs.utimesSync(cache, NOW, NOW);
    const panel = readBudgetPanel({ resource_policy: { pace: { cache_path: cache } } }, 'cursor', NOW);
    expect(panel.probed).toBe(false);
    expect(panel.reason).toContain('cursor: no readable usage source');
  });
});

describe('the weekly target', () => {
  it('a configured target_at_reset is a row after the weekly one, probed or not', () => {
    const config = enabled({ target_at_reset: 70 });
    const limits = { seven_day: { used_percentage: 40, resets_at: NOW + WEEK / 2 } };
    const probed = buildBudgetPanel({ limits, reason: null, ageSeconds: 0, now: NOW, config });
    expect(probed.target_at_reset).toBe(70);
    const text = lines(probed);
    expect(text.indexOf('Weekly target: 70% at the weekly reset')).toBe(text.findIndex((l) => l.startsWith('Weekly:')) + 1);
    const unprobed = buildBudgetPanel({ limits: null, reason: 'no cache', ageSeconds: null, now: NOW, config });
    expect(lines(unprobed)).toEqual(['Usage: usage not probed — no cache', 'Weekly target: 70% at the weekly reset', 'Pace: unknown — no usage reading']);
  });

  it('no target, or an invalid usage_budget, shows no target row', () => {
    for (const config of [enabled(), { usage_budget: { weekly: { target_at_reset: 'high' } } }]) {
      const panel = buildBudgetPanel({ limits: null, reason: null, ageSeconds: null, now: NOW, config });
      expect(panel.target_at_reset).toBeNull();
      expect(lines(panel).some((l) => l.startsWith('Weekly target'))).toBe(false);
    }
  });
});

describe('the budget panel on every surface', () => {
  const probed = buildBudgetPanel({
    limits: { seven_day: { used_percentage: 47, resets_at: NOW + WEEK / 2 } },
    reason: null,
    ageSeconds: 60,
    now: NOW,
    config: enabled(),
  });

  // The panel's last data row is not about usage: `data.test.ts` covers it.
  const ratioRow = { key: 'Issues per merged PR (7 days)', value: 'not read (merged pull requests not read)' };

  it('a report built without a usage record says "usage not probed"', () => {
    const report = fixtureReport();
    expect(report.budget).toEqual(NOT_PROBED);
    expect(renderStatusHtml(report)).toContain('usage not probed');
    expect(buildStatusData(report).budget).toEqual([
      { key: 'Usage', value: `usage not probed — ${NOT_PROBED.reason}` },
      { key: 'Pace', value: 'unknown — no usage reading' },
      ratioRow,
    ]);
  });

  it('text dashboard, --html and the data rows carry the same lines', () => {
    const report = { ...fixtureReport(), budget: probed };
    const text = formatDashboard({ checkpoint: {}, queue: { issues: {} }, ledger: {}, forge: { openIssues: 0, openPrs: 0, ok: true }, view: report });
    expect(text).toContain('### Usage budget');
    expect(text).toContain('- **Weekly:** 47% · resets Mon 18 Jan 20:00 UTC');
    expect(text).toMatch(/- \*\*Forecast:\*\* weekly 92% reached around /);
    const html = renderStatusHtml(report);
    expect(html).toContain('Usage budget');
    expect(html).toContain('Weekly: 47% · resets Mon 18 Jan 20:00 UTC');
    expect(buildStatusData(report).budget).toEqual([...budgetRows(probed), ratioRow]);
  });
});

describe('the pace row (issue #1261)', () => {
  // The 2026-11-17 run: 21% at 05:54Z, 36% at 10:14Z, weekly reset Sat 21 Nov 20:00Z, target 100.
  const RESET = 1_795_291_200;
  const T1 = Date.parse('2026-11-17T05:54:00Z') / 1000;
  const T2 = Date.parse('2026-11-17T10:14:00Z') / 1000;
  const config = enabled({ target_at_reset: 100 });
  const history = [{ observed_at: T1, used_percentage: 21, resets_at: RESET }];
  const reading = { seven_day: { used_percentage: 36, resets_at: RESET } };
  const REAL_ROW = 'Pace: DECELERATE — 3.5%/h now vs 0.6%/h needed; 12 points over the line';

  it('a probed reading plus the history gives the verdict, rates and distance from the line', () => {
    const panel = buildBudgetPanel({ limits: reading, reason: null, ageSeconds: 0, now: T2, config, history });
    expect(panel.pace.verdict).toBe('decelerate');
    expect(lines(panel)).toContain(REAL_ROW);
    // Right after the target row.
    const text = lines(panel);
    expect(text.indexOf(REAL_ROW)).toBe(text.indexOf('Weekly target: 100% at the weekly reset') + 1);
  });

  it('is shown for a stale reading too, measured from the reading time', () => {
    const later = T2 + 4 * HOUR;
    const panel = buildBudgetPanel({ limits: null, reason: 'stale', ageSeconds: 4 * HOUR, now: later, config, history, stale: { limits: reading, ageSeconds: 4 * HOUR } });
    expect(panel.probed).toBe(false);
    expect(panel.pace.verdict).toBe('decelerate');
    expect(lines(panel).find((l) => l.startsWith('Pace:'))).toMatch(/^Pace: DECELERATE — 3\.5%\/h now vs 0\.6%\/h needed; 12 points over the line$/);
  });

  it('under the line and accelerate; on the line and on track', () => {
    const at = (first: { observed_at: number; used_percentage: number }, used: number) =>
      buildBudgetPanel({ limits: { seven_day: { used_percentage: used, resets_at: RESET } }, reason: null, ageSeconds: 0, now: T2, config, history: [{ ...first, resets_at: RESET }] });
    // 5% to 5.2% in 2h is 0.1%/h; the line from 5% at -2h to 100% at the reset stands at 6.8% now.
    expect(lines(at({ observed_at: T2 - 2 * HOUR, used_percentage: 5 }, 5.2))).toContain('Pace: ACCELERATE — 0.1%/h now vs 0.9%/h needed; 2 points under the line');
    // 0% at -10h to 8.6% now sits on the line (8.64% now) at about the rate needed.
    expect(lines(at({ observed_at: T2 - 10 * HOUR, used_percentage: 0 }, 8.6))).toContain('Pace: ON TRACK — 0.9%/h now vs 0.9%/h needed; on the line');
  });

  it('readBudgetPanel reads the history file it is given', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-pace-'));
    try {
      const cache = path.join(dir, 'rate-limits.json');
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: reading }));
      fs.utimesSync(cache, T2, T2);
      const historyPath = path.join(dir, 'usage-history.jsonl');
      appendUsageReading(historyPath, history[0]);
      const panel = readBudgetPanel({ resource_policy: { pace: { cache_path: cache } }, usage_budget: { weekly: { target_at_reset: 100 } } }, 'claude', T2, historyPath);
      expect(lines(panel)).toContain(REAL_ROW);
      expect(lines(readBudgetPanel({ resource_policy: { pace: { cache_path: cache } }, usage_budget: { weekly: { target_at_reset: 100 } } }, 'claude', T2))).toContain(
        'Pace: unknown — fewer than 2 weekly readings in this window',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the pace row reads this account own history', () => {
  const RESET_A = 1_795_291_200;
  const RESET_B = RESET_A + 19 * HOUR;
  const T1 = Date.parse('2026-11-17T05:54:00Z') / 1000;
  const T2 = Date.parse('2026-11-17T10:14:00Z') / 1000;
  const env = { BLACKHOLE_ACCOUNT: 'acct-a' };
  const config = { resource_policy: { pace: { cache_path: '' } }, usage_budget: { weekly: { target_at_reset: 100 } } };
  const rowsA = [
    { observed_at: T1, used_percentage: 21, resets_at: RESET_A, account: 'acct-a' },
    { observed_at: T2 - 600, used_percentage: 34, resets_at: RESET_A, account: 'acct-a' },
  ];
  const rowsB = [
    { observed_at: T2 - 3000, used_percentage: 40, resets_at: RESET_B, account: 'acct-b' },
    { observed_at: T2 - 60, used_percentage: 52, resets_at: RESET_B, account: 'acct-b' },
  ];
  let runs = 0;
  const paceLine = (dir: string, rows: Array<(typeof rowsA)[number]>, cacheReading: unknown): string | undefined => {
    const cache = path.join(dir, 'rate-limits.json');
    fs.writeFileSync(cache, JSON.stringify({ rate_limits: cacheReading }));
    fs.utimesSync(cache, T2 - 60, T2 - 60);
    const historyPath = path.join(dir, `usage-history-${++runs}.jsonl`);
    for (const r of rows) appendUsageReading(historyPath, r);
    const cfg = { ...config, resource_policy: { pace: { cache_path: cache } } };
    const panel = readBudgetPanel(cfg, 'claude', T2, historyPath, undefined, env);
    expect(panel.probed).toBe(false);
    return lines(panel).find((l) => l.startsWith('Pace:'));
  };

  it('with the other account cache refused, the pace is computed from this account rows only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-own-pace-'));
    try {
      const otherCache = { seven_day: { used_percentage: 52, resets_at: RESET_B } };
      const own = paceLine(dir, rowsA, otherCache);
      expect(own).not.toContain('unknown');
      const mixed = paceLine(dir, [...rowsA, ...rowsB], otherCache);
      expect(mixed).toBe(own);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an unkeyed-only history still gives the same pace', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-own-pace-'));
    try {
      const otherCache = { seven_day: { used_percentage: 52, resets_at: RESET_B } };
      const unkeyed = rowsA.map(({ account: _account, ...row }) => row);
      expect(paceLine(dir, unkeyed as typeof rowsA, otherCache)).toBe(paceLine(dir, rowsA, otherCache));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parallelMaxOf', () => {
  it('defaults to 4 and honours parallel_max', () => {
    expect(parallelMaxOf({})).toBe(4);
    expect(parallelMaxOf({ parallel_max: 6 })).toBe(6);
  });
  it('incident_mode.enabled replaces the cap with parallel_max_override (default 1)', () => {
    expect(parallelMaxOf({ parallel_max: 6, incident_mode: { enabled: true } })).toBe(1);
    expect(parallelMaxOf({ parallel_max: 6, incident_mode: { enabled: true, parallel_max_override: 2 } })).toBe(2);
    expect(parallelMaxOf({ parallel_max: 6, incident_mode: { enabled: false, parallel_max_override: 2 } })).toBe(6);
  });

  it('enabled must be the boolean true: 1, "true" and a missing flag do not arm the override', () => {
    const over = { parallel_max_override: 2 };
    expect(parallelMaxOf({ parallel_max: 6, incident_mode: { enabled: 1, ...over } })).toBe(6);
    expect(parallelMaxOf({ parallel_max: 6, incident_mode: { enabled: 'true', ...over } })).toBe(6);
    expect(parallelMaxOf({ parallel_max: 6, incident_mode: over })).toBe(6);
  });

  it('rejects 0, negative and NaN for parallel_max and for the incident override', () => {
    expect(parallelMaxOf({ parallel_max: 0 })).toBe(4);
    expect(parallelMaxOf({ parallel_max: -3 })).toBe(4);
    expect(parallelMaxOf({ parallel_max: Number.NaN })).toBe(4);
    expect(parallelMaxOf({ parallel_max: 1.5 })).toBe(4);
    const armed = (over: unknown) => parallelMaxOf({ parallel_max: 6, incident_mode: { enabled: true, parallel_max_override: over } });
    expect(armed(0)).toBe(1);
    expect(armed(-2)).toBe(1);
    expect(armed(Number.NaN)).toBe(1);
    expect(armed(1.5)).toBe(1);
    expect(armed(3)).toBe(3);
  });
});
