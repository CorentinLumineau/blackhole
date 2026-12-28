import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import * as fs from 'fs';
import { readJsonFile } from './lib/fs.ts';
import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import { cancelledClearsOnLaterSkipFromConfig, ciVerdict, headChecks, ignoredChecksFromConfig, requiredChecksFromConfig, targetRequiredChecksFromConfig, unconfiguredPendingMessage } from './lib/merge-gate/ci-verdict.ts';

// Merge-gate CI verdict from a checks snapshot file (ADR-050). Exit 0 green, 1 red, 3 pending,
// 2 usage; the verdict JSON is printed either way.

const USAGE = 'Usage: bun run scripts/ci-verdict.ts --checks <file> [--runs <file>] [--required <check name>]... [--target] [--config <path>]\n' +
  '  --required: exact check name that must have run and succeeded (repeatable; overrides merge_ready.required_checks and, with --target, merge_ready.target_required_checks)\n' +
  '  --target: <file> is the tip of the target branch, so merge_ready.target_required_checks names what must have run there; absent or empty, merge_ready.required_checks does\n' +
  '  --config: campaign config to read merge_ready.required_checks, merge_ready.target_required_checks and merge_ready.ignored_checks and decisions.owner_gate from (default .blackhole/config.json)\n' +
  '  --runs: the head\'s `GET repos/{repo}/actions/runs?head_sha=<sha>&per_page=100` JSON; it lets a newer pull_request or pull_request_target run of the same workflow and PR replace an older failing or cancelled run, unless that newer run ended NEUTRAL, SKIPPED or CANCELLED, and drops a cancelled duplicate of a workflow that also succeeded on this head; without it every run is judged\n' +
  '  <file>: REST or GitHub MCP check-runs JSON, a combined-status JSON, both merged (carrying check_runs_total_count; a bare total_count there is pending), or a ForgeCheck[] array; a total_count above the rows listed (an unread page) is pending';

// parseFlags keeps one value per key, so the repeatable --required is collected here. A --required
// without a usable value (last token, followed by a flag, or empty) is a usage error, never a
// silently skipped evidence check: the merge gate must fail closed.
const requiredFromArgv = (argv: string[]): string[] | null => {
  const names: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--required') continue;
    const value = argv[i + 1];
    if (value === undefined || value.trim() === '' || value.startsWith('--')) return null;
    names.push(value);
    i++;
  }
  return names;
};

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

const main = (): number => {
  const argv = process.argv.slice(2);
  const flags = parseFlags(argv);
  const checksPath = flags.checks;
  const badOptional = (key: 'config' | 'runs'): boolean => key in flags && !isNonEmptyString(flags[key]);
  if (
    unknownFlagKeys(flags, ['checks', 'required', 'target', 'config', 'runs']).length ||
    !isNonEmptyString(checksPath) ||
    badOptional('config') ||
    badOptional('runs')
  ) {
    console.error(USAGE);
    return 2;
  }
  const flagRequired = requiredFromArgv(argv);
  if (flagRequired === null) {
    console.error(USAGE);
    return 2;
  }
  let result;
  try {
    const target = booleanFlag(flags, 'target');
    const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
    const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
    const requiredChecks = flagRequired.length > 0 ? flagRequired : target ? targetRequiredChecksFromConfig(config).names : requiredChecksFromConfig(config);
    const ignoredChecks = ignoredChecksFromConfig(config);
    const runs = typeof flags.runs === 'string' ? readJsonFile(flags.runs, flags.runs) : undefined;
    const owner = ownerGateConfig(config);
    if (owner && 'invalid' in owner) throw new Error(owner.invalid);
    const gateWorkflows = [...(owner?.gate_workflow ? [owner.gate_workflow] : []), ...(owner?.gate_workflows ?? [])];
    const checks = headChecks(readJsonFile(checksPath, checksPath), runs, { requiredChecks, gateWorkflows, clearsOnLaterSkip: cancelledClearsOnLaterSkipFromConfig(config) });
    const message = unconfiguredPendingMessage(checks, { requiredChecks, ignoredChecks });
    if (message) console.error(message);
    result = ciVerdict(checks, { requiredChecks, ignoredChecks });
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  console.log(JSON.stringify(result));
  return result.verdict === 'green' ? 0 : result.verdict === 'red' ? 1 : 3;
};

if (import.meta.main) process.exit(main());
