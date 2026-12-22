#!/usr/bin/env bun
import * as fs from 'fs';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { appendManifestEntry, waiveManifestEntries } from './lib/stage-manifest.ts';

// CLI over scripts/lib/stage-manifest.ts, the one writer of a staging manifest. `append` adds an entry;
// `waive` records on each entry why it is not carried. Exit 0 written, 1 refused, 2 usage.
const FLAGS: Record<string, string[]> = {
  append: ['manifest', 'issue', 'entry-json', 'entry-file'],
  waive: ['manifest', 'issue', 'reason'],
};

function usage(reason?: string): never {
  if (reason) console.error(`stage-manifest: ${reason}`);
  console.error(`Usage: bun run --cwd <abs repo-root> scripts/stage-manifest.ts append --manifest <path> --issue <N> (--entry-json '<json>' | --entry-file <path>)
       bun run --cwd <abs repo-root> scripts/stage-manifest.ts waive --manifest <path> --issue <N> --reason '<text>'`);
  process.exit(2);
}

function main(): void {
  const [command, ...rest] = process.argv.slice(2);
  const allowed = FLAGS[command ?? ''];
  if (!allowed) usage();
  const flags = parseFlags(rest);
  if (unknownFlagKeys(flags, allowed).length > 0) usage();
  let manifestPath: string;
  let issueRaw: string;
  let input: string;
  try {
    manifestPath = requireFlag(flags, 'manifest');
    issueRaw = requireFlag(flags, 'issue');
    if (command === 'waive') {
      input = requireFlag(flags, 'reason');
    } else {
      if (('entry-json' in flags) === ('entry-file' in flags)) usage();
      input = 'entry-json' in flags ? requireFlag(flags, 'entry-json') : fs.readFileSync(requireFlag(flags, 'entry-file'), 'utf-8');
    }
  } catch (error) {
    return usage((error as Error).message);
  }
  const issue = Number(issueRaw);
  if (!Number.isInteger(issue) || issue <= 0) usage();

  try {
    if (command === 'waive') console.log(JSON.stringify({ issue, ...waiveManifestEntries(manifestPath, issue, input) }));
    else appendManifestEntry(manifestPath, issue, JSON.parse(input));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`stage-manifest: ${message.includes(manifestPath) ? message : `${manifestPath}: ${message}`}`);
    process.exit(1);
  }
}

main();
