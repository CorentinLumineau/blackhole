#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { renderReviewComment } from './lib/merge-gate/review-comment.ts';
import { planRecordReview } from './lib/record-review.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { ensureHeartbeatForCampaign } from './peer-campaigns.ts';

// Records one review verdict: the queue entry's `last_review` (and `review_iteration` on
// changes_requested) plus the aggregate's findings as ledger rows, so an approved PR leaves the
// `review` drain step. `review-aggregate.ts` stays a pure printer; this is the only writer.
// Exit 0 recorded or already recorded (nothing written), 1 refused (stderr, both files untouched),
// 2 bad usage. --comment-file receives the pull request comment of a recorded verdict; a repeat writes none, so it is
// posted once. A recorded write also registers a host-scoped session as a peer (best-effort). A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE =
  'usage: bun run --cwd <plugin root> scripts/record-review.ts --campaign-dir <abs .blackhole> --issue <N> --pr <P> --head <sha> --aggregate-file <path> [--reviewer-file <path>] [--reviewer-agent <type>] [--comment-file <path>]';

const usage = (message: string): never => {
  console.error(`record-review: ${message}\n${USAGE}`);
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['campaign-dir', 'issue', 'pr', 'head', 'aggregate-file', 'reviewer-file', 'reviewer-agent', 'comment-file']);
if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const positive = (value: unknown): number => (typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : 0);
const issue = positive(flags.issue);
const pr = positive(flags.pr);
const { 'campaign-dir': campaignDir, head, 'aggregate-file': aggregateFile, 'reviewer-file': reviewerFile, 'reviewer-agent': reviewerAgent, 'comment-file': commentFile } = flags;
if (!issue) usage('--issue needs a positive issue number');
if (!pr) usage('--pr needs a positive PR number');
if (typeof head !== 'string' || !/^[0-9a-f]{40}$/i.test(head)) usage('--head needs a full 40-hex commit sha');
if (typeof aggregateFile !== 'string') usage('--aggregate-file needs a path');
if (commentFile !== undefined && (typeof commentFile !== 'string' || commentFile === '')) usage('--comment-file needs a path');
if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir)) usage('--campaign-dir needs an absolute directory');

const fail = (message: string): never => {
  console.error(`record-review: ${message}`);
  return process.exit(1);
};

const dir = campaignDir as string;
const queuePath = path.join(dir, 'queue.json');
const ledgerPath = path.join(dir, 'findings-ledger.json');
const archiveDir = path.join(dir, 'archive');

try {
  const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf-8') : null;
  const ledgerText = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf-8') : null;
  const aggregate = readJsonFile(aggregateFile as string, aggregateFile as string);
  const plan = planRecordReview({
    aggregate,
    reviewer: typeof reviewerFile === 'string' ? readJsonFile(reviewerFile, reviewerFile) : null,
    ledger: ledgerText === null ? null : JSON.parse(ledgerText),
    queue: queueText === null ? null : JSON.parse(queueText),
    issue,
    pr,
    head: head as string,
    reviewerAgent: typeof reviewerAgent === 'string' ? reviewerAgent : undefined,
    now: new Date().toISOString(),
  });
  if (!plan.ok) fail(plan.reason);
  else if (!plan.recorded) console.log(JSON.stringify({ recorded: false, issue }));
  else {
    // Before the state: a verdict recorded without its comment could never be posted, since a repeat writes none.
    if (typeof commentFile === 'string') {
      const { findings } = aggregate as { findings: { severity?: unknown; status?: unknown }[] };
      fs.writeFileSync(commentFile, renderReviewComment({ head: head as string, status: plan.status, reviewerAgent: reviewerAgent as string | undefined, findings }), 'utf-8');
    }
    const dropComment = (): void => {
      if (typeof commentFile === 'string') fs.rmSync(commentFile, { force: true });
    };
    const ledgerInstall = installStateFile({ livePath: ledgerPath, archiveDir, content: `${JSON.stringify(plan.ledger, null, 2)}\n`, entityKey: 'findings' });
    if (!ledgerInstall.ok) {
      dropComment();
      fail(`ledger write refused: ${ledgerInstall.reason}`);
    }
    const queueInstall = installStateFile({ livePath: queuePath, archiveDir, content: `${JSON.stringify(plan.queue, null, 2)}\n`, entityKey: 'issues' });
    if (!queueInstall.ok) {
      dropComment();
      // The two stores must agree: put the ledger back as it was before reporting the refusal.
      if (ledgerText === null) fs.rmSync(ledgerPath, { force: true });
      else {
        fs.writeFileSync(`${ledgerPath}.tmp`, ledgerText, 'utf-8');
        fs.renameSync(`${ledgerPath}.tmp`, ledgerPath);
      }
      fail(`queue write refused (ledger restored): ${queueInstall.reason}`);
    }
    ensureHeartbeatForCampaign(dir, undefined, { claim: issue });
    console.log(JSON.stringify({ recorded: true, issue, status: plan.status, appended: plan.appended, resolved: plan.resolved }));
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
