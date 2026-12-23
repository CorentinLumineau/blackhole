#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './lib/fs.ts';
import { mergeReadinessForReviewPromotion, type DocsGovernanceConfig } from './lib/merge-gate/review-artifact.ts';
import { issueTitle } from './lib/stage-document.ts';
import type { LedgerFile } from './lib/promote-review-artifact.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';

function usage(): never {
  console.error(
    'Usage: bun run --cwd <abs repo root> scripts/check-review-artifact.ts --config <abs .blackhole/config.json> --issue <N> --ledger <abs findings-ledger.json> --pr <P> --branch <branch> --head <sha> --repo-root <abs repo root> --diff-file <abs paths.txt> [--title <title>]\nWithout --title it is read from the queue.json beside the ledger.',
  );
  process.exit(2);
}

const REQUIRED_KEYS = ['config', 'issue', 'ledger', 'pr', 'branch', 'head', 'repo-root', 'diff-file'];
const OPTIONAL_KEYS = ['title'];
// Every path-shaped flag must be absolute (issue #806 AC4) — sidesteps the cwd-relative
// *argument*-resolution hazard class documented for #798 rather than sequencing behind it.
// #798 also requires every caller to pass Bun's own `--cwd <abs repo root>` flag (before the
// script path, matching `--repo-root`) — that pins *module resolution* (this script's own
// `./lib/...` imports) to the same tree, which no CLI argument here can do on its own.
const ABSOLUTE_PATH_KEYS = ['config', 'ledger', 'repo-root', 'diff-file'];

function parseArgs(argv: string[]) {
  const args = parseFlags(argv.slice(2));
  // REQUIRED_KEYS and OPTIONAL_KEYS are this file's complete flag set — the original
  // `for (i = 2; i += 2)` loop structurally rejected any token outside a clean --key/value
  // alternation, including an unrecognized flag; restored explicitly since parseFlags has no
  // such structural check on its own.
  if (unknownFlagKeys(args, [...REQUIRED_KEYS, ...OPTIONAL_KEYS]).length > 0) usage();
  for (const key of REQUIRED_KEYS) {
    if (typeof args[key] !== 'string') usage();
  }
  if (args.title !== undefined && typeof args.title !== 'string') usage();
  for (const key of ABSOLUTE_PATH_KEYS) {
    if (!path.isAbsolute(args[key] as string)) usage();
  }
  return {
    configPath: args.config as string,
    issueNumber: Number(args.issue),
    title: args.title as string | undefined,
    ledgerPath: args.ledger as string,
    prNumber: Number(args.pr),
    branchName: args.branch as string,
    headSha: args.head as string,
    repoRoot: args['repo-root'] as string,
    diffFile: args['diff-file'] as string,
  };
}

function main(): void {
  const parsed = parseArgs(process.argv);
  const config = readJsonFile(parsed.configPath, parsed.configPath) as {
    docs_governance?: DocsGovernanceConfig;
  };
  const ledger = readJsonFile(parsed.ledgerPath, parsed.ledgerPath) as LedgerFile;
  const prDiffPaths = fs
    .readFileSync(parsed.diffFile, 'utf-8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const result = mergeReadinessForReviewPromotion({
    issueTitle: issueTitle(path.dirname(parsed.ledgerPath), parsed.issueNumber, parsed.title),
    issueNumber: parsed.issueNumber,
    prDiffPaths,
    config: config.docs_governance,
    prNumber: parsed.prNumber,
    branchName: parsed.branchName,
    headSha: parsed.headSha,
    ledger,
    repoRoot: parsed.repoRoot,
  });

  if (!result.ok) {
    for (const reason of result.reasons) {
      console.error(`check-review-artifact: ${reason}`);
    }
    process.exit(1);
  }

  console.log('check-review-artifact: ok');
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`check-review-artifact: ${(error as Error).message}`);
    process.exit(2);
  }
}
