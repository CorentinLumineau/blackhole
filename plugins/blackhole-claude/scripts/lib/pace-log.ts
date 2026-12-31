import { readJsonl, writeJsonlCapped } from './fs.ts';
import { VERDICT_NAMES, type GhBudgetVerdict, type GhBudgetVerdictName } from './gh-budget.ts';
import type { PaceGateVerdict } from './pace-gate.ts';
import type { ResourceGateVerdict } from './resource-gate.ts';
import type { ScaleDecision, ScaleInput } from './scale.ts';
import type { UsageVerdict, UsageVerdictName } from './usage-budget.ts';

// Per-spawn-round telemetry (.blackhole/pace-log.jsonl, blackhole-state.md § Paths): one JSON line
// per round holding the gate verdicts, the planned batch and the size of the accepted wave. Newest
// MAX_LINES lines are kept; the file is diagnostic only, except that the turn-start resume step
// reads the latest line's `rate_limit_stop` to treat the previous turn as a pause. `usage` is
// optional: records written before the usage leg have none and still parse, as do records without
// `gh_budget`, the GitHub REST budget leg (scripts/gh-budget.ts). Rows written with another pace
// verdict name or a gate `concurrency` are read as they are.

export const MAX_LINES = 200;

/** The usage-budget CLI's stdout (`scripts/usage-budget.ts`): the verdict plus the usage it judged. */
export type UsageGateOutput = UsageVerdict & { five_hour_pct?: number | null; weekly_pct?: number | null };

export type UsageRecord = {
  verdict: UsageVerdictName;
  workers: number;
  five_hour_pct: number | null;
  weekly_pct: number | null;
  wake_at: number | null;
};

/** The slice of `wave-receipt.json` a round records (`wave-plan.ts check`). */
export type ReceiptInput = { receipt_id: string; units: Array<{ id: string }>; held: Array<{ id: string; reason: string; ref?: string }>; slots: { light_only: boolean } };

/** The fields of `scripts/gh-budget.ts`'s stdout the round consumes; a consumer script may omit the rest. */
export type GhBudgetInput = Pick<GhBudgetVerdict, 'verdict' | 'reset' | 'reason'>;

export type PaceRecord = {
  at: string;
  planned: number;
  pace?: PaceGateVerdict | null;
  resource: ResourceGateVerdict | null;
  usage?: UsageRecord | null;
  receipt?: { receipt_id: string; units: string[]; light_only: boolean; held: string[] };
  gh_budget?: { verdict: GhBudgetVerdictName; reset: number | null } | null;
  /** How many workers the wave aimed at and why (`decideScale`); the next wave grows from it. */
  scale?: ScaleDecision;
  effective: number;
  rate_limit_stop: boolean;
  reasons: string[];
};

// Usage verdicts that pause the round (spawn nothing, drain, resume later). NO-NEW-STARTS limits
// which issues may start, and `unavailable` fails open: neither is a pause.
const USAGE_PAUSES: UsageVerdictName[] = ['NO-SPAWN', 'STOP-WORKERS', 'PACE-WAIT', 'STOP-CAMPAIGN', 'SKIP'];

export const buildPaceRecord = (
  now: number,
  planned: number,
  pace: PaceGateVerdict,
  resource: ResourceGateVerdict | null,
  usage: UsageGateOutput | null = null,
  receipt: ReceiptInput | null = null,
  ghBudget: GhBudgetInput | null = null,
  scale: ScaleDecision | null = null,
): PaceRecord => {
  // A rate-limit stop must never be read as a task failure: this flag is what the next turn and the dashboard see.
  const rateLimitStop = pace.verdict === 'STOP-NEW' || (usage !== null && USAGE_PAUSES.includes(usage.verdict)) || ghBudget?.verdict === 'stop';
  return {
    at: new Date(now * 1000).toISOString(),
    planned,
    pace,
    resource,
    usage: usage
      ? { verdict: usage.verdict, workers: usage.workers, five_hour_pct: usage.five_hour_pct ?? null, weekly_pct: usage.weekly_pct ?? null, wake_at: usage.wake_at }
      : null,
    ...(receipt
      ? { receipt: { receipt_id: receipt.receipt_id, units: receipt.units.map((u) => u.id), light_only: receipt.slots.light_only, held: receipt.held.map((h) => `${h.id}: ${h.reason}${h.ref ? ` (${h.ref})` : ''}`) } }
      : {}),
    gh_budget: ghBudget ? { verdict: ghBudget.verdict, reset: ghBudget.reset } : null,
    ...(scale ? { scale } : {}),
    // Workers spawn only from an accepted wave, and none in a stopped round, whose receipt is the previous wave's.
    effective: rateLimitStop ? 0 : (receipt?.units.length ?? scale?.slots ?? 0),
    rate_limit_stop: rateLimitStop,
    reasons: [...pace.reasons, ...(resource?.reasons ?? []), ...(usage?.reasons ?? []), ...(ghBudget?.reason ? [ghBudget.reason] : [])],
  };
};

const PACE_VERDICTS = ['STOP-NEW', 'THROTTLE', 'ok', 'unavailable'];
const RESOURCE_VERDICTS = ['go', 'degrade', 'defer', 'unavailable'];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isReasons = (v: unknown): boolean => Array.isArray(v) && v.every((r) => typeof r === 'string');
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPctOrNull = (v: unknown): boolean => v === undefined || v === null || isCount(v);
const USAGE_VERDICTS: UsageVerdictName[] = ['GO', 'unavailable', 'NO-NEW-STARTS', ...USAGE_PAUSES];

/** True for a wave receipt (`wave-plan.ts check`) carrying what a pace-log record reads from it. */
export const isReceipt = (v: unknown): v is ReceiptInput =>
  isObject(v) && typeof v.receipt_id === 'string' && Array.isArray(v.units) && Array.isArray(v.held) && isObject(v.slots) && typeof v.slots.light_only === 'boolean';
export const isPaceVerdict = (v: unknown): v is PaceGateVerdict =>
  isObject(v) && PACE_VERDICTS.includes(v.verdict as string) && isReasons(v.reasons);
export const isResourceVerdict = (v: unknown): v is ResourceGateVerdict =>
  isObject(v) && RESOURCE_VERDICTS.includes(v.verdict as string) && isCount(v.batch_size) && isReasons(v.reasons);

export const isUsageRecordVerdict = (v: unknown): v is UsageGateOutput =>
  isObject(v) &&
  USAGE_VERDICTS.includes(v.verdict as UsageVerdictName) &&
  isCount(v.workers) &&
  isReasons(v.reasons) &&
  (v.wake_at === null || isCount(v.wake_at)) &&
  isPctOrNull(v.five_hour_pct) &&
  isPctOrNull(v.weekly_pct);

export const isGhBudgetVerdict = (v: unknown): v is GhBudgetInput =>
  isObject(v) && VERDICT_NAMES.includes(v.verdict as string) && (v.reset === null || isCount(v.reset)) && (v.reason === undefined || typeof v.reason === 'string');

const hasPace = (v: Record<string, unknown>): boolean => isObject(v.pace) && typeof v.pace.verdict === 'string';
const hasUsage = (v: Record<string, unknown>): boolean =>
  v.usage === null || (isObject(v.usage) && typeof v.usage.verdict === 'string');

const isRecord = (v: unknown): v is PaceRecord =>
  isObject(v) &&
  typeof v.at === 'string' &&
  isCount(v.effective) &&
  (v.pace === undefined || v.pace === null ? hasUsage(v) : hasPace(v));

const readRecords = (logPath: string): PaceRecord[] => readJsonl(logPath, isRecord);

export const appendPaceLog = (logPath: string, record: PaceRecord, maxLines = MAX_LINES): void => {
  const rid = record.receipt?.receipt_id;
  const all = readRecords(logPath);
  const existing = rid ? all.filter((r) => r.receipt?.receipt_id !== rid) : all;
  // `pace-log.ts` records the round of a receipt again without the plan at hand: the decision `check` logged stays.
  const scale = record.scale ?? (rid ? all.find((r) => r.receipt?.receipt_id === rid)?.scale : undefined);
  writeJsonlCapped(logPath, [...existing, scale ? { ...record, scale } : record], maxLines);
};

export const readLatestPaceRecord = (logPath: string): PaceRecord | null => readRecords(logPath).at(-1) ?? null;

/** The newest logged scale decision, as `decideScale` takes it; null when none was logged. */
export const readPreviousScale = (logPath: string, nowMs: number): ScaleInput['previous'] => {
  const last = readRecords(logPath).filter((r) => isCount(r.scale?.capacity) && isCount(r.scale?.target)).at(-1);
  return last ? { capacity: last.scale!.capacity, target: last.scale!.target, age_minutes: Math.max(0, (nowMs - Date.parse(last.at)) / 60_000) } : null;
};

/** The newest record that holds a scale decision. */
export const readLatestScale = (logPath: string): (ScaleDecision & { at: string }) | null => {
  const last = readRecords(logPath).filter((r) => r.scale).at(-1);
  return last ? { ...last.scale!, at: last.at } : null;
};

/** When each repo last had a unit in an accepted wave (epoch ms), over several logs. A wave of exactly `units` is left out. */
export const readLastServed = (logPaths: string[], units: string[] = []): Map<string, number> => {
  const served = new Map<string, number>();
  const same = [...units].sort().join();
  for (const r of logPaths.flatMap(readRecords)) {
    const at = Date.parse(r.at);
    const ids = r.receipt?.units ?? [];
    if (Number.isNaN(at) || (units.length && [...ids].sort().join() === same)) continue;
    for (const id of ids) {
      const repo = id.slice(0, id.lastIndexOf('#'));
      served.set(repo, Math.max(served.get(repo) ?? 0, at));
    }
  }
  return served;
};

export const formatPaceLine = (r: PaceRecord): string => {
  const resource = r.resource ? `, resource ${r.resource.verdict}` : '';
  const usageDetail = r.usage ? `${r.usage.verdict}${r.usage.wake_at ? ` until ${new Date(r.usage.wake_at * 1000).toISOString()}` : ''}` : null;
  const ghBudget = r.gh_budget ? `, gh-budget ${r.gh_budget.verdict}` : '';
  const why = r.reasons?.[0] ? ` (${r.reasons[0]})` : '';
  const scale = r.scale ? `. Workers: ${r.scale.reason}` : '';
  if (r.pace) {
    const usage = usageDetail ? `, usage ${usageDetail}` : '';
    return `Pace: ${r.pace.verdict}${resource}${usage}${ghBudget}, planned ${r.planned}, effective ${r.effective}${why}${scale} @ ${r.at}`;
  }
  const head = usageDetail ? `usage ${usageDetail}` : 'usage none';
  return `Pace: ${head}${resource}${ghBudget}, planned ${r.planned}, effective ${r.effective}${why}${scale} @ ${r.at}`;
};