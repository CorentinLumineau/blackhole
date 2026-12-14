#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { planRecordGroup } from './lib/record-group.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { RECEIPT_FILE, readReceiptFile } from './lib/wave-receipt.ts';

// Writes `group_id`, `group_lead` and `group_members` on every member of each group unit of the accepted
// wave receipt, through the guarded queue write, so the orchestrator never derives them by hand. Run it after
// `wave-plan.ts check` accepts the proposal and before a group's lead is dispatched. The orchestrator stays
// the only writer of queue.json; a worker never runs this.
// Exit 0 written or already written (nothing written), 1 refused (stderr, queue.json untouched), 2 bad usage.
// A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE = 'usage: bun run --cwd <plugin root> scripts/record-group.ts --campaign-dir <abs .blackhole>';

const usage = (message: string): never => {
  console.error(`record-group: ${message}\n${USAGE}`);
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['campaign-dir']);
if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const campaignDir = flags['campaign-dir'];
if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir)) usage('--campaign-dir needs an absolute directory');

const fail = (message: string): never => {
  console.error(`record-group: ${message}`);
  return process.exit(1);
};

const dir = campaignDir as string;
const queuePath = path.join(dir, 'queue.json');

try {
  if (!fs.existsSync(queuePath)) fail(`no queue.json at ${queuePath}`);
  const received = readReceiptFile(path.join(dir, RECEIPT_FILE));
  if (!received.ok) fail(received.reason);
  else {
    const plan = planRecordGroup({ queue: readJsonFile(queuePath, queuePath) as Record<string, any>, receipt: received.receipt, campaignDir: dir, now: new Date().toISOString() });
    if (!plan.ok) fail(plan.reason);
    else {
      if (plan.written) {
        const install = installStateFile({ livePath: queuePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(plan.queue, null, 2)}\n`, entityKey: 'issues' });
        if (!install.ok) fail(`queue write refused: ${install.reason}`);
      }
      console.log(JSON.stringify({ grouped: plan.grouped, written: plan.written }));
    }
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
