import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { applyOverrides, DEFAULT_CATCHUP, floorBudget, readPacing } from '../catchup.ts';
import type { RateLimits } from '../rate-limit-cache.ts';
import { DEFAULT_USAGE_BUDGET } from '../usage-budget.ts';
import type { UsageReport } from '../usage-source.ts';
import { buildBudgetPanel, NOT_PROBED } from './budget.ts';
import {
  budgetRow,
  type CatchupInput,
  buildLaunchSummary,
  decisionsRow,
  gateCards,
  LAUNCH_ROW_KEYS,
  MAX_CONSEQUENCE_CHARS,
  renderLaunchSummary,
  type LaunchRow,
} from './launch-summary.ts';
import { buildConfigRows } from './overview.ts';
import { buildStatusReport } from './report.ts';
import type { StatusPageInput } from './status-page-row.ts';
import { usageCapsPatch } from './usage-caps.ts';
import { loadCampaignState } from './state.ts';
import type { DetectedPeer, DetectResult } from '../peer-campaigns.ts';
import type { BudgetPanel, ForgeCounts, PrSignal } from './types.ts';

const panel = (config: Record<string, unknown>, limits: RateLimits | null, now = NOW): BudgetPanel =>
  limits ? buildBudgetPanel({ limits, reason: null, ageSeconds: 0, now, config }) : { ...NOT_PROBED, reason: 'no --usage given' };

const FIXTURES = path.resolve(import.meta.dir, '../../../fixtures/campaign-status');
const EXPECTED = path.join(FIXTURES, 'full', 'launch-summary.expected.md');
const NOW_ISO = '2026-11-13T09:30:00.000Z';
const NOW = Date.parse(NOW_ISO) / 1000;
const HOUR = 3600;
const URL = 'https://claude.ai/code/artifact/abc';

const online = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'full/forge.online.json'), 'utf-8')) as {
  forge: ForgeCounts;
  pr_signals: Record<string, PrSignal>;
};

// The fixture campaign plus a sample config: usage pacing on, docs governance on.
const state = loadCampaignState(path.join(FIXTURES, 'full'));
const SAMPLE_CONFIG = {
  ...state.config,
  docs_governance: { enabled: true },
  usage_budget: { enabled: true },
} as Record<string, unknown>;
const USAGE: RateLimits = {
  five_hour: { used_percentage: 40, resets_at: NOW + 4 * HOUR },
  seven_day: { used_percentage: 50, resets_at: NOW + 72 * HOUR },
};
const reportWith = (runContext?: unknown) =>
  buildStatusReport({
    ...state,
    config: SAMPLE_CONFIG,
    forge: online.forge,
    prSignals: online.pr_signals,
    paceLine: null,
    hostNotes: [],
    generatedAt: NOW_ISO,
    pluginVersion: '9.9.9',
    runContext,
  });
const report = reportWith();
// run-context.json as run-context.ts writes it when git worktree add is blocked.
const CAPPED_RUN_CONTEXT = { route: { pattern: 'C', missing: [], warnings: [], worker_cap: 1 } };
const PAGE: StatusPageInput = {
  enabled: true,
  publishExpected: true,
  artifact: { url: URL, kind: 'data', template_version: 4, last_probe: { at: '2026-11-13T09:25:00.000Z', ok: true, url: URL } },
  templateVersion: 4,
  nowIso: NOW_ISO,
};
const fullRows = (): LaunchRow[] =>
  buildLaunchSummary({ report, config: SAMPLE_CONFIG, budget: panel(SAMPLE_CONFIG, USAGE), statusPage: PAGE, queue: state.queue });

describe('the launch summary of the full fixture', () => {
  const rows = fullRows();

  test('renders the committed expected markdown', () => {
    expect(renderLaunchSummary(rows)).toBe(fs.readFileSync(EXPECTED, 'utf-8'));
  });

  test('warnings render as blockquote lines between the heading and the table, in order', () => {
    const plain = renderLaunchSummary(rows).split('\n');
    const one = renderLaunchSummary(rows, ['W1']).split('\n');
    expect(one.slice(0, 4)).toEqual(['## Launch summary', '', '> W1', '']);
    expect(one.slice(4)).toEqual(plain.slice(2));
    expect(renderLaunchSummary(rows, ['W1', 'W2']).split('\n').slice(0, 5)).toEqual(['## Launch summary', '', '> W1', '> W2', '']);
  });

  test('with a target, the heading names owner/repo and the absolute campaign directory; the table is unchanged', () => {
    const rows = fullRows();
    const target = { repo: 'acme/widgets', campaignDir: '/srv/widgets/.blackhole', source: 'config' as const };
    const lines = renderLaunchSummary(rows, ['W1'], target).split('\n');
    expect(lines.slice(0, 3)).toEqual(['## Launch summary — acme/widgets · /srv/widgets/.blackhole', '', '> W1']);
    expect(lines.slice(1)).toEqual(renderLaunchSummary(rows, ['W1']).split('\n').slice(1));
  });

  test('exactly 14 rows, in fixed order', () => {
    expect(rows.map((r) => r.key)).toEqual([
      'scope', 'order', 'roadmap', 'merge', 'pacing', 'budget', 'status_page', 'kaizen_staging',
      'autonomy', 'resource_policy', 'wave_scheduling', 'peers', 'decisions', 'other_config',
    ]);
    expect([...LAUNCH_ROW_KEYS].filter((k) => k !== 'release_contract')).toEqual(rows.map((r) => r.key));
  });

  describe('Release contract row', () => {
    const discovery = { commits: 1, trailers: [{ key: 'Release', count: 1 }], proposal: { bump: 'none' as const, reason: 'at-cut' } };
    const withRelease = (config: Record<string, unknown>) =>
      buildLaunchSummary({ report, config: { ...SAMPLE_CONFIG, ...config }, budget: panel(SAMPLE_CONFIG, USAGE), statusPage: PAGE, release: discovery });

    test('an undeclared release adds one question after Kaizen, with Confirm / Edit / Keep undeclared', () => {
      const built = withRelease({});
      expect(built.map((r) => r.key).slice(7, 10)).toEqual(['kaizen_staging', 'release_contract', 'autonomy']);
      const question = gateCards(built, { printOnly: false }).flatMap((c) => c.questions).find((q) => q.row === 'release_contract');
      expect(question?.options.map((o) => o.label)).toEqual(['Confirm', 'Edit', 'Keep undeclared']);
      expect(question?.options[0].preview).toContain('row: Release contract');
    });

    test('a declared or invalid release yields no such question', () => {
      for (const release of [{ version_bump: 'per-pr' }, { pr_trailers: ['bad name'] }]) {
        const questions = gateCards(withRelease({ release }), { printOnly: false }).flatMap((c) => c.questions);
        expect(questions.some((q) => q.row === 'release_contract')).toBe(false);
      }
    });
  });

  test('every consequence is non-empty and at most 140 chars', () => {
    expect(MAX_CONSEQUENCE_CHARS).toBe(140);
    for (const row of rows) {
      expect(row.consequence.length).toBeGreaterThan(0);
      expect(row.consequence.length).toBeLessThanOrEqual(140);
    }
  });

  test('the Scope counts are the report counts and forge counts', () => {
    const scope = rows[0];
    const q = report.counts.queue;
    expect(scope.value).toContain(`${q.ready} ready`);
    expect(scope.value).toContain(`${q.blocked} blocked`);
    expect(scope.value).toContain(`${q.in_flight} in flight`);
    expect(scope.value).toContain(`${report.forge.openIssues} open issues`);
    expect(scope.value).toContain(`${report.forge.openPrs} open PRs`);
  });

  test('a forge that was not read says so instead of claiming zero', () => {
    const offline = { ...report, forge: { openIssues: 0, openPrs: 0, ok: false, error: 'skipped' } };
    const scope = buildLaunchSummary({ report: offline, config: SAMPLE_CONFIG, budget: panel(SAMPLE_CONFIG, null), statusPage: PAGE })[0];
    expect(scope.value).toContain('forge not read');
    expect(scope.value).not.toContain('0 open PRs');
  });
});

describe('the Budget row', () => {
  const on = (extra: Record<string, unknown> = {}) => ({ parallel_max: 3, usage_budget: { enabled: true, ...extra } });
  const usage = (five: number, week: number): RateLimits => ({
    five_hour: { used_percentage: five, resets_at: NOW + 2 * HOUR },
    seven_day: { used_percentage: week, resets_at: NOW + 48 * HOUR },
  });
  const cases: Array<{ name: string; config: Record<string, unknown>; usage: RateLimits | null; value: string[]; consequence: RegExp }> = [
    { name: 'pacing off', config: { parallel_max: 3 }, usage: usage(40, 50), value: ['pacing off', '3 workers (parallel_max)'], consequence: /pacing is off/ },
    { name: 'GO', config: on(), usage: usage(10, 20), value: ['GO', 'workers allowed'], consequence: /starts? now/ },
    { name: 'NO-SPAWN', config: on(), usage: usage(86, 20), value: ['NO-SPAWN', '0 workers allowed'], consequence: /No new worker/ },
    { name: 'STOP-WORKERS (reset time shown)', config: on(), usage: usage(91, 20), value: ['STOP-WORKERS', '0 workers allowed'], consequence: /Fri 13 Nov 11:30 UTC/ },
    { name: 'NO-NEW-STARTS', config: on(), usage: usage(10, 79), value: ['NO-NEW-STARTS'], consequence: /No new chain/ },
    { name: 'STOP-CAMPAIGN', config: on(), usage: usage(10, 81), value: ['STOP-CAMPAIGN'], consequence: /drains and stops/ },
    { name: 'usage null: not probed, parallel_max', config: on(), usage: null, value: ['not probed', '3 workers (parallel_max)'], consequence: /usage not probed.*up to 3 workers \(parallel_max\)/ },
    { name: 'invalid usage_budget: unavailable, never a throw', config: { parallel_max: 3, usage_budget: { enabled: 'yes' } }, usage: usage(10, 20), value: ['unavailable', '3 workers (parallel_max)'], consequence: /invalid/ },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const row = budgetRow(panel(c.config, c.usage), c.config);
      for (const part of c.value) expect(row.value).toContain(part);
      // The four stop thresholds are always carried.
      expect(row.value).toContain('stops 5h 85/90%');
      expect(row.value).toContain('weekly 78/80%');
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
    expect(row.value).toContain('stops weekly 78/80%');
    expect(row.value).not.toContain('5h');
    expect(row.consequence).toMatch(/starts? now; the campaign stops at weekly 80%\.$/);
    expect(row.consequence).not.toContain('spawning stops at 5h');
    // With both windows the 5-hour stop stays on the line.
    expect(budgetRow(panel(on(), usage(10, 20)), on()).consequence).toContain('spawning stops at 5h 85%');
  });

  test('a configured weekly-only plan reads weekly-only before any reading, and keeps the not-probed reason', () => {
    const config = on({ windows: ['seven_day'] });
    const row = budgetRow({ ...NOT_PROBED, reason: 'cursor: no readable usage source' }, config);
    expect(row.value).toContain('not probed: cursor: no readable usage source');
    expect(row.value).toContain('stops weekly 78/80%');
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

  test('a flat weekly reading says there is no weekly trend yet', () => {
    const row = budgetRow(panel(on(), usage(10, 0)), on());
    expect(row.value).toContain('no weekly trend yet');
    expect(row.value).not.toContain('forecast ');
  });

  test('a weekly window gives a forecast; without one the row says so', () => {
    // 50% used with 3.5 of 7 days left: 0.6%/h, the 80% stop about 50h out.
    const week = { used_percentage: 50, resets_at: NOW + 84 * HOUR };
    const withForecast = budgetRow(panel(on(), { five_hour: { used_percentage: 10, resets_at: NOW + HOUR }, seven_day: week }), on());
    expect(withForecast.value).toContain('forecast 0.6%/h, weekly stop Sun 15 Nov 11:54 UTC');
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
    { name: 'pacing off', config: { parallel_max: 3 }, limits: usage, reason: /pacing is off/ },
    { name: 'invalid usage_budget', config: { parallel_max: 3, usage_budget: { enabled: 'yes' } }, limits: usage, reason: /usage_budget is invalid/ },
    { name: 'enabled but not probed', config: { parallel_max: 3, usage_budget: { enabled: true } }, limits: null, reason: /usage not probed/ },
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
  test('Run with no limit says it leaves usage_budget as it is, true in all three states', () => {
    const { q } = budgetCard({ parallel_max: 3 }, usage);
    expect(q.options[1].description).toContain('as it is');
    expect(q.options[1].description).not.toContain('pacing off');
  });
  test('pacing off keeps the "whatever the usage" clause', () => {
    expect(budgetCard({ parallel_max: 3 }, usage).row.consequence).toContain('whatever the usage');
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
});

describe('usageCapsPatch', () => {
  test("the owner's example: 50% on 5h windows, 80% at reset", () => {
    expect(usageCapsPatch({ enabled: true, stopWorkersAt: 50, targetAtReset: 80 }, {})).toEqual({
      enabled: true,
      five_hour: { no_spawn_at: 45, stop_workers_at: 50 },
      weekly: { target_at_reset: 80 },
    });
  });
  test('merges over existing keys and never drops rates or coordination', () => {
    const current = { rates: { worker_pct_per_hour: 9 }, coordination: { role: 'solo', peer_floor: 2 }, five_hour: { custom: 1 }, weekly: { no_new_starts_at: 70 } };
    const out = usageCapsPatch({ enabled: true, stopWorkersAt: 60, targetAtReset: 70 }, current);
    expect(out.rates).toEqual({ worker_pct_per_hour: 9 });
    expect(out.coordination).toEqual({ role: 'solo', peer_floor: 2 });
    expect(out.five_hour).toEqual({ custom: 1, no_spawn_at: 55, stop_workers_at: 60 });
    expect(out.weekly).toEqual({ no_new_starts_at: 70, target_at_reset: 70 });
  });
  test('target none writes target_at_reset null; an absent stop line leaves five_hour alone', () => {
    expect(usageCapsPatch({ enabled: true, stopWorkersAt: null, targetAtReset: null }, {})).toEqual({ enabled: true, weekly: { target_at_reset: null } });
  });
  test('enabled false is written without touching thresholds', () => {
    expect(usageCapsPatch({ enabled: false, stopWorkersAt: null, targetAtReset: undefined }, { five_hour: { no_spawn_at: 40, stop_workers_at: 50 } })).toEqual({ enabled: false, five_hour: { no_spawn_at: 40, stop_workers_at: 50 } });
  });
  test('rejects a stop line the resolver cannot derive a no-spawn line from', () => {
    expect(() => usageCapsPatch({ enabled: true, stopWorkersAt: 5, targetAtReset: null }, {})).toThrow(/stop_workers_at/);
    expect(() => usageCapsPatch({ enabled: true, stopWorkersAt: 101, targetAtReset: null }, {})).toThrow(/stop_workers_at/);
  });
  test('names the pre-existing key that makes the merged block invalid', () => {
    expect(() => usageCapsPatch({ enabled: true, stopWorkersAt: 50, targetAtReset: null }, { weekly: { no_new_starts_at: 0 } })).toThrow(/no_new_starts_at/);
    expect(() => usageCapsPatch({ enabled: true, stopWorkersAt: null, targetAtReset: 90 }, { weekly: { stop_campaign_at: 80 } })).toThrow(/stop_campaign_at/);
  });
  test('rejects a target outside (0, 100]', () => {
    expect(() => usageCapsPatch({ enabled: true, stopWorkersAt: null, targetAtReset: 0 }, {})).toThrow(/target_at_reset/);
    expect(() => usageCapsPatch({ enabled: true, stopWorkersAt: null, targetAtReset: 101 }, {})).toThrow(/target_at_reset/);
  });
});

describe('gateCards', () => {
  const rows = fullRows();
  const cards = gateCards(rows, { printOnly: false });

  test('at most 4 questions per card, so a full gate yields 2 cards', () => {
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(card.questions.length).toBeLessThanOrEqual(4);
    expect(cards.flatMap((c) => c.questions).map((q) => q.row)).toEqual(['scope', 'merge', 'budget', 'status_page', 'kaizen_staging']);
  });

  test('print-only mode yields no card', () => {
    expect(gateCards(rows, { printOnly: true })).toEqual([]);
  });

  test('display-only rows yield no question', () => {
    const asked = cards.flatMap((c) => c.questions).map((q) => q.row);
    for (const row of rows.filter((r) => !r.adjustable)) expect(asked).not.toContain(row.key);
    expect(asked).not.toContain('order');
    expect(asked).not.toContain('roadmap');
    expect(asked).not.toContain('peers');
    expect(asked).not.toContain('decisions');
  });

  test('every option carries a description (R-003)', () => {
    for (const q of cards.flatMap((c) => c.questions)) {
      expect(q.options.length).toBeGreaterThanOrEqual(2);
      for (const o of q.options) expect(o.description.length).toBeGreaterThan(0);
    }
  });

  test('the first option of each question previews only that row, the others carry none', () => {
    for (const q of cards.flatMap((c) => c.questions)) {
      const row = rows.find((r) => r.key === q.row)!;
      expect(q.options[0].preview).toBe(`row: ${row.label}\nnow: ${row.value}`);
      expect(q.options[0].preview).not.toContain('| Section |');
      for (const other of rows.filter((r) => r.key !== q.row)) expect(q.options[0].preview).not.toContain(`row: ${other.label}`);
      for (const o of q.options.slice(1)) expect(o.preview).toBeUndefined();
    }
  });

  test('the preview never carries the warnings or the target', () => {
    const warning = 'plugin v1.0.0 is older than the installed v9.9.9';
    const target = { repo: 'leak-org/leak-probe', campaignDir: '/srv/leak-probe/.blackhole', source: 'config' as const };
    // The same inputs printLaunchSummary renders: the rows, the version warning and the resolved target.
    const markdown = renderLaunchSummary(rows, [warning], target);
    expect(markdown).toContain(warning);
    expect(markdown).toContain('leak-org/leak-probe');
    expect(markdown).toContain('/srv/leak-probe/.blackhole');
    const previews = gateCards(rows, { printOnly: false }).flatMap((c) => c.questions).map((q) => q.options[0].preview ?? '');
    expect(previews.length).toBeGreaterThan(0);
    for (const preview of previews) {
      for (const leaked of [warning, 'older than', 'leak-org/leak-probe', '/srv/leak-probe/.blackhole', '## ', '| Section |']) expect(preview).not.toContain(leaked);
    }
  });

  test('merge_mode unset drops the Accept option (R-002)', () => {
    const config = { ...SAMPLE_CONFIG, merge_mode: undefined };
    const unset = buildLaunchSummary({ report, config, budget: panel(config, USAGE), statusPage: PAGE });
    const merge = gateCards(unset, { printOnly: false }).flatMap((c) => c.questions).find((q) => q.row === 'merge');
    expect(merge?.options.map((o) => o.label)).toEqual(['Immediate', 'Gated batch', 'Leave open']);
    const set = cards.flatMap((c) => c.questions).find((q) => q.row === 'merge');
    expect(set?.options.map((o) => o.label)).toEqual(['Accept', 'Adjust']);
  });
});

describe('buildBudgetPanel is the one budget builder under campaign-status/', () => {
  const dir = import.meta.dir;
  // A name in a comment is not a call.
  const stripComments = (text: string): string => text.replace(/\/\*[^]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const sources = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => ({ file: f, text: stripComments(fs.readFileSync(path.join(dir, f), 'utf-8')) }));
  // The top-level declaration each call sits in: the nearest one starting at column 0 above it.
  const enclosing = (text: string, index: number): string => {
    const names = [...text.slice(0, index).matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*=)/gm)];
    const last = names.at(-1);
    return last ? (last[1] ?? last[2]) : '<top level>';
  };
  const callers = (fn: string): string[] =>
    sources.flatMap(({ file, text }) => [...text.matchAll(new RegExp(`\\b${fn}\\s*\\(`, 'g'))].map((m) => `${file}:${enclosing(text, m.index as number)}`));

  test('workersAllowed and forecastWeekly are each called once, from the panel builder', () => {
    expect(callers('workersAllowed')).toEqual(['budget.ts:verdictFor']);
    expect(callers('forecastWeekly')).toEqual(['budget.ts:buildBudgetPanel']);
  });

  test('no second function builds a BudgetPanel', () => {
    const builders = sources.flatMap(({ file, text }) => [...text.matchAll(/function\s+(\w+)\s*\((?:(?!function\b)[^])*?\)\s*:\s*BudgetPanel\s*\{/g)].map((m) => `${file}:${m[1]}`));
    expect(builders.sort()).toEqual(['budget.ts:buildBudgetPanel', 'budget.ts:givenBudgetPanel', 'budget.ts:readBudgetPanel']);
  });
});

describe('the catchup launch summary', () => {
  const EXPECTED_CATCHUP = path.join(FIXTURES, 'full', 'launch-summary.catchup.expected.md');
  const fileReport = (): UsageReport => {
    const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'full/usage.catchup.json'), 'utf-8')) as { plan: UsageReport['plan']; windows: UsageReport['windows'] };
    return { plan: raw.plan, windows: raw.windows, extra_usage: null, source: 'usage-file', provider: 'usage-file', read_at: NOW, reason: null };
  };
  const input = (over: { report?: UsageReport; overrides?: Parameters<typeof applyOverrides>[1]; parallelMax?: number | null } = {}): Extract<CatchupInput, { preset: unknown }> => {
    const preset = applyOverrides(DEFAULT_CATCHUP, over.overrides ?? {});
    const pacing = readPacing(over.report ?? fileReport(), preset, NOW);
    const floorPct = over.overrides?.floor_pct ?? pacing.floor_pct;
    return { preset, floorPct, pacing, budget: floorBudget(DEFAULT_USAGE_BUDGET, preset, floorPct ?? 100), parallelMax: over.parallelMax ?? null };
  };
  // The same reading as `usage.catchup.json`, so the Budget row agrees with the Pacing row.
  const CATCHUP_LIMITS: RateLimits = { five_hour: USAGE.five_hour, seven_day: { used_percentage: 30, resets_at: NOW + 72 * HOUR } };
  const rowsFor = (catchup: CatchupInput, limits: RateLimits | null = CATCHUP_LIMITS, config: Record<string, unknown> = SAMPLE_CONFIG): LaunchRow[] => {
    const budget = 'budget' in catchup ? catchup.budget : undefined;
    const catchupCtx = 'preset' in catchup ? { floor: catchup.floorPct ?? 100, preset: catchup.preset, parallelMax: catchup.parallelMax ?? null } : undefined;
    const b = limits ? buildBudgetPanel({ limits, reason: null, ageSeconds: 0, now: NOW, config, budget, catchup: catchupCtx }) : { ...NOT_PROBED, reason: 'no usage' };
    return buildLaunchSummary({ report, config, budget: b, statusPage: PAGE, catchup, queue: state.queue });
  };
  const rows = rowsFor(input());

  test('a --lane override on the catchup preset suppresses the second-account note', () => {
    const peersOf = (catchup: CatchupInput) =>
      buildLaunchSummary({ report, config: SAMPLE_CONFIG, budget: { ...NOT_PROBED, reason: 'no usage' }, statusPage: PAGE, catchup, accountWindows: 2 }).find((r) => r.key === 'peers')?.value;
    expect(peersOf(input())).toContain('no lane set');
    expect(peersOf(input({ overrides: { lane: 'kgi' } }))).not.toContain('no lane set');
  });

  test('a worktree cap lowers the autoscaled workers inside the one parenthetical', () => {
    const go: BudgetPanel = { ...NOT_PROBED, probed: true, reason: null, verdict: 'GO', workers_allowed: 3, five_hour_pct: 10, weekly_pct: 10, windows: ['five_hour', 'seven_day'] };
    const floor = input().budget;
    expect(budgetRow(go, SAMPLE_CONFIG, floor, 3).value).toContain('autoscaled: 3 workers now (capped at 3 by --parallel-max)');
    expect(budgetRow(go, SAMPLE_CONFIG, floor, 3, 1).value).toContain('autoscaled: 1 worker now (capped at 3 by --parallel-max; worktree cap)');
  });
  const pacingOf = (r: LaunchRow[]) => r.find((x) => x.key === 'pacing') as LaunchRow;

  test('the run summary is untouched: still the committed run fixture', () => {
    expect(renderLaunchSummary(fullRows())).toBe(fs.readFileSync(EXPECTED, 'utf-8'));
  });

  test('14 rows in LAUNCH_ROW_KEYS order (no Release contract row without a discovery), the same keys as a run', () => {
    expect(rows.map((r) => r.key)).toEqual([...LAUNCH_ROW_KEYS].filter((k) => k !== 'release_contract'));
    expect(rows.map((r) => r.key)).toEqual(fullRows().map((r) => r.key));
  });

  test('Pacing shows both lines, the gaps and the reserve, Budget the 5h caps; equals the committed fixture', () => {
    expect(pacingOf(rows).value).toContain('line 51.43% (96 h / 168 h × 90%) · gap 21.43 pts');
    expect(pacingOf(rows).value).toContain('5h 40% · line 16% (60 / 300 min × 80%) · gap 0 pts');
    expect(pacingOf(rows).value).toContain('reserve 10% weekly, 20% 5h');
    expect(pacingOf(rows).value).toContain('override: none');
    expect(pacingOf(rows).value).toContain('lane unset');
    expect(rows.find((r) => r.key === 'budget')?.value).toContain('5h 75/80');
    expect(renderLaunchSummary(rows)).toBe(fs.readFileSync(EXPECTED_CATCHUP, 'utf-8'));
  });

  test('every catchup consequence is non-empty and at most 140 chars', () => {
    const none: UsageReport = { ...fileReport(), source: 'none', windows: [], reason: 'cache missing' };
    const fiveOnly: UsageReport = { ...fileReport(), windows: fileReport().windows.filter((w) => w.name === 'five_hour') };
    const over: UsageReport = { ...fileReport(), windows: [{ name: 'seven_day', used_pct: 100, resets_at: NOW + 72 * HOUR }] };
    const all = [
      rows,
      rowsFor(input({ report: none }), null),
      rowsFor(input({ report: fiveOnly }), { five_hour: USAGE.five_hour }),
      rowsFor(input({ report: over }), { seven_day: { used_percentage: 100, resets_at: NOW + 72 * HOUR } }),
      rowsFor({ invalid: 'catchup.lane must be null or a name' }),
    ];
    for (const r of all) for (const row of r) {
      expect(row.consequence.length).toBeGreaterThan(0);
      expect(row.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
    }
    expect(pacingOf(all[3]).consequence).toContain('at or above a line');
    expect(pacingOf(all[4]).consequence).toContain('invalid');
  });

  test('gate cards: Pacing is adjustable, Order, Roadmap, Peers and Decisions are not, 4 per card; print-only asks nothing', () => {
    const cards = gateCards(rows, { printOnly: false });
    const asked = cards.flatMap((c) => c.questions).map((q) => q.row);
    expect(asked).toEqual(['scope', 'merge', 'pacing', 'budget', 'status_page', 'kaizen_staging']);
    for (const c of cards) expect(c.questions.length).toBeLessThanOrEqual(4);
    expect(gateCards(rows, { printOnly: true })).toEqual([]);
  });

  test('example A: weekly 47 under the line, 5h 30 under its line: the row is the issue section 7 format and runs', () => {
    const wk = NOW + 61 * HOUR; // 107 h elapsed of 168
    const r = rowsFor(input({ report: { ...fileReport(), windows: [{ name: 'seven_day', used_pct: 47, resets_at: wk }, { name: 'five_hour', used_pct: 30, resets_at: NOW + 150 * 60 }] } }));
    const v = pacingOf(r).value;
    expect(v).toContain('weekly 47%');
    expect(v).toContain('line 57.32% (107 h / 168 h × 90%) · gap 10.32 pts');
    expect(v).toContain('5h 30% · line 40% (150 / 300 min × 80%) · gap 10 pts');
    expect(v).toContain('reserve 10% weekly, 20% 5h');
    expect(pacingOf(r).consequence).toContain('Spends up to 10.32 weekly points');
  });

  test('a plan with no 5-hour window reads "5h: none on this plan" and reserves the weekly only', () => {
    const weeklyOnly: UsageReport = { ...fileReport(), windows: [{ name: 'seven_day', used_pct: 40, resets_at: NOW + 72 * HOUR }] };
    const v = pacingOf(rowsFor(input({ report: weeklyOnly }), { seven_day: { used_percentage: 40, resets_at: NOW + 72 * HOUR } })).value;
    expect(v).toContain('5h: none on this plan');
    expect(v).toContain('reserve 10% weekly ·');
    expect(v).not.toContain('20% 5h');
  });

  test('target overrides move both lines for that input only and are named on the row', () => {
    const preset = applyOverrides(DEFAULT_CATCHUP, { weekly_target_pct: 100, five_hour_target_pct: 95 });
    const pacing = readPacing(fileReport(), preset, NOW);
    const v = pacingOf(rowsFor({ preset, floorPct: pacing.floor_pct, pacing, budget: floorBudget(DEFAULT_USAGE_BUDGET, preset, pacing.floor_pct ?? 100), overridden: ['--weekly-target', '--five-hour-target'] })).value;
    expect(v).toContain('× 100%');
    expect(v).toContain('× 95%');
    expect(v).toContain('override: --weekly-target, --five-hour-target');
    expect(readPacing(fileReport(), DEFAULT_CATCHUP, NOW).target_pct).toBe(90);
  });

  test('overrides: floor 80 and 5h caps 70/80 show on the rows and leave the preset alone', () => {
    const before = structuredClone(DEFAULT_CATCHUP);
    const r = rowsFor(input({ overrides: { floor_pct: 80, no_spawn_at: 70 } }));
    expect(pacingOf(r).value).toContain('line 80% (adjusted)');
    expect(pacingOf(r).value).toContain('5h caps 70/80');
    expect(r.find((x) => x.key === 'budget')?.value).toContain('weekly 80%');
    expect(DEFAULT_CATCHUP).toEqual(before);
  });

  test('unreadable usage: Pacing and Budget both say fail-closed', () => {
    const none: UsageReport = { ...fileReport(), source: 'none', windows: [], reason: 'cache missing' };
    const r = rowsFor(input({ report: none }), null);
    expect(pacingOf(r).consequence).toContain('fail-closed');
    expect(r.find((x) => x.key === 'budget')?.value).toContain('autoscaled: 0 workers (fail-closed)');
    expect(r.find((x) => x.key === 'budget')?.consequence).toBe('Usage unreadable: the catchup skips and spawns nothing (fail-closed).');
  });

  test('catchup Budget autoscales past config.parallel_max, honours --parallel-max cap, and describes PACE-WAIT/SKIP', () => {
    // 1 h left on 5h (line 64%), used 10% -> 7 workers; weekly 30% vs 51.43% -> 142 workers -> autoscaled 7 > parallel_max 2
    const goLimits: RateLimits = { five_hour: { used_percentage: 10, resets_at: NOW + HOUR }, seven_day: { used_percentage: 30, resets_at: NOW + 72 * HOUR } };
    const goReport: UsageReport = { ...fileReport(), windows: [{ name: 'five_hour', used_pct: 10, resets_at: NOW + HOUR }, { name: 'seven_day', used_pct: 30, resets_at: NOW + 72 * HOUR }] };
    const lowCapConfig = { ...SAMPLE_CONFIG, parallel_max: 2 };
    const goRows = rowsFor(input({ report: goReport }), goLimits, lowCapConfig);
    const goBudget = goRows.find((x) => x.key === 'budget')!;
    expect(goBudget.value).toContain('autoscaled: 7 workers now (smaller gap under lines; resource & gh gates cap)');
    expect(goBudget.value).not.toContain('(parallel_max)');
    expect(goBudget.consequence).toBe('7 workers start now (autoscaled from pace lines; stops 5h 75%, weekly 51.43%).');
    expect(goBudget.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
    const budgetQuestion = gateCards(goRows, { printOnly: false }).flatMap((c) => c.questions).find((q) => q.row === 'budget');
    expect(budgetQuestion?.options[1].description).toBe('Set a per-invocation --parallel-max cap, or adjust the 5h caps and pace targets.');

    const cappedRows = rowsFor(input({ report: goReport, parallelMax: 3 }), goLimits, lowCapConfig);
    const cappedBudget = cappedRows.find((x) => x.key === 'budget')!;
    expect(cappedBudget.value).toContain('autoscaled: 3 workers now (capped at 3 by --parallel-max)');
    expect(cappedBudget.consequence).toBe('3 workers start now (autoscaled, capped at 3; stops 5h 75%, weekly 51.43%).');

    // PACE-WAIT (CATCHUP_LIMITS has 5h 40% >= line 16%)
    const waitBudget = rows.find((x) => x.key === 'budget')!;
    expect(waitBudget.value).toContain('autoscaled: 0 workers now');
    expect(waitBudget.consequence).toBe('Autoscaled to 0 now: waits until a worker fits both pace lines, then scales to the smaller gap.');

    // SKIP (five-hour-only)
    const fiveOnly: UsageReport = { ...fileReport(), windows: [{ name: 'five_hour', used_pct: 10, resets_at: NOW + HOUR }] };
    const skipBudget = rowsFor(input({ report: fiveOnly }), { five_hour: { used_percentage: 10, resets_at: NOW + HOUR } }, lowCapConfig).find((x) => x.key === 'budget')!;
    expect(skipBudget.value).toContain('autoscaled: 0 workers (fail-closed)');
    expect(skipBudget.consequence).toBe('Usage unreadable: the catchup skips and spawns nothing (fail-closed).');
  });
});

describe('Peers row with peer detection', () => {
  const peer = (over: Partial<DetectedPeer> = {}): DetectedPeer => ({
    session: 'a1b2c3d4-0000-4000-8000-000000000001',
    worktree: '/repo/.claude/worktrees/other',
    host: 'box',
    host_session: null,
    role: 'solo',
    manager_session: null,
    turn: 12,
    heartbeat_at: NOW_ISO,
    heartbeat_age_minutes: 5,
    claims: [1240],
    names_me: false,
    coordinated: false,
    ...over,
  });
  const rowFor = (peers: DetectResult | undefined, config = SAMPLE_CONFIG) =>
    buildLaunchSummary({ report, config, budget: panel(config, USAGE), statusPage: PAGE, peers }).find((r) => r.key === 'peers') as LaunchRow;
  const askedPeers = (row: LaunchRow) =>
    gateCards([row], { printOnly: false }).flatMap((c) => c.questions).find((q) => q.row === 'peers');

  test('no detection keeps the configured role text', () => {
    expect(rowFor(undefined).value).toBe('solo');
    expect(rowFor(undefined).adjustable).toBe(false);
  });

  test('a clean detection states its reach, never a bare solo', () => {
    const row = rowFor({ verdict: 'solo', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [] });
    expect(row.value).toBe('solo (no live peer in this clone)');
    expect(row.adjustable).toBe(false);
  });

  test('a live peer names its worktree, turn and heartbeat age, and the gate asks', () => {
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [peer()] });
    expect(row.value).toBe('1 live peer in this clone: other (turn 12, heartbeat 5m ago)');
    expect(row.consequence).toContain('never starts as solo');
    expect(row.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
    expect(askedPeers(row)?.options.map((o) => o.label)).toEqual(['Stop', 'Take over after drain']);
  });

  test('join as peer is offered only when a live peer has a host_session', () => {
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [peer({ host_session: 'session_x' })] });
    const options = askedPeers(row)?.options ?? [];
    expect(options.map((o) => o.label)).toEqual(['Stop', 'Join as peer', 'Take over after drain']);
    expect(options[1].description).toContain('session_x');
    for (const o of options) expect(o.description.length).toBeGreaterThan(0);
  });

  const forgeLeg = (over: Partial<DetectResult>): DetectResult => ({
    verdict: 'solo', reach: 'clone+forge', unreadable: 0, unreadable_files: [], peers: [], forge_peers: [], forge_checked: [7, 8], forge_failed: [], ...over,
  });

  test('a forge hold on a queued issue is shown, never a bare solo, and asks nothing', () => {
    const row = rowFor(forgeLeg({ verdict: 'peers', forge_peers: [{ issue: 7, held_by: 'pacer-b' }] }));
    expect(row.value).toBe('no live peer in this clone; another lane holds #7 (pacer-b) on the forge');
    expect(row.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
    expect(row.adjustable).toBe(false);
  });

  test('a forge failure reads unknown, never solo', () => {
    const row = rowFor(forgeLeg({ verdict: 'unknown', forge_failed: [8] }));
    expect(row.value).toBe('unknown (forge unreadable for #8; no live peer in this clone)');
    expect(row.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
  });

  test('a clean forge leg states the issues it cleared', () => {
    expect(rowFor(forgeLeg({})).value).toBe('solo (no live peer in this clone; forge clear for #7, #8)');
  });

  test('print-only mode still asks nothing', () => {
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [peer()] });
    expect(gateCards([row], { printOnly: true })).toEqual([]);
  });

  test('a peer that names this solo session as its manager is coordinated: no question, act as manager', () => {
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [peer({ role: 'peer', names_me: true, coordinated: true })] });
    expect(row.adjustable).toBe(false);
    expect(row.value).toBe('manager of 1 live peer in this clone: other');
    expect(row.consequence).toContain('grants worker slots');
  });

  test('the manager this peer joined is coordinated: no question', () => {
    const config = { ...SAMPLE_CONFIG, usage_budget: { enabled: true, coordination: { role: 'peer', manager_session: 'session_x' } } };
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [peer({ host_session: 'session_x', role: 'manager', coordinated: true })] }, config);
    expect(row.adjustable).toBe(false);
    expect(row.value).toBe('peer of session_x');
  });
  test('join targets the manager, not the first peer listed', () => {
    const solo = peer({ session: 'a0000000-0000-4000-8000-000000000001', host_session: 'session_solo' });
    const mgr = peer({ session: 'c0000000-0000-4000-8000-000000000003', worktree: '/repo/wt-mgr', role: 'manager', host_session: 'session_mgr' });
    const options = askedPeers(rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [solo, mgr] }))?.options ?? [];
    expect(options.find((o) => o.label === 'Join as peer')?.description).toContain('session_mgr');
  });

  test('unreadable records fail closed: unknown, and the gate asks stop or take over', () => {
    const row = rowFor({ verdict: 'unknown', reach: 'clone', unreadable: 2, unreadable_files: ['a.json', 'b.json'], peers: [] });
    expect(row.value).toBe('unknown (2 unreadable: a.json, b.json)');
    expect(row.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
    expect(askedPeers(row)?.options.map((o) => o.label)).toEqual(['Stop', 'Take over after drain']);
  });

  test('unreadable records beside a live peer are named after it', () => {
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 1, unreadable_files: ['x.json'], peers: [peer()] });
    expect(row.value).toBe('1 live peer in this clone: other (turn 12, heartbeat 5m ago); 1 unreadable: x.json');
  });

  test('unreadable records with only coordinated peers still ask', () => {
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 1, unreadable_files: ['x.json'], peers: [peer({ role: 'peer', names_me: true, coordinated: true })] });
    expect(row.adjustable).toBe(true);
    expect(row.value).toBe('unknown (1 unreadable: x.json)');
  });
  test('a manager with a coordinated peer is never offered to join itself when a newcomer arrives', () => {
    const config = { ...SAMPLE_CONFIG, usage_budget: { enabled: true, coordination: { role: 'manager' } } };
    const mine = peer({ session: 'b0000000-0000-4000-8000-000000000002', role: 'peer', host_session: 'session_sub', manager_session: 'session_me', names_me: true, coordinated: true });
    const newcomer = peer({ session: 'd0000000-0000-4000-8000-000000000004', worktree: '/repo/wt-new' });
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [mine, newcomer] }, config);
    expect(askedPeers(row)?.options.map((o) => o.label)).toEqual(['Stop', 'Take over after drain']);
    expect(row.value).toBe('1 live peer in this clone: wt-new (turn 12, heartbeat 5m ago)');
  });

  test('no Join while a live peer runs as peer of this session: joining would orphan its slot requests', () => {
    const mine = peer({ session: 'b0000000-0000-4000-8000-000000000002', role: 'peer', host_session: 'session_sub', manager_session: 'session_me', names_me: true, coordinated: true });
    const newcomer = peer({ session: 'd0000000-0000-4000-8000-000000000004', worktree: '/repo/wt-new', host_session: 'session_new' });
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [mine, newcomer] });
    expect(askedPeers(row)?.options.map((o) => o.label)).toEqual(['Stop', 'Take over after drain']);
  });

  test('no Join when no open peer can be joined, even if a coordinated one could', () => {
    const joined = peer({ session: 'c0000000-0000-4000-8000-000000000003', role: 'manager', host_session: 'session_mgr', coordinated: true });
    const open = peer({ session: 'd0000000-0000-4000-8000-000000000004', worktree: '/repo/wt-new' });
    const row = rowFor({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [joined, open] });
    expect(askedPeers(row)?.options.map((o) => o.label)).toEqual(['Stop', 'Take over after drain']);
  });

  test('more than three unreadable files are named three and counted', () => {
    const files = ['a.json', 'b.json', 'c.json', 'd.json'];
    const row = rowFor({ verdict: 'unknown', reach: 'clone', unreadable: 4, unreadable_files: files, peers: [] });
    expect(row.value).toBe('unknown (4 unreadable: a.json, b.json, c.json, …)');
  });
});

describe('Peers row second-account note', () => {
  const NOTE = '2 accounts read usage with no lane set: set catchup.lane per account';
  const rowWith = (accountWindows: number | undefined, config: Record<string, unknown> = SAMPLE_CONFIG) =>
    buildLaunchSummary({ report, config, budget: panel(config, USAGE), statusPage: PAGE, accountWindows }).find((r) => r.key === 'peers') as LaunchRow;
  const without = rowWith(undefined);

  test('two live account windows and no lane append the note to the value only', () => {
    const row = rowWith(2);
    expect(row.value).toBe(`solo; ${NOTE}`);
    expect(row.consequence).toBe(without.consequence);
    expect(row.adjustable).toBe(without.adjustable);
    expect(row.options).toEqual(without.options);
  });

  test('one account window adds nothing', () => {
    expect(rowWith(1)).toEqual(without);
  });

  test('a configured lane adds nothing', () => {
    const laned = { ...SAMPLE_CONFIG, catchup: { lane: 'kgi' } };
    expect(rowWith(2, laned)).toEqual(rowWith(undefined, laned));
  });
});

describe('decisionsRow in print-only mode', () => {
  test('an interactive launch says the gate still asks; print-only says it asks nothing', () => {
    expect(decisionsRow({}, 0).consequence).toContain('This launch gate still asks.');
    const headless = decisionsRow({}, 0, true).consequence;
    expect(headless).not.toContain('still asks');
    expect(headless).toContain('asks nothing');
  });
});

describe('the worktree cap through the report and the launch summary', () => {
  test('buildStatusReport lowers the Concurrency row and buildLaunchSummary the Budget row', () => {
    const capped = reportWith(CAPPED_RUN_CONTEXT);
    expect(capped.config_rows.find((r) => r.key === 'Concurrency')?.value).toStartWith('1 worker (worktree cap; parallel_max ');
    expect(report.config_rows.find((r) => r.key === 'Concurrency')?.value).not.toContain('worktree cap');
    // Not probed, so the row sizes from parallel_max (3 in the fixture) and the cap lowers it.
    const rows = buildLaunchSummary({ report: capped, config: SAMPLE_CONFIG, budget: NOT_PROBED, statusPage: PAGE, queue: state.queue });
    expect(rows.find((r) => r.key === 'budget')?.value).toContain('1 worker (worktree cap; parallel_max 3)');
  });
});

describe('the Concurrency config row', () => {
  const concurrency = (cap: number | null) =>
    buildConfigRows({ parallel_max: 4 } as Parameters<typeof buildConfigRows>[0], null, undefined, null, cap).find((r) => r.key === 'Concurrency')?.value;

  test('shows parallel_max, and the worktree cap when run-context records one', () => {
    expect(concurrency(null)).toBe('4 workers');
    expect(concurrency(1)).toBe('1 worker (worktree cap; parallel_max 4)');
    expect(concurrency(2)).toBe('2 workers (worktree cap; parallel_max 4)');
  });

  test('shows how far auto-scaling may go, but not while incident mode replaces it', () => {
    const value = (over: object) => buildConfigRows({ parallel_max: 4, scaling: { cap: 12 }, ...over } as Parameters<typeof buildConfigRows>[0], null).find((r) => r.key === 'Concurrency')?.value;
    expect(value({})).toBe('4 workers, auto-scaled 1 to 12');
    expect(value({ incident_mode: { enabled: true } })).toBe('1 worker (incident cap)');
    expect(value({ scaling: { cap: 'x' } })).toContain('scaling.cap: expected an integer');
  });

  test('names the incident cap, not parallel_max, when incident mode set the count the worktree cap lowered', () => {
    const rows = buildConfigRows({ parallel_max: 4, incident_mode: { enabled: true, parallel_max_override: 3 } } as Parameters<typeof buildConfigRows>[0], null, undefined, null, 1);
    expect(rows.find((r) => r.key === 'Concurrency')?.value).toBe('1 worker (worktree cap; incident cap 3)');
  });
});
