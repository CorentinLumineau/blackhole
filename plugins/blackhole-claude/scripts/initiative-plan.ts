#!/usr/bin/env bun
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { resolveCampaignDir, runClaimCli, UsageError } from './lib/claim-cli.ts';
import { readJsonFile } from './lib/fs.ts';
import { applyPlan, milestoneResult, proposeFromPlan, readInitiativePlan, recordMilestone } from './lib/initiative-plan.ts';
import { installStateFile } from './lib/state-write-guard.ts';

// Links a queue initiative to the plan file its owner keeps in the repo (ADR-085 § Plan file).
// Without `--milestone` it prints what the plan offers as `{initiative, topic, plan_file, milestones, skipped, unrecorded}`;
// `--apply` writes it to the queue after owner sign-off. With `--milestone` it writes that milestone's result into the
// plan file in the pull request's worktree and prints `{initiative, milestone, state, open, file}`.
// A repo without a plan file prints `{plan_file: null}` and writes nothing, exit 0. Exit 1 on a refusal, 2 on a usage error.
const USAGE = `usage: initiative-plan.ts --initiative <name> --repo-root <abs> [--issues <M>=<n,n>]... [--closed <n,n>] [--apply] [--campaign-dir <dir>]
       initiative-plan.ts --initiative <name> --milestone <M> --pr <n> [--closes <n,n>] --worktree <abs> [--notes <text>] [--campaign-dir <dir>]`;

const TAKE_FLAGS = ['repo-root', 'issues', 'closed', 'apply'];
const RECORD_FLAGS = ['pr', 'closes', 'worktree', 'notes'];

function issuesByMilestone(argv: string[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') break;
    if (argv[i] !== '--issues') continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError('--issues needs a value');
    i++;
    const m = /^([^=]+)=(\d+(?:,\d+)*)$/.exec(value);
    if (!m) throw new UsageError(`--issues takes <milestone>=<n,n>, got ${JSON.stringify(value)}`);
    out.set(m[1], [...(out.get(m[1]) ?? []), ...m[2].split(',').map(Number)]);
  }
  return out;
}

/** Runs one command and returns the line to print. */
export function runInitiativePlan(argv: string[]): Record<string, unknown> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['initiative', 'milestone', 'campaign-dir', ...TAKE_FLAGS, ...RECORD_FLAGS]);
  if (unknown.length) throw new UsageError(`unknown flag --${unknown[0]}`);
  const str = (key: string): string => {
    const value = flags[key];
    if (typeof value !== 'string') throw new UsageError(`--${key} needs a value`);
    return value;
  };
  const numbers = (key: string): number[] => {
    const value = flags[key] === undefined ? '' : str(key);
    if (!/^(?:\d+(?:,\d+)*)?$/.test(value)) throw new UsageError(`--${key} takes issue numbers, for example 12,13`);
    return value.split(',').filter(Boolean).map(Number);
  };
  const recording = flags.milestone !== undefined;
  const misplaced = (recording ? TAKE_FLAGS : RECORD_FLAGS).find((key) => flags[key] !== undefined);
  if (misplaced) throw new UsageError(`--${misplaced} does not go ${recording ? 'with' : 'without'} --milestone`);
  if (flags.apply !== undefined && flags.apply !== true) throw new UsageError('--apply takes no value');

  const initiative = str('initiative');
  const root = path.resolve(str(recording ? 'worktree' : 'repo-root'));
  const issues = recording ? new Map<string, number[]>() : issuesByMilestone(argv);
  const source = readInitiativePlan(root, initiative);
  if (!source) return { initiative, plan_file: null };
  const dir = resolveCampaignDir(flags['campaign-dir']);
  const queuePath = path.join(dir, 'queue.json');
  const queue = readJsonFile(queuePath, queuePath) as QueueJson;
  const current = queue.initiatives?.[initiative];

  if (recording) {
    const pr = Number(str('pr'));
    if (!Number.isInteger(pr) || pr < 1) throw new UsageError('--pr takes a pull request number');
    const milestone = str('milestone');
    if (current?.plan_file === undefined) throw new Error(`initiative ${initiative} is not linked to a plan file; nothing written`);
    const outcome = milestoneResult(queue, source, milestone, pr, numbers('closes'));
    const state = recordMilestone(root, source, milestone, outcome, new Date().toISOString(), flags.notes === undefined ? '' : str('notes'));
    return { initiative, milestone, state, open: outcome.open, file: source.file };
  }

  const proposal = proposeFromPlan(source, queue, { issues, closed: numbers('closed') });
  if (!flags.apply) return proposal;
  if (proposal.milestones.length === 0 && !current) throw new Error(`nothing to take: ${proposal.skipped.map((s) => `${s.milestone} ${s.reason}`).join(', ') || 'no open milestone'}`);
  const next = applyPlan(queue, proposal);
  const applied = !Bun.deepEquals(next, queue);
  if (applied) {
    const result = installStateFile({ livePath: queuePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify({ ...next, refreshed_at: new Date().toISOString() }, null, 2)}\n`, entityKey: 'issues' });
    if (!result.ok) throw new Error(`queue write refused: ${result.reason}`);
  }
  return { ...proposal, applied };
}

if (import.meta.main) {
  await runClaimCli('initiative-plan', USAGE, async () => {
    console.log(JSON.stringify(runInitiativePlan(process.argv.slice(2))));
  });
}
