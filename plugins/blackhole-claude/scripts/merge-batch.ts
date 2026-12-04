import * as fs from 'fs';
import { parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { readPrSizing } from './lib/pr-sizing.ts';
import { isHeadSha, planBatch, settleBatch, type BatchCandidate, type Verdict } from './lib/merge-gate/batch-verify.ts';

// Batched merge verification for the merge gate (merge-gate.md § 9). Each subcommand prints one JSON
// object. Exit 0 ok, 1 a refused config, 2 usage (a non-40-hex head included); 1 or 2 means the per-PR path.

const USAGE = 'Usage: bun run scripts/merge-batch.ts plan --target-branch <b> --candidates <json> [--config <path>]\n' +
  '       bun run scripts/merge-batch.ts settle --members <json> --target-branch <b> --batch <green|red|pending> --batch-heads <json> --batch-base <sha> --base-now <sha> [--dropped <json>] [--singles <json> --single-heads <json>]\n' +
  '  plan: BatchPlan for candidates [{pr, issue, head_sha, base, stacked_on, eligible}]; config default .blackhole/config.json\n' +
  '  settle: BatchSettlement; --batch-heads maps pr to the head the batch ran on, --batch-base is the integration base the batch ran on, --base-now the current target tip, --dropped lists PRs refused at a per-PR gate, --singles maps pr to a verdict, --single-heads maps pr to the head that single ran on (required with --singles)';

export type MergeBatchDeps = { write: (line: string) => void; error: (line: string) => void };

class UsageError extends Error {}
class ConfigError extends Error {}

const VERDICTS = ['green', 'red', 'pending'];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const jsonFlag = (flags: Flags, name: string): unknown => {
  const raw = flags[name];
  if (typeof raw !== 'string') throw new UsageError(`missing required flag --${name}`);
  try {
    return JSON.parse(raw);
  } catch {
    throw new UsageError(`--${name} is not valid JSON`);
  }
};

const candidates = (value: unknown): BatchCandidate[] => {
  if (!Array.isArray(value) || !value.every((c) => isRecord(c) && Number.isInteger(c.pr) && Number.isInteger(c.issue) && isHeadSha(c.head_sha) && typeof c.base === 'string' && typeof c.eligible === 'boolean')) {
    throw new UsageError('--candidates must be an array of {pr, issue, head_sha (40-hex), base, stacked_on?, eligible}');
  }
  return value as BatchCandidate[];
};

const verdicts = (name: string, value: unknown): Record<number, Verdict> => {
  if (!isRecord(value) || !Object.values(value).every((v) => typeof v === 'string' && VERDICTS.includes(v))) {
    throw new UsageError(`--${name} must map a PR number to green, red or pending`);
  }
  return value as Record<number, Verdict>;
};

const heads = (name: string, value: unknown): Record<number, string> => {
  if (!isRecord(value) || !Object.values(value).every(isHeadSha)) throw new UsageError(`--${name} must map a PR number to a 40-hex head SHA`);
  return value as Record<number, string>;
};

const sha = (flags: Flags, name: string): string => {
  const raw = flags[name];
  if (typeof raw !== 'string') throw new UsageError(`missing required flag --${name}`);
  if (!isHeadSha(raw)) throw new UsageError(`--${name} must be a 40-hex SHA`);
  return raw;
};

const prNumbers = (name: string, value: unknown): number[] => {
  if (!Array.isArray(value) || !value.every((n) => Number.isInteger(n))) throw new UsageError(`--${name} must be an array of PR numbers`);
  return value as number[];
};

const plan = (flags: Flags): unknown => {
  const target = flags['target-branch'];
  if (typeof target !== 'string') throw new UsageError('missing required flag --target-branch');
  const list = candidates(jsonFlag(flags, 'candidates'));
  const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
  let sizing;
  try {
    sizing = readPrSizing(fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {});
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  return planBatch({ sizing, target_branch: target, candidates: list });
};

const settle = (flags: Flags): unknown => {
  const members = candidates(jsonFlag(flags, 'members'));
  const target = flags['target-branch'];
  if (typeof target !== 'string') throw new UsageError('missing required flag --target-branch');
  const batch = flags.batch;
  if (typeof batch !== 'string' || !VERDICTS.includes(batch)) throw new UsageError('--batch must be green, red or pending');
  const batch_heads = jsonFlag(flags, 'batch-heads');
  const batchHeads = heads('batch-heads', batch_heads);
  const batch_base = sha(flags, 'batch-base');
  const base_now = sha(flags, 'base-now');
  const dropped = 'dropped' in flags ? prNumbers('dropped', jsonFlag(flags, 'dropped')) : undefined;
  const singles = 'singles' in flags ? verdicts('singles', jsonFlag(flags, 'singles')) : undefined;
  const single_heads = singles ? heads('single-heads', jsonFlag(flags, 'single-heads')) : undefined;
  return settleBatch({ members, target_branch: target, batch: batch as Verdict, batch_heads: batchHeads, batch_base, base_now, dropped, singles, single_heads });
};

export const run = (argv: string[], deps: MergeBatchDeps): number => {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);
  try {
    if (command !== 'plan' && command !== 'settle') throw new UsageError('unknown or missing subcommand');
    const known = command === 'plan' ? ['target-branch', 'candidates', 'config'] : ['members', 'target-branch', 'batch', 'batch-heads', 'batch-base', 'base-now', 'dropped', 'singles', 'single-heads'];
    if (unknownFlagKeys(flags, known).length > 0) throw new UsageError(`unknown flag --${unknownFlagKeys(flags, known)[0]}`);
    deps.write(JSON.stringify(command === 'plan' ? plan(flags) : settle(flags)));
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      deps.error(error.message);
      return 1;
    }
    deps.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
};

if (import.meta.main) {
  process.exit(run(process.argv.slice(2), { write: (l) => console.log(l), error: (l) => console.error(l) }));
}
