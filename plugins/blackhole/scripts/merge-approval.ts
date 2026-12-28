#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { DECISIONS_FILE, readDecisions } from './lib/campaign-status/record.ts';
import { readJsonFile } from './lib/fs.ts';
import { isHeadSha } from './lib/merge-gate/batch-verify.ts';
import { mergeQuestion, mergeRefusal, parseHeldVerdict } from './lib/merge-gate/merge-approval.ts';

// Whether the owner's recorded yes lifts one needs-chef hold (merge-risk.md § After the decision). Read-only.

const USAGE =
  'Usage: bun run scripts/merge-approval.ts --pr <n> --head <full sha> --verdict <json> [--id PD-<n> --campaign-dir <abs .blackhole>]\n' +
  '  --head: the head SHA that would be merged\n' +
  '  --verdict: what merge-risk.ts printed for that head\n' +
  '  --id: the owner question; without it nothing is approved yet, and `question` is the text to ask\n' +
  'Prints {approved, reason, question}. Exit 0 the yes counts, 1 it does not, 2 usage or a missing or malformed file';

const KNOWN = ['pr', 'head', 'verdict', 'id', 'campaign-dir'];

const main = (): number => {
  const flags = parseFlags(process.argv.slice(2));
  try {
    if (unknownFlagKeys(flags, KNOWN).length) throw new Error('unknown flag');
    const bare = KNOWN.filter((key) => flags[key] === true || flags[key] === '');
    if (bare.length) throw new Error(`--${bare.join(', --')} needs a value`);
    const { pr, head, verdict, id, 'campaign-dir': campaignDir } = flags as Record<string, string | undefined>;
    if (!pr || !head || !verdict) throw new Error('--pr, --head and --verdict are required');
    if (!/^[1-9]\d*$/.test(pr)) throw new Error('--pr must be a pull request number');
    if (!isHeadSha(head)) throw new Error('--head must be a full commit SHA');
    if ((id === undefined) !== (campaignDir === undefined)) throw new Error('--id and --campaign-dir go together');
    if (id !== undefined && !/^PD-\d+$/.test(id)) throw new Error('--id must be PD-<n>');

    const question = mergeQuestion(Number(pr), head, parseHeldVerdict(readJsonFile(verdict, verdict)));
    let reason: string | null = 'no question was named';
    if (id !== undefined && campaignDir !== undefined) {
      const file = path.join(campaignDir, DECISIONS_FILE);
      if (!fs.existsSync(file)) throw new Error(`${file} does not exist`);
      reason = mergeRefusal(readDecisions(campaignDir, true), id, Number(pr), question);
    }
    console.log(JSON.stringify({ approved: reason === null, reason, question }));
    return reason === null ? 0 : 1;
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
};

if (import.meta.main) process.exit(main());
