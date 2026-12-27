#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { planRecordCiFix } from './lib/record-ci-fix.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { ensureHeartbeatForCampaign } from './peer-campaigns.ts';

// Records one CI fix round for an issue whose PR head is red: in one call it appends the `V-CI-01`
// ledger row and routes the queue entry back to `phase: implement` (`ci-diagnosis.md` § Fix-loop routing).
// With `review_iteration` at the review-convergence limit it starts no round: the row is kept and the entry
// is blocked with an `awaiting-user:` note. Exit 0 recorded or already recorded (nothing written), 1 refused (stderr,
// both files untouched), 2 bad usage. A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE =
  'usage: bun run --cwd <plugin root> scripts/record-ci-fix.ts --campaign-dir <abs .blackhole> --issue <N> --pr <P> --head <sha> --diagnosis-file <path> [--environment-rerun-used]';

const VALUE_FLAGS = ['campaign-dir', 'issue', 'pr', 'head', 'diagnosis-file'] as const;
const KNOWN_FLAGS = [...VALUE_FLAGS, 'environment-rerun-used'] as const;
const VALUE_FLAG_SET: ReadonlySet<string> = new Set(VALUE_FLAGS);

function usage(message: string): never {
  console.error(`record-ci-fix: ${message}\n${USAGE}`);
  return process.exit(2);
}

function fail(message: string): never {
  console.error(`record-ci-fix: ${message}`);
  return process.exit(1);
}

const positive = (value: unknown): number =>
  typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : 0;

const validateArgv = (argv: string[], onError: (message: string) => never): void => {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--' || !arg.startsWith('--')) onError(`unexpected argument: ${arg}`);
    const key = arg.slice(2);
    if (VALUE_FLAG_SET.has(key)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--') || next.trim() === '') {
        onError(`--${key} requires a non-empty value`);
      }
      i += 1;
    } else if (key === 'environment-rerun-used') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        onError('--environment-rerun-used takes no value');
      }
    } else {
      onError(`unknown flag(s): ${arg}`);
    }
  }
};

export function main(argv: string[] = process.argv.slice(2)): void {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, [...KNOWN_FLAGS]);
  if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const environmentRerunUsed = booleanFlag(flags, 'environment-rerun-used', usage);
  validateArgv(argv, usage);

  const issue = positive(flags.issue);
  const pr = positive(flags.pr);
  const { 'campaign-dir': campaignDir, head, 'diagnosis-file': diagnosisFile } = flags;
  if (!issue) usage('--issue needs a positive issue number');
  if (!pr) usage('--pr needs a positive PR number');
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/i.test(head)) usage('--head needs a full 40-hex commit sha');
  if (typeof diagnosisFile !== 'string' || diagnosisFile.trim() === '') usage('--diagnosis-file needs a path');
  if (typeof campaignDir !== 'string' || campaignDir.trim() === '' || !path.isAbsolute(campaignDir)) {
    usage('--campaign-dir needs an absolute directory');
  }

  const dir = campaignDir;
  const queuePath = path.join(dir, 'queue.json');
  const ledgerPath = path.join(dir, 'findings-ledger.json');
  const archiveDir = path.join(dir, 'archive');

  try {
    const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf-8') : null;
    const ledgerText = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf-8') : null;
    const plan = planRecordCiFix({
      diagnosis: readJsonFile(diagnosisFile, diagnosisFile),
      ledger: ledgerText === null ? null : JSON.parse(ledgerText),
      queue: queueText === null ? null : JSON.parse(queueText),
      issue,
      pr,
      head,
      environmentRerunUsed,
      now: new Date().toISOString(),
    });
    if (!plan.ok) fail(plan.reason);
    else if (!plan.recorded) console.log(JSON.stringify({ recorded: false, issue }));
    else {
      const ledgerInstall = installStateFile({ livePath: ledgerPath, archiveDir, content: `${JSON.stringify(plan.ledger, null, 2)}\n`, entityKey: 'findings' });
      if (!ledgerInstall.ok) fail(`ledger write refused: ${ledgerInstall.reason}`);
      const queueInstall = installStateFile({ livePath: queuePath, archiveDir, content: `${JSON.stringify(plan.queue, null, 2)}\n`, entityKey: 'issues' });
      if (!queueInstall.ok) {
        // The two stores must agree: put the ledger back as it was before reporting the refusal.
        if (ledgerText === null) fs.rmSync(ledgerPath, { force: true });
        else {
          fs.writeFileSync(`${ledgerPath}.tmp`, ledgerText, 'utf-8');
          fs.renameSync(`${ledgerPath}.tmp`, ledgerPath);
        }
        fail(`queue write refused (ledger restored): ${queueInstall.reason}`);
      }
      ensureHeartbeatForCampaign(dir, undefined, { claim: issue });
      console.log(JSON.stringify({ recorded: true, issue, round: plan.round, review_iteration: plan.reviewIteration }));
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

if (import.meta.main) main();
