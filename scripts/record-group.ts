#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { runClaim } from './claim.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { claimAdapter, loadClaimConfig } from './lib/claim-cli.ts';
import { readJsonFile } from './lib/fs.ts';
import { resolveInitiativeLane } from './lib/initiative-claim.ts';
import { LANE_NAME, readLaneConfig } from './lib/lane.ts';
import { planDemoteGroup, planRecordGroup, planSplitMember, type DemoteGroupPlan, type RecordGroupPlan } from './lib/record-group.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { RECEIPT_FILE, readReceiptFile } from './lib/wave-receipt.ts';

// Writes `group_id`, `group_lead` and `group_members` on every member of each group unit of the accepted
// wave receipt, through the guarded queue write, so the orchestrator never derives them by hand. Run it after
// `wave-plan.ts check` accepts the proposal and before a group's lead is dispatched. The orchestrator stays
// the only writer of queue.json; a worker never runs this.
// `changed` lists each unit that carried another group before; a plan written for that group is written again.
// `--demote <lead>` clears those fields on every member instead (`planDemoteGroup`) and reads no receipt.
// `--split <member>` takes one member out (`planSplitMember`) and gives its claim, its lane label and the config's `claim_labels` back; the others keep theirs.
// Take its commits and its closing keyword off the pull request first, or the next forge sync links it again.
// Exit 0 written or already written (nothing written), 1 refused (stderr, queue.json untouched), 2 bad usage.
// A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE = 'usage: bun run --cwd <plugin root> scripts/record-group.ts --campaign-dir <abs .blackhole> [--demote <lead issue> | --split <member issue> [--lane <name>]]';

const KNOWN_FLAGS = ['campaign-dir', 'demote', 'split', 'lane'] as const;
const KNOWN_FLAG_SET: ReadonlySet<string> = new Set(KNOWN_FLAGS);

const usage = (message: string): never => {
  console.error(`record-group: ${message}\n${USAGE}`);
  return process.exit(2);
};

const fail = (message: string): never => {
  console.error(`record-group: ${message}`);
  return process.exit(1);
};

const positive = (value: unknown): number => {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return 0;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 0;
};

export type ParsedRecordGroupCli =
  | { mode: 'record'; campaignDir: string }
  | { mode: 'demote'; campaignDir: string; lead: number }
  | { mode: 'split'; campaignDir: string; member: number; lane: string | null };

export const parseCliArgs = (
  argv: string[],
  onUsage: (message: string) => never = usage,
): ParsedRecordGroupCli => {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, [...KNOWN_FLAGS]);
  if (unknown.length > 0) onUsage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--' || !token.startsWith('--')) onUsage(`unexpected argument: ${token}`);
    const key = token.slice(2);
    if (!KNOWN_FLAG_SET.has(key)) onUsage(`unknown flag(s): ${token}`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) onUsage(`--${key} needs a value`);
    if (next.trim() === '') onUsage(`--${key} needs a non-empty value`);
    i += 1;
  }

  const campaignDir = Object.hasOwn(flags, 'campaign-dir') ? flags['campaign-dir'] : undefined;
  if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir)) onUsage('--campaign-dir needs an absolute directory');

  const hasDemote = Object.hasOwn(flags, 'demote');
  const hasSplit = Object.hasOwn(flags, 'split');
  const hasLane = Object.hasOwn(flags, 'lane');

  if (hasSplit && hasDemote) onUsage('give --demote or --split, not both');
  if (hasDemote) {
    if (hasLane) onUsage('--lane goes with --split and needs a lane name');
    const lead = positive(flags.demote);
    if (!lead) onUsage('--demote needs a lead issue number');
    return { mode: 'demote', campaignDir, lead };
  }
  if (hasSplit) {
    const member = positive(flags.split);
    if (!member) onUsage('--split needs a member issue number');
    const lane = hasLane ? flags.lane : null;
    if (lane !== null && (typeof lane !== 'string' || !LANE_NAME.test(lane))) onUsage('--lane goes with --split and needs a lane name');
    return { mode: 'split', campaignDir, member, lane };
  }
  if (hasLane) onUsage('--lane goes with --split and needs a lane name');
  return { mode: 'record', campaignDir };
};

export type RecordGroupDeps = {
  runClaim?: typeof runClaim;
  claimAdapter?: typeof claimAdapter;
  log?: (line: string) => void;
  now?: () => string;
};

export const main = async (argv: string[] = process.argv.slice(2), deps: RecordGroupDeps = {}): Promise<void> => {
  const parsed = parseCliArgs(argv);
  const dir = parsed.campaignDir;
  const queuePath = path.join(dir, 'queue.json');
  const releaseClaim = deps.runClaim ?? runClaim;
  const adapterFor = deps.claimAdapter ?? claimAdapter;
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = deps.now ?? (() => new Date().toISOString());

  const install = (queue: Record<string, any>): void => {
    const result = installStateFile({ livePath: queuePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(queue, null, 2)}\n`, entityKey: 'issues' });
    if (!result.ok) fail(`queue write refused: ${result.reason}`);
  };

  const planFor = (queue: Record<string, any>): RecordGroupPlan | DemoteGroupPlan => {
    const timestamp = now();
    if (parsed.mode === 'demote') return planDemoteGroup({ queue, lead: parsed.lead, now: timestamp });
    const received = readReceiptFile(path.join(dir, RECEIPT_FILE));
    return received.ok ? planRecordGroup({ queue, receipt: received.receipt, campaignDir: dir, now: timestamp }) : { ok: false, reason: received.reason };
  };

  /** The claim goes first: when it fails nothing is written, and when the write fails a second run releases nothing and writes. */
  const split = async (queue: Record<string, any>, member: number, laneFlag: string | null): Promise<void> => {
    const plan = planSplitMember({ queue, member, now: now() });
    if (!plan.ok) return fail(plan.reason);
    if (!plan.written) return log(JSON.stringify({ split: plan.split, written: false }));
    const { config, configPath, labels } = loadClaimConfig(dir);
    const configured = laneFlag ?? readLaneConfig(config).lane;
    // A milestone claim labels under the default lane when the campaign has none.
    const lane = configured ?? (queue.issues[String(member)].initiative ? resolveInitiativeLane(null) : null);
    const claim = await releaseClaim(['--release', String(member), '--campaign-dir', dir, ...(lane ? ['--lane', lane] : [])]);
    // Its contract claim labels too, and nobody else's: `release-claims.ts` would also take those of every issue without a pull request.
    if (labels.length) await adapterFor(dir, config, configPath, 'written').labelRemove({ type: 'issue', number: member }, labels);
    // The release took a while on the forge: split the queue as it is now.
    const current = planSplitMember({ queue: readJsonFile(queuePath, queuePath) as Record<string, any>, member, now: now() });
    if (!current.ok) return fail(current.reason);
    if (current.written) install(current.queue);
    log(JSON.stringify({ split: current.split, claim: claim.verdict, written: current.written }));
  };

  try {
    if (!fs.existsSync(queuePath)) fail(`no queue.json at ${queuePath}`);
    const queue = readJsonFile(queuePath, queuePath) as Record<string, any>;
    if (parsed.mode === 'split') await split(queue, parsed.member, parsed.lane);
    else {
      const plan = planFor(queue);
      if (!plan.ok) fail(plan.reason);
      else {
        if (plan.written) install(plan.queue);
        log(JSON.stringify('demoted' in plan ? { demoted: plan.demoted, written: plan.written } : { grouped: plan.grouped, ...(plan.changed.length ? { changed: plan.changed } : {}), written: plan.written }));
      }
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
};

if (import.meta.main) await main();
