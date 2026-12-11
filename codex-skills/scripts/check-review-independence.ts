#!/usr/bin/env bun
import * as path from 'path';
import { readJsonFile } from './lib/fs.ts';
import { findAuthorClosedWithoutRecheck } from './lib/merge-gate/review-independence.ts';
import type { LedgerFile } from './lib/promote-review-artifact.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';

function usage(): never {
  console.error(
    'Usage: bun run --cwd <abs repo root> scripts/check-review-independence.ts --ledger <abs findings-ledger.json> --pr <P> --head <sha>',
  );
  process.exit(2);
}

const REQUIRED_KEYS = ['ledger', 'pr', 'head'];

function parseArgs(argv: string[]) {
  const args = parseFlags(argv.slice(2));
  if (unknownFlagKeys(args, REQUIRED_KEYS).length > 0) usage();
  for (const key of REQUIRED_KEYS) {
    if (typeof args[key] !== 'string') usage();
  }
  if (!path.isAbsolute(args.ledger as string)) usage();
  const prNumber = Number(args.pr);
  if (!Number.isInteger(prNumber) || prNumber <= 0) usage();
  return { ledgerPath: args.ledger as string, prNumber, headSha: args.head as string };
}

function main(): void {
  const { ledgerPath, prNumber, headSha } = parseArgs(process.argv);
  let ledger: LedgerFile;
  try {
    ledger = readJsonFile(ledgerPath, ledgerPath) as LedgerFile;
  } catch (error) {
    console.error(`check-review-independence: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  if (!Array.isArray(ledger.findings)) {
    console.error(`check-review-independence: ${ledgerPath} has no findings array`);
    process.exit(2);
  }

  const offenders = findAuthorClosedWithoutRecheck(ledger.findings, prNumber, headSha);
  if (offenders.length > 0) {
    for (const f of offenders) {
      console.error(
        `check-review-independence: ${f.id} (${f.severity}, status ${f.status}) closed by the author with no independent recheck at head ${headSha}`,
      );
    }
    process.exit(1);
  }

  console.log('check-review-independence: ok');
}

if (import.meta.main) {
  main();
}
