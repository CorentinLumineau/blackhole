#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { DECISIONS_FILE, readDecisions } from './lib/campaign-status/record.ts';
import { readJsonFile } from './lib/fs.ts';
import { holdSummary, isFullSha, mergeRefusal, parseHeldVerdict } from './lib/merge-gate/merge-approval.ts';

// Whether the owner's recorded yes lifts one needs-chef hold (merge-risk.md § After the decision). Read-only.

const USAGE =
  'Usage: bun run scripts/merge-approval.ts --head <full sha> --verdict <json> [--id PD-<n> --campaign-dir <abs .blackhole>]\n' +
  '  --head: the head SHA that would be merged\n' +
  '  --verdict: what merge-risk.ts printed for that head\n' +
  '  --id: the owner question; without it nothing is approved yet, and `summary` is the text that question must hold\n' +
  'Prints {approved, reason, summary}. Exit 0 the yes counts, 1 it does not, 2 usage or a missing or malformed file';

const KNOWN = ['head', 'verdict', 'id', 'campaign-dir'];

const main = (): number => {
  const flags = parseFlags(process.argv.slice(2));
  try {
    if (unknownFlagKeys(flags, KNOWN).length) throw new Error('unknown flag');
    const bare = KNOWN.filter((key) => flags[key] === true || flags[key] === '');
    if (bare.length) throw new Error(`--${bare.join(', --')} needs a value`);
    const { head, verdict, id, 'campaign-dir': campaignDir } = flags as Record<string, string | undefined>;
    if (!head || !verdict) throw new Error('--head and --verdict are required');
    if (!isFullSha(head)) throw new Error('--head must be a full commit SHA');
    if ((id === undefined) !== (campaignDir === undefined)) throw new Error('--id and --campaign-dir go together');
    if (id !== undefined && !/^PD-\d+$/.test(id)) throw new Error('--id must be PD-<n>');

    const summary = holdSummary(head, parseHeldVerdict(readJsonFile(verdict, verdict)));
    let reason: string | null = 'no question was named';
    if (id !== undefined && campaignDir !== undefined) {
      const file = path.join(campaignDir, DECISIONS_FILE);
      if (!fs.existsSync(file)) throw new Error(`${file} does not exist`);
      reason = mergeRefusal(readDecisions(campaignDir, true), id, summary);
    }
    console.log(JSON.stringify({ approved: reason === null, reason, summary }));
    return reason === null ? 0 : 1;
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
};

if (import.meta.main) process.exit(main());
