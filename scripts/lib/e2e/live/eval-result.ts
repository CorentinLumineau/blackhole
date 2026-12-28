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
  /** A case has no score or passRate, or no run in the `with` arm; or there is no case at all. */
  noResult: boolean;
};

export type ParsedEvalCase = {
  evalCase: EvalCase;
  judgeCost: number;
  missingResult: boolean;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const asObj = (v: unknown): Obj => (isObj(v) ? v : {});
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const numOrZero = (v: unknown): number => num(v) ?? 0;
const runs = (arm: unknown): Obj[] => (Array.isArray(arm) ? arm.filter(isObj) : []);
const meanScore = (rs: Obj[]): number | null => {
  if (rs.length === 0) return null;
  let sum = 0;
  for (const r of rs) {
    const score = num(r.score);
    if (score === undefined) return null;
    sum += score;
  }
  return sum / rs.length;
};
const sumJudgeCost = (rs: Obj[]): number => rs.reduce((sum, r) => sum + numOrZero(r.judgeCostUsd), 0);
const computeBaselineDelta = (ablation: Ablation, withRuns: Obj[], withoutRuns: Obj[]): number | null => {
  if (ablation !== 'with-without') return null;
  const withMean = meanScore(withRuns);
  const withoutMean = meanScore(withoutRuns);
  return withMean !== null && withoutMean !== null ? withMean - withoutMean : null;
};

export function parseEvalCase(rawCase: Obj, ablation: Ablation): ParsedEvalCase {
  const arms = asObj(rawCase.arms);
  const withRuns = runs(arms.with);
  const withoutRuns = runs(arms.without);
  const aggregates = asObj(rawCase.aggregates);
  const score = num(aggregates.score);
  const passRate = num(aggregates.passRate);
  return {
    evalCase: {
      name: String(rawCase.name ?? 'unnamed'),
      score: score ?? 0,
      pass_rate: passRate ?? 0,
      baseline_delta: computeBaselineDelta(ablation, withRuns, withoutRuns),
    },
    judgeCost: sumJudgeCost([...withRuns, ...withoutRuns]),
    missingResult: score === undefined || passRate === undefined || withRuns.length === 0,
  };
}

export function parseEvalResult(json: unknown, ablation: Ablation): ParsedEval {
  if (!isObj(json) || json.schemaVersion !== EVAL_SCHEMA_VERSION) {
    return { cases: [], costUsd: 0, partial: false, schemaKnown: false, noResult: false };
  }
  const rawCases = Array.isArray(json.cases) ? json.cases.filter(isObj) : [];
  const parsedCases = rawCases.map((rawCase) => parseEvalCase(rawCase, ablation));
  const judgeCost = parsedCases.reduce((sum, entry) => sum + entry.judgeCost, 0);
  const noResult = parsedCases.length === 0 || parsedCases.some((entry) => entry.missingResult);
  return {
    cases: parsedCases.map((entry) => entry.evalCase),
    costUsd: numOrZero(json.costUsd) + judgeCost,
    partial: json.partial === true,
    schemaKnown: true,
    noResult,
  };
}
