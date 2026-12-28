import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import { ccdRowsToWindows } from './lib/usage-normalize.ts';
import { resolveRateLimitCachePath, type RateLimits } from './lib/rate-limit-cache.ts';
import { appendUsageReading, usageHistoryPathFor } from './lib/usage-history.ts';
import { accountKey } from './lib/worker-slots.ts';
import { fetchOAuthUsage, type KeychainReader, OAuthUsageError, readOAuthCredentials } from './lib/claude-oauth-usage.ts';

// Usage: bun run scripts/usage-probe.ts (--from-events <file|-> | --from-ccd-usage <file|-> | --from-oauth) [--cache <path>] [--config <path>] [--now <epoch s>]
// --from-oauth reads the OAuth access token from `$CLAUDE_CONFIG_DIR/.credentials.json` (default
// `~/.claude/.credentials.json`); on darwin, when that file cannot be read or parsed, it falls back to
// one macOS Keychain lookup of the service derived from the config dir. It then calls the Anthropic OAuth usage endpoint once and writes the cache
// with `source: "oauth_usage"`. The token is never printed, cached or put in an error message, and an
// expired token is refused rather than refreshed.
// --from-ccd-usage takes the Claude desktop app's `get_usage` JSON: `plan.windows[]` rows
// `{label, percentUsed (0-100), resetsAt (ISO or epoch s)}`; "5-hour limit" becomes five_hour and
// "Weekly · all models" becomes seven_day, per-model rows are ignored. That payload has no event time,
// so the reading is dated now.
// Turns raw `rate_limit_event` JSON (what the claude-code-remote `list_events` tool returns, either
// one event or its `{"ccr":{"data":[...]}}` wrapper, newest event wins) into the normalized
// RateLimits shape and writes it to the statusline rate-limit cache, so pace-gate.ts and
// usage-budget.ts read one place. The cache file's mtime is set to the event's own time, so the
// readers' max-age check measures how old the reading is, not when the probe ran; a `created_at`
// in the future is clamped to now. A weekly reading is also appended to usage-history.jsonl beside
// the config (`.blackhole/` by default), which the status page's pace row reads.
// Exit 0 written; 1 no current window in the event (nothing written); 2 bad usage or malformed input,
// including a missing or unparseable `created_at` (nothing written); 3 the cache or the usage history could not be written;
// 4 --from-oauth refused (no usable credentials, expired token, network failure, timeout or non-200).
const USAGE = 'usage: usage-probe.ts (--from-events <file|-> | --from-ccd-usage <file|-> | --from-oauth) [--cache <path>] [--config <path>] [--now <epoch s>]';
const WINDOWS = ['five_hour', 'seven_day'] as const;

export class NoCurrentWindow extends Error {}
export class ProbeWriteError extends Error {}

type Info = { unifiedWindows?: Record<string, { utilization?: unknown; resetsAt?: unknown }> };
type Event = { created_at?: unknown; rate_limit_event?: Record<string, { rate_limit_info?: Info }> };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
// Without a readable event time the reading's age is unknown, so the event is refused rather than
// dated to the probe run.
const eventTime = (e: Event): number => {
  const t = typeof e.created_at === 'string' ? Date.parse(e.created_at) : NaN;
  if (!Number.isFinite(t)) throw new Error('rate_limit_event has a missing or unparseable created_at');
  return Math.floor(t / 1000);
};

const pickNewestEvent = (parsed: unknown): Event => {
  const candidates = isObject(parsed) && isObject(parsed.ccr) && Array.isArray(parsed.ccr.data) ? parsed.ccr.data : [parsed];
  const events = candidates.filter((e): e is Event => isObject(e) && isObject(e.rate_limit_event));
  if (events.length === 0) throw new Error('input carries no rate_limit_event');
  return events.reduce((a, b) => (eventTime(b) > eventTime(a) ? b : a));
};

export const eventsToRateLimits = (raw: string, now: number): { limits: RateLimits; observedAt: number } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('input is not valid JSON');
  }
  const event = pickNewestEvent(parsed);
  const limits: RateLimits = {};
  for (const entry of Object.values(event.rate_limit_event ?? {})) {
    const windows = entry?.rate_limit_info?.unifiedWindows;
    if (!isObject(windows)) continue;
    for (const name of WINDOWS) {
      const w = windows[name];
      if (w === null || w === undefined) continue;
      if (!isObject(w)) throw new Error(`${name} must be an object`);
      const { utilization, resetsAt } = w;
      if (typeof utilization !== 'number' || !(utilization >= 0 && utilization <= 1)) {
        throw new Error(`${name}.utilization must be a number 0-1`);
      }
      if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt) || resetsAt <= 0) {
        throw new Error(`${name}.resetsAt must be epoch seconds > 0`);
      }
      // A window past its reset no longer applies — the same rule readRateLimits uses.
      if (resetsAt <= now) continue;
      limits[name] = { used_percentage: Math.round(utilization * 10000) / 100, resets_at: resetsAt };
    }
  }
  if (!limits.five_hour && !limits.seven_day) throw new NoCurrentWindow('rate_limit_event carries no current five_hour or seven_day window');
  return { limits, observedAt: Math.min(eventTime(event), now) };
};

export const ccdUsageToRateLimits = (raw: string, now: number): { limits: RateLimits; observedAt: number } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('input is not valid JSON');
  }
  const rows = isObject(parsed) && isObject(parsed.plan) ? parsed.plan.windows : undefined;
  if (!Array.isArray(rows)) throw new Error('input carries no plan.windows array');
  const limits: RateLimits = {};
  let windows;
  try {
    windows = ccdRowsToWindows(rows);
  } catch (error) {
    throw new Error((error as Error).message);
  }
  // A window past its reset no longer applies.
  for (const w of windows) if (w.resets_at > now) limits[w.name as (typeof WINDOWS)[number]] = { used_percentage: w.used_pct, resets_at: w.resets_at };
  if (!limits.five_hour && !limits.seven_day) throw new NoCurrentWindow('get_usage carries no current 5-hour or weekly all-models window');
  return { limits, observedAt: now };
};

// `utilization` here is already a percent 0-100 (the cache axis), unlike the 0-1 event value; every
// key other than the two windows is ignored, and a null window or null `resets_at` is simply absent.
export const oauthUsageToRateLimits = (raw: string, now: number): { limits: RateLimits; observedAt: number } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('input is not valid JSON');
  }
  if (!isObject(parsed)) throw new Error('input is not a JSON object');
  const limits: RateLimits = {};
  for (const name of WINDOWS) {
    const w = parsed[name];
    if (w === null || w === undefined) continue;
    if (!isObject(w)) throw new Error(`${name} must be an object`);
    const { utilization, resets_at: resetsAt } = w;
    if (typeof utilization !== 'number' || !(utilization >= 0 && utilization <= 100)) {
      throw new Error(`${name}.utilization must be a number 0-100`);
    }
    if (resetsAt === null || resetsAt === undefined) continue;
    const resetsMs = typeof resetsAt === 'string' ? Date.parse(resetsAt) : NaN;
    if (!Number.isFinite(resetsMs)) throw new Error(`${name}.resets_at must be an ISO-8601 timestamp`);
    const resetsEpoch = Math.floor(resetsMs / 1000);
    // A window past its reset no longer applies.
    if (resetsEpoch <= now) continue;
    limits[name] = { used_percentage: Math.round(utilization * 100) / 100, resets_at: resetsEpoch };
  }
  if (!limits.five_hour && !limits.seven_day) throw new NoCurrentWindow('oauth usage carries no current five_hour or seven_day window');
  return { limits, observedAt: now };
};

type Reading = { limits: RateLimits; observedAt: number };

export const probeExitCode = (error: unknown): number =>
  error instanceof NoCurrentWindow ? 1 : error instanceof ProbeWriteError ? 3 : error instanceof OAuthUsageError ? 4 : 2;

const oneLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ');

// The one cache + weekly-history writer all three sources share. The cache's mtime is set to the
// reading's own time so the readers' max-age check measures its age.
const writeReading = (cachePath: string, historyPath: string, source: string, { limits, observedAt }: Reading, env: NodeJS.ProcessEnv): void => {
  try {
    writeJsonAtomic(
      cachePath,
      { rate_limits: limits, source, observed_at: observedAt },
      { indent: 0, trailingNewline: false, ensureDir: true },
    );
    fs.utimesSync(cachePath, observedAt, observedAt);
  } catch (error) {
    throw new ProbeWriteError(`cannot write rate-limit cache at ${cachePath}: ${oneLine(error)}`);
  }
  try {
    if (limits.seven_day) appendUsageReading(historyPath, { observed_at: observedAt, ...limits.seven_day, account: accountKey(env) });
  } catch (error) {
    throw new ProbeWriteError(`cannot append usage history at ${historyPath}: ${oneLine(error)}`);
  }
};

export const runOAuthProbe = async (options: {
  env: NodeJS.ProcessEnv;
  now: number;
  fetchImpl?: typeof fetch;
  cachePath: string;
  historyPath: string;
  platform?: NodeJS.Platform;
  readKeychain?: KeychainReader;
}): Promise<Reading> => {
  const token = readOAuthCredentials(options.now, options.env, { platform: options.platform, readKeychain: options.readKeychain });
  const reading = oauthUsageToRateLimits(await fetchOAuthUsage(token, { fetchImpl: options.fetchImpl }), options.now);
  writeReading(options.cachePath, options.historyPath, 'oauth_usage', reading, options.env);
  return reading;
};

const main = async (): Promise<void> => {
  const fail = (message: string, code = 2): never => {
    console.error(`usage-probe: ${message}${code === 2 ? `\n${USAGE}` : ''}`);
    process.exit(code);
  };
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['from-events', 'from-ccd-usage', 'from-oauth', 'cache', 'config', 'now']);
  if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const events = flags['from-events'];
  const ccdUsage = flags['from-ccd-usage'];
  const fromOAuth = flags['from-oauth'] !== undefined;
  if (Number(events !== undefined) + Number(ccdUsage !== undefined) + Number(fromOAuth) !== 1) {
    fail('exactly one of --from-events, --from-ccd-usage or --from-oauth is required');
  }
  if (fromOAuth && flags['from-oauth'] !== true) fail('--from-oauth takes no value');
  const source = events ?? ccdUsage;
  if (!fromOAuth && typeof source !== 'string') fail('the source flag needs a <file|-> value');
  const nowFlag = Number(flags.now);
  if (flags.now !== undefined && !(typeof flags.now === 'string' && Number.isInteger(nowFlag) && nowFlag >= 0)) {
    fail('--now must be a non-negative integer');
  }
  const now = flags.now === undefined ? Math.floor(Date.now() / 1000) : nowFlag;

  let cachePath = typeof flags.cache === 'string' ? flags.cache : '';
  const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
  let raw = '';
  try {
    const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
    if (!cachePath) cachePath = resolveRateLimitCachePath(config);
    if (!fromOAuth) raw = fs.readFileSync(source === '-' ? 0 : (source as string), 'utf-8');
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }

  const historyPath = usageHistoryPathFor(configPath);
  let reading: Reading;
  try {
    if (fromOAuth) {
      reading = await runOAuthProbe({ env: process.env, now, cachePath, historyPath });
    } else {
      reading = ccdUsage !== undefined ? ccdUsageToRateLimits(raw, now) : eventsToRateLimits(raw, now);
      writeReading(cachePath, historyPath, ccdUsage !== undefined ? 'ccd_get_usage' : 'rate_limit_event', reading, process.env);
    }
  } catch (error) {
    const code = probeExitCode(error);
    return fail(error instanceof Error ? error.message : String(error), code);
  }
  const { limits, observedAt } = reading;
  console.log(JSON.stringify({ cache: cachePath, observed_at: observedAt, age_seconds: Math.max(0, now - observedAt), rate_limits: limits }));
};

if (import.meta.main) await main();
