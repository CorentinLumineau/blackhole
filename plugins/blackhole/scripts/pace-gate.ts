import * as fs from 'fs';
import * as path from 'path';
import { parseFlags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import {
  evaluatePaceGate,
  readBaseline,
  resolveBaselinePath,
  resolvePaceGateThresholds,
  rollBaseline,
  type BaselineInput,
} from './lib/pace-gate.ts';
import { resolveRateLimitCachePath } from './lib/rate-limit-cache.ts';
import { HOST_CHOICES_PIPE, isConfiguredHost, type Host } from './lib/run-context.ts';
import { UsageFileError } from './lib/usage-normalize.ts';
import { resolveHost, usageSourceFor, type UsageSource } from './lib/usage-source.ts';
import { usageHistoryPathFor } from './lib/usage-history.ts';

// Usage: bun run scripts/pace-gate.ts --current <n> --max <n> [--usage-file <path>] [--cache <path>] [--host claude|cursor|antigravity|grokbot|unharnessed|generic] [--config <path>] [--now <epoch s>] [--catchup]
// Reads the host's usage source (usage-source.ts), as usage-budget.ts does: an explicit --usage-file first,
// then the rate-limit cache on Claude, `agy -p /usage` on Antigravity, and explicit unavailable on Cursor, Grok Bot, generic, or unknown. The host is
// --host, else the one run-context.json beside the config records, else the environment's.
// --catchup skips the per-day and per-session compartments whatever usage_budget.weekly.target_at_reset says:
// a catchup paces to the weekly and five-hour lines of usage-budget.ts --floor instead. The window stop
// still applies, and a reading with no five_hour window gates on the weekly window alone.
// The compartment baseline sits beside the config on cursor/antigravity, beside the cache otherwise.
// Prints the verdict JSON on stdout; exit 0 on any verdict, 2 on bad usage or a malformed config.
const usage = `usage: pace-gate.ts --current <n> --max <n> [--usage-file <path>] [--cache <path>] [--host ${HOST_CHOICES_PIPE}] [--config <path>] [--now <epoch s>] [--catchup]`;
const flags = parseFlags(process.argv.slice(2));
const intFlag = (name: string): number | null => {
  const value = Number(flags[name]);
  return typeof flags[name] === 'string' && Number.isInteger(value) && value >= 0 ? value : null;
};
const current = intFlag('current');
const max = intFlag('max');
const now = typeof flags.now === 'string' ? intFlag('now') : Math.floor(Date.now() / 1000);
const hostFlag = flags.host;
if (
  current === null ||
  max === null ||
  now === null ||
  (hostFlag !== undefined && !isConfiguredHost(hostFlag)) ||
  (flags['usage-file'] !== undefined && typeof flags['usage-file'] !== 'string')
) {
  console.error(usage);
  process.exit(2);
}

const usageFile = flags['usage-file'] as string | undefined;
const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
const host: Host = (hostFlag as Host | undefined) ?? resolveHost(path.dirname(configPath), process.env);
let thresholds;
let source: UsageSource;
let cachePath = typeof flags.cache === 'string' ? flags.cache : '';
let baselinePath = '';
let catchup = false;
try {
  const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
  thresholds = resolvePaceGateThresholds(config);
  catchup = flags.catchup === true;
  if (!cachePath) cachePath = resolveRateLimitCachePath(config);
  source = usageSourceFor(host, config, { cachePath, usageFile, historyPath: usageHistoryPathFor(configPath) });
  baselinePath = resolveBaselinePath(host, config, cachePath, configPath);
} catch (error) {
  console.error(`pace-gate: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

let reading;
try {
  reading = source.read(now);
} catch (error) {
  if (error instanceof UsageFileError) {
    console.error(`pace-gate: ${error.message}`);
    process.exit(2);
  }
  throw error;
}
const { limits, reason } = reading;
const staleCache =
  reading.source === 'rate-limit-cache' && limits === null && typeof reason === 'string' && reason.includes('rate-limit cache stale');
// The run that records a day's or session's baseline has nothing to compare against yet; a missing
// or corrupt baseline file is replaced and that run reports the compartments unavailable with why.
let compartments: BaselineInput | undefined;
if (limits?.seven_day && !catchup) {
  const stored = readBaseline(baselinePath);
  const rolled = rollBaseline({ ...limits, seven_day: limits.seven_day }, stored.baseline, now);
  try {
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
    fs.writeFileSync(`${baselinePath}.tmp`, JSON.stringify(rolled));
    fs.renameSync(`${baselinePath}.tmp`, baselinePath);
    compartments = stored.baseline ? { baseline: rolled, reason: null } : { baseline: null, reason: `${stored.reason}; recorded now` };
  } catch (error) {
    compartments = { baseline: null, reason: `cannot write pace baseline at ${baselinePath}: ${error instanceof Error ? error.message : String(error)}` };
  }
} else if (limits && !catchup) {
  compartments = { baseline: null, reason: 'no seven_day window in the cache' };
}
const verdict = evaluatePaceGate(
  limits,
  current,
  max,
  now,
  thresholds,
  staleCache ? reason : reason ? `unavailable: ${reason}` : undefined,
  compartments,
  { staleCache },
);
if (catchup && limits) verdict.reasons.push('compartments skipped: catchup paces to its lines');
if (verdict.verdict === 'unavailable') console.error(`pace-gate: ${verdict.reasons[0]}`);
console.log(JSON.stringify(verdict));
