import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectStatusReport } from './lib/campaign-status/collect.ts';
import { RETIRED_KEYS_PATH, parseRetiredKeysFile } from './checks/retired-config-keys.check.ts';
import { NOT_PROBED } from './lib/campaign-status/budget.ts';
import { buildLaunchSummary, type LaunchRow } from './lib/campaign-status/launch-summary.ts';
import { buildConfigRows } from './lib/campaign-status/overview.ts';
import { DEFAULT_PACE_GATE, resolvePaceGateThresholds } from './lib/pace-gate.ts';
import { DEFAULT_RESOURCE_GATE } from './lib/resource-gate.ts';
import { resolveCatchup } from './lib/catchup.ts';
import { CONFIDENCE_THRESHOLD, KAIZEN_LOOP_INTERVAL, NEVER_BYPASS } from './lib/config-defaults.ts';
import { DEFAULT_QUEUE_ALLOWANCE } from './lib/ci-capacity.ts';
import { resolveCiCapacityConfig } from './lib/ci-capacity-reader.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, readLaneConfig } from './lib/lane.ts';
import { PR_SIZING_BUDGETS, readPrSizing } from './lib/pr-sizing.ts';
import { DEFAULT_USAGE_BUDGET, resolveUsageBudget, workersAllowed } from './lib/usage-budget.ts';
import { AGENT_WAIT_SOURCE } from './lib/agent-wait.ts';
import { DEFAULT_RULE, fileRegression } from './lib/agent-wait-regression.ts';
import { decideScale, DEFAULT_MB_PER_WORKER, readScaling } from './lib/scale.ts';

// A config written before the dead keys were removed (`src/references/retired-config-keys.json`)
// must still load and run through the real config consumers: the status report, the launch
// summary and the usage-budget resolver. The retired keys carry no behaviour: every live row reads
// the same with or without them.

const root = path.resolve(import.meta.dirname, '..');
const FULL = path.join(root, 'fixtures/campaign-status/full');
const NOW_ISO = '2026-11-13T09:30:00.000Z';

const parsed = parseRetiredKeysFile(JSON.parse(fs.readFileSync(path.join(root, RETIRED_KEYS_PATH), 'utf-8')));
if ('error' in parsed) throw new Error(`${RETIRED_KEYS_PATH}: ${parsed.error}`);
const RETIRED = parsed.keys;

// Live blocks that sit beside the retired keys, so a retired key that bled into a live reading would change a row.
const LIVE_CONFIG = {
  autonomy: { mode: 'full', design_autonomy: false },
  wave_scheduling: { hot_files_max_one_per_wave: ['a.ts'] },
  usage_budget: { enabled: true },
  incident_mode: { enabled: true, parallel_max_override: 2 },
} as Record<string, unknown>;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const setPath = (target: Obj, dotted: string, value: unknown): void => {
  const parts = dotted.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) {
    if (!isObj(node[part])) node[part] = {};
    node = node[part] as Obj;
  }
  node[parts[parts.length - 1]] = value;
};
const getPath = (target: Obj, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((node, part) => (isObj(node) ? node[part] : undefined), target);

// A retired key that is also the parent of another (`issue_484_disposition`) becomes that object,
// or a scalar when `scalarParents` is set.
const withRetiredKeys = (config: Obj, scalarParents = false): Obj => {
  const out = JSON.parse(JSON.stringify(config)) as Obj;
  const leaves = RETIRED.filter((k) => !RETIRED.some((other) => other.startsWith(`${k}.`)));
  for (const key of leaves) setPath(out, key, `legacy ${key}`);
  if (scalarParents) for (const key of RETIRED.filter((k) => !leaves.includes(k))) out[key] = `legacy ${key}`;
  return out;
};

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

// A copy of the fixture campaign whose config.json is the fixture config with `extra` merged over it.
const campaignWith = (extra: Obj): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-legacy-config-'));
  tempDirs.push(dir);
  fs.cpSync(FULL, dir, { recursive: true });
  const base = JSON.parse(fs.readFileSync(path.join(FULL, 'config.json'), 'utf-8')) as Obj;
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ...base, ...extra }));
  return dir;
};

const run = async (dir: string) => {
  const { report, state } = await collectStatusReport(dir, true, NOW_ISO);
  const rows = buildLaunchSummary({
    report,
    config: state.config as Obj,
    budget: { ...NOT_PROBED, reason: 'no --usage given' },
    statusPage: { enabled: false, publishExpected: false, artifact: null, templateVersion: null, nowIso: NOW_ISO },
    queue: state.queue,
  });
  return { report, state, rows };
};
const rowOf = (rows: LaunchRow[], key: string): LaunchRow => rows.find((r) => r.key === key) as LaunchRow;
const without = (rows: LaunchRow[], ...keys: string[]): LaunchRow[] => rows.filter((r) => !keys.includes(r.key));

describe('a legacy config carrying every retired key', () => {
  test('the retired-key list is the one under test: non-empty, and every key lands in the legacy config', () => {
    expect(RETIRED.length).toBeGreaterThanOrEqual(20);
    const legacy = withRetiredKeys(LIVE_CONFIG);
    for (const key of RETIRED) expect(getPath(legacy, key)).toBeDefined();
  });

  test('loads through collectStatusReport with every retired key still present, and reports what a clean config reports', async () => {
    const legacy = await run(campaignWith(withRetiredKeys(LIVE_CONFIG)));
    const clean = await run(campaignWith(LIVE_CONFIG));

    for (const key of RETIRED) expect(getPath(legacy.state.config as Obj, key)).toBeDefined();
    expect(legacy.report.counts).toEqual(clean.report.counts);
    expect(legacy.report.stage_counts).toEqual(clean.report.stage_counts);
    expect(legacy.report.board).toEqual(clean.report.board);
    expect(legacy.report.moves).toEqual(clean.report.moves);
    expect(legacy.report.blockers).toEqual(clean.report.blockers);
    expect(legacy.report.headline).toEqual(clean.report.headline);
  });

  test('the launch summary keeps its 14 rows, and every live row reads the same as without the retired keys', async () => {
    const legacy = await run(campaignWith(withRetiredKeys(LIVE_CONFIG)));
    const clean = await run(campaignWith(LIVE_CONFIG));

    expect(legacy.rows).toHaveLength(14);
    expect(legacy.rows.map((r) => r.key)).toEqual(clean.rows.map((r) => r.key));
    // Decisions differs by the sleep_mode warning and Other config by the names of the leftovers; both are asserted below.
    expect(without(legacy.rows, 'decisions', 'other_config')).toEqual(without(clean.rows, 'decisions', 'other_config'));
  });

  test('the live blocks beside the retired keys still drive their rows', async () => {
    const { rows } = await run(campaignWith(withRetiredKeys(LIVE_CONFIG)));
    expect(rowOf(rows, 'autonomy').value).toContain('mode full');
    expect(rowOf(rows, 'autonomy').value).toContain('design autonomy off');
    expect(rowOf(rows, 'wave_scheduling').value).toBe('1 hot file');
  });

  test('slice C: an owner note under resource_policy or wave_scheduling loads and no row shows it', async () => {
    const notes = {
      resource_policy: { fan_out_override: 'owner decided', mitigations: ['m1', 'm2'], testlock_carveout: { allowed: true, scope: 'this repo', conditions: ['c1'] } },
      wave_scheduling: { shard_by_touch_path: true, rationale: 'owner note text', hot_files_max_one_per_wave: ['a.ts'], batched_checks_pr: { allowed: true, rule: 'r' } },
    };
    const { rows } = await run(campaignWith({ ...LIVE_CONFIG, ...notes }));
    const clean = await run(campaignWith(LIVE_CONFIG));
    expect(rowOf(rows, 'resource_policy')).toEqual(rowOf(clean.rows, 'resource_policy'));
    expect(rowOf(rows, 'wave_scheduling')).toEqual(rowOf(clean.rows, 'wave_scheduling'));
    for (const r of rows.filter((x) => x.key !== 'other_config')) expect(r.value).not.toMatch(/owner decided|owner note text|mitigation|carve-out|shard|batched/);
    expect(rowOf(rows, 'other_config').value).toContain('resource_policy');
    expect(rowOf(rows, 'other_config').value).toContain('wave_scheduling.shard_by_touch_path');
    expect(rowOf(rows, 'other_config').value).toContain('wave_scheduling.rationale');
    const verification = (config: object) => buildConfigRows(config as never, null).find((r) => r.key === 'Verification')?.value;
    expect(verification(notes)).toBe(verification({}));
  });

  test('a leftover sleep_mode is named and ignored on the Decisions row', async () => {
    const legacy = await run(campaignWith(withRetiredKeys(LIVE_CONFIG)));
    const clean = await run(campaignWith(LIVE_CONFIG));
    expect(rowOf(legacy.rows, 'decisions').value).toContain('retired sleep_mode ignored');
    expect(rowOf(clean.rows, 'decisions').value).not.toContain('retired sleep_mode');
  });

  test('Other config adds only retired leftovers to what a clean config already lists', async () => {
    const legacy = await run(campaignWith(withRetiredKeys(LIVE_CONFIG)));
    const clean = await run(campaignWith(LIVE_CONFIG));
    const namesOf = (rows: LaunchRow[]) => rowOf(rows, 'other_config').value.split(', ');
    const added = namesOf(legacy.rows).filter((n) => !namesOf(clean.rows).includes(n));
    expect(added.length).toBeGreaterThan(0);
    for (const name of added) expect(RETIRED.some((k) => k === name || k.startsWith(`${name}.`))).toBe(true);
  });

  test('the usage-budget resolver ignores usage_budget.max_workers', () => {
    const legacy = withRetiredKeys(LIVE_CONFIG);
    expect(getPath(legacy, 'usage_budget.max_workers')).toBeDefined();
    expect(resolveUsageBudget(legacy)).toEqual(resolveUsageBudget(LIVE_CONFIG));
  });

  test('retired gate and pace thresholds set to valid non-default numbers leave the defaults in force', async () => {
    const tuned = {
      ...LIVE_CONFIG,
      resource_policy: {
        ...(LIVE_CONFIG.resource_policy as Obj),
        gate: { defer_below_mem_mb: 1000, full_above_mem_mb: 1500, defer_above_load_ratio: 9, full_below_load_ratio: 8, defer_above_dstate: 99 },
        pace: { max_age_seconds: 30, throttle_pct: 10, throttle_ratio: 5, scale_up_ratio: 0.1 },
        gh_budget: { back_off_pct: 60, stop_pct: 50 },
      },
    };
    const { rows } = await run(campaignWith(tuned));
    expect(rowOf(rows, 'resource_policy').value).toContain(`gate defers below ${DEFAULT_RESOURCE_GATE.deferBelowMemMb} MB`);
    expect(rowOf(rows, 'resource_policy').value).toContain(`pace max age ${DEFAULT_PACE_GATE.maxAgeSeconds} s`);
    expect(rowOf(rows, 'pacing').value).toContain(`pace gate max age ${DEFAULT_PACE_GATE.maxAgeSeconds} s`);
    expect(resolvePaceGateThresholds(tuned)).toEqual(DEFAULT_PACE_GATE);
  });

  test('resource_policy.pace.stop_pct stays live beside the retired pace keys', () => {
    const t = resolvePaceGateThresholds({ resource_policy: { pace: { stop_pct: 100, max_age_seconds: 30 } } });
    expect(t).toEqual({ ...DEFAULT_PACE_GATE, stopPct: 100, fiveHourStopPct: 100 });
  });

  test('retired pr_sizing budgets, peer_floor, queue_allowance and claim_lease_hours set to valid non-default values leave the defaults in force', () => {
    const tuned = {
      wave_scheduling: {
        pr_sizing: {
          consumer_gate_ready: true,
          max_loc: 50, max_files: 2, max_issues: 9, max_criteria: 3, max_domains: 1, join_threshold: 5, mean_threshold: 5,
          weights: { epic: 99 }, size_loc: { xs: 1 },
        },
      },
      usage_budget: { coordination: { role: 'peer', manager_session: 's', peer_floor: 4 } },
      ci_capacity: { enabled: true, lanes: ['ci'], queue_allowance: 7 },
      catchup: { lane: 'acct-a', claim_lease_hours: 2 },
    };
    const sizing = readPrSizing(tuned);
    expect(sizing.consumer_gate_ready).toBe(true);
    for (const key of Object.keys(PR_SIZING_BUDGETS) as (keyof typeof PR_SIZING_BUDGETS)[]) expect(sizing[key]).toEqual(PR_SIZING_BUDGETS[key]);
    expect(resolveUsageBudget(tuned).coordination).toEqual({ role: 'peer', manager_session: 's', peer_floor: DEFAULT_USAGE_BUDGET.coordination.peer_floor });
    expect(resolveCiCapacityConfig(tuned)).toEqual({ enabled: true, lanes: ['ci'] });
    expect(DEFAULT_QUEUE_ALLOWANCE).toBe(1);
    expect(readLaneConfig(tuned)).toEqual({ lane: 'acct-a', leaseHours: DEFAULT_CLAIM_LEASE_HOURS });
    expect(resolveCatchup(tuned)).not.toHaveProperty('claim_lease_hours');
  });

  test('retired kaizen and autonomy knobs set to non-default values leave the fixed values in force', async () => {
    const tuned = {
      ...LIVE_CONFIG,
      kaizen: { enabled: true, trigger: 'every-n-loops', loop_interval: 2, min_priority: 50, max_issues_per_wave: 3 },
      autonomy: { confidence_threshold: 95, design_dominance_delta: 5, never_bypass: ['destructive'] },
    };
    const { rows } = await run(campaignWith(tuned));
    expect(rowOf(rows, 'autonomy').value).toContain(`confidence threshold ${CONFIDENCE_THRESHOLD}`);
    expect(rowOf(rows, 'autonomy').value).toContain(`${NEVER_BYPASS.length} never-bypass triggers`);
    expect(rowOf(rows, 'kaizen_staging').consequence).toContain(`every ${KAIZEN_LOOP_INTERVAL} loops`);
  });

  test('a retired parent key written as a scalar (issue_484_disposition: "...") loads too', async () => {
    const { report, state, rows } = await run(campaignWith(withRetiredKeys(LIVE_CONFIG, true)));
    expect((state.config as Obj).issue_484_disposition).toBe('legacy issue_484_disposition');
    expect(rows).toHaveLength(14);
    expect(report.counts).toBeDefined();
  });

  test('retired agent_wait keys set to non-default values leave DEFAULT_RULE (25% / 7 days) in force', async () => {
    const now = '2026-12-23T12:00:00.000Z';
    const day = 24 * 60 * 60 * 1000;
    const make = (pr: number, minutes: number, daysAgo: number) => ({
      issue: pr + 1000,
      pr,
      merged_at: new Date(Date.parse(now) - daysAgo * day).toISOString(),
      source: AGENT_WAIT_SOURCE,
      heads: 1,
      agent_wait_ms: minutes * 60_000,
      reason: null,
    });
    const readings = [
      ...[1, 2, 3, 4, 5].map((pr) => make(pr, 10, 10)),
      ...[6, 7, 8, 9, 10].map((pr) => make(pr, 13, 3)),
    ];
    let filed = 0;
    const line = await fileRegression(readings, {
      now,
      config: { agent_wait: { regression_pct: 99, window_days: 2 } } as never,
      openAdapter: () => ({
        issueList: async () => [],
        issueCreate: async (params) => {
          filed++;
          return { number: 99, title: params.title, body: params.body, labels: [], milestone: null, state: 'OPEN' };
        },
      }),
    });
    expect(DEFAULT_RULE).toEqual({ regression_pct: 25, window_days: 7 });
    expect(filed).toBe(1);
    expect(line).toContain('Agent wait regression filed as #99');
  });

  test('retired scaling.mb_per_worker and autonomy.scope leave DEFAULT_MB_PER_WORKER (1000) and live scaling/autonomy keys in force', async () => {
    const tuned = {
      ...LIVE_CONFIG,
      scaling: { floor: 2, cap: 12, mb_per_worker: 2500 },
      autonomy: { mode: 'full', design_autonomy: false, scope: 'entire backlog' },
    };
    const scaling = readScaling(tuned, 4);
    expect(scaling).toEqual({ floor: 2, cap: 12 });
    expect(DEFAULT_MB_PER_WORKER).toBe(1000);
    const decision = decideScale({
      live: 4,
      ready: 40,
      parallel_max: 4,
      scaling,
      previous: { capacity: 4, target: 4, age_minutes: 5 },
      tokens_fit: 12,
      host: { mem_available_mb: 3600, load1: 1, cores: 16, mem_pressure_avg60: 0 },
    });
    expect(decision).toMatchObject({ target: 5, limited_by: 'memory' });

    const { rows } = await run(campaignWith(tuned));
    expect(rowOf(rows, 'autonomy').value).toContain('mode full');
    expect(rowOf(rows, 'other_config').value).toContain('scaling.mb_per_worker');
    expect(rowOf(rows, 'other_config').value).toContain('autonomy.scope');
  });

  test('retired usage_budget.rates.* leave fixed DEFAULT_USAGE_BUDGET.rates in force while measured weekly rates still override', async () => {
    const tuned = {
      ...LIVE_CONFIG,
      usage_budget: {
        enabled: true,
        weekly: { target_at_reset: 100 },
        rates: {
          orchestrator_pct_per_hour: 1,
          worker_pct_per_hour: 1,
          orchestrator_weekly_pct_per_hour: 0.01,
          worker_weekly_pct_per_hour: 0.01,
        },
      },
    };
    const resolved = resolveUsageBudget(tuned);
    expect(resolved.rates).toEqual(DEFAULT_USAGE_BUDGET.rates);
    expect(resolved.rates).toEqual({
      orchestrator_pct_per_hour: 6,
      worker_pct_per_hour: 7,
      orchestrator_weekly_pct_per_hour: 0.1,
      worker_weekly_pct_per_hour: 0.15,
    });
    const now = 1_800_000_000;
    const hour = 3600;
    const weekOnly90 = { seven_day: { used_percentage: 90, resets_at: now + 100 * hour } };
    expect(workersAllowed(weekOnly90, now, resolved, 9).verdict).toBe('PACE-WAIT');
    expect(
      workersAllowed(weekOnly90, now, resolved, 9, { orchestrator_weekly_pct_per_hour: 0.01, worker_weekly_pct_per_hour: 0.02 }),
    ).toMatchObject({ verdict: 'GO', workers: 4 });

    const { rows } = await run(campaignWith(tuned));
    expect(rowOf(rows, 'other_config').value).toContain('usage_budget.rates');
  });
});
