import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import {
  DEFAULT_EVALS_REL,
  buildLock,
  checkLock,
  lockPath,
  readLock,
  redeclare,
  serializeLock,
  staleFor,
} from './lib/eval/fixture-lock.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const USAGE =
  'Usage: bun run eval:lock <write|check|stale|redeclare> [--only <id>] [--changed <paths>] [--repo-root <dir>] [--evals-root <dir>]';
const STRING_FLAGS = ['only', 'changed', 'repo-root', 'evals-root'] as const;

function extractPositionals(argv: string[]): string[] {
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        i++;
      }
      continue;
    }
    positionals.push(arg);
  }
  return positionals;
}

export function runCli(argv: string[]): number {
  const cmd = argv[0];
  if (!cmd || !['write', 'check', 'stale', 'redeclare'].includes(cmd)) {
    console.error(USAGE);
    return 2;
  }
  const rest = argv.slice(1);
  const flags = parseFlags(rest);
  const unknown = unknownFlagKeys(flags, [...STRING_FLAGS]);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }
  for (const key of STRING_FLAGS) {
    if (key in flags) {
      const value = flags[key];
      if (typeof value !== 'string' || value.trim() === '') {
        console.error(`--${key} requires a non-empty value\n${USAGE}`);
        return 2;
      }
    }
  }
  const positionals = extractPositionals(rest);
  if (cmd !== 'redeclare' && positionals.length > 0) {
    console.error(`Unexpected positional argument(s): ${positionals.join(', ')}\n${USAGE}`);
    return 2;
  }
  const repoRoot = typeof flags['repo-root'] === 'string' ? path.resolve(flags['repo-root']) : REPO_ROOT;
  const evalsRoot =
    typeof flags['evals-root'] === 'string'
      ? path.resolve(flags['evals-root'])
      : path.join(repoRoot, DEFAULT_EVALS_REL);

  try {
    if (cmd === 'write') {
      const only = typeof flags.only === 'string' ? flags.only : undefined;
      const previous = only && fs.existsSync(lockPath(evalsRoot)) ? readLock(evalsRoot) : undefined;
      const lock = buildLock(repoRoot, evalsRoot, { only, previous });
      fs.writeFileSync(lockPath(evalsRoot), serializeLock(lock), 'utf-8');
      console.log(`lock written: ${lockPath(evalsRoot)} (${Object.keys(lock.fixtures).length} fixtures)`);
      return 0;
    }

    if (cmd === 'check') {
      const lock = readLock(evalsRoot);
      const res = checkLock(repoRoot, evalsRoot, lock);
      for (const [id, f] of Object.entries(res.fixtures)) {
        if (f.notReRecorded) console.log(`  ! ${id}: not re-recorded — run: bun run eval:record --only ${id}`);
      }
      if (res.ok) {
        console.log(`fixture lock fresh (${Object.keys(res.fixtures).length} fixtures)`);
        return 0;
      }
      for (const [id, f] of Object.entries(res.fixtures)) {
        if (f.ok) continue;
        const why = f.missing
          ? 'not in lock'
          : f.stale.length
            ? `stale inputs: ${f.stale.join(', ')}`
            : 'declared rows or assertions changed (redeclare)';
        console.error(`  ✗ ${id}: ${why}`);
      }
      for (const orphan of res.orphans) {
        console.error(`  ✗ ${orphan}: in lock but missing from disk`);
      }
      return 1;
    }

    if (cmd === 'stale') {
      const raw = typeof flags.changed === 'string' ? flags.changed : '';
      const changed = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (changed.length === 0) {
        console.error(`--changed requires comma-separated repo-relative paths\n${USAGE}`);
        return 2;
      }
      const { stale } = staleFor(readLock(evalsRoot), changed);
      for (const s of stale) console.log(`${s.id}: ${s.reasons.join(', ')}`);
      return stale.length > 0 ? 1 : 0;
    }

    // redeclare
    const hasOnly = typeof flags.only === 'string';
    if ((hasOnly && positionals.length > 0) || positionals.length > 1) {
      console.error(`redeclare accepts a single fixture id (either positional or via --only)\n${USAGE}`);
      return 2;
    }
    const id = hasOnly ? (flags.only as string) : positionals[0];
    if (!id || id.trim() === '') {
      console.error(`redeclare requires a fixture id\n${USAGE}`);
      return 2;
    }
    redeclare(repoRoot, evalsRoot, id);
    console.log(`redeclared ${id}`);
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
