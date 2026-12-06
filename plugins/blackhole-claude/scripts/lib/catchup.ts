import type { UsageReport } from './usage-source.ts';
import { DEFAULT_FIVE_HOUR_TARGET_PCT, DEFAULT_WEEKLY_TARGET_PCT, FIVE_HOUR_MINUTES, WEEK_HOURS, computeFiveHourLine, computePaceFloor, lineReachesAt } from './pace-floor.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, LANE_NAME } from './lane.ts';
import type { RateLimits } from './rate-limit-cache.ts';
import { isPct, isPositive, pick, section, workersAllowed, type MeasuredWeeklyRates, type UsageBudgetConfig, type UsageVerdict } from './usage-budget.ts';

// Catchup mode (ADR-054 C2, C3 and its post-acceptance amendment): the pacing preset, its
// invocation-only overrides, and the line gate. Catchup paces to two linear lines, weekly to
// `weekly_target_pct` and, only when the reading carries a five_hour window, that window to
// `five_hour_target_pct`; `usage_budget.weekly.target_at_reset` plays no part. The gate replaces the
// weekly lines for one invocation; unreadable usage fails closed with `SKIP`. Pure: every instant is
// passed in.

export type CatchupConfig = {
  weekly_target_pct: number;
  five_hour_target_pct: number;
  five_hour: { no_spawn_at: number; stop_workers_at: number };
  lane: string | null;
  claim_lease_hours: number;
};

export const DEFAULT_CATCHUP: CatchupConfig = {
  weekly_target_pct: DEFAULT_WEEKLY_TARGET_PCT,
  five_hour_target_pct: DEFAULT_FIVE_HOUR_TARGET_PCT,
  five_hour: { no_spawn_at: 75, stop_workers_at: 80 },
  lane: null,
  claim_lease_hours: DEFAULT_CLAIM_LEASE_HOURS,
};

/** A chain fits a window when its line stands at least this many points above the usage. */
export const MIN_FIT_GAP_PCT = 1;

const P = 'catchup';

/** Keys the pace floor no longer reads: a config still carrying one fails loudly instead of being ignored. */
export const REMOVED_CATCHUP_KEYS: Readonly<Record<string, string>> = {
  pct_per_weekday: `${P}.pct_per_weekday was removed (ADR-054 amendment): the pace floor is now linear over all 168 h of the week. Delete it and set ${P}.weekly_target_pct instead (a number in (0, 100], default 90; the old 17.5 x 5 weekdays equals 87.5).`,
  day_end_hour: `${P}.day_end_hour was removed (ADR-054 amendment): the pace floor no longer follows working days. Delete it from config.json.`,
};

const validate = (c: CatchupConfig, keyPath: { no_spawn: string; stop_workers: string }): CatchupConfig => {
  if (c.five_hour.no_spawn_at >= c.five_hour.stop_workers_at) {
    throw new Error(`${keyPath.no_spawn} must be less than ${keyPath.stop_workers}`);
  }
  return c;
};

export const resolveCatchup = (config: Record<string, unknown>): CatchupConfig => {
  const d = DEFAULT_CATCHUP;
  const raw = (config.catchup ?? {}) as unknown;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${P} must be an object`);
  const block = raw as Record<string, unknown>;
  for (const [key, message] of Object.entries(REMOVED_CATCHUP_KEYS)) if (key in block) throw new Error(message);
  const five = section(block, 'five_hour', P);
  const resolved: CatchupConfig = {
    weekly_target_pct: pick(block, 'weekly_target_pct', `${P}.weekly_target_pct`, d.weekly_target_pct, isPct, 'a number in (0, 100]'),
    five_hour_target_pct: pick(block, 'five_hour_target_pct', `${P}.five_hour_target_pct`, d.five_hour_target_pct, isPct, 'a number in (0, 100]'),
    five_hour: {
      no_spawn_at: pick(five, 'no_spawn_at', `${P}.five_hour.no_spawn_at`, d.five_hour.no_spawn_at, isPct, 'a number in (0, 100]'),
      stop_workers_at: pick(five, 'stop_workers_at', `${P}.five_hour.stop_workers_at`, d.five_hour.stop_workers_at, isPct, 'a number in (0, 100]'),
    },
    lane: pick<string | null>(block, 'lane', `${P}.lane`, d.lane, (v) => v === null || (typeof v === 'string' && LANE_NAME.test(v)), 'null or a name matching [a-z0-9][a-z0-9._-]*'),
    claim_lease_hours: pick(block, 'claim_lease_hours', `${P}.claim_lease_hours`, d.claim_lease_hours, isPositive, 'a number > 0'),
  };
  return validate(resolved, { no_spawn: `${P}.five_hour.no_spawn_at`, stop_workers: `${P}.five_hour.stop_workers_at` });
};

export type CatchupOverrides = { floor_pct?: number; weekly_target_pct?: number; five_hour_target_pct?: number; no_spawn_at?: number; stop_workers_at?: number; lane?: string | null };

/** Invocation-only merge of the owner's adjustments into the preset; the input is never mutated.
 * `floor_pct` is not a preset key: callers read it from the overrides themselves. Both targets set
 * a line that keeps rising with the clock, never a fixed floor. */
export const applyOverrides = (preset: CatchupConfig, overrides: CatchupOverrides): CatchupConfig => {
  const ok = (key: string, value: unknown, check: (v: unknown) => boolean, want: string): void => {
    if (!check(value)) throw new Error(`${key} must be ${want}`);
  };
  if (overrides.floor_pct !== undefined) ok('--floor', overrides.floor_pct, isPct, 'a number in (0, 100]');
  if (overrides.weekly_target_pct !== undefined) ok('--weekly-target', overrides.weekly_target_pct, isPct, 'a number in (0, 100]');
  if (overrides.five_hour_target_pct !== undefined) ok('--five-hour-target', overrides.five_hour_target_pct, isPct, 'a number in (0, 100]');
  if (overrides.no_spawn_at !== undefined) ok('--no-spawn-at', overrides.no_spawn_at, isPct, 'a number in (0, 100]');
  if (overrides.stop_workers_at !== undefined) ok('--stop-workers-at', overrides.stop_workers_at, isPct, 'a number in (0, 100]');
  if (overrides.lane !== undefined) ok('--lane', overrides.lane, (v) => v === null || (typeof v === 'string' && LANE_NAME.test(v)), 'null or a name matching [a-z0-9][a-z0-9._-]*');
  return validate(
    {
      ...preset,
      weekly_target_pct: overrides.weekly_target_pct ?? preset.weekly_target_pct,
      five_hour_target_pct: overrides.five_hour_target_pct ?? preset.five_hour_target_pct,
      five_hour: {
        no_spawn_at: overrides.no_spawn_at ?? preset.five_hour.no_spawn_at,
        stop_workers_at: overrides.stop_workers_at ?? preset.five_hour.stop_workers_at,
      },
      lane: overrides.lane === undefined ? preset.lane : overrides.lane,
    },
    { no_spawn: '--no-spawn-at', stop_workers: '--stop-workers-at' },
  );
};

/** The budget the catchup gates on: forced on, both weekly lines at the floor, no weekly target
 * (a target would rank above the floor), the 5-hour caps from the preset. */
export const floorBudget = (budget: UsageBudgetConfig, preset: CatchupConfig, floor: number): UsageBudgetConfig => ({
  ...budget,
  enabled: true,
  five_hour: { ...preset.five_hour },
  weekly: { no_new_starts_at: floor, stop_campaign_at: floor, target_at_reset: null },
});

const skip = (reason: string): UsageVerdict => ({
  verdict: 'SKIP',
  workers: 0,
  reasons: [reason],
  wake_at: null,
  hours_to_reset: null,
  weekly_fit: null,
});

const HOUR_S = 3600;
// `readPacing` rounds the line to 2 decimals; a passed floor within this of the preset line is that line, not a pin.
const PINNED_FLOOR_TOLERANCE_PCT = 0.05;

/** Fail-closed line gate: `SKIP` unless the reading carries a current weekly window. `floor` is the
 * weekly line now; the five-hour line is derived here from the window's own reset, and only when the
 * reading has that window. A chain starts only when both gaps leave room (`MIN_FIT_GAP_PCT`), and the
 * worker count is the smaller gap's worth of worker-hours (`budget.rates`), at least 1, capped at
 * `parallelMax`. With no room the verdict is `PACE-WAIT` with the earliest `wake_at` at which every
 * blocking line has risen enough (a five-hour window never waits past its own reset), or
 * `STOP-CAMPAIGN` when the weekly line cannot get there before the weekly reset. */
export const workersAtFloor = (
  limits: RateLimits | null,
  now: number,
  budget: UsageBudgetConfig,
  parallelMax: number,
  floor: number,
  preset: CatchupConfig,
  measured: MeasuredWeeklyRates = {},
  unreadableReason: string | null = null,
): UsageVerdict => {
  if (limits === null) return skip(`usage unreadable: catchup skips (fail-closed)${unreadableReason ? `: ${unreadableReason}` : ''}`);
  if (!limits.seven_day || limits.seven_day.resets_at <= now) {
    return skip('no current seven_day window: catchup skips (fail-closed)');
  }
  const week = limits.seven_day;
  const five = limits.five_hour && limits.five_hour.resets_at > now ? limits.five_hour : undefined;
  const weekGap = floor - week.used_percentage;
  const fiveLine = five ? computeFiveHourLine({ now, resetsAt: five.resets_at, usedPct: five.used_percentage, targetPct: preset.five_hour_target_pct }) : null;
  const fiveGap = fiveLine ? fiveLine.line_pct - five!.used_percentage : null;

  const weekFull = weekGap < MIN_FIT_GAP_PCT;
  const fiveFull = fiveGap !== null && fiveGap < MIN_FIT_GAP_PCT;
  if (weekFull || fiveFull) {
    const reasons: string[] = [];
    let wake = now;
    if (weekFull) {
      // A `floor` that is not the preset's own line now was pinned by the owner: it never rises, so waiting for it is futile.
      const presetLine = computePaceFloor({ now, resetsAt: week.resets_at, usedPct: week.used_percentage, weeklyTargetPct: preset.weekly_target_pct }).floor_pct;
      if (Math.abs(floor - presetLine) > PINNED_FLOOR_TOLERANCE_PCT) {
        return { ...skip(''), verdict: 'STOP-CAMPAIGN', reasons: [`seven_day ${week.used_percentage}% is within ${MIN_FIT_GAP_PCT} point of the pinned floor ${floor}%, which never rises`] };
      }
      const reaches = lineReachesAt({ windowStart: week.resets_at - WEEK_HOURS * HOUR_S, lengthSeconds: WEEK_HOURS * HOUR_S, targetPct: preset.weekly_target_pct, usedPct: week.used_percentage, gapPct: MIN_FIT_GAP_PCT });
      if (reaches >= week.resets_at) {
        return { ...skip(''), verdict: 'STOP-CAMPAIGN', reasons: [`seven_day ${week.used_percentage}% leaves no room under the ${preset.weekly_target_pct}% line before the weekly reset`] };
      }
      reasons.push(`seven_day ${week.used_percentage}% is within ${MIN_FIT_GAP_PCT} point of the ${floor}% line`);
      wake = Math.max(wake, reaches);
    }
    if (fiveFull && five && fiveLine) {
      const reaches = lineReachesAt({ windowStart: five.resets_at - FIVE_HOUR_MINUTES * 60, lengthSeconds: FIVE_HOUR_MINUTES * 60, targetPct: preset.five_hour_target_pct, usedPct: five.used_percentage, gapPct: MIN_FIT_GAP_PCT });
      reasons.push(`five_hour ${five.used_percentage}% is within ${MIN_FIT_GAP_PCT} point of the ${fiveLine.line_pct}% line`);
      wake = Math.max(wake, Math.min(reaches, five.resets_at));
    }
    return { ...skip(''), verdict: 'PACE-WAIT', reasons, wake_at: wake };
  }

  const verdict = workersAllowed(limits, now, floorBudget(budget, preset, floor), parallelMax, measured);
  // A 5h NO-SPAWN is a percentage cap that only falls when the window rolls: wait for that reset, as STOP-WORKERS does.
  if (verdict.verdict === 'NO-SPAWN' && five) {
    const [cap = '', ...rest] = verdict.reasons;
    return { ...verdict, verdict: 'PACE-WAIT', wake_at: five.resets_at, reasons: [`${cap}: waiting for the five-hour reset`, ...rest] };
  }
  if (verdict.verdict !== 'GO') return verdict;
  const weekWorkers = Math.floor(weekGap / budget.rates.worker_weekly_pct_per_hour);
  const fiveWorkers = fiveGap === null ? Infinity : Math.floor(fiveGap / budget.rates.worker_pct_per_hour);
  const fit = Math.min(parallelMax, Math.max(1, Math.min(weekWorkers, fiveWorkers)), verdict.workers);
  verdict.reasons.unshift(`${fit} worker(s) fit the gap under the lines (weekly ${weekGap.toFixed(1)} pts${fiveGap === null ? ', no five_hour window' : `, 5h ${fiveGap.toFixed(1)} pts`})`);
  return { ...verdict, workers: fit };
};

export type PacingStatus = 'ok' | 'unreadable' | 'no-weekly';
export type Pacing = {
  status: PacingStatus;
  plan: UsageReport['plan'];
  used_pct: number | null;
  resets_at: number | null;
  five_hour_pct: number | null;
  /** The five-hour line, its target, elapsed minutes and gap: null unless the reading has a current five_hour window. */
  five_hour_line_pct: number | null;
  five_hour_target_pct: number | null;
  five_hour_elapsed_min: number | null;
  five_hour_gap_pct: number | null;
  floor_pct: number | null;
  elapsed_h: number | null;
  target_pct: number | null;
  shortfall_pct: number | null;
  reason: string | null;
};

/** The pace reading for the launch summary and `pace-floor.ts`: where the week stands against the floor. */
export const readPacing = (report: UsageReport, preset: CatchupConfig, now: number): Pacing => {
  const week = report.windows.find((w) => w.name === 'seven_day' && w.resets_at > now);
  const five = report.windows.find((w) => w.name === 'five_hour' && w.resets_at > now);
  const fiveLine = five
    ? computeFiveHourLine({ now, resetsAt: five.resets_at, usedPct: five.used_pct, targetPct: preset.five_hour_target_pct })
    : null;
  const base = {
    plan: report.plan,
    used_pct: week?.used_pct ?? null,
    resets_at: week?.resets_at ?? null,
    five_hour_pct: five?.used_pct ?? null,
    five_hour_line_pct: fiveLine?.line_pct ?? null,
    five_hour_target_pct: fiveLine?.target_pct ?? null,
    five_hour_elapsed_min: fiveLine?.elapsed_min ?? null,
    five_hour_gap_pct: fiveLine?.gap_pct ?? null,
  };
  const none = { floor_pct: null, elapsed_h: null, target_pct: null, shortfall_pct: null };
  if (report.source === 'none') return { ...base, ...none, status: 'unreadable', reason: report.reason ?? 'usage unreadable' };
  if (!week) {
    const reason = report.plan === 'none' || report.windows.length === 0 ? 'no plan limits' : 'no current seven_day window';
    return { ...base, ...none, status: 'no-weekly', reason };
  }
  const floor = computePaceFloor({ now, resetsAt: week.resets_at, usedPct: week.used_pct, weeklyTargetPct: preset.weekly_target_pct });
  return { ...base, status: 'ok', floor_pct: floor.floor_pct, elapsed_h: floor.elapsed_h, target_pct: floor.target_pct, shortfall_pct: floor.shortfall_pct, reason: null };
};

/** `pacing` against an owner-adjusted floor: the shortfall follows the floor; other fields are kept. */
export const adjustPacing = (pacing: Pacing, floor: number | null): Pacing => {
  if (pacing.status !== 'ok' || floor === null || pacing.used_pct === null) return pacing;
  return { ...pacing, floor_pct: floor, shortfall_pct: Math.max(0, Math.round((floor - pacing.used_pct) * 100) / 100) };
};
