import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// The one rate-limit cache reader. The statusline (or usage-probe.ts) writes the file; the pace
// gate and the usage source both read it through here. Imports no local module, so neither
// consumer can depend on the other through it.

export type RateWindow = { used_percentage: number; resets_at: number };
export type RateLimits = { five_hour?: RateWindow; seven_day?: RateWindow };

/** The window names the cache carries; the single list every reader iterates. */
export const RATE_WINDOW_NAMES = ['five_hour', 'seven_day'] as const;

/** Default maximum age of a rate-limit cache reading in seconds (ADR-148 § 5). */
export const DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS = 600;

/** Cache payload `source` values written by usage probes (as opposed to the statusline). */
export const PROBE_SOURCES: ReadonlySet<string> = new Set([
  'rate_limit_event',
  'oauth_usage',
  'ccd_get_usage',
  'claude_cli_usage',
]);

export type RateLimitCacheReading = {
  limits: RateLimits | null;
  reason: string | null;
  /** Payload `observed_at` when present, else file mtime in epoch seconds; null on any failure. */
  observedAt: number | null;
  /** `probe` when the payload's `source` is in `PROBE_SOURCES` (`rate_limit_event`, `oauth_usage`, `ccd_get_usage`, or `claude_cli_usage`), else `statusline`; null on any failure. */
  origin: 'statusline' | 'probe' | null;
};

const isWindow = (value: unknown): value is RateWindow =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as RateWindow).used_percentage === 'number' &&
  typeof (value as RateWindow).resets_at === 'number';

/** The Claude config directory: a non-empty `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export const claudeConfigDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : path.join(os.homedir(), '.claude');

/** The one rate-limit cache every reader and writer shares: `resource_policy.pace.cache_path`, else
 * the statusline default `<claude config dir>/cache/rate-limits.json`. */
export const resolveRateLimitCachePath = (config: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): string => {
  const pace = ((config.resource_policy ?? {}) as { pace?: { cache_path?: unknown } }).pace;
  return typeof pace?.cache_path === 'string' ? pace.cache_path : path.join(claudeConfigDir(env), 'cache', 'rate-limits.json');
};

const failed = (reason: string): RateLimitCacheReading => ({ limits: null, reason, observedAt: null, origin: null });

export const readRateLimits = (cachePath: string, now: number, maxAgeSeconds: number = DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS): RateLimitCacheReading => {
  let raw: string;
  let mtimeSeconds: number;
  try {
    raw = fs.readFileSync(cachePath, 'utf-8');
    mtimeSeconds = fs.statSync(cachePath).mtimeMs / 1000;
  } catch {
    return failed(`no rate-limit cache at ${cachePath}`);
  }
  let payload: { rate_limits?: Record<string, unknown>; source?: unknown; observed_at?: unknown };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return failed(`rate-limit cache at ${cachePath} is not a JSON object`);
    }
    payload = parsed as { rate_limits?: Record<string, unknown>; source?: unknown; observed_at?: unknown };
  } catch {
    return failed(`rate-limit cache at ${cachePath} is not valid JSON`);
  }
  let observedSeconds = mtimeSeconds;
  if (payload.observed_at !== undefined) {
    if (typeof payload.observed_at !== 'number' || !Number.isFinite(payload.observed_at) || payload.observed_at <= 0) {
      return failed(`rate-limit cache at ${cachePath} has invalid observed_at`);
    }
    observedSeconds = payload.observed_at;
  }
  const ageSeconds = Math.round(now - observedSeconds);
  if (ageSeconds > maxAgeSeconds) {
    return failed(`rate-limit cache stale (${ageSeconds}s > ${maxAgeSeconds}s)`);
  }
  const limits: RateLimits = {};
  for (const name of RATE_WINDOW_NAMES) {
    const w = payload.rate_limits?.[name];
    // A window past its reset no longer applies; Claude Code drops it the same way.
    if (isWindow(w) && w.resets_at > now) limits[name] = w;
  }
  if (!limits.five_hour && !limits.seven_day) {
    return failed('rate-limit cache carries no current five_hour or seven_day window');
  }
  const origin = typeof payload.source === 'string' && PROBE_SOURCES.has(payload.source) ? 'probe' : 'statusline';
  return { limits, reason: null, observedAt: Math.round(observedSeconds), origin };
};
