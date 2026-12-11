import { parseFlags } from './lib/argv-flags.ts';
import type { PaceGateVerdict } from './lib/pace-gate.ts';
import { readJsonFile } from './lib/fs.ts';
import {
  appendPaceLog,
  buildPaceRecord,
  isGhBudgetVerdict,
  isPaceVerdict,
  isReceipt,
  isResourceVerdict,
  isUsageRecordVerdict,
} from './lib/pace-log.ts';

// Usage: bun run scripts/pace-log.ts (--planned <n> | --receipt <wave-receipt.json> --gh-budget '<gh-budget JSON>') --pace '<pace-gate JSON>' [--resource '<resource-gate JSON>']
//        [--usage '<usage-budget JSON>'] [--gh-budget '<gh-budget JSON>'] [--log <path>] [--now <epoch s>]
// `--receipt` is `wave-plan.ts check`'s receipt: it records receipt_id, units, light_only and held, and `planned` defaults to its unit count; `--gh-budget` is required whenever `--receipt` is passed.
// `--usage` is scripts/usage-budget.ts's stdout and `--gh-budget` is scripts/gh-budget.ts's, each passed through unchanged.
// Appends this spawn round's record to .blackhole/pace-log.jsonl and prints it; exit 0, or 2 on bad usage.
const usage =
  "usage: pace-log.ts (--planned <n> | --receipt <file> --gh-budget '<json>') --pace '<json>' [--resource '<json>'] [--usage '<json>'] [--gh-budget '<json>'] [--log <path>] [--now <epoch s>]";
const flags = parseFlags(process.argv.slice(2));
const fail = (message: string): never => {
  console.error(`pace-log: ${message}\n${usage}`);
  process.exit(2);
};
const receiptPath = typeof flags.receipt === 'string' ? flags.receipt : null;
const receipt = receiptPath ? readJsonFile(receiptPath, receiptPath) : null;
if (receiptPath && !isReceipt(receipt)) fail('--receipt is not a wave receipt');
const planned = flags.planned === undefined && receipt ? (receipt as { units: unknown[] }).units.length : Number(flags.planned);
if ((typeof flags.planned !== 'string' && !receipt) || !Number.isInteger(planned) || planned < 0) fail('--planned must be a non-negative integer');
const now = typeof flags.now === 'string' ? Number(flags.now) : Math.floor(Date.now() / 1000);
if (!Number.isFinite(now)) fail('--now must be epoch seconds');
const VERDICT_LABELS: Record<string, string> = { usage: 'usage-budget', 'gh-budget': 'gh-budget' };
const parseVerdict = <T>(name: string, required: boolean, valid: (v: unknown) => v is T): T | null => {
  const raw = flags[name];
  if (typeof raw !== 'string') return required ? fail(`--${name} is required`) : null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return valid(parsed) ? parsed : fail(`--${name} does not have the ${VERDICT_LABELS[name] ?? `${name}-gate`} verdict shape`);
  } catch (error) {
    return error instanceof SyntaxError ? fail(`--${name} is not valid JSON`) : fail(String(error));
  }
};
const record = buildPaceRecord(
  now,
  planned,
  parseVerdict('pace', true, isPaceVerdict) as PaceGateVerdict,
  parseVerdict('resource', false, isResourceVerdict),
  parseVerdict('usage', false, isUsageRecordVerdict),
  receipt && isReceipt(receipt) ? receipt : null,
  parseVerdict('gh-budget', Boolean(receipt), isGhBudgetVerdict),
);
appendPaceLog(typeof flags.log === 'string' ? flags.log : '.blackhole/pace-log.jsonl', record);
console.log(JSON.stringify(record));