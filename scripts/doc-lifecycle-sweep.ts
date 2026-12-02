#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { sweepDocLifecycle } from './lib/doc-lifecycle-sweep.ts';

const KNOWN_KEYS = ['repo-root', 'queue'];

function usage(message?: string): never {
  if (message) console.error(message);
  console.error('Usage: bun run scripts/doc-lifecycle-sweep.ts --repo-root <abs> [--queue <path>]');
  process.exit(2);
}

function main(): void {
  const flags = parseFlags(process.argv.slice(2));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();

  let repoRootRaw: string;
  try {
    repoRootRaw = requireFlag(flags, 'repo-root');
  } catch {
    usage();
  }

  if ('queue' in flags && typeof flags.queue !== 'string') usage();

  const repoRoot = path.resolve(repoRootRaw);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    usage(`doc-lifecycle-sweep: --repo-root is not an existing directory: ${repoRoot}`);
  }

  const queuePath = typeof flags.queue === 'string' ? path.resolve(flags.queue) : undefined;
  const report = sweepDocLifecycle(repoRoot, { queuePath });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  process.exit(0);
}

if (import.meta.main) {
  main();
}
