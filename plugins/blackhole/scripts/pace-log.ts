import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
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
  type ReceiptInput,
} from './lib/pace-log.ts';

// Usage: bun run scripts/pace-log.ts (--planned <n> | --receipt <wave-receipt.json>) --pace '<pace-gate JSON>' [--resource '<resource-gate JSON>']
//        [--usage '<usage-budget JSON>'] [--gh-budget '<gh-budget JSON>'] [--log <path>] [--now <epoch s>]
// `--receipt` is `wave-plan.ts check`'s receipt: it records receipt_id, units, light_only and held, and `planned` defaults to its unit count.
// `--usage` is scripts/usage-budget.ts's stdout and `--gh-budget` is scripts/gh-budget.ts's, each passed through unchanged.
// Appends this spawn round's record to .blackhole/pace-log.jsonl and prints it; exit 0, or 2 on bad usage.
const usage =
  "usage: pace-log.ts (--planned <n> | --receipt <file>) --pace '<json>' [--resource '<json>'] [--usage '<json>'] [--gh-budget '<json>'] [--log <path>] [--now <epoch s>]";

const KNOWN_FLAGS = ['planned', 'receipt', 'pace', 'resource', 'usage', 'gh-budget', 'log', 'now'];
const VERDICT_LABELS: Record<string, string> = { usage: 'usage-budget', 'gh-budget': 'gh-budget' };

function fail(message: string): never {
  console.error(`pace-log: ${message}\n${usage}`);
  process.exit(2);
}

const readReceipt = (receiptPath: string | null): ReceiptInput | null => {
  if (receiptPath === null) return null;
  let raw: unknown;
  try {
    raw = readJsonFile(receiptPath, receiptPath);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  return isReceipt(raw) ? raw : fail('--receipt is not a wave receipt');
};

const parsePlanned = (raw: string | true | undefined, receipt: ReceiptInput | null): number => {
  if (raw === undefined) return receipt ? receipt.units.length : fail('--planned must be a non-negative integer');
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return fail('--planned must be a non-negative integer');
  const planned = Number(raw);
  return Number.isSafeInteger(planned) ? planned : fail('--planned must be a non-negative integer');
};

const parseNow = (raw: string | true | undefined): number => {
  if (raw === undefined) return Math.floor(Date.now() / 1000);
  if (typeof raw !== 'string' || raw.trim() === '') return fail('--now must be epoch seconds');
  const now = Number(raw);
  return Number.isFinite(now) && !Number.isNaN(new Date(now * 1000).getTime()) ? now : fail('--now must be epoch seconds');
};

export const main = (argv: string[] = process.argv.slice(2)): void => {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  for (const key of KNOWN_FLAGS) {
    const value = flags[key];
    if (value === undefined) continue;
    if (value === true || value.trim() === '') fail(`--${key} requires a non-empty value`);
  }

  const receipt = readReceipt(typeof flags.receipt === 'string' ? flags.receipt : null);
  const planned = parsePlanned(flags.planned, receipt);
  const now = parseNow(flags.now);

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
    receipt,
    parseVerdict('gh-budget', false, isGhBudgetVerdict),
  );
  appendPaceLog(typeof flags.log === 'string' ? flags.log : '.blackhole/pace-log.jsonl', record);
  console.log(JSON.stringify(record));
};

if (import.meta.main) main();
