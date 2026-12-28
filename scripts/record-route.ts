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

const fail = (message: string): never => {
  console.error(`record-route: ${message}`);
  return process.exit(1);
};

const ATTEMPT_KEYS = ['campaign-dir', 'issue'];
const RECORD_KEYS = ['campaign-dir', 'issue', 'route-file'];

const positive = (value: unknown): number => {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return 0;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 0;
};

export type ParsedRecordRouteCli =
  | { mode: 'attempt'; campaignDir: string; issue: number }
  | { mode: 'record'; campaignDir: string; issue: number; routeFile: string };

export const parseCliArgs = (
  argv: string[],
  onUsage: (message: string) => never = usage,
): ParsedRecordRouteCli => {
  // `attempt` counts one router spawn for an entry with no route, so a router that never records cannot respawn forever.
  const attemptMode = argv[0] === 'attempt';
  const rest = attemptMode ? argv.slice(1) : argv;
  const knownKeys = attemptMode ? ATTEMPT_KEYS : RECORD_KEYS;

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

  const issue = positive(Object.hasOwn(flags, 'issue') ? flags.issue : undefined);
  if (!issue) onUsage('--issue needs a positive issue number');

  const routeFile = attemptMode ? null : text('route-file', '--route-file needs a path');

  const campaignDir = text('campaign-dir', '--campaign-dir needs an absolute directory');
  if (!path.isAbsolute(campaignDir)) onUsage('--campaign-dir needs an absolute directory');

  if (attemptMode) return { mode: 'attempt', campaignDir, issue };
  return { mode: 'record', campaignDir, issue, routeFile: routeFile! };
};

export const main = (argv: string[] = process.argv.slice(2)): void => {
  const parsed = parseCliArgs(argv);
  const dir = parsed.campaignDir;
  const queuePath = path.join(dir, 'queue.json');
  const ledgerPath = path.join(dir, 'findings-ledger.json');
  const archiveDir = path.join(dir, 'archive');

  const attempt = (): void => {
    const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf-8') : null;
    const plan = planRouterAttempt({
      queue: queueText === null ? null : JSON.parse(queueText),
      issue: parsed.issue,
      now: new Date().toISOString(),
    });
    if (!plan.ok) return fail(plan.reason);
    const install = installStateFile({
      livePath: queuePath,
      archiveDir,
      content: `${JSON.stringify(plan.queue, null, 2)}\n`,
      entityKey: 'issues',
    });
    if (!install.ok) return fail(`queue write refused: ${install.reason}`);
    ensureHeartbeatForCampaign(dir);
    console.log(JSON.stringify({ recorded: true, issue: parsed.issue, router_attempts: plan.queue.issues[String(parsed.issue)].router_attempts }));
  };

  if (parsed.mode === 'attempt') {
    try {
      attempt();
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }

  try {
    const input = readJsonFile(parsed.routeFile, parsed.routeFile);
    const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf-8') : null;
    const ledgerText = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf-8') : null;
    const plan = planRecordRoute({
      input,
      ledger: ledgerText === null ? null : JSON.parse(ledgerText),
      queue: queueText === null ? null : JSON.parse(queueText),
      issue: parsed.issue,
      now: new Date().toISOString(),
    });
    if (!plan.ok) fail(plan.reason);
    else if (!plan.recorded) console.log(JSON.stringify({ recorded: false, id: null, issue: parsed.issue }));
    else {
      const ledgerInstall = installStateFile({
        livePath: ledgerPath,
        archiveDir,
        content: `${JSON.stringify(plan.ledger, null, 2)}\n`,
        entityKey: 'findings',
      });
      if (!ledgerInstall.ok) fail(`ledger write refused: ${ledgerInstall.reason}`);
      const queueInstall = installStateFile({
        livePath: queuePath,
        archiveDir,
        content: `${JSON.stringify(plan.queue, null, 2)}\n`,
        entityKey: 'issues',
      });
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
      console.log(JSON.stringify({ recorded: true, id: plan.id, issue: parsed.issue }));
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
};

if (import.meta.main) main();
