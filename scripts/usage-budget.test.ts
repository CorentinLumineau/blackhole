import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { root } from './lib/build/paths.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { parseUsage } from './usage-budget.ts';
import { acquireSlot, resolveStore } from './lib/worker-slots.ts';

const cli = path.join(root, 'scripts', 'usage-budget.ts');
const NOW = 1_800_000_000;
const HOUR = 3600;
const usageJson = (five: number, week?: number) =>
  JSON.stringify({
    five_hour: { used_percentage: five, resets_at: NOW + 4 * HOUR },
    ...(week === undefined ? {} : { seven_day: { used_percentage: week, resets_at: NOW + 3 * 24 * HOUR } }),
  });

const ACCOUNT = 'usage-budget-test';

const run = (dir: string, args: string[], config: unknown = { usage_budget: { enabled: true } }) => {
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  const r = spawnSync('bun', ['run', cli, '--config', configPath, '--now', String(NOW), '--parallel-max', '3', ...args], {
    encoding: 'utf-8',
    env: { PATH: process.env.PATH ?? '', BLACKHOLE_ACCOUNT: ACCOUNT },
  });
  return { code: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : null, err: r.stderr };
};

describe('usage-budget CLI', () => {
  const cases: [string, string, string][] = [
    ['GO', usageJson(10, 10), 'GO'],
    ['NO-SPAWN', usageJson(85, 10), 'NO-SPAWN'],
    ['STOP-WORKERS', usageJson(90, 10), 'STOP-WORKERS'],
    ['NO-NEW-STARTS', usageJson(10, 92), 'NO-NEW-STARTS'],
    ['STOP-CAMPAIGN', usageJson(10, 95), 'STOP-CAMPAIGN'],
    ['NO-SPAWN beats NO-NEW-STARTS (weekly 93% with five-hour 87%)', usageJson(87, 93), 'NO-SPAWN'],
    ['GO (weekly-only plan, no five_hour)', JSON.stringify({ seven_day: { used_percentage: 5, resets_at: NOW + HOUR } }), 'GO'],
  ];
  for (const [name, usage, verdict] of cases) {
    test(`exits 0 on ${name}`, () => {
      withTempDir('usage-budget-cli', (dir) => {
        const r = run(dir, ['--usage', usage]);
        expect(r.code).toBe(0);
        expect(r.out.verdict).toBe(verdict);
      });
    });
  }

  test('wake_at: NO-SPAWN wakes at five-hour reset, NO-NEW-STARTS at weekly reset, STOP-CAMPAIGN is null (ADR-148)', () => {
    withTempDir('usage-budget-cli', (dir) => {
      expect(run(dir, ['--usage', usageJson(85, 10)]).out).toMatchObject({ verdict: 'NO-SPAWN', wake_at: NOW + 4 * HOUR });
      expect(run(dir, ['--usage', usageJson(10, 92)]).out).toMatchObject({ verdict: 'NO-NEW-STARTS', wake_at: NOW + 3 * 24 * HOUR });
      expect(run(dir, ['--usage', usageJson(10, 95)]).out).toMatchObject({ verdict: 'STOP-CAMPAIGN', wake_at: null });
    });
  });

  test('--ci-capacity lowers workers when queued jobs exceed idle runners and reports why', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const r = run(dir, ['--usage', usageJson(10, 10), '--ci-capacity', '{"idle_runners":0,"queued_jobs":3}']);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ verdict: 'GO', workers: 1 });
      expect(r.out.reasons.join(' ')).toContain('ci capacity');
    });
  });

  test('--ci-capacity never raises workers and leaves a blocking verdict at zero', () => {
    withTempDir('usage-budget-cli', (dir) => {
      expect(run(dir, ['--usage', usageJson(10, 10), '--ci-capacity', '{"idle_runners":9,"queued_jobs":0}']).out.workers).toBe(run(dir, ['--usage', usageJson(10, 10)]).out.workers);
      expect(run(dir, ['--usage', usageJson(90, 10), '--ci-capacity', '{"idle_runners":9,"queued_jobs":0}']).out.workers).toBe(0);
    });
  });

  test('--ci-capacity-file is read like the inline flag; an unreadable file fails open', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const file = path.join(dir, 'ci.json');
      fs.writeFileSync(file, '{"idle_runners":0,"queued_jobs":3}');
      expect(run(dir, ['--usage', usageJson(10, 10), '--ci-capacity-file', file]).out.workers).toBe(1);
      const missing = run(dir, ['--usage', usageJson(10, 10), '--ci-capacity-file', path.join(dir, 'absent.json')]);
      expect(missing.code).toBe(0);
      expect(missing.out.workers).toBe(run(dir, ['--usage', usageJson(10, 10)]).out.workers);
      expect(missing.err).toContain('ci capacity');
    });
  });

  test('a malformed --ci-capacity fails open: warns, exit 0, workers unchanged', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const r = run(dir, ['--usage', usageJson(10, 10), '--ci-capacity', '{"idle_runners":-1,"queued_jobs":0}']);
      expect(r.code).toBe(0);
      expect(r.out.workers).toBe(run(dir, ['--usage', usageJson(10, 10)]).out.workers);
      expect(r.err).toContain('ci capacity');
    });
  });

  test('--ci-capacity with no value, or both ci flags together, warn and leave workers unchanged', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const base = run(dir, ['--usage', usageJson(10, 10)]).out.workers;
      const valueless = run(dir, ['--usage', usageJson(10, 10), '--ci-capacity']);
      expect(valueless.code).toBe(0);
      expect(valueless.out.workers).toBe(base);
      expect(valueless.err).toContain('--ci-capacity needs a value');
      const file = path.join(dir, 'ci.json');
      fs.writeFileSync(file, '{"idle_runners":0,"queued_jobs":3}');
      const both = run(dir, ['--usage', usageJson(10, 10), '--ci-capacity', '{"idle_runners":0,"queued_jobs":3}', '--ci-capacity-file', file]);
      expect(both.code).toBe(0);
      expect(both.out.workers).toBe(base);
      expect(both.err).toContain('exclusive');
    });
  });

  test('--ci-capacity with every runner busy caps workers before anything queues', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const r = run(dir, ['--usage', usageJson(10, 10), '--ci-capacity', '{"idle_runners":0,"busy_runners":2,"queued_jobs":0}']);
      expect(r.out.workers).toBe(1);
      expect(r.out.reasons.join(' ')).toContain('busy');
    });
  });

  test('--slot-cap lowers workers to the slots other sessions leave free, to zero when all are held', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const slotsDir = path.join(dir, 'slots');
      const base = run(dir, ['--usage', usageJson(10, 10)]).out.workers;
      expect(base).toBeGreaterThan(1);
      const store = resolveStore({ dir: slotsDir, account: ACCOUNT });
      acquireSlot(store, { session: 'other', repo: 'r', issue: 1, cap: 4 }, NOW * 1000);
      const capped = run(dir, ['--usage', usageJson(10, 10), '--slot-cap', '2', '--slots-dir', slotsDir]);
      expect(capped.out.workers).toBe(1);
      expect(capped.out.reasons.join(' ')).toContain('worker slots');
      acquireSlot(store, { session: 'other', repo: 'r', issue: 2, cap: 4 }, NOW * 1000);
      expect(run(dir, ['--usage', usageJson(10, 10), '--slot-cap', '2', '--slots-dir', slotsDir]).out.workers).toBe(0);
    });
  });

  test('a worker_cap recorded in run-context.json caps workers on every verdict, budget on or off', () => {
    withTempDir('usage-budget-cli', (dir) => {
      fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ route: { worker_cap: 1 } }));
      const on = run(dir, ['--usage', usageJson(10, 10)]);
      expect(on.out).toMatchObject({ verdict: 'GO', workers: 1 });
      expect(on.out.reasons.join(' ')).toContain('git worktree add');
      const off = run(dir, ['--host', 'cursor'], { usage_budget: { enabled: false } });
      expect(off.out).toMatchObject({ verdict: 'unavailable', workers: 1 });
    });
  });

  test('a run-context.json that does not parse gives no worker count, since its worker_cap is unknown', () => {
    withTempDir('usage-budget-cli', (dir) => {
      fs.writeFileSync(path.join(dir, 'run-context.json'), '{not json');
      const r = run(dir, ['--usage', usageJson(10, 10)]);
      expect(r.code).toBe(2);
      expect(r.err).toContain('run-context.json');
    });
  });

  test('a bad --slot-cap fails open: warns, exit 0, workers unchanged', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const r = run(dir, ['--usage', usageJson(10, 10), '--slot-cap', 'many']);
      expect(r.code).toBe(0);
      expect(r.out.workers).toBe(run(dir, ['--usage', usageJson(10, 10)]).out.workers);
      expect(r.err).toContain('--slot-cap');
    });
  });

  test('usage_budget.windows drops a --usage window: weekly-only gating', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const r = run(dir, ['--usage', usageJson(95, 10)], { usage_budget: { enabled: true, windows: ['seven_day'] } });
      expect(r.out.verdict).toBe('GO');
    });
  });

  test('disabled / omitted usage_budget keeps stop lines active and returns GO with parallel_max (never scaling.cap) below them (ADR-148)', () => {
    withTempDir('usage-budget-cli', (dir) => {
      expect(run(dir, ['--usage', usageJson(99, 99)], {}).out).toMatchObject({ verdict: 'STOP-CAMPAIGN', workers: 0, wake_at: null });
      expect(run(dir, ['--usage', usageJson(87, 93)], { usage_budget: { enabled: false } }).out).toMatchObject({ verdict: 'NO-SPAWN', workers: 0, wake_at: NOW + 4 * HOUR });
      expect(run(dir, ['--usage', usageJson(80, 10)], {}).out).toMatchObject({ verdict: 'GO', workers: 3 });
      // With a scaling block and sizing off, fit stays parallel_max (3), never scaling.cap (12)
      expect(run(dir, ['--usage', usageJson(10, 10)], { parallel_max: 3, scaling: { cap: 12 } }).out).toMatchObject({ verdict: 'GO', workers: 3, fit: 3 });
    });
  });

  test('equal weekly lines with a target stay valid when enabled is false or omitted, with and without --floor (ADR-148)', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const weekly99 = usageJson(10, 99);
      const weekly100 = usageJson(10, 100);
      for (const base of [{ enabled: false }, {}]) {
        const eq80 = { usage_budget: { ...base, weekly: { target_at_reset: 80, no_new_starts_at: 80, stop_campaign_at: 80 } } };
        expect(run(dir, ['--usage', weekly99], eq80)).toMatchObject({ code: 0, out: { verdict: 'STOP-CAMPAIGN', workers: 0 } });
        expect(run(dir, ['--floor', '50', '--usage', weekly99], eq80)).toMatchObject({ code: 0, out: { verdict: 'STOP-CAMPAIGN', workers: 0 } });

        const eq100 = { usage_budget: { ...base, weekly: { target_at_reset: 100, no_new_starts_at: 100 } } };
        expect(run(dir, ['--usage', weekly99], eq100)).toMatchObject({ code: 0, out: { verdict: 'GO', workers: 3 } });
        expect(run(dir, ['--usage', weekly100], eq100)).toMatchObject({ code: 0, out: { verdict: 'STOP-CAMPAIGN', workers: 0 } });
        expect(run(dir, ['--floor', '50', '--usage', weekly99], eq100)).toMatchObject({ code: 0, out: { verdict: 'STOP-CAMPAIGN', workers: 0 } });
      }
    });
  });

  test('echoes the 5-hour and weekly % it judged, for pace-log --usage', () => {
    withTempDir('usage-budget-cli', (dir) => {
      expect(run(dir, ['--usage', usageJson(42, 61)]).out).toMatchObject({ five_hour_pct: 42, weekly_pct: 61 });
      expect(run(dir, ['--usage', usageJson(42)]).out).toMatchObject({ five_hour_pct: 42, weekly_pct: null });
      expect(run(dir, ['--usage', usageJson(42, 61)], {}).out).toMatchObject({ five_hour_pct: 42, weekly_pct: 61 });
    });
  });

  test('stale rate-limit cache returns unavailable with workers 1 and fit 1 even with scaling block, CI reading, or slot cap (ADR-148)', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const cache = path.join(dir, 'stale.json');
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: JSON.parse(usageJson(10, 10)) }));
      fs.utimesSync(cache, NOW - 900, NOW - 900);
      const plain = run(dir, ['--host', 'claude', '--cache', cache], {});
      expect(plain.code).toBe(0);
      expect(plain.out).toMatchObject({ verdict: 'unavailable', workers: 1 });
      expect(plain.out.reasons[0]).toContain('stale');

      const withScaling = run(dir, ['--host', 'claude', '--cache', cache], { parallel_max: 3, scaling: { floor: 2, cap: 12 }, usage_budget: { enabled: true } });
      expect(withScaling.out).toMatchObject({ verdict: 'unavailable', workers: 1, fit: 1 });

      const withCi = run(dir, ['--host', 'claude', '--cache', cache, '--ci-capacity', '{"idle_runners":4,"queued_jobs":0}'], { usage_budget: { enabled: true } });
      expect(withCi.out).toMatchObject({ verdict: 'unavailable', workers: 1, fit: 1, ci: { idle_runners: 4, queued_jobs: 0 } });

      const slotsDir = path.join(dir, 'slots');
      const withSlots = run(dir, ['--host', 'claude', '--cache', cache, '--slot-cap', '4', '--slots-dir', slotsDir], { usage_budget: { enabled: true } });
      expect(withSlots.out).toMatchObject({ verdict: 'unavailable', workers: 1, fit: 1, free_slots: 4 });
    });
  });

  test('reads the statusline cache through readRateLimits when --usage is absent', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const cache = path.join(dir, 'rl.json');
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: JSON.parse(usageJson(90, 10)) }));
      fs.utimesSync(cache, NOW, NOW);
      expect(run(dir, ['--host', 'claude', '--cache', cache]).out.verdict).toBe('STOP-WORKERS');
    });
  });

  test('the host recorded in run-context.json picks the usage source', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const cache = path.join(dir, 'rl.json');
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: JSON.parse(usageJson(90, 10)) }));
      fs.utimesSync(cache, NOW, NOW);
      fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ context: { host: { value: 'claude', source: 'env' } } }));
      expect(run(dir, ['--cache', cache]).out.verdict).toBe('STOP-WORKERS');
    });
  });

  test('cursor has no readable usage source: unavailable with the reason, never GO', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const cache = path.join(dir, 'rl.json');
      fs.writeFileSync(cache, JSON.stringify({ rate_limits: JSON.parse(usageJson(10, 10)) }));
      fs.utimesSync(cache, NOW, NOW);
      const r = run(dir, ['--host', 'cursor', '--cache', cache]);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ verdict: 'unavailable', workers: 3 });
      expect(r.out.reasons[0]).toContain('cursor: no readable usage source');
    });
  });

  test('a missing cache is unavailable, never an error', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const r = run(dir, ['--host', 'claude', '--cache', path.join(dir, 'nope.json')]);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ verdict: 'unavailable', workers: 3 });
      expect(r.out.reasons[0]).toContain('no rate-limit cache');
    });
  });

  const bad: [string, string[]][] = [
    ['non-JSON --usage', ['--usage', '{nope']],
    ['non-object --usage', ['--usage', '[1]']],
    ['a window with string numbers', ['--usage', '{"five_hour":{"used_percentage":"9","resets_at":1}}']],
    ['used_percentage above 100', ['--usage', '{"five_hour":{"used_percentage":101,"resets_at":5}}']],
    ['negative used_percentage', ['--usage', '{"seven_day":{"used_percentage":-1,"resets_at":5}}']],
    ['resets_at not positive', ['--usage', '{"five_hour":{"used_percentage":5,"resets_at":0}}']],
    ['--usage with no windows', ['--usage', '{}']],
    ['a bad --parallel-max', ['--parallel-max', 'x', '--usage', usageJson(1)]],
    ['an unknown flag', ['--bogus', '1', '--usage', usageJson(1)]],
  ];
  for (const [name, args] of bad) {
    test(`exits 2 on ${name}`, () => {
      withTempDir('usage-budget-cli', (dir) => {
        expect(run(dir, args).code).toBe(2);
      });
    });
  }

  test('exits 2 on an invalid config and names the key path', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const r = run(dir, ['--usage', usageJson(1)], { usage_budget: { enabled: true, five_hour: { no_spawn_at: 0 } } });
      expect(r.code).toBe(2);
      expect(r.err).toContain('usage_budget.five_hour');
    });
  });
});

describe('usage-budget CLI weekly pacing', () => {
  const weekOnly = (used: number, hours: number) => JSON.stringify({ seven_day: { used_percentage: used, resets_at: NOW + hours * HOUR } });
  const paced = { usage_budget: { enabled: true, weekly: { target_at_reset: 100 } } };

  test('seven_day only with a target prints GO and the weekly fit', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const r = run(dir, ['--usage', weekOnly(21, 110)], paced);
      expect(r.code).toBe(0);
      // fixed defaults 0.1 + 0.15/worker: (79/110 - 0.1)/0.15 = 4.12 -> 4, clamped to parallel_max 3
      expect(r.out).toMatchObject({ verdict: 'GO', workers: 3, weekly_fit: 4 });
      expect(r.err).toContain('weekly fit 4 worker(s) toward 100% at reset');
    });
  });
  test('prints PACE-WAIT with its wake time', () => {
    withTempDir('usage-budget-cli', (dir) => {
      // 0.05% left over the 15-minute floor fits no worker before the reset
      const r = run(dir, ['--usage', weekOnly(99.95, 1)], paced);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ verdict: 'PACE-WAIT', workers: 0, wake_at: NOW + HOUR });
      expect(r.err).toContain(`PACE-WAIT until ${NOW + HOUR}`);
    });
  });
  test('a malformed --usage exits 2 even when the budget is disabled', () => {
    withTempDir('usage-budget-cli', (dir) => {
      expect(run(dir, ['--usage', '{nope'], {}).code).toBe(2);
    });
  });
});

describe('usage-budget CLI with a scaling block', () => {
  const scaled = { parallel_max: 3, scaling: { cap: 12 }, usage_budget: { enabled: true } };
  const oneHourLeft = JSON.stringify({
    five_hour: { used_percentage: 14, resets_at: NOW + HOUR },
    seven_day: { used_percentage: 20, resets_at: NOW + 3 * 24 * HOUR },
  });

  test('workers keeps its ceiling, fit says how many the tokens carry up to scaling.cap', () => {
    withTempDir('usage-budget-cli', (dir) => {
      // fixed defaults 6/7: (90 - 14)/1 h = 76 %/h; (76 - 6)/7 = 10
      expect(run(dir, ['--usage', oneHourLeft], scaled).out).toMatchObject({ verdict: 'GO', workers: 3, fit: 10, ci: null, free_slots: null });
      const ci = run(dir, ['--usage', oneHourLeft, '--ci-capacity', '{"idle_runners":0,"busy_runners":2,"queued_jobs":3}'], scaled).out;
      expect(ci).toMatchObject({ workers: 1, fit: 10, ci: { idle_runners: 0, busy_runners: 2, queued_jobs: 3 } });
    });
  });

  test('without the block the line is as before; a malformed one exits 2 with its key', () => {
    withTempDir('usage-budget-cli', (dir) => {
      expect(run(dir, ['--usage', usageJson(10, 20)]).out).not.toHaveProperty('fit');
      const bad = run(dir, ['--usage', usageJson(10, 20)], { scaling: { floor: 0 } });
      expect(bad.code).toBe(2);
      expect(bad.err).toContain('scaling.floor');
    });
  });

  test('with scaling enabled and unreadable usage (limits === null), fit stays parallel_max instead of scaling.cap', () => {
    withTempDir('usage-budget-cli', (dir) => {
      const missing = run(dir, ['--host', 'claude', '--cache', path.join(dir, 'absent.json')], scaled);
      expect(missing.code).toBe(0);
      expect(missing.out).toMatchObject({ verdict: 'unavailable', workers: 3, fit: 3 });
      const cursor = run(dir, ['--host', 'cursor'], scaled);
      expect(cursor.code).toBe(0);
      expect(cursor.out).toMatchObject({ verdict: 'unavailable', workers: 3, fit: 3 });
    });
  });
});

describe('parseUsage', () => {
  test('keeps only the two known windows', () => {
    expect(parseUsage('{"five_hour":{"used_percentage":1,"resets_at":2},"extra":3}')).toEqual({
      five_hour: { used_percentage: 1, resets_at: 2 },
    });
  });
});

describe('parseUsage refusals', () => {
  test.each([
    ['{nope', '--usage is not valid JSON'],
    ['[]', '--usage must be a JSON object'],
    ['null', '--usage must be a JSON object'],
    ['{"five_hour":{"used_percentage":101,"resets_at":2}}', '--usage five_hour must be'],
    ['{"seven_day":{"used_percentage":1,"resets_at":0}}', '--usage seven_day must be'],
  ])('refuses %s', (raw, message) => {
    expect(() => parseUsage(raw)).toThrow(message);
  });
});

describe('usage-budget CLI --floor (catchup gate)', () => {
  const week = (used: number) => JSON.stringify({ five_hour: { used_percentage: 40, resets_at: NOW + HOUR }, seven_day: { used_percentage: used, resets_at: NOW + 3 * 24 * HOUR } });
  const base = { usage_budget: { enabled: false } };

  test('below the floor is GO and echoes floor_pct, whatever usage_budget.enabled says', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const r = run(dir, ['--floor', '87.5', '--usage', week(70)], base);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ verdict: 'GO', floor_pct: 87.5 });
    });
  });

  test('at or over the floor waits for the line instead of stopping, with a wake in the future', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const r = run(dir, ['--floor', '51.43', '--usage', week(52)]);
      expect(r.out).toMatchObject({ verdict: 'PACE-WAIT', workers: 0 });
      expect(r.out.wake_at).toBeGreaterThan(NOW);
    });
  });

  test('a plan with no five_hour window passes on the weekly line alone, with no burn flag', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const weeklyOnly = JSON.stringify({ seven_day: { used_percentage: 40, resets_at: NOW + 3 * 24 * HOUR } });
      const r = run(dir, ['--floor', '51.43', '--usage', weeklyOnly]);
      expect(r.out).toMatchObject({ verdict: 'GO', five_hour_pct: null, weekly_pct: 40 });
      expect(r.out.workers).toBeGreaterThanOrEqual(1);
      const ahead = run(dir, ['--floor', '51.43', '--usage', JSON.stringify({ seven_day: { used_percentage: 60, resets_at: NOW + 3 * 24 * HOUR } })]);
      expect(ahead.out.verdict).toBe('PACE-WAIT');
    });
  });

  test('--weekly-target and --five-hour-target without --floor exit 2 instead of being ignored', () => {
    withTempDir('usage-budget-floor', (dir) => {
      for (const flag of ['--weekly-target', '--five-hour-target']) {
        const r = run(dir, [flag, '100', '--usage', week(10)]);
        expect(r.code).toBe(2);
        expect(r.err).toContain('need --floor');
      }
    });
  });

  test('--weekly-target moves the wake of this call only', () => {
    withTempDir('usage-budget-floor', (dir) => {
      // The floor passed is the line pace-floor.ts prints for the same target (51.43 at 90%, 57.14 at 100%).
      const wake = (floor: string, extra: string[]) => run(dir, ['--floor', floor, '--usage', week(58), ...extra]).out.wake_at;
      expect(wake('57.14', ['--weekly-target', '100'])).toBeGreaterThan(NOW);
      expect(run(dir, ['--floor', '51.43', '--usage', week(52)]).out.wake_at).toBeGreaterThan(NOW);
      expect(run(dir, ['--floor', '57.14', '--pinned-floor', '--usage', week(58)]).out).toMatchObject({ verdict: 'STOP-CAMPAIGN', wake_at: null });
      expect(run(dir, ['--floor', '51.43', '--usage', week(52), '--five-hour-target', '0']).code).toBe(2);
    });
  });

  test('no usage source is SKIP with a stderr line, where the plain call is unavailable', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const none = ['--cache', path.join(dir, 'missing.json'), '--host', 'claude'];
      const r = run(dir, ['--floor', '87.5', ...none]);
      expect(r.code).toBe(0);
      expect(r.out.verdict).toBe('SKIP');
      expect(r.err).toContain('usage-budget: SKIP:');
      expect(run(dir, none).out.verdict).toBe('unavailable');
    });
  });

  test('a five-hour-only reading is SKIP', () => {
    withTempDir('usage-budget-floor', (dir) => {
      expect(run(dir, ['--floor', '87.5', '--usage', usageJson(40)]).out.verdict).toBe('SKIP');
    });
  });

  test('the catchup.five_hour block is honoured', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const usage = JSON.stringify({ five_hour: { used_percentage: 65, resets_at: NOW + HOUR }, seven_day: { used_percentage: 50, resets_at: NOW + 3 * 24 * HOUR } });
      const r = run(dir, ['--floor', '87.5', '--usage', usage], { catchup: { five_hour_target_pct: 100, five_hour: { no_spawn_at: 60, stop_workers_at: 70 } } });
      expect(r.out).toMatchObject({ verdict: 'PACE-WAIT', wake_at: NOW + HOUR });
    });
  });

  test('config.json is never written', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const configPath = path.join(dir, 'config.json');
      run(dir, ['--floor', '87.5', '--usage', week(70)]);
      const before = fs.readFileSync(configPath);
      run(dir, ['--floor', '87.5', '--usage', week(70)]);
      expect(fs.readFileSync(configPath).equals(before)).toBe(true);
    });
  });

  test('a 0 floor pinned by the owner stops the campaign, not a usage error', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const r = run(dir, ['--floor', '0', '--pinned-floor', '--usage', week(3)]);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ verdict: 'STOP-CAMPAIGN', floor_pct: 0, wake_at: null });
    });
  });

  test('an unmarked 0 floor with usage at the line waits instead of stopping', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const r = run(dir, ['--floor', '0', '--usage', week(3)]);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ verdict: 'PACE-WAIT', floor_pct: 0, workers: 0 });
      // The 0 floor is below the line standing now, so the next round recomputes at once.
      expect(r.out.wake_at).toBe(NOW);
    });
  });

  test('--pinned-floor without --floor exits 2', () => {
    withTempDir('usage-budget-floor', (dir) => {
      expect(run(dir, ['--pinned-floor', '--usage', week(3)]).code).toBe(2);
    });
  });

  test('--usage-file feeds the floor gate, so an app-only host is GO below the floor', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const file = path.join(dir, 'usage.json');
      fs.writeFileSync(file, JSON.stringify({ plan: 'max', read_at: NOW - 5, windows: [
        { name: 'five_hour', used_pct: 40, resets_at: NOW + HOUR },
        { name: 'seven_day', used_pct: 70, resets_at: NOW + 3 * 24 * HOUR },
      ] }));
      const none = ['--cache', path.join(dir, 'missing.json'), '--host', 'claude'];
      const r = run(dir, ['--floor', '87.5', '--usage-file', file, ...none]);
      expect(r.code).toBe(0);
      expect(r.out).toMatchObject({ verdict: 'GO', weekly_pct: 70, floor_pct: 87.5 });
    });
  });

  test('an unreadable --usage-file fails closed as SKIP under --floor', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const none = ['--cache', path.join(dir, 'missing.json'), '--host', 'claude'];
      const r = run(dir, ['--floor', '87.5', '--usage-file', path.join(dir, 'absent.json'), ...none]);
      expect(r.code).toBe(0);
      expect(r.out.verdict).toBe('SKIP');
      expect(r.err).toContain('usage-budget: SKIP:');
    });
  });

  test('--usage and --usage-file together exit 2', () => {
    withTempDir('usage-budget-floor', (dir) => {
      expect(run(dir, ['--floor', '87.5', '--usage', week(10), '--usage-file', path.join(dir, 'u.json')]).code).toBe(2);
    });
  });

  test.each([['-1'], ['101'], ['abc']])('--floor %s exits 2', (value) => {
    withTempDir('usage-budget-floor', (dir) => {
      expect(run(dir, ['--floor', value, '--usage', week(10)]).code).toBe(2);
    });
  });

  test('a bare --floor and an invalid catchup block exit 2', () => {
    withTempDir('usage-budget-floor', (dir) => {
      expect(run(dir, ['--usage', week(10), '--floor']).code).toBe(2);
      expect(run(dir, ['--floor', '80', '--usage', week(10)], { catchup: { lane: 'Bad Lane' } }).code).toBe(2);
    });
  });

  test('--no-spawn-at above the preset returns GO where the preset returns PACE-WAIT or STOP-WORKERS, without touching config.json', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const configPath = path.join(dir, 'config.json');
      const nearEnd = (five: number) =>
        JSON.stringify({
          five_hour: { used_percentage: five, resets_at: NOW + 5 * 60 },
          seven_day: { used_percentage: 40, resets_at: NOW + 3 * 24 * HOUR },
        });
      // Default preset (no_spawn_at: 75, stop_workers_at: 80): 76% waits for 5h reset; --no-spawn-at 78 is GO.
      expect(run(dir, ['--floor', '51.43', '--usage', nearEnd(76)]).out).toMatchObject({ verdict: 'PACE-WAIT', wake_at: NOW + 5 * 60 });
      const before = fs.readFileSync(configPath);
      const raised = run(dir, ['--floor', '51.43', '--no-spawn-at', '78', '--usage', nearEnd(76)]);
      expect(raised.code).toBe(0);
      expect(raised.out.verdict).toBe('GO');
      // With --five-hour-target 90, default caps stop at 80%; raising both caps to 90/95 returns GO at 82%.
      expect(run(dir, ['--floor', '51.43', '--five-hour-target', '90', '--usage', nearEnd(82)]).out.verdict).toBe('STOP-WORKERS');
      const overridden = run(dir, ['--floor', '51.43', '--five-hour-target', '90', '--no-spawn-at', '90', '--stop-workers-at', '95', '--usage', nearEnd(82)]);
      expect(overridden.code).toBe(0);
      expect(overridden.out.verdict).toBe('GO');
      expect(fs.readFileSync(configPath).equals(before)).toBe(true);
    });
  });

  test('--stop-workers-at overrides the stop cap for one invocation only', () => {
    withTempDir('usage-budget-floor', (dir) => {
      const nearEnd = (five: number) =>
        JSON.stringify({
          five_hour: { used_percentage: five, resets_at: NOW + 5 * 60 },
          seven_day: { used_percentage: 40, resets_at: NOW + 3 * 24 * HOUR },
        });
      // At 72% with default 75/80, verdict is GO; lowering --no-spawn-at/--stop-workers-at to 60/70 triggers STOP-WORKERS for this call only.
      expect(run(dir, ['--floor', '51.43', '--usage', nearEnd(72)]).out.verdict).toBe('GO');
      const lowered = run(dir, ['--floor', '51.43', '--no-spawn-at', '60', '--stop-workers-at', '70', '--usage', nearEnd(72)]);
      expect(lowered.code).toBe(0);
      expect(lowered.out.verdict).toBe('STOP-WORKERS');
      expect(run(dir, ['--floor', '51.43', '--usage', nearEnd(72)]).out.verdict).toBe('GO');
      // At 82% with --five-hour-target 90, raising --stop-workers-at 90 (with --no-spawn-at 80) shifts STOP-WORKERS to PACE-WAIT.
      const raised = run(dir, ['--floor', '51.43', '--five-hour-target', '90', '--no-spawn-at', '80', '--stop-workers-at', '90', '--usage', nearEnd(82)]);
      expect(raised.code).toBe(0);
      expect(raised.out).toMatchObject({ verdict: 'PACE-WAIT', wake_at: NOW + 5 * 60 });
    });
  });

  test('--no-spawn-at and --stop-workers-at validation errors exit 2', () => {
    withTempDir('usage-budget-floor', (dir) => {
      for (const flag of ['--no-spawn-at', '--stop-workers-at']) {
        const noFloor = run(dir, [flag, '85', '--usage', week(10)]);
        expect(noFloor.code).toBe(2);
        expect(noFloor.err).toContain('need --floor');

        const bare = run(dir, ['--floor', '51.43', '--usage', week(10), flag]);
        expect(bare.code).toBe(2);

        for (const badVal of ['0', '101', 'abc']) {
          expect(run(dir, ['--floor', '51.43', flag, badVal, '--usage', week(10)]).code).toBe(2);
        }
      }
      expect(run(dir, ['--floor', '51.43', '--no-spawn-at', '85', '--stop-workers-at', '85', '--usage', week(10)]).code).toBe(2);
      expect(run(dir, ['--floor', '51.43', '--no-spawn-at', '90', '--stop-workers-at', '85', '--usage', week(10)]).code).toBe(2);
      // Against default stop_workers_at: 80
      expect(run(dir, ['--floor', '51.43', '--no-spawn-at', '80', '--usage', week(10)]).code).toBe(2);
      // Against default no_spawn_at: 75
      expect(run(dir, ['--floor', '51.43', '--stop-workers-at', '75', '--usage', week(10)]).code).toBe(2);
    });
  });

  test('omitting --parallel-max under --floor autoscales past config.parallel_max, while run mode still exits 2', () => {
    withTempDir('usage-budget-autoscale', (dir) => {
      const configPath = path.join(dir, 'config.json');
      fs.writeFileSync(configPath, JSON.stringify({ parallel_max: 2, usage_budget: { enabled: true } }));
      const runNoCap = (args: string[]) => {
        const r = spawnSync('bun', ['run', cli, '--config', configPath, '--now', String(NOW), ...args], {
          encoding: 'utf-8',
          env: { PATH: process.env.PATH ?? '', BLACKHOLE_ACCOUNT: ACCOUNT },
        });
        return { code: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : null, err: r.stderr };
      };
      // Run mode without --parallel-max still exits 2
      expect(runNoCap(['--usage', week(10)]).code).toBe(2);

      // Weekly-only plan with 40% used vs 51.43% floor -> floor(11.43 / 0.15) = 76 > parallel_max 2
      const weeklyOnly = JSON.stringify({ seven_day: { used_percentage: 40, resets_at: NOW + 3 * 24 * HOUR } });
      const auto = runNoCap(['--floor', '51.43', '--usage', weeklyOnly]);
      expect(auto.code).toBe(0);
      expect(auto.out).toMatchObject({ verdict: 'GO', workers: 76, floor_pct: 51.43 });
      expect(auto.out.reasons[0]).toContain('; autoscaled)');

      // Explicit --parallel-max caps the autoscaled count
      const capped = runNoCap(['--floor', '51.43', '--parallel-max', '3', '--usage', weeklyOnly]);
      expect(capped.code).toBe(0);
      expect(capped.out).toMatchObject({ verdict: 'GO', workers: 3 });

      // --ci-capacity still cuts the autoscaled count (76 - (3 - 0 - 1) = 74; all busy caps at 1)
      const ciCut = runNoCap(['--floor', '51.43', '--usage', weeklyOnly, '--ci-capacity', '{"idle_runners":0,"queued_jobs":3}']);
      expect(ciCut.code).toBe(0);
      expect(ciCut.out).toMatchObject({ verdict: 'GO', workers: 74 });
      const ciBusy = runNoCap(['--floor', '51.43', '--usage', weeklyOnly, '--ci-capacity', '{"idle_runners":0,"busy_runners":1,"queued_jobs":3}']);
      expect(ciBusy.code).toBe(0);
      expect(ciBusy.out).toMatchObject({ verdict: 'GO', workers: 1 });
    });
  });
});

describe('usage-budget CLI, desktop get_usage payload', () => {
  test('--usage-file accepts the raw payload and judges its windows', () => {
    withTempDir('usage-budget-desktop', (dir) => {
      const file = path.join(dir, 'usage.json');
      fs.writeFileSync(file, JSON.stringify({ plan: { status: 'ok', plan: 'Max', windows: [
        { label: '5-hour limit', percentUsed: 19, resetsAt: NOW + 4 * HOUR },
        { label: 'Weekly \u00b7 all models', percentUsed: 27, resetsAt: NOW + 3 * 24 * HOUR },
      ], extraUsage: { enabled: false } } }));
      fs.utimesSync(file, NOW - 5, NOW - 5);
      const r = run(dir, ['--parallel-max', '2', '--usage-file', file]);
      expect(r.code).toBe(0);
      expect(r.out.verdict).toBe('GO');
      expect(r.out).toMatchObject({ five_hour_pct: 19, weekly_pct: 27 });
    });
  });
});
