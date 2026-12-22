#!/usr/bin/env bun
import path from 'node:path';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import { merge_stacks, readRecordedStackApi, type MergeStackMethod, type NativeStackRef } from './lib/native-stack.ts';
import { adapterSnapshotIo, buildOpenPrSnapshot } from './lib/open-pr-snapshot.ts';

// Bottom-only native stack merge-async transport for phase-loop.md merge step 4 (issue #1773).
// Exit 0 merged or sync advised (caller uses gh pr merge / PUT .../merge); 1 refused; 2 usage; 3 pending.

const METHODS = new Set<MergeStackMethod>(['squash', 'merge', 'rebase']);
const KNOWN_KEYS = ['repo-slug', 'pr', 'sha', 'merge-method', 'repo-root', 'fold'];

const usage = (reason?: string): never => {
  if (reason) console.error(`merge-stacks: ${reason}`);
  console.error(
    'Usage: bun run scripts/merge-stacks.ts merge --repo-slug <owner/repo> --pr <N> --sha <40-hex> --merge-method squash|merge|rebase [--repo-root <abs>] [--fold]\n' +
      'Prints merge_stacks result as JSON. Exit 0 merged or sync advised, 1 refused, 2 usage, 3 pending (never mark merged).',
  );
  return process.exit(2);
};

const hex40 = (value: string): string => {
  if (!/^[0-9a-f]{40}$/i.test(value)) throw new Error(`--sha must be 40 hex digits, got "${value}"`);
  return value;
};

const exitFor = (status: string): 0 | 1 | 3 => {
  if (status === 'refused') return 1;
  if (status === 'pending') return 3;
  return 0;
};

const main = async (argv: string[]): Promise<number> => {
  if (argv[0] !== 'merge') usage();
  const flags = parseFlags(argv.slice(1));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();
  let repo: string;
  let pr: number;
  let sha: string;
  let mergeMethod: MergeStackMethod;
  try {
    repo = requireFlag(flags, 'repo-slug');
    pr = Number(requireFlag(flags, 'pr'));
    sha = hex40(requireFlag(flags, 'sha'));
    mergeMethod = requireFlag(flags, 'merge-method') as MergeStackMethod;
  } catch (error) {
    return usage((error as Error).message);
  }
  if (!Number.isInteger(pr) || pr < 1 || !METHODS.has(mergeMethod)) return usage();

  const repoRoot = path.resolve(typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd());
  const campaignDir = path.join(repoRoot, '.blackhole');
  const stackApi = readRecordedStackApi(campaignDir);

  let nativeStack: NativeStackRef | null = null;
  if (stackApi === 'available') {
    const adapter = createForgeAdapter({ repo, forge: 'github' });
    const snapshot = await buildOpenPrSnapshot(
      adapterSnapshotIo(adapter, repoRoot, path.join(campaignDir, 'pr-files-cache.json'), stackApi),
    );
    if (snapshot.status !== 'ok') {
      console.error(`merge-stacks: could not read open PRs: ${snapshot.reason}`);
      return 3;
    }
    const member = snapshot.prs.find((p) => p.number === pr);
    if (!member) {
      console.error(`merge-stacks: PR #${pr} is not in the open-PR snapshot`);
      return 3;
    }
    nativeStack = member.nativeStack ?? null;
  }

  const result = merge_stacks({ repo, pr, sha, mergeMethod, nativeStack, fold: flags.fold === true });
  console.log(JSON.stringify(result));
  return exitFor(result.status);
};

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)).catch((err: Error) => {
    console.error(`merge-stacks: could not decide: ${err.message}`);
    return 3;
  }));
}