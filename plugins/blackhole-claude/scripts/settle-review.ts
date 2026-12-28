#!/usr/bin/env bun
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readTextIfPresent } from './lib/fs.ts';
import { planSettleReview, SETTLE_ANSWERS, type SettleAnswer } from './lib/settle-review.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { ensureHeartbeatForCampaign } from './peer-campaigns.ts';

// Settles a review verdict, or a stop at the round limit, while the head of the pull request stays the same
// (`review-core.md` § Settling a verdict on the same head). It writes every open queue entry of the pull request.
// Exit 0 settled, 1 refused (stderr, nothing written), 2 bad usage. A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE = `usage: bun run --cwd <plugin root> scripts/settle-review.ts --campaign-dir <abs .blackhole> --pr <P> --answer <${SETTLE_ANSWERS.join('|')}>`;

const usage = (message: string): never => {
  console.error(`settle-review: ${message}\n${USAGE}`);
  return process.exit(2);
};
const fail = (message: string): never => {
  console.error(`settle-review: ${message}`);
  return process.exit(1);
};

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['campaign-dir', 'pr', 'answer']);
if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const { 'campaign-dir': campaignDir, pr, answer } = flags;
if (typeof pr !== 'string' || !/^[1-9]\d*$/.test(pr)) usage('--pr needs a positive PR number');
if (typeof answer !== 'string' || !(SETTLE_ANSWERS as readonly string[]).includes(answer)) usage(`--answer needs one of ${SETTLE_ANSWERS.join(', ')}`);
if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir)) usage('--campaign-dir needs an absolute directory');

const dir = campaignDir as string;
const queuePath = path.join(dir, 'queue.json');

try {
  const queueText = readTextIfPresent(queuePath);
  const plan = planSettleReview({ queue: queueText === null ? null : JSON.parse(queueText), pr: Number(pr), answer: answer as SettleAnswer, now: new Date().toISOString() });
  if (!plan.ok) fail(plan.reason);
  else {
    const install = installStateFile({ livePath: queuePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(plan.queue, null, 2)}\n`, entityKey: 'issues' });
    if (!install.ok) fail(`queue write refused: ${install.reason}`);
    ensureHeartbeatForCampaign(dir, undefined, { claim: plan.issues[0] });
    console.log(JSON.stringify({ settled: true, pr: Number(pr), answer, issues: plan.issues }));
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
