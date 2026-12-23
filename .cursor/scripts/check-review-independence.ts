#!/usr/bin/env bun
import * as path from 'path';
import { readJsonFile } from './lib/fs.ts';
import { isHeadSha } from './lib/merge-gate/batch-verify.ts';
import { findAuthorClosedWithoutRecheck, promotionGap } from './lib/merge-gate/review-independence.ts';
import type { LedgerFile } from './lib/promote-review-artifact.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';

function usage(): never {
  console.error(
    'Usage: bun run --cwd <abs repo root> scripts/check-review-independence.ts --ledger <abs findings-ledger.json> --pr <P> --head <sha> [--reviewed-head <sha> --repo-root <abs>]',
  );
  process.exit(2);
}

const REQUIRED_KEYS = ['ledger', 'pr', 'head'];
const PROMOTION_KEYS = ['reviewed-head', 'repo-root'];

function parseArgs(argv: string[]) {
  const args = parseFlags(argv.slice(2));
  if (unknownFlagKeys(args, [...REQUIRED_KEYS, ...PROMOTION_KEYS]).length > 0) usage();
  for (const key of REQUIRED_KEYS) {
    if (typeof args[key] !== 'string') usage();
  }
  if (!path.isAbsolute(args.ledger as string)) usage();
  const prNumber = Number(args.pr);
  if (!Number.isInteger(prNumber) || prNumber <= 0) usage();
  const headSha = args.head as string;
  let promotion: { reviewedHead: string; repoRoot: string } | undefined;
  if (PROMOTION_KEYS.some((key) => args[key] !== undefined)) {
    const reviewedHead = args['reviewed-head'];
    const repoRoot = args['repo-root'];
    if (!isHeadSha(headSha) || !isHeadSha(reviewedHead)) usage();
    if (typeof repoRoot !== 'string' || !path.isAbsolute(repoRoot)) usage();
    promotion = { reviewedHead, repoRoot };
  }
  return { ledgerPath: args.ledger as string, prNumber, headSha, promotion };
}

function main(): void {
  const { ledgerPath, prNumber, headSha, promotion } = parseArgs(process.argv);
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

  const gap = promotion ? promotionGap(promotion.repoRoot, promotion.reviewedHead, headSha) : null;
  const recheckedHead = promotion && gap === null ? promotion.reviewedHead : headSha;
  const offenders = findAuthorClosedWithoutRecheck(ledger.findings, prNumber, recheckedHead);
  if (offenders.length > 0) {
    for (const f of offenders) {
      console.error(
        `check-review-independence: ${f.id} (${f.severity}, status ${f.status}) closed by the author with no independent recheck at head ${recheckedHead}${gap === null ? '' : ` (${gap})`}`,
      );
    }
    process.exit(1);
  }

  console.log('check-review-independence: ok');
}

if (import.meta.main) {
  main();
}
