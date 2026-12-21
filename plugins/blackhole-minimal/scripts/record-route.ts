#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { planRecordRoute, planRouterAttempt } from './lib/record-route.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { ensureHeartbeatForCampaign } from './peer-campaigns.ts';

// Records the route a router workflow returned, before dispatch: one `routing_decisions` ledger row
// plus the queue entry's `route`, so `route-artifacts.ts --phase dispatch` reads it. The orchestrator
// stays the only writer of both files (a workflow returns the JSON, this script writes it).
// Exit 0 recorded or already recorded (nothing written), 1 refused (stderr, both files untouched),
// 2 bad usage. A recorded write also registers a host-scoped session as a peer (best-effort). A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE = [
  'usage: bun run --cwd <plugin root> scripts/record-route.ts --campaign-dir <abs .blackhole> --issue <N> --route-file <path>',
  '       bun run --cwd <plugin root> scripts/record-route.ts attempt --campaign-dir <abs .blackhole> --issue <N>',
].join('\n');

const usage = (message: string): never => {
  console.error(`record-route: ${message}\n${USAGE}`);
  return process.exit(2);
};

// `attempt` counts one router spawn for an entry with no route, so a router that never records cannot respawn forever.
const attemptMode = process.argv[2] === 'attempt';
const flags = parseFlags(process.argv.slice(attemptMode ? 3 : 2));
const unknown = unknownFlagKeys(flags, attemptMode ? ['campaign-dir', 'issue'] : ['campaign-dir', 'issue', 'route-file']);
if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const campaignDir = flags['campaign-dir'];
const routeFile = flags['route-file'];
const issue = typeof flags.issue === 'string' && /^[1-9]\d*$/.test(flags.issue) ? Number(flags.issue) : 0;
if (!issue) usage('--issue needs a positive issue number');
if (!attemptMode && typeof routeFile !== 'string') usage('--route-file needs a path');
if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir)) usage('--campaign-dir needs an absolute directory');

const fail = (message: string): never => {
  console.error(`record-route: ${message}`);
  return process.exit(1);
};

const dir = campaignDir as string;
const queuePath = path.join(dir, 'queue.json');
const ledgerPath = path.join(dir, 'findings-ledger.json');
const archiveDir = path.join(dir, 'archive');

const attempt = (): void => {
  const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf-8') : null;
  const plan = planRouterAttempt({ queue: queueText === null ? null : JSON.parse(queueText), issue, now: new Date().toISOString() });
  if (!plan.ok) return fail(plan.reason);
  const install = installStateFile({ livePath: queuePath, archiveDir, content: `${JSON.stringify(plan.queue, null, 2)}\n`, entityKey: 'issues' });
  if (!install.ok) return fail(`queue write refused: ${install.reason}`);
  ensureHeartbeatForCampaign(dir);
  console.log(JSON.stringify({ recorded: true, issue, router_attempts: plan.queue.issues[String(issue)].router_attempts }));
};

if (attemptMode) {
  try {
    attempt();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
} else try {
  const input = readJsonFile(routeFile as string, routeFile as string);
  const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf-8') : null;
  const ledgerText = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf-8') : null;
  const plan = planRecordRoute({
    input,
    ledger: ledgerText === null ? null : JSON.parse(ledgerText),
    queue: queueText === null ? null : JSON.parse(queueText),
    issue,
    now: new Date().toISOString(),
  });
  if (!plan.ok) fail(plan.reason);
  else if (!plan.recorded) console.log(JSON.stringify({ recorded: false, id: null, issue }));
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
    ensureHeartbeatForCampaign(dir);
    console.log(JSON.stringify({ recorded: true, id: plan.id, issue }));
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
