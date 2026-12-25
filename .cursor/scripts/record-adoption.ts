#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { loadManifest } from './lib/carry-staged-artifacts.ts';
import { readJsonFile } from './lib/fs.ts';
import { planAdopt, planAdvance, planAttempt, type AdoptInput, type AdoptionPlan } from './lib/record-adoption.ts';
import { installStateFile } from './lib/state-write-guard.ts';

// Records the adoption of another lane's or a bot's open PR on its queue entry (`QueueIssue.adopted`):
// `adopt` writes the marker, `advance` moves it plan -> carry -> done once the manifest and the PR's
// changed files prove the step, `attempt` counts a non-ready adoption plan. The orchestrator stays the
// only writer of queue.json; none of the three writes `status`, `phase` or `dispatch`, except that `adopt` ends a stop at
// the round limit of another PR (`takenBy`).
// Exit 0 recorded or already recorded (nothing written), 1 refused (stderr, queue untouched), 2 bad usage.
// A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE = [
  'usage: bun run --cwd <plugin root> scripts/record-adoption.ts <subcommand> --campaign-dir <abs .blackhole> --issue <N> ...',
  '  adopt   --pr <P> --head-ref <branch> --pr-file <gh pr view --json number,state,headRefName,isCrossRepository output>',
  '  advance --to carry --manifest <abs manifest.json>',
  '  advance --to done --manifest <abs manifest.json> --diff-file <changed files, one per line>',
  '  attempt --outcome blocked|failed',
].join('\n');

const usage = (message: string): never => {
  console.error(`record-adoption: ${message}\n${USAGE}`);
  return process.exit(2);
};
const fail = (message: string): never => {
  console.error(`record-adoption: ${message}`);
  return process.exit(1);
};

const [sub, ...rest] = process.argv.slice(2);
const KEYS: Record<string, string[]> = {
  adopt: ['campaign-dir', 'issue', 'pr', 'head-ref', 'pr-file'],
  advance: ['campaign-dir', 'issue', 'to', 'manifest', 'diff-file'],
  attempt: ['campaign-dir', 'issue', 'outcome'],
};
if (!sub || !KEYS[sub]) usage(`subcommand must be one of ${Object.keys(KEYS).join(', ')}`);
const flags = parseFlags(rest);
const unknown = unknownFlagKeys(flags, KEYS[sub]);
if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

const positive = (value: unknown): number => (typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : 0);
const text = (name: string): string => {
  const value = flags[name];
  return typeof value === 'string' ? value : usage(`--${name} needs a value`);
};
const campaignDir = text('campaign-dir');
if (!path.isAbsolute(campaignDir)) usage('--campaign-dir needs an absolute directory');
const issue = positive(flags.issue);
if (!issue) usage('--issue needs a positive issue number');

const queuePath = path.join(campaignDir, 'queue.json');
const archiveDir = path.join(campaignDir, 'archive');
const now = new Date().toISOString();

const plan = (): AdoptionPlan => {
  const queue = fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as AdoptInput['queue']) : null;
  if (sub === 'adopt') {
    const pr = positive(flags.pr);
    if (!pr) usage('--pr needs a positive PR number');
    const prFile = text('pr-file');
    return planAdopt({ queue, issue, pr, headRef: text('head-ref'), prView: readJsonFile(prFile, prFile), now });
  }
  if (sub === 'attempt') {
    const outcome = text('outcome');
    if (outcome !== 'blocked' && outcome !== 'failed') usage('--outcome must be blocked or failed');
    return planAttempt({ queue, issue, outcome: outcome as 'blocked' | 'failed', now });
  }
  const to = text('to');
  if (to !== 'carry' && to !== 'done') usage('--to must be carry or done');
  const manifest = loadManifest(text('manifest'));
  if (to === 'done' && typeof flags['diff-file'] !== 'string') usage('--diff-file is needed with --to done');
  const diffLines = to === 'done' ? fs.readFileSync(text('diff-file'), 'utf-8').split('\n') : [];
  return planAdvance({ queue, issue, to: to as 'carry' | 'done', manifest, diffLines, now });
};

try {
  const result = plan();
  if (!result.ok) fail(result.reason);
  else if (!result.recorded) console.log(JSON.stringify({ recorded: false, issue }));
  else {
    const install = installStateFile({ livePath: queuePath, archiveDir, content: `${JSON.stringify(result.queue, null, 2)}\n`, entityKey: 'issues' });
    if (!install.ok) fail(`queue write refused: ${install.reason}`);
    console.log(JSON.stringify({ recorded: true, issue }));
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
