#!/usr/bin/env bun
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys, validateFlagShape, type Flags } from './lib/argv-flags.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { renderContract, staleLifecycleDocs, writeLifecycleDocs } from './lib/lifecycle-doc.ts';
import { moveEntry, type Move } from './lib/lifecycle-move.ts';
import { installStateFile } from './lib/state-write-guard.ts';

// Usage: see USAGE. `move` changes the state of one issue, milestone or initiative through the state write guard and
// prints `{moved, from, to}`, with `waits_for_acceptance: true` when the new state lies under that wait (`underHold`); the guard refuses a move the lifecycle does not declare and logs the refusal in
// `decisions.jsonl`. `contract` prints the state machines as JSON. `docs` writes or checks the files generated from them.
// Exit 0 on success, 1 on a refused move or stale files, 2 on a usage error.
const USAGE = `usage: lifecycle.ts move --campaign-dir <dir> --issue <N> --to <status> [--phase <phase>] [--notes <text>]
       lifecycle.ts move --campaign-dir <dir> --initiative <id> [--milestone <id>] --to <status> [--reason <text>]
       lifecycle.ts contract
       lifecycle.ts docs --write | --check`;

class UsageError extends Error {}

const KNOWN_FLAGS: Record<string, string[]> = {
  move: ['campaign-dir', 'issue', 'initiative', 'milestone', 'to', 'phase', 'notes', 'reason'],
  docs: ['write', 'check'],
  contract: [],
};

const onFlagError = (message: string): never => {
  throw new UsageError(message);
};

const rejectBadSwitches = (argv: string[], booleanFlags: string[]): void => {
  const problem = validateFlagShape(argv, { valueFlags: [], booleanFlags });
  if (problem) throw new UsageError(problem);
};

const text = (flags: Flags, name: string): string | undefined => {
  if (flags[name] === true) throw new UsageError(`--${name} needs a value`);
  return flags[name] as string | undefined;
};

const readMove = (flags: Flags): Move => {
  const [issue, initiative, milestone, to] = ['issue', 'initiative', 'milestone', 'to'].map((name) => text(flags, name));
  if (!to) throw new UsageError('--to is required');
  if ((issue === undefined) === (initiative === undefined)) throw new UsageError('give either --issue or --initiative');
  if (issue !== undefined) {
    if (!/^[1-9]\d*$/.test(issue)) throw new UsageError('--issue needs an issue number');
    if (milestone !== undefined || flags.reason !== undefined) throw new UsageError('--milestone and --reason go with --initiative');
    return { kind: 'issue', issue: Number(issue), to, phase: text(flags, 'phase'), notes: text(flags, 'notes') };
  }
  if (flags.phase !== undefined || flags.notes !== undefined) throw new UsageError('--phase and --notes go with --issue');
  if (milestone !== undefined) return { kind: 'milestone', initiative: initiative as string, milestone, to };
  return { kind: 'initiative', initiative: initiative as string, to, reason: text(flags, 'reason') };
};

function move(flags: Flags): number {
  const dir = text(flags, 'campaign-dir');
  if (!dir) throw new UsageError('--campaign-dir is required');
  const request = readMove(flags);
  const livePath = path.join(path.resolve(dir), 'queue.json');
  const now = new Date();
  const { queue, moved, from, waits } = moveEntry(readJsonFile(livePath, livePath) as QueueJson, request, now.toISOString());
  const result = installStateFile({ livePath, archiveDir: path.join(path.dirname(livePath), 'archive'), content: `${JSON.stringify(queue, null, 2)}\n`, entityKey: 'issues', now: () => now });
  if (!result.ok) {
    console.error(`lifecycle: ${result.reason}`);
    return 1;
  }
  console.log(JSON.stringify({ moved, from, to: request.to, ...(waits ? { waits_for_acceptance: true } : {}) }));
  return 0;
}

function docs(flags: Flags, rest: string[], repoRoot: string): number {
  const write = booleanFlag(flags, 'write', onFlagError);
  const check = booleanFlag(flags, 'check', onFlagError);
  rejectBadSwitches(rest, KNOWN_FLAGS.docs);
  if (write === check) throw new UsageError('docs needs --write or --check');
  if (write) {
    console.log(`lifecycle docs: ${writeLifecycleDocs(repoRoot).join(', ') || 'already current'}`);
    return 0;
  }
  const stale = staleLifecycleDocs(repoRoot);
  if (stale.length) console.error(`lifecycle docs differ from scripts/lib/lifecycle.ts: ${stale.join(', ')}; run: bun run scripts/lifecycle.ts docs --write`);
  return stale.length ? 1 : 0;
}

export function runLifecycle(argv: string[], repoRoot = path.resolve(import.meta.dirname, '..')): number {
  const [command, ...rest] = argv;
  try {
    const flags = parseFlags(rest);
    const known = command && Object.hasOwn(KNOWN_FLAGS, command) ? KNOWN_FLAGS[command] : undefined;
    if (!known) throw new UsageError(command ? `unknown command ${command}` : 'no command');
    const unknown = unknownFlagKeys(flags, known);
    if (unknown.length) throw new UsageError(`unknown flag --${unknown.join(', --')}`);
    if (command === 'move') return move(flags);
    if (command === 'docs') return docs(flags, rest, repoRoot);
    rejectBadSwitches(rest, known);
    process.stdout.write(renderContract());
    return 0;
  } catch (error) {
    console.error(`lifecycle: ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof UsageError) console.error(USAGE);
    return error instanceof UsageError ? 2 : 1;
  }
}

if (import.meta.main) process.exit(runLifecycle(process.argv.slice(2)));
