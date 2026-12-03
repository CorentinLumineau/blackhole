import { spawnSync } from 'child_process';
import { parseFlags } from './lib/argv-flags.ts';
import { DEFAULT_GH_BUDGET, evaluateGhBudget, parseRateLimit } from './lib/gh-budget.ts';

// Usage: bun run scripts/gh-budget.ts [--rate '<gh api rate_limit JSON>'] [--back-off-pct <0-100>] [--stop-pct <0-100>] [--now <epoch s>]
// Without --rate it runs `gh api rate_limit` once (a free endpoint). A failed or unparsable read prints
// verdict `unavailable` and exits 0 (fail-open). Prints the verdict JSON on stdout; exit 2 on bad usage.
const usage = "usage: gh-budget.ts [--rate '<json>'] [--back-off-pct <0-100>] [--stop-pct <0-100>] [--now <epoch s>]";
const flags = parseFlags(process.argv.slice(2));
const pctFlag = (name: string, fallback: number): number | null => {
  if (flags[name] === undefined) return fallback;
  const v = Number(flags[name]);
  return typeof flags[name] === 'string' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
};
const backOffPct = pctFlag('back-off-pct', DEFAULT_GH_BUDGET.backOffPct);
const stopPct = pctFlag('stop-pct', DEFAULT_GH_BUDGET.stopPct);
const now = flags.now === undefined ? Math.floor(Date.now() / 1000) : Number(flags.now);
if (backOffPct === null || stopPct === null || stopPct > backOffPct || !Number.isInteger(now) || (flags.rate !== undefined && typeof flags.rate !== 'string')) {
  console.error(usage);
  process.exit(2);
}

let raw: string | null = typeof flags.rate === 'string' ? flags.rate : null;
let readError: string | undefined;
if (raw === null) {
  const r = spawnSync('gh', ['api', 'rate_limit'], { encoding: 'utf-8' });
  if (r.status === 0 && r.stdout.trim()) raw = r.stdout;
  else readError = `gh api rate_limit failed (${r.error?.message ?? `exit ${r.status}`})`;
}
const parsed = raw === null ? { reading: null, reason: readError ?? 'no output' } : parseRateLimit(raw);
const verdict = evaluateGhBudget(parsed.reading, now, { backOffPct, stopPct }, parsed.reason ?? undefined);
if (verdict.verdict === 'unavailable') console.error(`gh-budget: ${verdict.reasons[0]}`);
console.log(JSON.stringify(verdict));
