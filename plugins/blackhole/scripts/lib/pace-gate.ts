import * as fs from 'fs';
import * as path from 'path';
import type { RateLimits, RateWindow } from './rate-limit-cache.ts';
import type { Host } from './run-context.ts';

// Usage-pace gate the orchestrator runs beside resource-gate.ts before each spawn round
// (orchestrator-runtime.md § Background worker barrier). Input is Claude Code's statusline
// `rate_limits` payload, cached to a file by a statusline command
// (https://code.claude.com/docs/en/statusline.md): `used_percentage` is 0-100, `resets_at` is
// epoch seconds, and either window may be absent. Weekly-first: the seven-day window decides
// THROTTLE/SCALE-UP; either window can force STOP-NEW. Anything unreadable is `unavailable`,
// which fails open with the current concurrency but always carries a reason.

export type PaceGateThresholds = {
  maxAgeSeconds: number;
  stopPct: number;
  fiveHourStopPct?: number;
  throttlePct: number;
  throttleRatio: number;
  scaleUpRatio: number;
};

export type PaceGateVerdict = {
  verdict: 'STOP-NEW' | 'THROTTLE' | 'HOLD' | 'SCALE-UP' | 'unavailable';
  concurrency: number;
  reasons: string[];
  /** Epoch seconds at which every cause of a STOP-NEW has cleared; null for every other verdict. */
  wake_at: number | null;
};

export const DEFAULT_FIVE_HOUR_STOP_PCT = 85;

export const DEFAULT_PACE_GATE: PaceGateThresholds = {
  maxAgeSeconds: 600,
  stopPct: 92,
  throttlePct: 80,
  throttleRatio: 1.2,
  scaleUpRatio: 0.7,
};

const WINDOW_SECONDS = { five_hour: 5 * 3600, seven_day: 7 * 24 * 3600 } as const;
type WindowName = keyof typeof WINDOW_SECONDS;

/** Share of the window's allowance used, divided by the share of the window elapsed: 1.0 is
 * exactly on pace. Elapsed is floored at 1% so a window that just opened stays finite. */
export const windowPace = (w: RateWindow, lengthSeconds: number, now: number): number => {
  const elapsed = Math.min(1, Math.max(0.01, 1 - (w.resets_at - now) / lengthSeconds));
  return w.used_percentage / 100 / elapsed;
};

// Budget compartments: the remaining weekly allowance split into per-day and per-five-hour-session
// shares. Both are measured in seven_day percentage points spent since the compartment began, so
// a baseline of the weekly usage at each compartment's start is persisted next to the cache.
export type Baseline = {
  seven_day_resets_at: number;
  day: { index: number; seven_day_used: number };
  session: { resets_at: number; seven_day_used: number };
};
export type BaselineInput = { baseline: Baseline | null; reason: string | null };
type WeeklyLimits = RateLimits & { seven_day: RateWindow };

const DAY_SECONDS = 24 * 3600;
const dayIndex = (w: RateWindow, now: number): number =>
  Math.min(6, Math.max(0, Math.floor((now - (w.resets_at - WINDOW_SECONDS.seven_day)) / DAY_SECONDS)));

// resets_at may jitter by a few seconds between statusline refreshes; a window is the same one within this tolerance.
const RESET_TOLERANCE_SECONDS = 300;
const sameWindow = (a: number, b: number): boolean => Math.abs(a - b) <= RESET_TOLERANCE_SECONDS;

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const readBaseline = (baselinePath: string): BaselineInput => {
  let raw: string;
  try {
    raw = fs.readFileSync(baselinePath, 'utf-8');
  } catch {
    return { baseline: null, reason: `no pace baseline at ${baselinePath}` };
  }
  let parsed: Partial<Baseline>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { baseline: null, reason: `pace baseline at ${baselinePath} is not valid JSON` };
  }
  const ok =
    isCount(parsed?.seven_day_resets_at) &&
    isCount(parsed?.day?.index) &&
    isCount(parsed?.day?.seven_day_used) &&
    isCount(parsed?.session?.resets_at) &&
    isCount(parsed?.session?.seven_day_used);
  if (!ok) return { baseline: null, reason: `pace baseline at ${baselinePath} is malformed` };
  return { baseline: parsed as Baseline, reason: null };
};

/** Restarts whichever compartment has rolled over (new day, new session, new weekly window) at the
 * current weekly usage; a still-current baseline is returned as is. */
export const rollBaseline = (limits: WeeklyLimits, stored: Baseline | null, now: number): Baseline => {
  const week = limits.seven_day;
  const sameWeek = stored !== null && sameWindow(stored.seven_day_resets_at, week.resets_at);
  const index = dayIndex(week, now);
  const day = sameWeek && stored.day.index === index ? stored.day : { index, seven_day_used: week.used_percentage };
  const five = limits.five_hour;
  const session =
    sameWeek && (!five || sameWindow(stored.session.resets_at, five.resets_at))
      ? stored.session
      : { resets_at: five?.resets_at ?? 0, seven_day_used: week.used_percentage };
  return { seven_day_resets_at: sameWeek ? stored.seven_day_resets_at : week.resets_at, day, session };
};

/** A compartment that spent its share: `reason` is the human-readable line, `wakeAt` the epoch second
 * its compartment ends (the day's end, or the five-hour window's `resets_at`). */
export type CompartmentBreach = { reason: string; wakeAt: number };

/** One breach per compartment whose spend since its baseline has reached its share of the weekly
 * allowance left when it began, with the time its compartment ends; a baseline that does not match
 * the current windows checks nothing. */
export const compartmentBreachDetails = (limits: RateLimits, baseline: Baseline, now: number): CompartmentBreach[] => {
  const week = limits.seven_day;
  if (!week || !sameWindow(baseline.seven_day_resets_at, week.resets_at)) return [];
  const out: CompartmentBreach[] = [];
  const dayShare = (100 - baseline.day.seven_day_used) / (7 - baseline.day.index);
  const daySpent = week.used_percentage - baseline.day.seven_day_used;
  if (baseline.day.index === dayIndex(week, now) && daySpent >= dayShare) {
    const weekStart = week.resets_at - WINDOW_SECONDS.seven_day;
    out.push({ reason: `day spent ${daySpent.toFixed(1)}% of its ${dayShare.toFixed(1)}% share`, wakeAt: weekStart + (baseline.day.index + 1) * DAY_SECONDS });
  }
  const five = limits.five_hour;
  if (five && sameWindow(baseline.session.resets_at, five.resets_at)) {
    const sessions = (week.resets_at - (five.resets_at - WINDOW_SECONDS.five_hour)) / WINDOW_SECONDS.five_hour;
    const sessionShare = (100 - baseline.session.seven_day_used) / Math.max(1, sessions);
    const sessionSpent = week.used_percentage - baseline.session.seven_day_used;
    if (sessionSpent >= sessionShare) {
      out.push({ reason: `session spent ${sessionSpent.toFixed(1)}% of its ${sessionShare.toFixed(1)}% share`, wakeAt: five.resets_at });
    }
  }
  return out;
};

/** The `reason` strings of `compartmentBreachDetails`, for callers that do not need `wakeAt`. */
export const compartmentBreaches = (limits: RateLimits, baseline: Baseline, now: number): string[] =>
  compartmentBreachDetails(limits, baseline, now).map((b) => b.reason);

/** Where the compartment baseline lives: an explicit `resource_policy.pace.baseline_path`, else
 * beside the Claude rate-limit cache on Claude/unknown hosts, else beside the campaign config on
 * every other host (Cursor, Antigravity, Grok Bot, generic), whose usage never touches the Claude cache directory. */
export const resolveBaselinePath = (host: Host, config: Record<string, unknown>, cachePath: string, configPath: string): string => {
  const pace = ((config.resource_policy ?? {}) as { pace?: { baseline_path?: unknown } }).pace;
  if (typeof pace?.baseline_path === 'string') return pace.baseline_path;
  const dir = host === 'claude' || host === 'unknown' ? path.dirname(cachePath) : path.dirname(configPath);
  return path.join(dir, 'pace-baseline.json');
};

/** The pace thresholds: fixed, except `resource_policy.pace.stop_pct`, which a campaign may raise
 * (e.g. to 100 so the gate never stops new work before the weekly reset). */
export const resolvePaceGateThresholds = (config: Record<string, unknown>): PaceGateThresholds => {
  const pace = (((config.resource_policy ?? {}) as Record<string, unknown>).pace ?? {}) as Record<string, unknown>;
  if (pace.stop_pct === undefined) return { ...DEFAULT_PACE_GATE };
  if (typeof pace.stop_pct !== 'number') throw new Error('resource_policy.pace.stop_pct must be a number');
  return { ...DEFAULT_PACE_GATE, stopPct: pace.stop_pct };
};

const stopThresholdFor = (name: WindowName, t: PaceGateThresholds): number => {
  if (name === 'five_hour') {
    if (t.fiveHourStopPct !== undefined) return t.fiveHourStopPct;
    return t.stopPct === DEFAULT_PACE_GATE.stopPct ? DEFAULT_FIVE_HOUR_STOP_PCT : t.stopPct;
  }
  return t.stopPct;
};

export const evaluatePaceGate = (
  limits: RateLimits | null,
  current: number,
  max: number,
  now: number,
  t: PaceGateThresholds,
  unavailableReason = 'rate limits unavailable — pace gate not applied',
  compartments?: BaselineInput,
  options?: { staleCache?: boolean },
): PaceGateVerdict => {
  if (limits === null) {
    if (options?.staleCache) {
      return { verdict: 'THROTTLE', concurrency: Math.min(1, current), reasons: [unavailableReason], wake_at: null };
    }
    return { verdict: 'unavailable', concurrency: current, reasons: [unavailableReason], wake_at: null };
  }
  const notes: string[] = [];
  const stop: CompartmentBreach[] = [];
  const throttle: string[] = [];
  for (const name of Object.keys(WINDOW_SECONDS) as WindowName[]) {
    const w = limits[name];
    if (!w) {
      notes.push(`${name} absent`);
      continue;
    }
    const stopPct = stopThresholdFor(name, t);
    if (w.used_percentage >= stopPct) stop.push({ reason: `${name} ${w.used_percentage}% >= ${stopPct}%`, wakeAt: w.resets_at });
  }
  const weekly = limits.seven_day ? windowPace(limits.seven_day, WINDOW_SECONDS.seven_day, now) : null;
  if (weekly !== null && weekly > t.throttleRatio) throttle.push(`seven_day pace ${weekly.toFixed(2)} > ${t.throttleRatio}`);
  const fiveHour = limits.five_hour?.used_percentage;
  if (fiveHour !== undefined && fiveHour >= t.throttlePct) throttle.push(`five_hour ${fiveHour}% >= ${t.throttlePct}%`);
  if (compartments?.baseline) stop.push(...compartmentBreachDetails(limits, compartments.baseline, now));
  else if (compartments) notes.push(`compartments unavailable: ${compartments.reason ?? 'no baseline'}`);
  if (stop.length) {
    return { verdict: 'STOP-NEW', concurrency: 0, reasons: [...stop.map((b) => b.reason), ...throttle, ...notes], wake_at: Math.max(...stop.map((b) => b.wakeAt)) };
  }
  if (throttle.length) return { verdict: 'THROTTLE', concurrency: Math.min(1, current), reasons: [...throttle, ...notes], wake_at: null };
  const baselineMissing = compartments !== undefined && compartments.baseline === null;
  if (!baselineMissing && weekly !== null && weekly < t.scaleUpRatio && (fiveHour ?? 0) < t.throttlePct) {
    return {
      verdict: 'SCALE-UP',
      concurrency: Math.min(current + 1, max),
      reasons: [`seven_day pace ${weekly.toFixed(2)} < ${t.scaleUpRatio}`, ...notes],
      wake_at: null,
    };
  }
  return { verdict: 'HOLD', concurrency: current, reasons: notes, wake_at: null };
};
