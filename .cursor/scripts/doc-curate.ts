#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { applyArchive, planArchive, unreadNotice } from './lib/doc-curate.ts';

const KNOWN_KEYS = ['repo-root', 'apply', 'check'];

function usage(reason?: string): never {
  if (reason) console.error(`doc-curate: ${reason}`);
  console.error('Usage: bun run scripts/doc-curate.ts --repo-root <abs> [--apply | --check]');
  process.exit(2);
}

function main(): void {
  const flags = parseFlags(process.argv.slice(2));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();

  let repoRootRaw: string;
  try {
    repoRootRaw = requireFlag(flags, 'repo-root');
  } catch (error) {
    return usage((error as Error).message);
  }

  const apply = 'apply' in flags;
  const check = 'check' in flags;
  if (apply && check) usage();
  if ((apply && flags.apply !== true) || (check && flags.check !== true)) usage();

  const repoRoot = path.resolve(repoRootRaw);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    console.error(`doc-curate: --repo-root is not an existing directory: ${repoRoot}`);
    process.exit(1);
  }

  const plan = planArchive(repoRoot);
  const notice = unreadNotice(plan);
  if (notice) console.error(notice);
  if (apply) {
    const outcome = applyArchive(repoRoot, plan);
    process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
    process.exit(0);
  }

  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  process.exit(check && plan.archivable.length > 0 ? 1 : 0);
}

if (import.meta.main) {
  main();
}
