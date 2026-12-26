import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import {
  evaluatePaceGate,
  readBaseline,
  resolveBaselinePath,
  resolvePaceGateThresholds,
  rollBaseline,
  type BaselineInput,
} from './lib/pace-gate.ts';
import { resolveRateLimitCachePath } from './lib/rate-limit-cache.ts';
import { HOST_CHOICES_LIST, HOST_CHOICES_PIPE, isConfiguredHost, type Host } from './lib/run-context.ts';
import { UsageFileError } from './lib/usage-normalize.ts';
import { resolveHost, usageSourceFor, type UsageSource } from './lib/usage-source.ts';
import { usageHistoryPathFor } from './lib/usage-history.ts';

// Usage: bun run scripts/pace-gate.ts [--usage-file <path>] [--cache <path>] [--host claude|cursor|antigravity|grokbot|unharnessed|pi|generic] [--config <path>] [--now <epoch s>] [--catchup]
// Reads the host's usage source (usage-source.ts), as usage-budget.ts does: an explicit --usage-file first,
// then the rate-limit cache on Claude, `agy -p /usage` on Antigravity, and explicit unavailable on Cursor, Grok Bot, generic, or unknown. The host is
// --host, else the one run-context.json beside the config records, else the environment's.
// --catchup skips the per-day and per-session compartments whatever usage_budget.weekly.target_at_reset says:
// a catchup paces to the weekly and five-hour lines of usage-budget.ts --floor instead. The window stop
// still applies, and a reading with no five_hour window gates on the weekly window alone.
// The compartment baseline sits beside the config on cursor/antigravity, beside the cache otherwise.
// Prints the verdict JSON on stdout; exit 0 on any verdict, 2 on bad usage or a malformed config.
const usage = `usage: pace-gate.ts [--usage-file <path>] [--cache <path>] [--host ${HOST_CHOICES_PIPE}] [--config <path>] [--now <epoch s>] [--catchup]`;
const fail = (message: string): never => {
  console.error(`pace-gate: ${message}\n${usage}`);
  process.exit(2);
};

const KNOWN_FLAGS = ['usage-file', 'cache', 'host', 'config', 'now', 'catchup'] as const;
const PATH_FLAGS = ['usage-file', 'cache', 'config'] as const;

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, [...KNOWN_FLAGS]);
if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

const epochFlag = (value: unknown): number | null => {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

const now = flags.now === undefined ? Math.floor(Date.now() / 1000) : epochFlag(flags.now);
if (now === null) fail('--now must be a non-negative integer');

const hostFlag = flags.host;
if (hostFlag !== undefined && !isConfiguredHost(hostFlag)) {
  fail(typeof hostFlag === 'string' && hostFlag.trim() ? `--host must be ${HOST_CHOICES_LIST}` : '--host needs a value');
}

for (const key of PATH_FLAGS) {
  const value = flags[key];
  if (value !== undefined && (typeof value !== 'string' || !value.trim())) fail(`--${key} needs a value`);
}

const catchup = booleanFlag(flags, 'catchup', fail);

const usageFile = flags['usage-file'] as string | undefined;
const configPath = (flags.config as string | undefined) ?? '.blackhole/config.json';
const host: Host = (hostFlag as Host | undefined) ?? resolveHost(path.dirname(configPath), process.env);
let thresholds;
let source: UsageSource;
let cachePath = (flags.cache as string | undefined) ?? '';
let baselinePath = '';
try {
  const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
  thresholds = resolvePaceGateThresholds(config);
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
    writeJsonAtomic(baselinePath, rolled, { indent: 0, trailingNewline: false, ensureDir: true });
    compartments = stored.baseline ? { baseline: rolled, reason: null } : { baseline: null, reason: `${stored.reason}; recorded now` };
  } catch (error) {
    compartments = { baseline: null, reason: `cannot write pace baseline at ${baselinePath}: ${error instanceof Error ? error.message : String(error)}` };
  }
} else if (limits && !catchup) {
  compartments = { baseline: null, reason: 'no seven_day window in the cache' };
}
const verdict = evaluatePaceGate(
  limits,
  now,
  thresholds,
  staleCache ? reason : reason ? `unavailable: ${reason}` : undefined,
  compartments,
  { staleCache },
);
if (catchup && limits) verdict.reasons.push('compartments skipped: catchup paces to its lines');
if (verdict.verdict === 'unavailable') console.error(`pace-gate: ${verdict.reasons[0]}`);
console.log(JSON.stringify(verdict));
