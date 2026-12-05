import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parseFlags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import {
  GH_BUDGET_CONSUMER_TIMEOUT_ENV,
  GH_BUDGET_CONSUMER_TIMEOUT_MS,
  evaluateGhBudget,
  findConsumerVerdict,
  parseRateLimit,
  resolveGhBudgetThresholds,
  unavailableVerdict,
  type GhBudgetThresholds,
  type GhBudgetVerdict,
} from './lib/gh-budget.ts';

// Usage: bun run scripts/gh-budget.ts [--config <path>] [--repo-root <path>]
// Reads the free `gh api rate_limit` call (REST resources.core) and prints one JSON verdict line:
// ok (>= back_off_pct remaining), back-off (< back_off_pct), stop (< stop_pct), or unavailable on any gh
// error or unreadable output. A consumer <repo-root>/scripts/gh-budget.sh, when present, replaces the gh call: it is run as
// `bash <script> --json` (a bare `bash <script>` when that prints no verdict line) and its stdout verdict wins over its exit code;
// a call still running after GH_BUDGET_CONSUMER_TIMEOUT_MS is killed and counts as a failed attempt.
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

// A consumer script may signal back-off or stop through its exit code and still print its verdict, so stdout is read first.
const envTimeout = Number(process.env[GH_BUDGET_CONSUMER_TIMEOUT_ENV]);
const consumerTimeoutMs = Number.isInteger(envTimeout) && envTimeout > 0 ? envTimeout : GH_BUDGET_CONSUMER_TIMEOUT_MS;

const consumerAttempt = (script: string, args: string[]): { verdict: GhBudgetVerdict | null; failure: string } => {
  const r = spawnSync('bash', [script, ...args], { encoding: 'utf-8', timeout: consumerTimeoutMs, killSignal: 'SIGKILL' });
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') return { verdict: null, failure: `timed out after ${consumerTimeoutMs}ms` };
  if (r.error) return { verdict: null, failure: r.error.message };
  const verdict = findConsumerVerdict(r.stdout ?? '');
  if (verdict) return { verdict, failure: '' };
  return { verdict: null, failure: r.status !== 0 ? `exited ${r.status}: ${(r.stderr ?? '').trim().slice(0, 200)}` : 'no verdict line' };
};

const consumerScript = path.join(repoRoot, 'scripts', 'gh-budget.sh');
let verdict: GhBudgetVerdict;
if (fs.existsSync(consumerScript)) {
  const withFlag = consumerAttempt(consumerScript, ['--json']);
  const bare = withFlag.verdict ? null : consumerAttempt(consumerScript, []);
  verdict =
    withFlag.verdict ??
    bare?.verdict ??
    unavailableVerdict(`consumer gh-budget.sh gave no verdict: --json call: ${withFlag.failure}; bare call: ${bare?.failure}`, 'consumer');
} else {
  const out = run('gh', ['api', 'rate_limit']);
  verdict = out.error
    ? unavailableVerdict(out.error, 'gh')
    : evaluateGhBudget(parseRateLimit(out.stdout), thresholds, 'gh api rate_limit output is not a valid core rate limit');
}
if (verdict.verdict === 'unavailable') console.error(`gh-budget: ${verdict.reason}`);
console.log(JSON.stringify(verdict));
