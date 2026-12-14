// Pace floor (ADR-054 C1): the share of the weekly allowance a campaign should have spent by now,
// growing linearly over all 168 hours of the week [resetsAt - 7d, resetsAt] up to
// `weeklyTargetPct` at the reset. Weekends count like weekdays. Pure: no I/O, no clock reads, no
// local imports; every instant is epoch seconds.

export const DEFAULT_WEEKLY_TARGET_PCT = 90;
export const DEFAULT_FIVE_HOUR_TARGET_PCT = 80;
export const WEEK_HOURS = 168;
export const FIVE_HOUR_MINUTES = 300;

export type PaceFloorInput = {
  now: number;
  resetsAt: number;
  usedPct: number;
  weeklyTargetPct?: number;
};
export type PaceFloor = { floor_pct: number; elapsed_h: number; target_pct: number; shortfall_pct: number };

const round2 = (n: number): number => Math.round(n * 100) / 100;

const elapsedHours = (now: number, resetsAt: number): number => {
  const weekStart = resetsAt - WEEK_HOURS * 3600;
  return Math.min(WEEK_HOURS, Math.max(0, (now - weekStart) / 3600));
};

export const computePaceFloor = (input: PaceFloorInput): PaceFloor => {
  const { now, resetsAt, usedPct, weeklyTargetPct = DEFAULT_WEEKLY_TARGET_PCT } = input;
  if (!Number.isFinite(now)) throw new Error('now must be a finite epoch seconds value');
  if (!Number.isFinite(resetsAt)) throw new Error('resetsAt must be a finite epoch seconds value');
  if (!(usedPct >= 0 && usedPct <= 100)) throw new Error('usedPct must be a number 0-100');

  const elapsedH = elapsedHours(now, resetsAt);
  if (!(weeklyTargetPct > 0 && weeklyTargetPct <= 100)) throw new Error('weeklyTargetPct must be a number in (0, 100]');
  const floorPct = round2((weeklyTargetPct * elapsedH) / WEEK_HOURS);
  return { floor_pct: floorPct, elapsed_h: round2(elapsedH), target_pct: weeklyTargetPct, shortfall_pct: Math.max(0, round2(floorPct - usedPct)) };
};

export type FiveHourLineInput = { now: number; resetsAt: number; usedPct: number; targetPct?: number };
export type FiveHourLine = { line_pct: number; elapsed_min: number; target_pct: number; gap_pct: number };

/** Share of a 5-hour window a catchup may have spent by now: linear from 0 at the window start
 * (`resetsAt - 5 h`) to `targetPct` at the window's reset. */
export const computeFiveHourLine = (input: FiveHourLineInput): FiveHourLine => {
  const { now, resetsAt, usedPct, targetPct = DEFAULT_FIVE_HOUR_TARGET_PCT } = input;
  if (!Number.isFinite(now)) throw new Error('now must be a finite epoch seconds value');
  if (!Number.isFinite(resetsAt)) throw new Error('resetsAt must be a finite epoch seconds value');
  if (!(usedPct >= 0 && usedPct <= 100)) throw new Error('usedPct must be a number 0-100');
  if (!(targetPct > 0 && targetPct <= 100)) throw new Error('targetPct must be a number in (0, 100]');
  const elapsedMin = Math.min(FIVE_HOUR_MINUTES, Math.max(0, (now - (resetsAt - FIVE_HOUR_MINUTES * 60)) / 60));
  const linePct = round2((targetPct * elapsedMin) / FIVE_HOUR_MINUTES);
  return { line_pct: linePct, elapsed_min: round2(elapsedMin), target_pct: targetPct, gap_pct: Math.max(0, round2(linePct - usedPct)) };
};

export type LineReachesInput = { windowStart: number; lengthSeconds: number; targetPct: number; usedPct: number; gapPct: number };

/** Epoch second at which a linear line from `windowStart` over `lengthSeconds` to `targetPct` stands
 * `gapPct` points above `usedPct`: the earliest moment a waiting catchup fits a chain again. */
export const lineReachesAt = ({ windowStart, lengthSeconds, targetPct, usedPct, gapPct }: LineReachesInput): number =>
  Math.ceil(windowStart + ((usedPct + gapPct) / targetPct) * lengthSeconds);
