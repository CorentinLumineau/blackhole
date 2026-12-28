#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { gitIo } from './lib/improvement-loop/git-io.ts';
import { verifyImprovementLoops } from './lib/improvement-loop/verify.ts';

// Usage: bun run scripts/improvement-loop-verify.ts --base <rev> --head <rev> [--repo-root <dir>] [--body-file <pr-body.md>]
// Re-measures every improvement the change claims (kept lines added to `.blackhole/metrics/*.jsonl`) on
// the merge-base and on the head, each in its own clean worktree, and prints one JSON result.
// Contract: src/references/improvement-loop.md. Exit 0 when every claim holds or none is made, 1 when
// one does not, 2 on a usage or git error. It runs the head's code, as any CI test does: give it no secrets.
const USAGE = 'usage: improvement-loop-verify.ts --base <rev> --head <rev> [--repo-root <dir>] [--body-file <pr-body.md>]';

function main(argv: string[]): number {
  let io: ReturnType<typeof gitIo> | undefined;
  try {
    const flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['base', 'head', 'repo-root', 'body-file']);
    if (unknown.length) throw new Error(`unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    const [base, head] = [requireFlag(flags, 'base'), requireFlag(flags, 'head')];
    const body = flags['body-file'] === undefined ? null : fs.readFileSync(requireFlag(flags, 'body-file'), 'utf8');
    let repoRoot = process.cwd();
    if (flags['repo-root'] !== undefined) {
      const value = requireFlag(flags, 'repo-root');
      if (value.trim() === '') throw new Error('--repo-root requires a non-empty value');
      repoRoot = path.resolve(value);
    }
    io = gitIo(repoRoot, base, head);
    const result = verifyImprovementLoops(io, body);
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(`improvement-loop-verify: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  } finally {
    io?.dispose();
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
