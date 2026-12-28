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

type Subcommand = 'adopt' | 'advance' | 'attempt';

const KEYS: Record<Subcommand, string[]> = {
  adopt: ['campaign-dir', 'issue', 'pr', 'head-ref', 'pr-file'],
  advance: ['campaign-dir', 'issue', 'to', 'manifest', 'diff-file'],
  attempt: ['campaign-dir', 'issue', 'outcome'],
};

const isSubcommand = (value: string | undefined): value is Subcommand =>
  value !== undefined && Object.hasOwn(KEYS, value);

const positive = (value: unknown): number => {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return 0;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 0;
};

export type ParsedAdoptionCli =
  | { sub: 'adopt'; campaignDir: string; issue: number; pr: number; headRef: string; prFile: string }
  | { sub: 'advance'; campaignDir: string; issue: number; to: 'carry'; manifestPath: string }
  | { sub: 'advance'; campaignDir: string; issue: number; to: 'done'; manifestPath: string; diffFile: string }
  | { sub: 'attempt'; campaignDir: string; issue: number; outcome: 'blocked' | 'failed' };

export const parseCliArgs = (
  argv: string[],
  onUsage: (message: string) => never = usage,
): ParsedAdoptionCli => {
  const [sub, ...rest] = argv;
  if (!isSubcommand(sub)) onUsage(`subcommand must be one of ${Object.keys(KEYS).join(', ')}`);

  const knownKeys = KEYS[sub];
  const flags = parseFlags(rest);
  const unknown = unknownFlagKeys(flags, knownKeys);
  if (unknown.length > 0) onUsage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]!;
    if (token === '--' || !token.startsWith('--')) onUsage(`unexpected argument: ${token}`);
    const key = token.slice(2);
    if (!knownKeys.includes(key)) onUsage(`unknown flag(s): --${key}`);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) onUsage(`--${key} needs a value`);
    if (next.trim() === '') onUsage(`--${key} needs a non-empty value`);
    i += 1;
  }

  const text = (name: string, missingMessage = `--${name} needs a value`): string => {
    const value = Object.hasOwn(flags, name) ? flags[name] : undefined;
    if (typeof value !== 'string' || value.trim() === '') return onUsage(missingMessage);
    return value;
  };

  const campaignDir = text('campaign-dir');
  if (!path.isAbsolute(campaignDir)) onUsage('--campaign-dir needs an absolute directory');
  const issue = positive(Object.hasOwn(flags, 'issue') ? flags.issue : undefined);
  if (!issue) onUsage('--issue needs a positive issue number');

  if (sub === 'adopt') {
    const pr = positive(Object.hasOwn(flags, 'pr') ? flags.pr : undefined);
    if (!pr) onUsage('--pr needs a positive PR number');
    const headRef = text('head-ref');
    const prFile = text('pr-file');
    return { sub, campaignDir, issue, pr, headRef, prFile };
  }

  if (sub === 'attempt') {
    const outcome = text('outcome');
    if (outcome !== 'blocked' && outcome !== 'failed') onUsage('--outcome must be blocked or failed');
    return { sub, campaignDir, issue, outcome };
  }

  const to = text('to');
  if (to !== 'carry' && to !== 'done') onUsage('--to must be carry or done');
  const manifestPath = text('manifest');
  if (to === 'carry') {
    if (Object.hasOwn(flags, 'diff-file')) onUsage('--diff-file is only allowed with --to done');
    return { sub, campaignDir, issue, to, manifestPath };
  }
  const diffFile = text('diff-file', '--diff-file is needed with --to done');
  return { sub, campaignDir, issue, to, manifestPath, diffFile };
};

export const main = (argv: string[] = process.argv.slice(2)): void => {
  const parsed = parseCliArgs(argv);
  const queuePath = path.join(parsed.campaignDir, 'queue.json');
  const archiveDir = path.join(parsed.campaignDir, 'archive');
  const now = new Date().toISOString();

  const plan = (): AdoptionPlan => {
    const queue = fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as AdoptInput['queue']) : null;
    if (parsed.sub === 'adopt') {
      return planAdopt({
        queue,
        issue: parsed.issue,
        pr: parsed.pr,
        headRef: parsed.headRef,
        prView: readJsonFile(parsed.prFile, parsed.prFile),
        now,
      });
    }
    if (parsed.sub === 'attempt') {
      return planAttempt({ queue, issue: parsed.issue, outcome: parsed.outcome, now });
    }
    const manifest = loadManifest(parsed.manifestPath);
    const diffLines = parsed.to === 'done' ? fs.readFileSync(parsed.diffFile, 'utf-8').split('\n') : [];
    return planAdvance({ queue, issue: parsed.issue, to: parsed.to, manifest, diffLines, now });
  };

  try {
    const result = plan();
    if (!result.ok) fail(result.reason);
    else if (!result.recorded) console.log(JSON.stringify({ recorded: false, issue: parsed.issue }));
    else {
      const install = installStateFile({
        livePath: queuePath,
        archiveDir,
        content: `${JSON.stringify(result.queue, null, 2)}\n`,
        entityKey: 'issues',
      });
      if (!install.ok) fail(`queue write refused: ${install.reason}`);
      console.log(JSON.stringify({ recorded: true, issue: parsed.issue }));
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
};

if (import.meta.main) main();
