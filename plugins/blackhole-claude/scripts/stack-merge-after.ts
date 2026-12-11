#!/usr/bin/env bun
import { readJsonFile } from './lib/fs.ts';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { mapStackMergeAfter, mergeAfterFromStackNative } from './lib/native-stack.ts';

// Prints the merge_after array for one stacked issue (queue-dag.md Step 3b, issue #1773).

const KNOWN_KEYS = ['queue', 'child-issue', 'native-result'];

const usage = (): never => {
  console.error(
    'Usage: bun run scripts/stack-merge-after.ts --queue <abs queue.json> --child-issue <N> [--native-result created|extended|manual]\n' +
      'Prints {"issue","merge_after","native_applied"} as JSON; exit 0.',
  );
  return process.exit(2);
};

const main = (argv: string[]): number => {
  const flags = parseFlags(argv);
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();
  const queuePath = requireFlag(flags, 'queue');
  const childIssue = Number(requireFlag(flags, 'child-issue'));
  if (!Number.isInteger(childIssue) || childIssue < 1) usage();
  const nativeRaw = flags['native-result'];
  const nativeResult =
    nativeRaw === 'created' || nativeRaw === 'extended' || nativeRaw === 'manual' ? nativeRaw : ('manual' as const);

  const queue = readJsonFile(queuePath, 'queue.json') as {
    issues?: Record<string, { pr?: number | null; stacked_on?: number | null; merge_after?: number[]; folded_into?: number | null }>;
  };
  const entry = queue.issues?.[String(childIssue)];
  if (!entry) {
    console.error(`stack-merge-after: issue #${childIssue} is not in the queue`);
    return 1;
  }

  const row = { issue: childIssue, stacked_on: entry.stacked_on ?? null, merge_after: entry.merge_after };
  const opts = { issues: queue.issues, topPr: entry.pr ?? null };
  const mapped =
    nativeRaw === undefined
      ? { issue: childIssue, merge_after: mapStackMergeAfter(row, opts), native_applied: null }
      : { issue: childIssue, ...mergeAfterFromStackNative(row, nativeResult, opts) };
  console.log(JSON.stringify(mapped));
  return 0;
};

if (import.meta.main) process.exit(main(process.argv.slice(2)));