import { spawnSync } from 'child_process';
import type { ReportWindow } from './usage-normalize.ts';
import { UsageFileError, normalizeUsagePayload } from './usage-normalize.ts';

// Parse the official Antigravity CLI usage reading (`agy -p /usage`) into the same
// five_hour / seven_day windows the catchup usage-budget gate already judges.
// The printed schema is not fully documented, so the walker is defensive: known
// Blackhole-shaped payloads, common key names, and stderr "Resets in" lines.

export type AgyUsageRun = { ok: boolean; code: number; stdout: string; stderr: string; errorCode?: string };
export type AgyUsageRunner = () => AgyUsageRun;

export type ParsedAgyUsage = {
  windows: ReportWindow[];
  reason: string | null;
};

const RESETS_IN = /Resets in\s+(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i;
const EXHAUSTED = /RESOURCE_EXHAUSTED|quota reached|Individual quota reached|rate.?limit|usage limit/i;
const WEEKLY_HINT = /weekly|seven[_\s-]?day|7\s*day/i;
const FIVE_HINT = /five[_\s-]?hour|5[_\s-]?hour|\b5h\b/i;

const asNum = (value: unknown): number | null => {
  if (typeof value === 'boolean' || value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value.trim().replace(/%$/, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const usedPct = (obj: Record<string, unknown>): number | null => {
  for (const key of ['used_pct', 'used_percentage', 'usedPercent', 'percent_used', 'percentage_used', 'percentUsed', 'utilization'] as const) {
    const n = asNum(obj[key]);
    if (n == null) continue;
    if (key === 'utilization' && n >= 0 && n <= 1.5) return Math.round(n * 10000) / 100;
    if (n >= 0 && n <= 100) return n;
  }
  for (const key of ['remaining_fraction', 'remainingFraction'] as const) {
    const n = asNum(obj[key]);
    if (n == null) continue;
    if (n >= 0 && n <= 1) return Math.round((1 - n) * 10000) / 100;
  }
  for (const key of ['remaining_pct', 'remainingPercent', 'remaining_percentage', 'percent_remaining'] as const) {
    const n = asNum(obj[key]);
    if (n == null) continue;
    if (n >= 0 && n <= 100) return Math.round((100 - n) * 100) / 100;
  }
  return null;
};

const durationS = (match: RegExpMatchArray): number => {
  const [d, h, m, s] = match.slice(1).map((x) => (x ? Number(x) : 0));
  return d * 86400 + h * 3600 + m * 60 + s;
};

const resetsAt = (obj: Record<string, unknown>, now: number): number | null => {
  for (const key of ['resets_at', 'resetsAt', 'reset_at', 'resetAt', 'reset_time', 'resetTime'] as const) {
    const v = obj[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.trunc(v);
    if (typeof v === 'string') {
      if (/^\d+(\.\d+)?$/.test(v)) return Math.trunc(Number(v));
      const ms = Date.parse(v);
      if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
    }
  }
  const blob = JSON.stringify(obj);
  const match = RESETS_IN.exec(blob);
  return match ? now + durationS(match) : null;
};

const classify = (name: string, path: string): 'five_hour' | 'seven_day' | null => {
  const blob = `${name} ${path}`;
  if (FIVE_HINT.test(blob) && !WEEKLY_HINT.test(blob)) return 'five_hour';
  if (WEEKLY_HINT.test(blob)) return 'seven_day';
  return null;
};

type Found = { name: string; path: string; used_pct: number; raw: Record<string, unknown> };

const walk = (value: unknown, acc: Found[], path = ''): void => {
  if (Array.isArray(value)) {
    value.forEach((item, i) => walk(item, acc, path ? `${path}[${i}]` : `[${i}]`));
    return;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const labels = [obj.name, obj.window, obj.id, obj.label].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    const name = labels.length ? labels.join(' ') : path;
    const pct = usedPct(obj);
    if (pct != null) acc.push({ name, path, used_pct: pct, raw: obj });
    for (const [k, v] of Object.entries(obj)) walk(v, acc, path ? `${path}.${k}` : k);
  }
};

const unwrapPayload = (raw: string): unknown => {
  const text = raw.trim();
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && typeof (parsed as { response?: unknown }).response === 'string') {
      try {
        return JSON.parse((parsed as { response: string }).response);
      } catch {
        return parsed;
      }
    }
    return parsed;
  } catch {
    return null;
  }
};

const parseResetsIn = (text: string, now: number): { resets_at: number; kind: 'five_hour' | 'seven_day' } | null => {
  const match = RESETS_IN.exec(text);
  if (!match) return null;
  const sec = durationS(match);
  const kind = sec > 5 * 3600 + 120 ? 'seven_day' : 'five_hour';
  return { resets_at: now + sec, kind };
};

/** Pure: turn agy stdout/stderr into five_hour / seven_day windows. */
export const parseAgyUsage = (stdout: string, stderr: string, now: number): ParsedAgyUsage => {
  const windows: Partial<Record<'five_hour' | 'seven_day', ReportWindow>> = {};
  const payload = unwrapPayload(stdout);
  if (payload != null) {
    try {
      const normalized = normalizeUsagePayload(payload);
      for (const w of normalized.windows) {
        if (w.name === 'five_hour' || w.name === 'seven_day') windows[w.name] = w;
      }
    } catch (error) {
      if (!(error instanceof UsageFileError)) throw error;
    }
    const found: Found[] = [];
    walk(payload, found);
    for (const item of found) {
      const kind = classify(item.name, item.path);
      if (!kind) continue;
      const reset = resetsAt(item.raw, now);
      if (reset !== null && reset <= now) continue;
      const prev = windows[kind];
      if (!prev || item.used_pct > prev.used_pct) {
        windows[kind] = { name: kind, used_pct: item.used_pct, resets_at: reset ?? prev?.resets_at ?? now + (kind === 'seven_day' ? 7 * 86400 : 5 * 3600) };
      }
    }
  }

  const combined = `${stderr}\n${stdout}`;
  const fromErr = parseResetsIn(combined, now);
  const exhausted = EXHAUSTED.test(combined);
  if (exhausted && fromErr) {
    const prev = windows[fromErr.kind];
    windows[fromErr.kind] = {
      name: fromErr.kind,
      used_pct: Math.max(prev?.used_pct ?? 0, 100),
      resets_at: fromErr.resets_at,
    };
  }

  const list = (['five_hour', 'seven_day'] as const).flatMap((name) => (windows[name] ? [windows[name]] : []));
  if (!list.length) return { windows: [], reason: 'agy /usage carried no five_hour or seven_day window' };
  return { windows: list, reason: null };
};

export const resolveAgyBin = (env: Record<string, string | undefined> = process.env): string =>
  env.AGY_BIN?.trim() || 'agy';

export const formatAgyNotFoundReason = (bin: string): string =>
  bin === 'agy'
    ? 'agy CLI not found on PATH; set AGY_BIN or pass --usage-file <path>'
    : `AGY_BIN (${bin}) not found; check AGY_BIN or pass --usage-file <path>`;

/** True when env carries a desktop keyring session: a D-Bus session bus plus a DISPLAY or WAYLAND_DISPLAY. */
export const hasDesktopSession = (env: Record<string, string | undefined>): boolean =>
  Boolean(env.DBUS_SESSION_BUS_ADDRESS && (env.DISPLAY || env.WAYLAND_DISPLAY));

export const runAgyUsage = (
  env: Record<string, string | undefined> = process.env,
  spawn: typeof spawnSync = spawnSync,
): AgyUsageRun => {
  const bin = resolveAgyBin(env);
  const childEnv: Record<string, string | undefined> = { ...env, ANTIGRAVITY: '1' };
  delete childEnv.GEMINI_API_KEY;
  // Desktop / T3 Code ACP sessions may inherit SSH_* vars, causing agy's composite_token_storage
  // to select file-only storage and skip the active desktop keyring; keep SSH_* in headless SSH.
  if (hasDesktopSession(env)) {
    delete childEnv.SSH_CONNECTION;
    delete childEnv.SSH_CLIENT;
    delete childEnv.SSH_TTY;
  }
  const result = spawn(bin, ['-p', '/usage', '--output-format', 'json'], {
    encoding: 'utf-8',
    timeout: 60_000,
    env: childEnv,
  });
  const errorCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const stderr = errorCode === 'ENOENT'
    ? formatAgyNotFoundReason(bin)
    : (result.stderr ?? (result.error ? result.error.message : ''));
  return {
    ok: result.status === 0,
    code: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr,
    ...(errorCode ? { errorCode } : {}),
  };
};

export const defaultAgyUsageRunner: AgyUsageRunner = () => runAgyUsage();
