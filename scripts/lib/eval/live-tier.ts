const ALPHA = 0.05;
export const PASS_RATE_FLOOR = 0.8;

function binomCdf(x: number, k: number, p: number): number {
  let term = (1 - p) ** k;
  let sum = x >= 0 ? term : 0;
  for (let i = 1; i <= x; i += 1) {
    term *= ((k - i + 1) / i) * (p / (1 - p));
    sum += term;
  }
  return Math.min(1, sum);
}

function bisect(f: (p: number) => number, target: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (f(mid) > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Exact Clopper-Pearson 95% binomial confidence interval for `passes` out of `k` trials. */
export function exactInterval(passes: number, k: number): { lower: number; upper: number } {
  if (!Number.isInteger(k) || k < 1) {
    throw new Error('exactInterval: trials k must be a positive integer');
  }
  if (!Number.isInteger(passes) || passes < 0 || passes > k) {
    throw new Error('exactInterval: passes must be an integer from 0 to k');
  }
  const lower = passes === 0 ? 0 : bisect((p) => binomCdf(passes - 1, k, p), 1 - ALPHA / 2);
  const upper = passes === k ? 1 : bisect((p) => binomCdf(passes, k, p), ALPHA / 2);
  return { lower, upper };
}

export type LiveVerdict = 'PASS' | 'FAIL' | 'INCONCLUSIVE';

export function verdict(passes: number, k: number): LiveVerdict {
  if (passes === k) return 'PASS';
  return exactInterval(passes, k).upper < PASS_RATE_FLOOR ? 'FAIL' : 'INCONCLUSIVE';
}

export interface LiveTrialOutcome {
  fixture: string;
  assertion: string;
  pass: boolean;
}

export interface LiveTrialSummaryRow {
  key: string;
  passes: number;
  k: number;
  interval: { lower: number; upper: number };
  verdict: LiveVerdict;
}

export function summariseTrials(trials: LiveTrialOutcome[]): LiveTrialSummaryRow[] {
  const groups = new Map<string, { key: string; passes: number; k: number }>();
  for (const t of trials) {
    if (typeof t?.pass !== 'boolean' || !t.fixture || !t.assertion) {
      throw new Error('summariseTrials: every trial requires fixture, assertion, and boolean pass');
    }
    const key = `${t.fixture}/${t.assertion}`;
    const g = groups.get(key) ?? { key, passes: 0, k: 0 };
    g.k += 1;
    if (t.pass) g.passes += 1;
    groups.set(key, g);
  }
  return [...groups.values()]
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((g) => ({
      ...g,
      interval: exactInterval(g.passes, g.k),
      verdict: verdict(g.passes, g.k),
    }));
}

/** One fixture run by its own agent at one effort. `costUsd` is what the CLI estimates; null when it reported none. */
export interface EffortRun {
  fixture: string;
  effort: string;
  pass: boolean;
  costUsd: number | null;
  outputTokens: number | null;
}

const mean = (values: Array<number | null>, digits: number): string => {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? (known.reduce((a, b) => a + b, 0) / known.length).toFixed(digits) : 'n/a';
};

/** One row per fixture and effort, in the order first run: how often the whole fixture held, and what a run and a passing run cost. */
export function formatEffortReport(runs: EffortRun[]): string {
  const groups = Map.groupBy(runs, (r) => `${r.fixture}|${r.effort}`);
  const rows = [...groups.values()].map((g) => {
    const passes = g.filter((r) => r.pass).length;
    const costs = g.map((r) => r.costUsd);
    const total = costs.every((c) => c !== null) ? costs.reduce<number>((a, b) => a + (b ?? 0), 0) : null;
    const perPass = passes > 0 && total !== null ? (total / passes).toFixed(3) : 'n/a';
    return `| \`${g[0]!.fixture}\` | ${g[0]!.effort} | ${passes}/${g.length} | ${mean(costs, 3)} | ${perPass} | ${mean(g.map((r) => r.outputTokens), 0)} |`;
  });
  return ['## Effort', '', '| Fixture | Effort | Held | Cost per run (USD) | Cost per held run (USD) | Output tokens |', '|---|---|---:|---:|---:|---:|', ...rows, ''].join('\n');
}

export type AblationEffect = 'rule-bound' | 'not-rule-bound' | 'inconclusive';

export function ablationEffect(
  base: { passes: number; k: number },
  ablated: { passes: number; k: number },
): AblationEffect {
  if (verdict(base.passes, base.k) !== 'PASS') return 'inconclusive';
  const ablatedVerdict = verdict(ablated.passes, ablated.k);
  if (ablatedVerdict === 'FAIL') return 'rule-bound';
  if (ablatedVerdict === 'PASS') return 'not-rule-bound';
  return 'inconclusive';
}

export function formatLiveReport(rows: LiveTrialSummaryRow[]): string {
  const lines = [
    '## Live Tier Evaluation Summary',
    '',
    'Measurement of the current compiled plugin on the active model (never committed as a static rate).',
    '',
    '| Fixture / Assertion | Pass/Trials | 95% Clopper-Pearson CI | Verdict |',
    '|---|---:|---|---|',
  ];
  for (const r of rows) {
    lines.push(
      `| \`${r.key}\` | ${r.passes}/${r.k} | [${r.interval.lower.toFixed(3)}, ${r.interval.upper.toFixed(3)}] | **${r.verdict}** |`,
    );
  }
  return `${lines.join('\n')}\n`;
}
