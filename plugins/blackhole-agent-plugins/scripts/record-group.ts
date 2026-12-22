#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { planDemoteGroup, planRecordGroup, type DemoteGroupPlan, type RecordGroupPlan } from './lib/record-group.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { RECEIPT_FILE, readReceiptFile } from './lib/wave-receipt.ts';

// Writes `group_id`, `group_lead` and `group_members` on every member of each group unit of the accepted
// wave receipt, through the guarded queue write, so the orchestrator never derives them by hand. Run it after
// `wave-plan.ts check` accepts the proposal and before a group's lead is dispatched. The orchestrator stays
// the only writer of queue.json; a worker never runs this.
// `changed` lists each unit that carried another group before; a plan written for that group is written again.
// `--demote <lead>` clears those fields on every member instead (`planDemoteGroup`) and reads no receipt.
// Exit 0 written or already written (nothing written), 1 refused (stderr, queue.json untouched), 2 bad usage.
// A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE = 'usage: bun run --cwd <plugin root> scripts/record-group.ts --campaign-dir <abs .blackhole> [--demote <lead issue>]';

const usage = (message: string): never => {
  console.error(`record-group: ${message}\n${USAGE}`);
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['campaign-dir', 'demote']);
if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const campaignDir = flags['campaign-dir'];
if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir)) usage('--campaign-dir needs an absolute directory');
const demoteFlag = flags.demote;
if (demoteFlag !== undefined && (typeof demoteFlag !== 'string' || !/^[1-9]\d*$/.test(demoteFlag))) usage('--demote needs a lead issue number');

const fail = (message: string): never => {
  console.error(`record-group: ${message}`);
  return process.exit(1);
};

const dir = campaignDir as string;
const queuePath = path.join(dir, 'queue.json');

const install = (queue: Record<string, any>): void => {
  const result = installStateFile({ livePath: queuePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(queue, null, 2)}\n`, entityKey: 'issues' });
  if (!result.ok) fail(`queue write refused: ${result.reason}`);
};

const planFor = (queue: Record<string, any>): RecordGroupPlan | DemoteGroupPlan => {
  const now = new Date().toISOString();
  if (typeof demoteFlag === 'string') return planDemoteGroup({ queue, lead: Number(demoteFlag), now });
  const received = readReceiptFile(path.join(dir, RECEIPT_FILE));
  return received.ok ? planRecordGroup({ queue, receipt: received.receipt, campaignDir: dir, now }) : { ok: false, reason: received.reason };
};

try {
  if (!fs.existsSync(queuePath)) fail(`no queue.json at ${queuePath}`);
  const plan = planFor(readJsonFile(queuePath, queuePath) as Record<string, any>);
  if (!plan.ok) fail(plan.reason);
  else {
    if (plan.written) install(plan.queue);
    console.log(JSON.stringify('demoted' in plan ? { demoted: plan.demoted, written: plan.written } : { grouped: plan.grouped, ...(plan.changed.length ? { changed: plan.changed } : {}), written: plan.written }));
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
