import type { Ablation, EvalCase } from './attestation.ts';

// Reads the result JSON `claude plugin eval --json` writes (schemaVersion 1): top-level `costUsd`,
// `partial`, and `cases[]` each with `aggregates.{score,passRate}` and `arms.{with,without?}[]` of runs.

export const EVAL_SCHEMA_VERSION = 1;

export type ParsedEval = {
  cases: EvalCase[];
  costUsd: number;
  /** The run stopped on its cost ceiling. */
  partial: boolean;
  schemaKnown: boolean;
  /** A case has no score, or no run in the `with` arm; or there is no case at all. */
  noResult: boolean;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const runs = (arm: unknown): Obj[] => (Array.isArray(arm) ? arm.filter(isObj) : []);
const mean = (rs: Obj[]): number => rs.reduce((sum, r) => sum + (num(r.score) ?? 0), 0) / rs.length;

export function parseEvalResult(json: unknown, ablation: Ablation): ParsedEval {
  if (!isObj(json) || json.schemaVersion !== EVAL_SCHEMA_VERSION) return { cases: [], costUsd: 0, partial: false, schemaKnown: false, noResult: false };
  const rawCases = Array.isArray(json.cases) ? json.cases.filter(isObj) : [];
  let noResult = rawCases.length === 0;
  let judgeCost = 0;
  const cases = rawCases.map((c): EvalCase => {
    const arms = isObj(c.arms) ? c.arms : {};
    const withRuns = runs(arms.with);
    const withoutRuns = runs(arms.without);
    for (const r of [...withRuns, ...withoutRuns]) judgeCost += num(r.judgeCostUsd) ?? 0;
    const aggregates = isObj(c.aggregates) ? c.aggregates : {};
    const score = num(aggregates.score);
    if (score === undefined || withRuns.length === 0) noResult = true;
    return {
      name: String(c.name ?? 'unnamed'),
      score: score ?? 0,
      pass_rate: num(aggregates.passRate) ?? 0,
      baseline_delta: ablation === 'with-without' && withRuns.length > 0 && withoutRuns.length > 0 ? mean(withRuns) - mean(withoutRuns) : null,
    };
  });
  return { cases, costUsd: (num(json.costUsd) ?? 0) + judgeCost, partial: json.partial === true, schemaKnown: true, noResult };
}
