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

const usage = (message: string): never => {
  console.error(`record-ci-fix: ${message}\n${USAGE}`);
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['campaign-dir', 'issue', 'pr', 'head', 'diagnosis-file', 'environment-rerun-used']);
if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const positive = (value: unknown): number => (typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : 0);
const issue = positive(flags.issue);
const pr = positive(flags.pr);
const { 'campaign-dir': campaignDir, head, 'diagnosis-file': diagnosisFile } = flags;
if (!issue) usage('--issue needs a positive issue number');
if (!pr) usage('--pr needs a positive PR number');
if (typeof head !== 'string' || !/^[0-9a-f]{40}$/i.test(head)) usage('--head needs a full 40-hex commit sha');
if (typeof diagnosisFile !== 'string') usage('--diagnosis-file needs a path');
if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir)) usage('--campaign-dir needs an absolute directory');

const fail = (message: string): never => {
  console.error(`record-ci-fix: ${message}`);
  return process.exit(1);
};

const dir = campaignDir as string;
const queuePath = path.join(dir, 'queue.json');
const ledgerPath = path.join(dir, 'findings-ledger.json');
const archiveDir = path.join(dir, 'archive');

try {
  const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf-8') : null;
  const ledgerText = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf-8') : null;
  const plan = planRecordCiFix({
    diagnosis: readJsonFile(diagnosisFile as string, diagnosisFile as string),
    ledger: ledgerText === null ? null : JSON.parse(ledgerText),
    queue: queueText === null ? null : JSON.parse(queueText),
    issue,
    pr,
    head: head as string,
    environmentRerunUsed: booleanFlag(flags, 'environment-rerun-used', usage),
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
