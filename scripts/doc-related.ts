#!/usr/bin/env bun
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { findRelatedDocs } from './lib/doc-related.ts';

const KNOWN_KEYS = ['title', 'issue', 'repo-root', 'limit'];

function usage(): never {
  console.error(
    'Usage: bun run --cwd <repo-root> scripts/doc-related.ts --title <str> [--issue <n>] [--repo-root <path>] [--limit <n>]',
  );
  process.exit(2);
}

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseArgs(argv: string[]): { title: string; issue?: number; repoRoot: string; limit?: number } {
  const flags = parseFlags(argv.slice(2));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();

  let title: string;
  try {
    title = requireFlag(flags, 'title');
  } catch {
    usage();
  }
  if (!title.trim()) usage();

  let issue: number | undefined;
  if (flags.issue !== undefined) {
    if (typeof flags.issue !== 'string') usage();
    const parsed = parsePositiveInt(flags.issue);
    if (parsed === null) usage();
    issue = parsed;
  }

  let repoRoot = process.cwd();
  if (flags['repo-root'] !== undefined) {
    if (typeof flags['repo-root'] !== 'string' || !flags['repo-root'].trim()) usage();
    repoRoot = flags['repo-root'];
  }

  let limit: number | undefined;
  if (flags.limit !== undefined) {
    if (typeof flags.limit !== 'string') usage();
    const parsed = parsePositiveInt(flags.limit);
    if (parsed === null) usage();
    limit = parsed;
  }

  return { title, issue, repoRoot, limit };
}

function main(): void {
  const opts = parseArgs(process.argv);
  const result = findRelatedDocs(opts);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (import.meta.main) {
  main();
}
