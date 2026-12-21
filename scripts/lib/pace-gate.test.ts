import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  DEFAULT_PACE_GATE,
  compartmentBreachDetails,
  compartmentBreaches,
  evaluatePaceGate,
  readBaseline,
  rollBaseline,
  resolveBaselinePath,
  resolvePaceGateThresholds,
  windowPace,
  type Baseline,
} from './pace-gate.ts';
import { makeTempDir } from './fs.ts';
import type { RateLimits, RateWindow } from './rate-limit-cache.ts';

const SCRIPT_PATH = path.join(import.meta.dir, '..', 'pace-gate.ts');
const NOW = 1_800_000_000;
const HOUR = 3600;
const DAY = 24 * HOUR;
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// A window `elapsed` seconds into its period, `used` percent consumed.
const win = (used: number, elapsed: number, length: number) => ({ used_percentage: used, resets_at: NOW + length - elapsed });
const limits = (weekly: [number, number], fiveHour: [number, number]): RateLimits => ({
  seven_day: win(weekly[0], weekly[1], 7 * DAY),
  five_hour: win(fiveHour[0], fiveHour[1], 5 * HOUR),
});

const cacheFile = (content: unknown, ageSeconds = 0): string => {
  const dir = makeTempDir('pace-gate');
  tempDirs.push(dir);
  const file = path.join(dir, 'rate-limits.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  const t = new Date((NOW - ageSeconds) * 1000);
  fs.utimesSync(file, t, t);
  return file;
};

describe('windowPace', () => {
  test('is used share divided by elapsed share of the window', () => {
    expect(windowPace(win(50, 3.5 * DAY, 7 * DAY), 7 * DAY, NOW)).toBeCloseTo(1.0);
    expect(windowPace(win(25, 3.5 * DAY, 7 * DAY), 7 * DAY, NOW)).toBeCloseTo(0.5);
  });

  test('a window that just started does not divide by zero', () => {
    expect(Number.isFinite(windowPace(win(1, 0, 7 * DAY), 7 * DAY, NOW))).toBe(true);
  });
});

describe('evaluatePaceGate', () => {
  test('HOLD: on pace keeps the current concurrency', () => {
    expect(evaluatePaceGate(limits([50, 3.5 * DAY], [30, 2 * HOUR]), 3, 6, NOW, DEFAULT_PACE_GATE)).toMatchObject({
      verdict: 'HOLD',
      concurrency: 3,
    });
  });

  test('SCALE-UP: well under weekly pace adds one, capped at the maximum', () => {
    const under = limits([20, 3.5 * DAY], [10, 2 * HOUR]);
    expect(evaluatePaceGate(under, 3, 6, NOW, DEFAULT_PACE_GATE)).toMatchObject({ verdict: 'SCALE-UP', concurrency: 4 });
    expect(evaluatePaceGate(under, 6, 6, NOW, DEFAULT_PACE_GATE).concurrency).toBe(6);
  });

  test('THROTTLE: weekly burn above pace cuts to one', () => {
    const v = evaluatePaceGate(limits([80, 3.5 * DAY], [30, 2 * HOUR]), 4, 6, NOW, DEFAULT_PACE_GATE);
    expect(v).toMatchObject({ verdict: 'THROTTLE', concurrency: 1 });
    expect(v.reasons.join(' ')).toContain('seven_day');
  });

  test('THROTTLE: a hot five-hour window cuts to one even when weekly is fine', () => {
    expect(evaluatePaceGate(limits([20, 3.5 * DAY], [82, 2 * HOUR]), 4, 6, NOW, DEFAULT_PACE_GATE).verdict).toBe('THROTTLE');
  });

  test('STOP-NEW: either window at the aligned stop threshold (92% weekly, 85% five-hour) spawns nothing', () => {
    expect(evaluatePaceGate(limits([92, 6 * DAY], [10, 2 * HOUR]), 4, 6, NOW, DEFAULT_PACE_GATE)).toMatchObject({
      verdict: 'STOP-NEW',
      concurrency: 0,
    });
    expect(evaluatePaceGate(limits([20, 3.5 * DAY], [85, 4 * HOUR]), 4, 6, NOW, DEFAULT_PACE_GATE)).toMatchObject({
      verdict: 'STOP-NEW',
      concurrency: 0,
    });
    expect(evaluatePaceGate(limits([91, 6 * DAY], [10, 2 * HOUR]), 4, 6, NOW, DEFAULT_PACE_GATE).verdict).not.toBe('STOP-NEW');
    expect(evaluatePaceGate(limits([20, 3.5 * DAY], [84, 4 * HOUR]), 4, 6, NOW, DEFAULT_PACE_GATE).verdict).toBe('THROTTLE');
  });

  test('STOP-NEW: explicit stop_pct override applies to both windows', () => {
    const raised = resolvePaceGateThresholds({ resource_policy: { pace: { stop_pct: 100 } } });
    expect(evaluatePaceGate(limits([95, 6 * DAY], [90, 4 * HOUR]), 4, 6, NOW, raised).verdict).not.toBe('STOP-NEW');
  });

  test('STOP-NEW: an explicit stop_pct equal to the weekly default still applies to five_hour', () => {
    const explicit = resolvePaceGateThresholds({ resource_policy: { pace: { stop_pct: 92 } } });
    expect(evaluatePaceGate(limits([20, 3.5 * DAY], [90, 4 * HOUR]), 4, 6, NOW, explicit).verdict).not.toBe('STOP-NEW');
  });

  test('weekly-first: a weekly STOP-NEW is not softened by a cool five-hour window', () => {
    expect(evaluatePaceGate(limits([99, 6 * DAY], [1, 1 * HOUR]), 4, 6, NOW, DEFAULT_PACE_GATE).verdict).toBe('STOP-NEW');
  });

  test('a single present window still gates; the missing one is named', () => {
    const v = evaluatePaceGate({ seven_day: win(80, 3.5 * DAY, 7 * DAY) }, 4, 6, NOW, DEFAULT_PACE_GATE);
    expect(v.verdict).toBe('THROTTLE');
    expect(v.reasons.join(' ')).toContain('five_hour absent');
  });

  test('unavailable: no windows fails open with the current concurrency and a reason', () => {
    const v = evaluatePaceGate(null, 3, 6, NOW, DEFAULT_PACE_GATE);
    expect(v).toMatchObject({ verdict: 'unavailable', concurrency: 3 });
    expect(v.reasons[0]).toContain('unavailable');
  });
});

describe('resolvePaceGateThresholds', () => {
  test('absent resource_policy.pace resolves to the defaults', () => {
    expect(resolvePaceGateThresholds({})).toEqual(DEFAULT_PACE_GATE);
  });

  test('a non-numeric override is rejected', () => {
    expect(() => resolvePaceGateThresholds({ resource_policy: { pace: { stop_pct: 'high' } } })).toThrow('resource_policy.pace.stop_pct');
  });
});

describe('pace-gate CLI', () => {
  const run = (args: string[]) => {
    // A bare environment: the host comes from --host, never from the session running the tests.
    const r = Bun.spawnSync(['bun', 'run', SCRIPT_PATH, ...args], { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '' } });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };

  test('prints the verdict for a cached payload', () => {
    const file = cacheFile({ rate_limits: limits([96, 6 * DAY], [10, HOUR]) });
    const r = run(['--host', 'claude', '--current', '4', '--max', '6', '--cache', file, '--now', String(NOW)]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ verdict: 'STOP-NEW', concurrency: 0 });
  });

  test('an absent cache prints unavailable with the reason on stderr', () => {
    const r = run(['--host', 'claude', '--current', '2', '--max', '6', '--cache', '/nonexistent/x.json', '--now', String(NOW)]);
    expect(JSON.parse(r.out)).toMatchObject({ verdict: 'unavailable', concurrency: 2 });
    expect(r.err).toContain('unavailable');
  });

  test('a stale Claude cache caps concurrency to 1 (THROTTLE) instead of failing open', () => {
    const file = cacheFile({ rate_limits: limits([20, 3.5 * DAY], [10, HOUR]), source: 'statusline', observed_at: NOW - 601 }, 601);
    const r = run(['--host', 'claude', '--current', '4', '--max', '6', '--cache', file, '--now', String(NOW)]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out).toMatchObject({ verdict: 'THROTTLE', concurrency: 1, wake_at: null });
    expect(out.reasons[0]).toContain('stale');
  });

  test('records a baseline on the first run, then stops once a compartment is spent', () => {
    const file = cacheFile({ rate_limits: limits([40, 3 * DAY], [5, HOUR]) });
    const args = ['--host', 'claude', '--current', '3', '--max', '6', '--cache', file, '--now', String(NOW)];
    const first = run(args);
    expect(JSON.parse(first.out).reasons.join()).toContain('compartments unavailable');
    expect(fs.existsSync(path.join(path.dirname(file), 'pace-baseline.json'))).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ rate_limits: limits([44, 3 * DAY], [5, HOUR]) }));
    const t = new Date(NOW * 1000);
    fs.utimesSync(file, t, t);
    expect(JSON.parse(run(args).out)).toMatchObject({ verdict: 'STOP-NEW', concurrency: 0 });
  });

  test('a corrupt baseline file is replaced and the run says compartments are unavailable', () => {
    const file = cacheFile({ rate_limits: limits([40, 3 * DAY], [5, HOUR]) });
    const baselineFile = path.join(path.dirname(file), 'pace-baseline.json');
    fs.writeFileSync(baselineFile, '{corrupt');
    const r = run(['--host', 'claude', '--current', '3', '--max', '6', '--cache', file, '--now', String(NOW)]);
    expect(JSON.parse(r.out).reasons.join()).toContain('compartments unavailable');
    expect(JSON.parse(fs.readFileSync(baselineFile, 'utf-8'))).toHaveProperty('day');
  });

  test('cursor has no readable usage source: unavailable with the reason, the cache is not read', () => {
    const file = cacheFile({ rate_limits: limits([96, 6 * DAY], [10, HOUR]) });
    const r = run(['--host', 'cursor', '--current', '2', '--max', '6', '--cache', file, '--now', String(NOW)]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ verdict: 'unavailable', concurrency: 2 });
    expect(r.err).toContain('cursor: no readable usage source');
  });

  test('the host recorded in run-context.json beside the config picks the source', () => {
    const file = cacheFile({ rate_limits: limits([96, 6 * DAY], [10, HOUR]) });
    const dir = path.dirname(file);
    fs.writeFileSync(path.join(dir, 'config.json'), '{}');
    fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ context: { host: { value: 'claude', source: 'env' } } }));
    const r = run(['--config', path.join(dir, 'config.json'), '--current', '4', '--max', '6', '--cache', file, '--now', String(NOW)]);
    expect(JSON.parse(r.out)).toMatchObject({ verdict: 'STOP-NEW' });
  });

  test('bad usage exits 2', () => {
    expect(run(['--host', 'teleport', '--current', '1', '--max', '6']).code).toBe(2);
    expect(run(['--current', 'x', '--max', '6']).code).toBe(2);
    expect(run([]).code).toBe(2);
  });
});

// Weekly window 3 days in (day index 3, 4 days left incl. today), 40% used: a 15% day share.
const WEEK_START = NOW - 3 * DAY - HOUR;
const dayBase = (used: number): Baseline => ({
  seven_day_resets_at: WEEK_START + 7 * DAY,
  day: { index: 3, seven_day_used: used },
  session: { resets_at: NOW + 4 * HOUR, seven_day_used: used },
});
const wk = (used: number): RateLimits & { seven_day: RateWindow } => ({
  seven_day: { used_percentage: used, resets_at: WEEK_START + 7 * DAY },
  five_hour: { used_percentage: 5, resets_at: NOW + 4 * HOUR },
});

describe('compartmentBreaches', () => {
  test('under both shares breaches nothing', () => {
    expect(compartmentBreaches(wk(41), dayBase(40), NOW)).toEqual([]);
  });

  test('a day that spent its share of the remaining weekly allowance breaches', () => {
    // remaining 60% over 4 days = 15% per day; 16% spent today
    const out = compartmentBreaches(wk(56), { ...dayBase(40), session: { resets_at: NOW + 4 * HOUR, seven_day_used: 56 } }, NOW);
    expect(out.join()).toContain('day');
  });

  test('a session that spent its share breaches while the weekly total looks fine', () => {
    // remaining 60% over ~19 sessions ~ 3.1% per session; 4% spent this session
    const out = compartmentBreaches(wk(44), dayBase(40), NOW);
    expect(out.join()).toContain('session');
  });
});

describe('compartment boundaries', () => {
  // Last day of the week: week resets in 1h, so day index 6 and the day share is the full remainder.
  const weekEnd = (used: number): RateLimits => ({
    seven_day: { used_percentage: used, resets_at: NOW + HOUR },
    five_hour: { used_percentage: 5, resets_at: NOW + 4 * HOUR },
  });
  const endBase = (used: number): Baseline => ({
    seven_day_resets_at: NOW + HOUR,
    day: { index: 6, seven_day_used: 90 },
    session: { resets_at: NOW + 4 * HOUR, seven_day_used: used },
  });

  test('on day index 6 the day share equals the whole remainder', () => {
    expect(compartmentBreaches(weekEnd(99), endBase(99), NOW)).toEqual([]);
    expect(compartmentBreaches(weekEnd(100), endBase(100), NOW).join()).toContain('day');
  });

  test('a session near the week end clamps its session count to one', () => {
    // unclamped 0.4 sessions would give a 25% share and hide the 10% spent
    expect(compartmentBreaches(weekEnd(100), endBase(90), NOW).join()).toContain('session');
  });

  test('a baseline from another day yields no day breach', () => {
    const stale = { ...dayBase(40), day: { index: 1, seven_day_used: 40 } };
    expect(compartmentBreaches(wk(60), stale, NOW).join()).not.toContain('day');
  });

  test('a resets_at jittered by seconds keeps the baseline', () => {
    const jittered: RateLimits & { seven_day: RateWindow } = {
      seven_day: { used_percentage: 41, resets_at: WEEK_START + 7 * DAY + 7 },
      five_hour: { used_percentage: 5, resets_at: NOW + 4 * HOUR + 7 },
    };
    expect(rollBaseline(jittered, dayBase(40), NOW)).toEqual(dayBase(40));
    expect(compartmentBreaches({ ...jittered, seven_day: { ...jittered.seven_day, used_percentage: 44 } }, dayBase(40), NOW).join()).toContain('session');
  });
});

describe('rollBaseline without five_hour', () => {
  test('keeps the stored session and does not invent one', () => {
    const noFive: RateLimits & { seven_day: RateWindow } = { seven_day: wk(41).seven_day };
    expect(rollBaseline(noFive, dayBase(40), NOW).session).toEqual(dayBase(40).session);
    expect(rollBaseline(noFive, null, NOW).session).toEqual({ resets_at: 0, seven_day_used: 41 });
  });
});

describe('rollBaseline', () => {
  test('a stale day and session are restarted at current usage', () => {
    const old = { ...dayBase(10), day: { index: 1, seven_day_used: 10 }, session: { resets_at: NOW - HOUR, seven_day_used: 10 } };
    const rolled = rollBaseline(wk(40), old, NOW);
    expect(rolled.day).toEqual({ index: 3, seven_day_used: 40 });
    expect(rolled.session).toEqual({ resets_at: NOW + 4 * HOUR, seven_day_used: 40 });
  });

  test('a new weekly window discards the whole baseline', () => {
    const old = { ...dayBase(90), seven_day_resets_at: WEEK_START - DAY };
    expect(rollBaseline(wk(2), old, NOW).day.seven_day_used).toBe(2);
  });

  test('a current baseline is kept untouched', () => {
    expect(rollBaseline(wk(41), dayBase(40), NOW)).toEqual(dayBase(40));
  });
});

describe('readBaseline', () => {
  test('missing file reports a reason', () => {
    expect(readBaseline('/nonexistent/baseline.json').reason).toContain('no pace baseline');
  });

  test('corrupt and malformed content report a reason', () => {
    expect(readBaseline(cacheFile('{nope')).reason).toContain('not valid JSON');
    expect(readBaseline(cacheFile({ day: 1 })).reason).toContain('malformed');
  });

  test('a valid file round-trips', () => {
    expect(readBaseline(cacheFile(dayBase(40)))).toEqual({ baseline: dayBase(40), reason: null });
  });
});

describe('evaluatePaceGate with compartments', () => {
  const t = DEFAULT_PACE_GATE;
  test('a spent compartment stops new tasks although the weekly pace is fine', () => {
    const v = evaluatePaceGate(wk(44), 3, 6, NOW, t, undefined, { baseline: dayBase(40), reason: null });
    expect(v).toMatchObject({ verdict: 'STOP-NEW', concurrency: 0 });
    expect(v.reasons.join()).toContain('session');
  });

  test('a missing baseline keeps the base verdict and states why the compartment check was skipped', () => {
    const v = evaluatePaceGate(wk(43), 3, 6, NOW, t, undefined, { baseline: null, reason: 'no pace baseline at x' });
    expect(v.verdict).not.toBe('STOP-NEW');
    expect(v.reasons.join()).toContain('compartments unavailable: no pace baseline at x');
  });

  test('a missing baseline never lets the gate scale up', () => {
    const idle = limits([10, 3 * DAY], [5, HOUR]);
    expect(evaluatePaceGate(idle, 3, 6, NOW, t).verdict).toBe('SCALE-UP');
    const v = evaluatePaceGate(idle, 3, 6, NOW, t, undefined, { baseline: null, reason: 'x' });
    expect(v).toMatchObject({ verdict: 'HOLD', concurrency: 3 });
  });

  test('omitting the baseline argument leaves behavior unchanged', () => {
    expect(evaluatePaceGate(wk(43), 3, 6, NOW, t).reasons.join()).not.toContain('compartment');
  });
});

describe('wake_at on STOP-NEW', () => {
  const t = DEFAULT_PACE_GATE;
  test('a window at stop_pct wakes at that window resets_at; both over wake at the later', () => {
    const one = evaluatePaceGate(limits([96, 6 * DAY], [10, 2 * HOUR]), 4, 6, NOW, t);
    expect(one.wake_at).toBe(NOW + DAY);
    const both = evaluatePaceGate(limits([96, 6 * DAY], [97, 2 * HOUR]), 4, 6, NOW, t);
    expect(both.wake_at).toBe(NOW + DAY);
    const fiveOnly = evaluatePaceGate(limits([20, 3.5 * DAY], [95, 4 * HOUR]), 4, 6, NOW, t);
    expect(fiveOnly.wake_at).toBe(NOW + HOUR);
  });

  test('every other verdict carries wake_at null', () => {
    expect(evaluatePaceGate(limits([50, 3.5 * DAY], [30, 2 * HOUR]), 3, 6, NOW, t).wake_at).toBeNull();
    expect(evaluatePaceGate(limits([20, 3.5 * DAY], [10, 2 * HOUR]), 3, 6, NOW, t).wake_at).toBeNull();
    expect(evaluatePaceGate(limits([80, 3.5 * DAY], [30, 2 * HOUR]), 3, 6, NOW, t).wake_at).toBeNull();
    expect(evaluatePaceGate(null, 3, 6, NOW, t).wake_at).toBeNull();
  });

  test('a spent day compartment wakes at the next day boundary, a spent session at the five-hour reset', () => {
    const day = compartmentBreachDetails(wk(56), { ...dayBase(40), session: { resets_at: NOW + 4 * HOUR, seven_day_used: 56 } }, NOW);
    expect(day).toHaveLength(1);
    expect(day[0].wakeAt).toBe(WEEK_START + 4 * DAY);
    const session = compartmentBreachDetails(wk(44), dayBase(40), NOW);
    expect(session).toEqual([{ reason: expect.stringContaining('session'), wakeAt: NOW + 4 * HOUR }]);
    const v = evaluatePaceGate(wk(44), 3, 6, NOW, t, undefined, { baseline: dayBase(40), reason: null });
    expect(v.wake_at).toBe(NOW + 4 * HOUR);
    expect(v.wake_at).toBeGreaterThan(NOW);
  });
});

describe('resolveBaselinePath', () => {
  const cache = '/home/u/.claude/cache/rate-limits.json';
  const cfg = '/repo/.blackhole/config.json';
  test('non-Claude hosts keep the baseline beside the config, never under the cache dir', () => {
    for (const host of ['cursor', 'antigravity', 'grokbot', 'generic'] as const) {
      expect(resolveBaselinePath(host, {}, cache, cfg)).toBe('/repo/.blackhole/pace-baseline.json');
    }
  });

  test('claude and unknown hosts keep it beside the cache', () => {
    expect(resolveBaselinePath('claude', {}, cache, cfg)).toBe('/home/u/.claude/cache/pace-baseline.json');
    expect(resolveBaselinePath('unknown', {}, cache, cfg)).toBe('/home/u/.claude/cache/pace-baseline.json');
  });

  test('an explicit baseline_path wins on every host', () => {
    const config = { resource_policy: { pace: { baseline_path: '/x/b.json' } } };
    expect(resolveBaselinePath('antigravity', config, cache, cfg)).toBe('/x/b.json');
    expect(resolveBaselinePath('claude', config, cache, cfg)).toBe('/x/b.json');
  });
});

describe('pace-gate CLI --catchup and wake_at', () => {
  const run = (args: string[]) => {
    const r = Bun.spawnSync(['bun', 'run', SCRIPT_PATH, ...args], { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '' } });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  // A cache whose day compartment is spent against a pre-recorded baseline.
  const setup = (target: number | null) => {
    const file = cacheFile({ rate_limits: wk(56) });
    const dir = path.dirname(file);
    const configFile = path.join(dir, 'config.json');
    fs.writeFileSync(configFile, JSON.stringify({ usage_budget: { weekly: { target_at_reset: target } } }));
    fs.writeFileSync(path.join(dir, 'pace-baseline.json'), JSON.stringify({ ...dayBase(40), session: { resets_at: NOW + 4 * HOUR, seven_day_used: 56 } }));
    const args = ['--host', 'claude', '--current', '3', '--max', '6', '--cache', file, '--config', configFile, '--now', String(NOW)];
    return { dir, args };
  };

  test('without the flag a spent day compartment stops, with a numeric wake_at past now', () => {
    const out = JSON.parse(run(setup(null).args).out);
    expect(out.verdict).toBe('STOP-NEW');
    expect(out.wake_at).toBe(WEEK_START + 4 * DAY);
    expect(out.wake_at).toBeGreaterThan(NOW);
  });

  test('--catchup skips compartments and writes no baseline, with a null or a numeric target', () => {
    for (const target of [null, 80]) {
      const { dir, args } = setup(target);
      fs.rmSync(path.join(dir, 'pace-baseline.json'));
      const out = JSON.parse(run([...args, '--catchup']).out);
      expect(out.verdict).not.toBe('STOP-NEW');
      expect(out.wake_at).toBeNull();
      expect(out.reasons.join()).toContain('compartments skipped');
      expect(fs.existsSync(path.join(dir, 'pace-baseline.json'))).toBe(false);
    }
  });

  test('--catchup on a weekly-only plan (no five_hour window) never stops: the weekly line alone gates', () => {
    // 56% used against a 40% day baseline breaches the day compartment, so the plain gate stops.
    const weeklyOnly = { rate_limits: { seven_day: { used_percentage: 56, resets_at: WEEK_START + 7 * DAY } } };
    const prepare = () => {
      const { args } = setup(null);
      const cache = args[args.indexOf('--cache') + 1];
      fs.writeFileSync(cache, JSON.stringify(weeklyOnly));
      const t = new Date(NOW * 1000);
      fs.utimesSync(cache, t, t);
      return args;
    };
    expect(JSON.parse(run(prepare()).out).verdict).toBe('STOP-NEW');
    const out = JSON.parse(run([...prepare(), '--catchup']).out);
    expect(out.verdict).not.toBe('STOP-NEW');
    expect(out.concurrency).toBeGreaterThanOrEqual(1);
    expect(out.reasons.join()).toContain('compartments skipped');
  });

  test('--catchup still stops at the window stop_pct', () => {
    const { dir, args } = setup(null);
    fs.writeFileSync(args[args.indexOf('--cache') + 1], JSON.stringify({ rate_limits: limits([96, 6 * DAY], [10, HOUR]) }));
    const t = new Date(NOW * 1000);
    fs.utimesSync(args[args.indexOf('--cache') + 1], t, t);
    const out = JSON.parse(run([...args, '--catchup']).out);
    expect(out).toMatchObject({ verdict: 'STOP-NEW', wake_at: NOW + DAY });
  });
});

describe('pace-gate CLI --usage-file', () => {
  const run = (args: string[]) => {
    const r = Bun.spawnSync(['bun', 'run', SCRIPT_PATH, ...args], { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '' } });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };

  test('evaluates a fresh --usage-file snapshot, outputs a valid verdict, and appends to usage-history.jsonl', () => {
    const dir = makeTempDir('pace-gate-ufile');
    tempDirs.push(dir);
    const configFile = path.join(dir, 'config.json');
    fs.writeFileSync(configFile, JSON.stringify({}));
    const ufile = path.join(dir, 'pacer-usage.json');
    fs.writeFileSync(
      ufile,
      JSON.stringify({
        read_at: NOW - 20,
        windows: [
          { name: 'five_hour', used_pct: 30, resets_at: NOW + 3 * HOUR },
          { name: 'seven_day', used_pct: 40, resets_at: NOW + 4 * DAY },
        ],
      }),
    );
    const r = run(['--host', 'claude', '--current', '0', '--max', '4', '--catchup', '--usage-file', ufile, '--config', configFile, '--now', String(NOW)]);
    expect(r.code).toBe(0);
    const verdict = JSON.parse(r.out);
    expect(['HOLD', 'SCALE-UP', 'THROTTLE', 'STOP-NEW']).toContain(verdict.verdict);
    const historyFile = path.join(dir, 'usage-history.jsonl');
    expect(fs.existsSync(historyFile)).toBe(true);
    const rows = fs.readFileSync(historyFile, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toEqual([{ observed_at: NOW - 20, used_percentage: 40, resets_at: NOW + 4 * DAY, account: expect.any(String) }]);
  });

  test('a stale --usage-file returns unavailable without falling back to the cache or writing usage-history.jsonl', () => {
    const cache = cacheFile({ rate_limits: limits([20, 3 * DAY], [10, HOUR]) });
    const dir = path.dirname(cache);
    const configFile = path.join(dir, 'config.json');
    fs.writeFileSync(configFile, JSON.stringify({}));
    const ufile = path.join(dir, 'stale-usage.json');
    fs.writeFileSync(
      ufile,
      JSON.stringify({
        read_at: NOW - 900,
        windows: [{ name: 'seven_day', used_pct: 40, resets_at: NOW + 4 * DAY }],
      }),
    );
    const r = run(['--host', 'claude', '--current', '1', '--max', '4', '--catchup', '--usage-file', ufile, '--cache', cache, '--config', configFile, '--now', String(NOW)]);
    expect(r.code).toBe(0);
    const verdict = JSON.parse(r.out);
    expect(verdict.verdict).toBe('unavailable');
    expect(verdict.reasons[0]).toContain('usage file stale');
    expect(fs.existsSync(path.join(dir, 'usage-history.jsonl'))).toBe(false);
  });

  test('a missing --usage-file or valueless --usage-file exits 2', () => {
    const dir = makeTempDir('pace-gate-ufile-bad');
    tempDirs.push(dir);
    expect(run(['--host', 'claude', '--current', '0', '--max', '4', '--usage-file', path.join(dir, 'missing.json'), '--now', String(NOW)]).code).toBe(2);
    expect(run(['--host', 'claude', '--current', '0', '--max', '4', '--usage-file']).code).toBe(2);
  });
});

