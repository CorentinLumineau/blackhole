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
export const USAGE =
  'usage: bun run --cwd <plugin root> scripts/record-review.ts --campaign-dir <abs .blackhole> --issue <N> --pr <P> --head <sha> --aggregate-file <path> [--reviewer-file <path>] [--reviewer-agent <type>] [--comment-file <path>]';

const KNOWN_FLAGS = ['campaign-dir', 'issue', 'pr', 'head', 'aggregate-file', 'reviewer-file', 'reviewer-agent', 'comment-file'];

const positive = (value: unknown): number => {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return 0;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : 0;
};

export const main = (argv: string[] = process.argv.slice(2)): number => {
  const usage = (message: string): number => {
    console.error(`record-review: ${message}\n${USAGE}`);
    return 2;
  };
  const fail = (message: string): number => {
    console.error(`record-review: ${message}`);
    return 1;
  };

  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) return usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const issue = positive(flags.issue);
  const pr = positive(flags.pr);
  const { 'campaign-dir': campaignDir, head, 'aggregate-file': aggregateFile, 'reviewer-file': reviewerFile, 'reviewer-agent': reviewerAgent, 'comment-file': commentFile } = flags;
  if (!issue) return usage('--issue needs a positive issue number');
  if (!pr) return usage('--pr needs a positive PR number');
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/i.test(head)) return usage('--head needs a full 40-hex commit sha');
  if (typeof aggregateFile !== 'string' || aggregateFile.trim() === '') return usage('--aggregate-file needs a path');
  if (reviewerFile !== undefined && (typeof reviewerFile !== 'string' || reviewerFile.trim() === '')) return usage('--reviewer-file needs a path');
  if (reviewerAgent !== undefined && (typeof reviewerAgent !== 'string' || reviewerAgent.trim() === '')) return usage('--reviewer-agent needs a type');
  if (commentFile !== undefined && (typeof commentFile !== 'string' || commentFile.trim() === '')) return usage('--comment-file needs a path');
  if (typeof campaignDir !== 'string' || campaignDir.trim() === '' || !path.isAbsolute(campaignDir)) return usage('--campaign-dir needs an absolute directory');

  const queuePath = path.join(campaignDir, 'queue.json');
  const ledgerPath = path.join(campaignDir, 'findings-ledger.json');
  const archiveDir = path.join(campaignDir, 'archive');

  try {
    const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf-8') : null;
    const ledgerText = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf-8') : null;
    const aggregate = readJsonFile(aggregateFile, aggregateFile);
    const plan = planRecordReview({
      aggregate,
      reviewer: reviewerFile !== undefined ? readJsonFile(reviewerFile, reviewerFile) : null,
      ledger: ledgerText === null ? null : JSON.parse(ledgerText),
      queue: queueText === null ? null : JSON.parse(queueText),
      issue,
      pr,
      head,
      reviewerAgent,
      now: new Date().toISOString(),
    });
    if (!plan.ok) return fail(plan.reason);
    if (!plan.recorded) {
      console.log(JSON.stringify({ recorded: false, issue }));
      return 0;
    }
    // Before the state: a verdict recorded without its comment could never be posted, since a repeat writes none.
    if (commentFile !== undefined) {
      const { findings } = aggregate as { findings: { severity?: unknown; status?: unknown }[] };
      fs.writeFileSync(commentFile, renderReviewComment({ head, status: plan.status, reviewerAgent, findings }), 'utf-8');
    }
    const dropComment = (): void => {
      if (commentFile !== undefined) fs.rmSync(commentFile, { force: true });
    };
    const ledgerInstall = installStateFile({ livePath: ledgerPath, archiveDir, content: `${JSON.stringify(plan.ledger, null, 2)}\n`, entityKey: 'findings' });
    if (!ledgerInstall.ok) {
      dropComment();
      return fail(`ledger write refused: ${ledgerInstall.reason}`);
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
      return fail(`queue write refused (ledger restored): ${queueInstall.reason}`);
    }
    ensureHeartbeatForCampaign(campaignDir, undefined, { claim: issue });
    console.log(JSON.stringify({ recorded: true, issue, status: plan.status, appended: plan.appended, resolved: plan.resolved }));
    return 0;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
};

if (import.meta.main) process.exit(main(process.argv.slice(2)));
