#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { DONE_STATUSES } from './lib/campaign-status/queue.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { bodyRow, runAttempt } from './lib/improvement-loop/attempt.ts';
import { gitIo, type GitIo } from './lib/improvement-loop/git-io.ts';
import { isKept, withdrawLastKept } from './lib/improvement-loop/ledger.ts';
import { LEDGER_DIR } from './lib/improvement-loop/manifest.ts';
import { nextLoop } from './lib/improvement-loop/next.ts';
import { ledgerPath, readLoops, readText } from './lib/improvement-loop/read-loops.ts';
import { pauseBroken } from './lib/stop-rules.ts';

// Usage: bun run scripts/improvement-loop.ts next [--repo-root <dir>] [--campaign-dir <dir>]
//        bun run scripts/improvement-loop.ts attempt --loop <id> --base <rev> [--head <rev>] [--pr <n>] [--repo-root <dir>]
//        bun run scripts/improvement-loop.ts withdraw --loop <id> --base <target branch> [--repo-root <dir>]
// `next` prints the loop an idle campaign works on next, or null with the reasons, and writes nothing.
// `attempt` measures the commit before a change and the change, appends the verdict to the loop's
// ledger in the working tree and prints it. `withdraw` marks the last kept attempt this branch added as
// discarded and prints the commit to revert. Contract: src/references/improvement-loop.md.
// Exit 0 on `next`, `withdraw` and a kept attempt, 1 on a discarded one, 2 when nothing could be recorded.
const USAGE =
  'usage: improvement-loop.ts next [--repo-root <dir>] [--campaign-dir <dir>] | attempt --loop <id> --base <rev> [--head <rev>] [--pr <n>] [--repo-root <dir>] | withdraw --loop <id> --base <rev> [--repo-root <dir>]';

function next(root: string, campaignDir: string): number {
  const { loops, invalid } = readLoops(root);
  const queuePath = path.join(campaignDir, 'queue.json');
  const queue = (loops.length && fs.existsSync(queuePath) ? readJsonFile(queuePath, queuePath) : {}) as QueueJson;
  const open = Object.values(queue.issues ?? {}).filter((i) => !DONE_STATUSES.includes(i.status ?? ''));
  const { initiatives } = pauseBroken(queue.initiatives ?? {}, loops);
  const paused = Object.keys(initiatives).filter((id) => initiatives[id].status === 'paused');
  const { loop, skipped } = nextLoop(loops, open.map((i) => i.title ?? ''), paused);
  console.log(JSON.stringify({ loop, skipped: [...invalid, ...skipped] }));
  return 0;
}

function optionalFlag(flags: ReturnType<typeof parseFlags>, name: string): string | undefined {
  if (flags[name] === undefined) return undefined;
  const value = requireFlag(flags, name);
  if (value.trim() === '') throw new Error(`--${name} requires a non-empty value`);
  return value;
}

function attempt(root: string, flags: ReturnType<typeof parseFlags>): number {
  const loop = requireFlag(flags, 'loop');
  const pr = flags.pr === undefined ? null : Number(requireFlag(flags, 'pr'));
  if (pr !== null && !(Number.isInteger(pr) && pr > 0)) throw new Error('--pr must be a positive integer');
  let io: GitIo | undefined;
  try {
    io = gitIo(root, requireFlag(flags, 'base'), optionalFlag(flags, 'head') ?? 'HEAD');
    const { entry, reasons } = runAttempt(io, loop, { date: new Date().toISOString(), base: io.sha.base, commit: io.sha.head, pr });
    const file = ledgerPath(root, loop);
    const history = readText(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${history && !history.endsWith('\n') ? '\n' : ''}${JSON.stringify(entry)}\n`);
    console.log(JSON.stringify({ verdict: entry.verdict, before: entry.before, after: entry.after, delta: entry.delta, reasons, body_row: isKept(entry) ? bodyRow(entry) : null }));
    return entry.verdict === 'kept' ? 0 : 1;
  } finally {
    io?.dispose();
  }
}

function withdraw(root: string, flags: ReturnType<typeof parseFlags>): number {
  const loop = requireFlag(flags, 'loop');
  const io = gitIo(root, requireFlag(flags, 'base'), 'HEAD');
  const file = ledgerPath(root, loop);
  const relative = `${LEDGER_DIR}/${loop}.jsonl`;
  const text = readText(file);
  // A second call before the revert is committed would take back one more attempt than the reader undoes.
  if (text !== io.read('head', relative)) throw new Error(`${loop}: the ledger has uncommitted lines; revert the withdrawn commit and commit the ledger first`);
  const result = withdrawLastKept(io.read('base', relative), text, loop);
  if (!result) throw new Error(`${loop}: this branch added no kept attempt`);
  fs.writeFileSync(file, result.text);
  console.log(JSON.stringify({ withdrawn: result.entry.commit, body_row: bodyRow(result.entry) }));
  return 0;
}

function main([mode, ...argv]: string[]): number {
  try {
    const flags = parseFlags(argv);
    const known = { next: ['repo-root', 'campaign-dir'], attempt: ['loop', 'base', 'head', 'pr', 'repo-root'], withdraw: ['loop', 'base', 'repo-root'] }[mode ?? ''];
    if (!known) throw new Error(USAGE);
    const unknown = unknownFlagKeys(flags, known);
    if (unknown.length) throw new Error(`unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    const repoRoot = optionalFlag(flags, 'repo-root');
    const root = repoRoot !== undefined ? path.resolve(repoRoot) : process.cwd();
    if (mode === 'attempt') return attempt(root, flags);
    if (mode === 'withdraw') return withdraw(root, flags);
    const campaignDir = optionalFlag(flags, 'campaign-dir');
    return next(root, campaignDir !== undefined ? path.resolve(campaignDir) : path.join(root, '.blackhole'));
  } catch (error) {
    console.error(`improvement-loop: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
