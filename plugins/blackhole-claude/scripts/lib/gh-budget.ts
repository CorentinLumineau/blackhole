// GitHub REST rate-limit verdict: pure helpers behind scripts/gh-budget.ts (no process.exit, no I/O).
export type GhBudgetVerdictName = 'ok' | 'back-off' | 'stop' | 'unavailable';

export type GhBudgetThresholds = { backOffPct: number; stopPct: number };

export type RateLimit = { limit: number; remaining: number; reset: number };

export type GhBudgetVerdict = {
  verdict: GhBudgetVerdictName;
  remaining: number | null;
  limit: number | null;
  pct: number | null;
  reset: number | null;
  source: 'gh' | 'consumer';
  reason?: string;
};

export const DEFAULT_GH_BUDGET: GhBudgetThresholds = { backOffPct: 30, stopPct: 10 };

/** How long one consumer scripts/gh-budget.sh call may run before it is killed and counted as a failed attempt. */
export const GH_BUDGET_CONSUMER_TIMEOUT_MS = 30_000;

/** Env var that overrides GH_BUDGET_CONSUMER_TIMEOUT_MS (a positive integer in ms); tests use it to avoid a 30 s wait. */
export const GH_BUDGET_CONSUMER_TIMEOUT_ENV = 'BLACKHOLE_GH_BUDGET_CONSUMER_TIMEOUT_MS';

export const VERDICT_NAMES: readonly string[] = ['ok', 'back-off', 'stop', 'unavailable'];

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const resolveGhBudgetThresholds = (config: Record<string, unknown>): GhBudgetThresholds => {
  const policy = (config.resource_policy ?? {}) as Record<string, unknown>;
  const budget = (policy.gh_budget ?? {}) as Record<string, unknown>;
  const thresholds = { ...DEFAULT_GH_BUDGET };
  for (const [field, key] of [['backOffPct', 'back_off_pct'], ['stopPct', 'stop_pct']] as const) {
    if (budget[key] === undefined) continue;
    if (typeof budget[key] !== 'number') throw new Error(`resource_policy.gh_budget.${key} must be a number`);
    thresholds[field] = budget[key] as number;
  }
  for (const [field, key] of [['backOffPct', 'back_off_pct'], ['stopPct', 'stop_pct']] as const) {
    if (!(thresholds[field] > 0 && thresholds[field] <= 100)) throw new Error(`resource_policy.gh_budget.${key} must be in (0, 100]`);
  }
  if (thresholds.stopPct >= thresholds.backOffPct) throw new Error('resource_policy.gh_budget.stop_pct must be less than back_off_pct');
  return thresholds;
};

/** `resources.core` of `gh api rate_limit` output, or null when it is not valid JSON or lacks usable numbers. */
export const parseRateLimit = (stdout: string): RateLimit | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  const core = ((parsed as { resources?: { core?: Record<string, unknown> } } | null)?.resources?.core ?? null) as Record<string, unknown> | null;
  if (!core || !isNum(core.limit) || !isNum(core.remaining) || !isNum(core.reset) || core.limit <= 0) return null;
  return { limit: core.limit, remaining: core.remaining, reset: core.reset };
};

export const unavailableVerdict = (reason: string, source: 'gh' | 'consumer'): GhBudgetVerdict => ({
  verdict: 'unavailable',
  remaining: null,
  limit: null,
  pct: null,
  reset: null,
  source,
  reason,
});

export const evaluateGhBudget = (rate: RateLimit | null, t: GhBudgetThresholds, reason = 'rate limit unavailable'): GhBudgetVerdict => {
  if (rate === null) return unavailableVerdict(reason, 'gh');
  const pct = (rate.remaining / rate.limit) * 100;
  const verdict = pct < t.stopPct ? 'stop' : pct < t.backOffPct ? 'back-off' : 'ok';
  return { verdict, remaining: rate.remaining, limit: rate.limit, pct, reset: rate.reset, source: 'gh' };
};

/** The verdict on the last stdout line of a consumer `scripts/gh-budget.sh`, or null when there is no JSON line with a known `verdict`. */
export const findConsumerVerdict = (stdout: string): GhBudgetVerdict | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim().split('\n').pop() ?? '');
  } catch {
    return null;
  }
  const obj = parsed as Record<string, unknown> | null;
  if (!obj || typeof obj.verdict !== 'string' || !VERDICT_NAMES.includes(obj.verdict)) return null;
  return {
    verdict: obj.verdict as GhBudgetVerdictName,
    remaining: isNum(obj.remaining) ? obj.remaining : null,
    limit: isNum(obj.limit) ? obj.limit : null,
    pct: isNum(obj.pct) ? obj.pct : null,
    reset: isNum(obj.reset) ? obj.reset : null,
    source: 'consumer',
    ...(typeof obj.reason === 'string' ? { reason: obj.reason } : {}),
  };
};
