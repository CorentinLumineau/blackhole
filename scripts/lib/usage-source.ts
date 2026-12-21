import * as fs from 'fs';
import * as path from 'path';
import { appendUsageStaleAbort, usageStaleLogPathFor } from './usage-stale-log.ts';
import { readJsonFile } from './fs.ts';
import { DEFAULT_PACE_GATE } from './pace-gate.ts';
import { getHostAdapter, isHost, UNKNOWN_HOST_USAGE } from './host-adapter.ts';
import { RATE_WINDOW_NAMES, readRateLimits, resolveRateLimitCachePath, type RateLimits } from './rate-limit-cache.ts';
import { detectHost, type Host } from './run-context.ts';
import { UsageFileError, normalizeUsagePayload, type ExtraUsage, type PlanName, type ReportWindow } from './usage-normalize.ts';
import { resolveUsageWindows, USAGE_WINDOWS, type UsageWindow } from './usage-budget.ts';
import { appendUsageReading, readingsFor, readUsageHistory } from './usage-history.ts';
import { accountKey } from './worker-slots.ts';
import { defaultAgyUsageRunner, parseAgyUsage, resolveAgyUsageGroup, type AgyUsageRunner } from './agy-usage.ts';

// The usage source for a host, routed through HostAdapter (`scripts/lib/host-adapter.ts`):
// - Claude reads the rate-limit cache (written by the statusline or by usage-probe.ts), and the
//   windows are the ones present in it.
// - Antigravity reads `agy -p /usage` (never the Claude statusline cache).
// - Cursor, Grok Bot, generic, and `unknown` have no readable quota source and return `unavailable`
//   with an explicit reason — never a silent GO and never another product's Claude cache.
// - An explicit usage file (`usage.ts --usage` / `usage-budget.ts --usage-file`) is tried first on
//   every host; a stale one ends the chain with its reason rather than falling back.
// `report()` is the full normalized reading, `read()` the gate view of the same chain call.
// The cache is one file per machine, so a session on another account can overwrite it. When the
// campaign's usage history (`historyPath`) holds a weekly probe whose window is still current, the
// cache is read only if its weekly `resets_at` is that window's: a reading from another weekly
// window is refused, and the gates see no reading rather than another account's usage.

/** How far a cached weekly `resets_at` may sit from the campaign's last probe and still be the same window. */
// 900 s absorbs rounding between writers (event epoch seconds, desktop ISO time, statusline value) and stays
// far below the hours that separate two accounts' weekly windows.
export const SAME_WINDOW_TOLERANCE_SECONDS = 900;

export type UsageSourceName = 'usage-file' | 'rate-limit-cache' | 'antigravity-cli' | 'none';
/** Which provider in the chain produced the reading: finer than `source`, which keeps the names the
 * run context and the status page already use. */
export type UsageProvider = 'usage-file' | 'statusline' | 'probe' | 'agy' | 'none';

export type UsageReading = {
  source: UsageSourceName;
  /** The reading, restricted to `windows`; null ⇒ nothing usable, with `reason`. */
  limits: RateLimits | null;
  /** The windows the reading shows (after any `usage_budget.windows` override). */
  windows: UsageWindow[];
  reason: string | null;
};

/** The full normalized reading `bun run usage` prints: every window the provider carries. */
export type UsageReport = {
  plan: PlanName;
  windows: ReportWindow[];
  /** Per-group windows when the provider exposes distinct model groups (e.g. Antigravity `agy /usage`). */
  groups?: Record<string, ReportWindow[]>;
  extra_usage: ExtraUsage | null;
  source: UsageSourceName;
  provider: UsageProvider;
  read_at: number | null;
  reason: string | null;
};

export type UsageSource = {
  name: UsageSourceName;
  /** The file the source reads, when it reads one. */
  cachePath: string | null;
  read: (now: number) => UsageReading;
  report: (now: number) => UsageReport;
};

/** `limits` with only the windows `only` names (all when null); `limits` null when none is left. */
export const restrictWindows = (limits: RateLimits, only: UsageWindow[] | null): { limits: RateLimits | null; windows: UsageWindow[] } => {
  const kept: RateLimits = {};
  for (const name of USAGE_WINDOWS) if (limits[name] && (only === null || only.includes(name))) kept[name] = limits[name];
  const windows = USAGE_WINDOWS.filter((name) => kept[name] !== undefined);
  return { limits: windows.length ? kept : null, windows };
};

/** `final`: the chain stops here, with no fallback to a later provider. */
type ProviderResult = { ok: true; report: UsageReport } | { ok: false; reason: string; final?: boolean };
type Provider = { source: UsageSourceName; run: (now: number) => ProviderResult };

const fail = (reason: string): ProviderResult => ({ ok: false, reason });

const emptyReport = (reason: string): UsageReport => ({
  plan: 'unknown',
  windows: [],
  extra_usage: null,
  source: 'none',
  provider: 'none',
  read_at: null,
  reason,
});

const fileProvider = (usageFile: string, maxAgeSeconds: number, historyPath: string | null, env: NodeJS.ProcessEnv): Provider => ({
  source: 'usage-file',
  run: (now) => {
    let raw: string;
    let mtime: number;
    try {
      raw = fs.readFileSync(usageFile, 'utf-8');
      mtime = Math.floor(fs.statSync(usageFile).mtimeMs / 1000);
    } catch (error) {
      throw new UsageFileError(`cannot read usage file ${usageFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
    let usage;
    try {
      usage = normalizeUsagePayload(JSON.parse(raw));
    } catch (error) {
      const detail = error instanceof UsageFileError ? error.message : 'not valid JSON';
      throw new UsageFileError(`usage file ${usageFile}: ${detail}`);
    }
    const readAt = Math.min(usage.read_at ?? mtime, now);
    // A stale file the caller named fails closed: falling through would hand back a reading from a
    // source the caller did not choose (the cache may hold another account's usage).
    if (now - readAt > maxAgeSeconds) return { ok: false, reason: `usage file stale (${now - readAt}s > ${maxAgeSeconds}s)`, final: true };
    // A window past its reset no longer applies, as in the cache reader.
    const windows = usage.windows.filter((w) => w.resets_at > now);
    if (!windows.length && usage.plan !== 'none') return fail('usage file carries no current window');
    const weekly = windows.find((w) => w.name === 'seven_day');
    if (historyPath && weekly) {
      try {
        appendUsageReading(historyPath, { observed_at: readAt, used_percentage: weekly.used_pct, resets_at: weekly.resets_at, account: accountKey(env) });
      } catch (error) {
        console.error(`usage-source: cannot append usage history at ${historyPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { ok: true, report: { plan: usage.plan, windows, extra_usage: usage.extra_usage, source: 'usage-file', provider: 'usage-file', read_at: readAt, reason: null } };
  },
});

/** Why the cache cannot be this campaign's reading, or null when it can (or nothing anchors it). */
export const foreignCacheReason = (limits: RateLimits, historyPath: string | null, now: number, account: string = accountKey()): string | null => {
  if (!historyPath) return null;
  const history = readingsFor(readUsageHistory(historyPath), account);
  const last = history.reduce<(typeof history)[number] | null>((a, b) => (a === null || b.observed_at >= a.observed_at ? b : a), null);
  if (!last || last.resets_at <= now) return null;
  const cached = limits.seven_day?.resets_at;
  if (cached !== undefined && Math.abs(cached - last.resets_at) <= SAME_WINDOW_TOLERANCE_SECONDS) return null;
  const seen = cached === undefined ? 'no weekly window' : `weekly resets_at ${cached}`;
  return `rate-limit cache carries ${seen}, but this campaign last probed weekly resets_at ${last.resets_at}: another account may have written it; probe again or pass this account's own reading as a usage file (--usage-file; usage.ts: --usage)`;
};

const cacheProvider = (cachePath: string, maxAgeSeconds: number, historyPath: string | null, account: string): Provider => ({
  source: 'rate-limit-cache',
  run: (now) => {
    const { limits, reason, observedAt, origin } = readRateLimits(cachePath, now, maxAgeSeconds);
    if (!limits) return fail(reason as string);
    const foreign = foreignCacheReason(limits, historyPath, now, account);
    if (foreign) return { ok: false, reason: foreign, final: true };
    const windows: ReportWindow[] = RATE_WINDOW_NAMES.flatMap((name) => {
      const w = limits[name];
      return w ? [{ name, used_pct: w.used_percentage, resets_at: w.resets_at }] : [];
    });
    return {
      ok: true,
      report: { plan: 'unknown', windows, extra_usage: null, source: 'rate-limit-cache', provider: origin ?? 'statusline', read_at: observedAt, reason: null },
    };
  },
});

const unavailableProvider = (reason: string): Provider => ({
  source: 'none',
  run: () => fail(reason),
});

const antigravityProvider = (runner: AgyUsageRunner, agyGroup: string | null): Provider => ({
  source: 'antigravity-cli',
  run: (now) => {
    let result: ReturnType<AgyUsageRunner>;
    try {
      result = runner();
    } catch (error) {
      return fail(`antigravity: agy /usage failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (result.errorCode === 'ENOENT') {
      const hint = result.stderr.trim() || 'agy CLI not found on PATH; set AGY_BIN or pass --usage-file <path>';
      return fail(`antigravity: ${hint}`);
    }
    if (!result.ok && !result.stdout.trim() && !result.stderr.trim()) {
      const hint = result.code === -1 ? 'agy is not installed or failed to start' : `agy -p /usage exited ${result.code}`;
      return fail(`antigravity: ${hint}`);
    }
    const parsed = parseAgyUsage(result.stdout, result.stderr, now, agyGroup !== null ? { group: agyGroup } : undefined);
    if (!parsed.windows.length) {
      const detail = result.ok ? parsed.reason : `agy -p /usage exited ${result.code}${result.stderr.trim() ? `: ${result.stderr.trim().split('\n')[0]}` : ''}`;
      return fail(`antigravity: ${detail}`);
    }
    const windows = parsed.windows.filter((w) => w.resets_at > now);
    if (!windows.length) return fail('antigravity: agy /usage carried no current window');
    const groups = Object.keys(parsed.groups).length ? parsed.groups : undefined;
    return {
      ok: true,
      report: {
        plan: 'unknown',
        windows,
        ...(groups ? { groups } : {}),
        extra_usage: null,
        source: 'antigravity-cli',
        provider: 'agy',
        read_at: now,
        reason: null,
      },
    };
  },
});

/** The source for `host`, routed via `HostAdapter`. Chain: the explicit `usageFile`, then the
 * adapter's usage provider (Claude's rate-limit cache, Antigravity's `agy -p /usage`, or a stated
 * unavailable reason for Cursor, Grok Bot, generic, and unknown). The first usable reading wins,
 * except that a stale `usageFile` ends the chain with no reading. Non-Claude hosts and `unknown`
 * never fall through to the Claude statusline cache. `historyPath` (the campaign's usage-history.jsonl)
 * anchors the Claude cache to this campaign's account; it is required, so turning the check off is a
 * deliberate `null`. Throws on an invalid `usage_budget.windows`,
 * and a missing or malformed `usageFile` throws UsageFileError when read. */
export const usageSourceFor = (host: Host, config: Record<string, unknown>, options: { historyPath: string | null; cachePath?: string; usageFile?: string; agyRunner?: AgyUsageRunner; agyGroup?: string; env?: Record<string, string | undefined>; recordHistory?: boolean }): UsageSource => {
  const maxAge = DEFAULT_PACE_GATE.maxAgeSeconds;
  const only = resolveUsageWindows(config);
  const cachePath = options.cachePath || resolveRateLimitCachePath(config);
  const usageSpec = getHostAdapter(host)?.usage ?? UNKNOWN_HOST_USAGE;
  const env = options.env ?? process.env;
  const resolvedAgyGroup = options.agyGroup !== undefined ? options.agyGroup : resolveAgyUsageGroup(env);
  const chain: Provider[] = [];
  if (options.usageFile) chain.push(fileProvider(options.usageFile, maxAge, options.recordHistory === false ? null : options.historyPath, env));
  if (usageSpec.kind === 'rate-limit-cache') chain.push(cacheProvider(cachePath, maxAge, options.historyPath, accountKey(env)));
  else if (usageSpec.kind === 'antigravity-cli') chain.push(antigravityProvider(options.agyRunner ?? defaultAgyUsageRunner, resolvedAgyGroup));
  else chain.push(unavailableProvider(usageSpec.unavailableReason ?? `${host}: no readable usage source, usage-aware pacing not applied`));
  const name = chain[0].source;
  const usesCache = usageSpec.usesRateLimitCache;

  // One probe per `now`: `read` and `report` at the same instant share it (an `agy -p /usage` run is slow).
  let memo: { now: number; report: UsageReport } | null = null;
  const probe = (now: number): UsageReport => {
    const reasons: string[] = [];
    for (const provider of chain) {
      const result = provider.run(now);
      if (result.ok) return result.report;
      reasons.push(result.reason);
      if (provider.source === 'usage-file' && result.final && options.historyPath && fs.existsSync(path.dirname(options.historyPath))) {
        const staleMatch = /^usage file stale \((\d+)s > (\d+)s\)$/.exec(result.reason);
        if (staleMatch) {
          try {
            appendUsageStaleAbort(
              usageStaleLogPathFor(options.historyPath),
              {
                at: new Date(now * 1000).toISOString(),
                age_seconds: Number(staleMatch[1]),
                max_age_seconds: Number(staleMatch[2]),
                reason: result.reason,
                host,
              },
              now * 1000,
            );
          } catch {
            // Diagnostic ledger write must never mask the fail-closed stale-file verdict.
          }
        }
      }
      if (result.final) break;
    }
    return emptyReport(reasons.join('; '));
  };
  const report = (now: number): UsageReport => {
    if (memo?.now !== now) memo = { now, report: probe(now) };
    return memo.report;
  };

  return {
    name,
    cachePath: usesCache ? cachePath : null,
    report,
    read: (now) => {
      const r = report(now);
      if (r.source === 'none') return { source: name, limits: null, windows: [], reason: r.reason };
      const limits: RateLimits = {};
      for (const w of r.windows) {
        if ((RATE_WINDOW_NAMES as readonly string[]).includes(w.name)) limits[w.name as keyof RateLimits] = { used_percentage: w.used_pct, resets_at: w.resets_at };
      }
      if (!Object.keys(limits).length) return { source: r.source, limits: null, windows: [], reason: 'no plan limits' };
      const kept = restrictWindows(limits, only);
      const dropped = kept.limits ? null : `usage_budget.windows ${JSON.stringify(only)} leaves none of the detected windows`;
      return { source: r.source, ...kept, reason: dropped };
    },
  };
};

/** The host `run-context.json` in `campaignDir` records, or null when absent or unreadable. */
export const readRecordedHost = (campaignDir: string): Host | null => {
  const file = path.join(campaignDir, 'run-context.json');
  if (!fs.existsSync(file)) return null;
  try {
    const value = (readJsonFile(file, file) as { context?: { host?: { value?: unknown } } } | null)?.context?.host?.value;
    return isHost(value) ? value : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`warning: unreadable run-context.json (${message.includes(file) ? message : `${file}: ${message}`})`);
    return null;
  }
};

/** The recorded host, else the one the environment shows. */
export const resolveHost = (campaignDir: string, env: Record<string, string | undefined>): Host => readRecordedHost(campaignDir) ?? detectHost(env);
