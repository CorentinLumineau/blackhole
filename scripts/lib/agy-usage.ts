import { spawnSync } from 'child_process';
import type { NormalizedUsage, ReportWindow } from './usage-normalize.ts';
import { UsageFileError, normalizeUsagePayload } from './usage-normalize.ts';

// Parse the official Antigravity CLI usage reading (`agy -p /usage`) into the same
// five_hour / seven_day windows the catchup usage-budget gate already judges.
// The printed schema is not fully documented, so the walker is defensive: known
// Blackhole-shaped payloads, common key names, and stderr "Resets in" lines.

export type AgyUsageRun = { ok: boolean; code: number; stdout: string; stderr: string; errorCode?: string };
export type AgyUsageRunner = () => AgyUsageRun;

export type ParseAgyUsageOptions = {
  /** Scope windows to a specific model group (name or alias: 'gemini', '3p', 'claude', 'gpt'). */
  group?: string | null;
  /** Explicit environment map consulted when `group` is undefined (never reads ambient `process.env`). */
  env?: Record<string, string | undefined>;
};

export type ParsedAgyUsage = {
  windows: ReportWindow[];
  reason: string | null;
  groups: Record<string, ReportWindow[]>;
  group: string | null;
};

const RESETS_IN = /Resets in\s+(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i;
const EXHAUSTED = /RESOURCE_EXHAUSTED|quota reached|Individual quota reached|rate.?limit|usage limit/i;
const WEEKLY_HINT = /weekly|seven[_\s-]?day|7\s*day/i;
const FIVE_HINT = /five[_\s-]?hour|5[_\s-]?hour|(?:^|[^a-z0-9])5h(?:$|[^a-z0-9])/i;

const isPercentString = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().endsWith('%');

const asNum = (value: unknown): number | null => {
  if (typeof value === 'boolean' || value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const stripped = value.trim().replace(/%$/, '').trim();
    if (!stripped) return null;
    const n = Number(stripped);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const usedPct = (obj: Record<string, unknown>): number | null => {
  for (const key of ['used_pct', 'used_percentage', 'usedPercent', 'percent_used', 'percentage_used', 'percentUsed', 'utilization'] as const) {
    const raw = obj[key];
    const n = asNum(raw);
    if (n == null) continue;
    if (key === 'utilization' && !isPercentString(raw) && n >= 0 && n <= 1.5) return Math.round(n * 10000) / 100;
    if (n >= 0 && n <= 100) return n;
  }
  for (const key of ['remaining_fraction', 'remainingFraction'] as const) {
    const raw = obj[key];
    const n = asNum(raw);
    if (n == null) continue;
    if (isPercentString(raw)) {
      if (n >= 0 && n <= 100) return Math.round((100 - n) * 100) / 100;
      continue;
    }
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

type Found = { name: string; path: string; group: string | null; id: string | null; used_pct: number; raw: Record<string, unknown> };
export type WindowMap = Partial<Record<'five_hour' | 'seven_day', ReportWindow>>;
type GroupFamily = 'gemini' | '3p';

const normToken = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');

const groupFamilyFor = (value: string): GroupFamily | null => {
  const n = normToken(value);
  if (n === 'gemini' || n === 'gemini models') return 'gemini';
  if (n === '3p' || n === 'claude' || n === 'gpt' || n === 'claude and gpt models' || n === 'claude/gpt' || n === 'claude-gpt') return '3p';
  return null;
};

const bucketMatchesFamily = (id: string | null, family: GroupFamily): boolean => {
  if (!id) return false;
  return family === 'gemini' ? /^gemini[-_]/i.test(id) : /^(?:3p|claude|gpt)[-_]/i.test(id);
};

const matchesGroup = (item: Found, selector: string): boolean => {
  const wanted = normToken(selector);
  const wantedFamily = groupFamilyFor(wanted);
  if (item.group) {
    if (normToken(item.group) === wanted) return true;
    if (wantedFamily && groupFamilyFor(item.group) === wantedFamily) return true;
  }
  if (wantedFamily && bucketMatchesFamily(item.id, wantedFamily)) return true;
  if (item.id) {
    const idNorm = item.id.trim().toLowerCase();
    if (idNorm.startsWith(`${wanted}-`) || idNorm.startsWith(`${wanted}_`)) return true;
  }
  return false;
};

const groupContainerName = (obj: Record<string, unknown>, path: string): string | null => {
  const inGroupsArray = /(?:^|\.)groups\[\d+\]$/.test(path);
  const hasBuckets = Array.isArray(obj.buckets) || (inGroupsArray && (Array.isArray(obj.windows) || Array.isArray(obj.quotas)));
  if (!inGroupsArray && !hasBuckets) return null;
  for (const key of ['name', 'label', 'group', 'id'] as const) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  }
  return null;
};

const walk = (value: unknown, acc: Found[], path = '', group: string | null = null): void => {
  if (Array.isArray(value)) {
    value.forEach((item, i) => walk(item, acc, path ? `${path}[${i}]` : `[${i}]`, group));
    return;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const labels = [obj.name, obj.window, obj.id, obj.label].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    const name = labels.length ? labels.join(' ') : path;
    const pct = usedPct(obj);
    const nextGroup = pct == null ? (groupContainerName(obj, path) ?? group) : group;
    if (pct != null) {
      const itemGroup = group ?? (typeof obj.group === 'string' && obj.group.trim() ? obj.group.trim() : null);
      const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : null;
      acc.push({ name, path, group: itemGroup, id, used_pct: pct, raw: obj });
    }
    for (const [k, v] of Object.entries(obj)) walk(v, acc, path ? `${path}.${k}` : k, nextGroup);
  }
};

const recordWindow = (target: WindowMap, kind: 'five_hour' | 'seven_day', pct: number, reset: number | null, now: number): void => {
  const prev = target[kind];
  if (!prev || pct > prev.used_pct) {
    target[kind] = { name: kind, used_pct: pct, resets_at: reset ?? prev?.resets_at ?? now + (kind === 'seven_day' ? 7 * 86400 : 5 * 3600) };
  }
};

const orderedWindows = (map: WindowMap): ReportWindow[] =>
  (['five_hour', 'seven_day'] as const).flatMap((name) => (map[name] ? [map[name]] : []));

export const resolveAgyUsageGroup = (env: Record<string, string | undefined> = process.env): string | null => {
  const explicit = env.AGY_USAGE_GROUP?.trim();
  if (explicit) return explicit;
  const model = env.AGY_MODEL?.trim() || env.ANTIGRAVITY_MODEL?.trim();
  if (!model) return null;
  if (/gemini/i.test(model)) return 'gemini';
  if (/(?:claude|gpt|3p)/i.test(model)) return '3p';
  return null;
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

/** Pure: merge normalized five_hour / seven_day windows from `payload` into `windows`, ignoring UsageFileError. */
export const mergeNormalizedWindows = (payload: unknown, windows: WindowMap): void => {
  let normalized: NormalizedUsage;
  try {
    normalized = normalizeUsagePayload(payload);
  } catch (error) {
    if (!(error instanceof UsageFileError)) throw error;
    return;
  }
  for (const w of normalized.windows) {
    if (w.name === 'five_hour' || w.name === 'seven_day') windows[w.name] = w;
  }
};

/** Pure: turn agy stdout/stderr into five_hour / seven_day windows, optionally scoped to a model group. */
export const parseAgyUsage = (stdout: string, stderr: string, now: number, options?: ParseAgyUsageOptions): ParsedAgyUsage => {
  const requestedGroup =
    options?.group !== undefined
      ? (options.group?.trim() || null)
      : options?.env
        ? resolveAgyUsageGroup(options.env)
        : null;
  const windows: WindowMap = {};
  const byGroup: Record<string, WindowMap> = {};
  const found: Found[] = [];
  const payload = unwrapPayload(stdout);
  if (payload != null && !requestedGroup) mergeNormalizedWindows(payload, windows);
  if (payload != null) {
    walk(payload, found);
    for (const item of found) {
      const kind = classify(item.name, item.path);
      if (!kind) continue;
      const reset = resetsAt(item.raw, now);
      if (reset !== null && reset <= now) continue;
      if (item.group) {
        byGroup[item.group] ??= {};
        recordWindow(byGroup[item.group], kind, item.used_pct, reset, now);
      }
      if (requestedGroup && !matchesGroup(item, requestedGroup)) continue;
      recordWindow(windows, kind, item.used_pct, reset, now);
    }
  }

  const groups: Record<string, ReportWindow[]> = {};
  for (const [groupName, map] of Object.entries(byGroup)) {
    const list = orderedWindows(map);
    if (list.length) groups[groupName] = list;
  }

  if (payload == null || !requestedGroup || (found.length === 0 && Object.keys(groups).length === 0)) {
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
  }

  const list = orderedWindows(windows);
  if (!list.length) {
    if (requestedGroup) {
      const available = Object.keys(groups);
      const suffix = available.length ? ` (available: ${available.join(', ')})` : '';
      return {
        windows: [],
        reason: `agy /usage carried no five_hour or seven_day window for group "${requestedGroup}"${suffix}`,
        groups,
        group: requestedGroup,
      };
    }
    return { windows: [], reason: 'agy /usage carried no five_hour or seven_day window', groups, group: null };
  }
  return { windows: list, reason: null, groups, group: requestedGroup };
};

/** Pure: extract per-group five_hour / seven_day windows from agy /usage output. */
export const parseAgyUsageGroups = (stdout: string, stderr: string, now: number): Record<string, ReportWindow[]> =>
  parseAgyUsage(stdout, stderr, now, { group: null }).groups;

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
