import * as fs from 'fs';
import { parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { readPrSizing } from './lib/pr-sizing.ts';
import { buildBatchReceipt, dropoutAfterBatchVerdict, isHeadSha, planBatch, settleBatch, type BatchCandidate, type Verdict } from './lib/merge-gate/batch-verify.ts';

// Batched merge verification for the merge gate (merge-gate.md § 9). Each subcommand prints one JSON
// object. Exit 0 ok, 1 a refused config, 2 usage (a non-40-hex head included); 1 or 2 means the per-PR path.

const USAGE = 'Usage: bun run scripts/merge-batch.ts plan --target-branch <b> --candidates <json> [--config <path>]\n' +
  '       bun run scripts/merge-batch.ts receipt --integration-base-sha <sha> --target-branch <b> --batch-heads <json> --members <json>\n' +
  '       bun run scripts/merge-batch.ts settle --members <json> --target-branch <b> --batch <green|red|pending> --batch-heads <json> [--integration-base-sha <sha> --target-branch-tip <sha>] [--singles <json> --single-heads <json>]\n' +
  '       bun run scripts/merge-batch.ts dropout --batch-merge-order <json> --dropped-pr <n> --already-merged <json>\n' +
  '  plan: BatchPlan for candidates [{pr, issue, head_sha, base, stacked_on, eligible}]; config default .blackhole/config.json\n' +
  '  receipt: BatchReceipt pinning the integration base SHA after verify once\n' +
  '  settle: BatchSettlement; --batch-heads maps pr to the head the batch ran on, --singles maps pr to a verdict, --single-heads maps pr to the head that single ran on (required with --singles)\n' +
  '  dropout: BatchGateDropout when a batch-settled member is refused at per-PR gates';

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

const prList = (name: string, value: unknown): number[] => {
  if (!Array.isArray(value) || !value.every((pr) => Number.isInteger(pr))) throw new UsageError(`--${name} must be a JSON array of PR numbers`);
  return value as number[];
};

const headFlag = (flags: Flags, name: string): string => {
  const v = flags[name];
  if (typeof v !== 'string' || !isHeadSha(v)) throw new UsageError(`missing or invalid --${name} (40-hex SHA required)`);
  return v;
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

const receipt = (flags: Flags): unknown => {
  const target = flags['target-branch'];
  if (typeof target !== 'string') throw new UsageError('missing required flag --target-branch');
  const built = buildBatchReceipt({ integration_base_sha: headFlag(flags, 'integration-base-sha'), target_branch: target, batch_heads: heads('batch-heads', jsonFlag(flags, 'batch-heads')), members: prList('members', jsonFlag(flags, 'members')) });
  if ('error' in built) throw new UsageError(built.error);
  return built;
};

const settle = (flags: Flags): unknown => {
  const members = candidates(jsonFlag(flags, 'members'));
  const target = flags['target-branch'];
  if (typeof target !== 'string') throw new UsageError('missing required flag --target-branch');
  const batch = flags.batch;
  if (typeof batch !== 'string' || !VERDICTS.includes(batch)) throw new UsageError('--batch must be green, red or pending');
  const batch_heads = jsonFlag(flags, 'batch-heads');
  const batchHeads = heads('batch-heads', batch_heads);
  const singles = 'singles' in flags ? verdicts('singles', jsonFlag(flags, 'singles')) : undefined;
  const single_heads = singles ? heads('single-heads', jsonFlag(flags, 'single-heads')) : undefined;
  const integration_base_sha = 'integration-base-sha' in flags ? headFlag(flags, 'integration-base-sha') : undefined;
  const target_branch_tip = 'target-branch-tip' in flags ? headFlag(flags, 'target-branch-tip') : undefined;
  if ((integration_base_sha === undefined) !== (target_branch_tip === undefined)) throw new UsageError('--integration-base-sha and --target-branch-tip must be passed together');
  return settleBatch({ members, target_branch: target, batch: batch as Verdict, batch_heads: batchHeads, integration_base_sha, target_branch_tip, singles, single_heads });
};

const dropout = (flags: Flags): unknown => {
  const dropped = flags['dropped-pr'];
  if (typeof dropped !== 'string' || !/^\d+$/.test(dropped)) throw new UsageError('missing or invalid --dropped-pr');
  return dropoutAfterBatchVerdict({ batch_merge_order: prList('batch-merge-order', jsonFlag(flags, 'batch-merge-order')), dropped_pr: Number(dropped), already_merged: prList('already-merged', jsonFlag(flags, 'already-merged')) });
};

export const run = (argv: string[], deps: MergeBatchDeps): number => {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);
  try {
    if (command !== 'plan' && command !== 'settle' && command !== 'receipt' && command !== 'dropout') throw new UsageError('unknown or missing subcommand');
    const known =
      command === 'plan' ? ['target-branch', 'candidates', 'config']
      : command === 'receipt' ? ['integration-base-sha', 'target-branch', 'batch-heads', 'members']
      : command === 'dropout' ? ['batch-merge-order', 'dropped-pr', 'already-merged']
      : ['members', 'target-branch', 'batch', 'batch-heads', 'integration-base-sha', 'target-branch-tip', 'singles', 'single-heads'];
    if (unknownFlagKeys(flags, known).length > 0) throw new UsageError(`unknown flag --${unknownFlagKeys(flags, known)[0]}`);
    const result = command === 'plan' ? plan(flags) : command === 'receipt' ? receipt(flags) : command === 'dropout' ? dropout(flags) : settle(flags);
    deps.write(JSON.stringify(result));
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
