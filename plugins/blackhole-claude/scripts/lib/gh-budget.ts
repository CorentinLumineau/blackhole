// GitHub REST budget gate the orchestrator runs beside pace-gate.ts and usage-budget.ts before each
// spawn round (orchestrator-runtime.md § Spawn). Input is the free `gh api rate_limit` payload:
// `resources.core` (or the legacy top-level `rate`) holds `limit`, `remaining` and `reset` (epoch
// seconds). The verdict only lowers or pauses work; any unreadable input is `unavailable`, which
// fails open but always carries a reason.

export type GhBudgetThresholds = { backOffPct: number; stopPct: number };
export type GhRateReading = { limit: number; remaining: number; reset: number };
export type GhBudgetVerdict = {
  verdict: 'GO' | 'BACK-OFF' | 'STOP' | 'unavailable';
  remaining: number | null;
  limit: number | null;
  remaining_pct: number | null;
  resets_at: number | null;
  /** Epoch seconds at which the core budget refills; set only for STOP. */
  wake_at: number | null;
  reasons: string[];
};

export const DEFAULT_GH_BUDGET: GhBudgetThresholds = { backOffPct: 30, stopPct: 10 };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const parseRateLimit = (raw: string): { reading: GhRateReading | null; reason: string | null } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { reading: null, reason: 'rate_limit output is not valid JSON' };
  }
  const obj = (parsed ?? {}) as { resources?: { core?: Record<string, unknown> }; rate?: Record<string, unknown> };
  const core = obj.resources?.core ?? obj.rate;
  if (!core) return { reading: null, reason: 'rate_limit payload has no resources.core or rate object' };
  const { limit, remaining, reset } = core;
  if (!isNum(limit) || !isNum(remaining) || !isNum(reset)) return { reading: null, reason: 'core limit, remaining or reset is missing' };
  if (limit <= 0) return { reading: null, reason: 'core limit is not positive' };
  return { reading: { limit, remaining, reset }, reason: null };
};

export const evaluateGhBudget = (
  reading: GhRateReading | null,
  _now: number,
  thresholds: GhBudgetThresholds,
  reason?: string,
): GhBudgetVerdict => {
  if (!reading) {
    return { verdict: 'unavailable', remaining: null, limit: null, remaining_pct: null, resets_at: null, wake_at: null, reasons: [`unavailable: ${reason ?? 'no reading'}`] };
  }
  const pct = (reading.remaining / reading.limit) * 100;
  const base = { remaining: reading.remaining, limit: reading.limit, remaining_pct: Math.round(pct * 10) / 10, resets_at: reading.reset };
  if (pct < thresholds.stopPct) {
    return { verdict: 'STOP', ...base, wake_at: reading.reset, reasons: [`core ${pct.toFixed(1)}% remaining < ${thresholds.stopPct}%`] };
  }
  if (pct < thresholds.backOffPct) {
    return { verdict: 'BACK-OFF', ...base, wake_at: null, reasons: [`core ${pct.toFixed(1)}% remaining < ${thresholds.backOffPct}%`] };
  }
  return { verdict: 'GO', ...base, wake_at: null, reasons: [] };
};
