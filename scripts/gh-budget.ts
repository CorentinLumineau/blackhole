import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { runGhApi } from './lib/forge-adapter/cli.ts';
import {
  DEFAULT_GH_BUDGET,
  GH_BUDGET_CONSUMER_TIMEOUT_ENV,
  GH_BUDGET_CONSUMER_TIMEOUT_MS,
  evaluateGhBudget,
  findConsumerVerdict,
  parseRateLimit,
  unavailableVerdict,
  type GhBudgetVerdict,
} from './lib/gh-budget.ts';

// Usage: bun run scripts/gh-budget.ts [--repo-root <path>]
// Reads the free `gh api rate_limit` call (REST resources.core) and prints one JSON verdict line:
// ok, back-off or stop against DEFAULT_GH_BUDGET's remaining-share thresholds, or unavailable on any gh
// error or unreadable output. A consumer <repo-root>/scripts/gh-budget.sh, when present, replaces the gh call: it is run as
// `bash <script> --json` (a bare `bash <script>` when that prints no verdict line) and its stdout verdict wins over its exit code;
// a call still running after GH_BUDGET_CONSUMER_TIMEOUT_MS is killed and counts as a failed attempt.
// Exit 0 on any verdict, 2 on bad usage.
export const USAGE = 'usage: gh-budget.ts [--repo-root <path>]';
const KNOWN_FLAGS = ['repo-root'];

const hasUnexpectedArg = (argv: string[]): boolean => {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--' || !arg.startsWith('--')) return true;
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) i++;
  }
  return false;
};

export function main(argv: string[] = process.argv.slice(2)): number {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  const rawRepoRoot = flags['repo-root'];
  const badRepoRoot =
    rawRepoRoot !== undefined && (typeof rawRepoRoot !== 'string' || rawRepoRoot.trim() === '');
  if (hasUnexpectedArg(argv) || unknown.length > 0 || badRepoRoot) {
    console.error(USAGE);
    return 2;
  }
  const repoRoot = typeof rawRepoRoot === 'string' ? rawRepoRoot : process.cwd();
  const thresholds = DEFAULT_GH_BUDGET;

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
    const r = runGhApi('GET', 'rate_limit');
    const ghError = r.error
      ? r.error.message
      : r.status !== 0
        ? `gh exited ${r.status}: ${r.stderr.trim().slice(0, 200)}`
        : null;
    verdict = ghError
      ? unavailableVerdict(ghError, 'gh')
      : evaluateGhBudget(parseRateLimit(r.stdout), thresholds, 'gh api rate_limit output is not a valid core rate limit');
  }
  if (verdict.verdict === 'unavailable') console.error(`gh-budget: ${verdict.reason}`);
  console.log(JSON.stringify(verdict));
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
