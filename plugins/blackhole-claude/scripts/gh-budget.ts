import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parseFlags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import {
  evaluateGhBudget,
  parseConsumerVerdict,
  parseRateLimit,
  resolveGhBudgetThresholds,
  unavailableVerdict,
  type GhBudgetThresholds,
  type GhBudgetVerdict,
} from './lib/gh-budget.ts';

// Usage: bun run scripts/gh-budget.ts [--config <path>] [--repo-root <path>]
// Reads the free `gh api rate_limit` call (REST resources.core) and prints one JSON verdict line:
// ok (>= back_off_pct remaining), back-off (< back_off_pct), stop (< stop_pct), or unavailable on any gh
// error or unreadable output. A consumer <repo-root>/scripts/gh-budget.sh, when present, replaces the gh call.
// Exit 0 on any verdict, 2 on bad usage or a malformed config.
const usage = 'usage: gh-budget.ts [--config <path>] [--repo-root <path>]';
const flags = parseFlags(process.argv.slice(2));
if ((flags.config !== undefined && typeof flags.config !== 'string') || (flags['repo-root'] !== undefined && typeof flags['repo-root'] !== 'string')) {
  console.error(usage);
  process.exit(2);
}
const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
const repoRoot = typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd();

let thresholds: GhBudgetThresholds;
try {
  const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
  thresholds = resolveGhBudgetThresholds(config);
} catch (error) {
  console.error(`gh-budget: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

const run = (cmd: string, args: string[]): { stdout: string; error: string | null } => {
  const r = spawnSync(cmd, args, { encoding: 'utf-8' });
  if (r.error) return { stdout: '', error: r.error.message };
  if (r.status !== 0) return { stdout: '', error: `${cmd} exited ${r.status}: ${(r.stderr ?? '').trim().slice(0, 200)}` };
  return { stdout: r.stdout, error: null };
};

const consumerScript = path.join(repoRoot, 'scripts', 'gh-budget.sh');
let verdict: GhBudgetVerdict;
if (fs.existsSync(consumerScript)) {
  const out = run('bash', [consumerScript]);
  verdict = out.error ? unavailableVerdict(out.error, 'consumer') : parseConsumerVerdict(out.stdout);
} else {
  const out = run('gh', ['api', 'rate_limit']);
  verdict = out.error
    ? unavailableVerdict(out.error, 'gh')
    : evaluateGhBudget(parseRateLimit(out.stdout), thresholds, 'gh api rate_limit output is not a valid core rate limit');
}
if (verdict.verdict === 'unavailable') console.error(`gh-budget: ${verdict.reason}`);
console.log(JSON.stringify(verdict));
