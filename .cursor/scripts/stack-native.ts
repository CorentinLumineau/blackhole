#!/usr/bin/env bun
import path from 'node:path';
import { parseFlags, requireFlag, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { guardCheckout } from './lib/boundary.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import { applyNativeStack, decideNativeStack, parentFromSnapshot, readRecordedStackApi, useNativeStack, type ApplyResult } from './lib/native-stack.ts';
import { adapterSnapshotIo, buildOpenPrSnapshot } from './lib/open-pr-snapshot.ts';

// CLI for queue-dag.md Step 3b, run once the child PR of a stacked PR is open. Prints the
// ApplyResult as JSON and exits 0 for every outcome, `manual` included: a `manual` result leaves the
// base-branch stack the child was opened on exactly as it is. It writes no campaign state.
// The stack API status is the one `run-context.json` records under <repo-root>/.blackhole.
const KNOWN_KEYS = ['repo-slug', 'child-pr', 'parent-pr', 'target-branch', 'repo-root'];

const usage = (reason?: string): never => {
  if (reason) console.error(`stack-native: ${reason}`);
  console.error(
    'Usage: bun run scripts/stack-native.ts --repo-slug <owner/repo> --child-pr <N> --parent-pr <N> --target-branch <name> [--repo-root <abs>]\n' +
      'Prints the ApplyResult as JSON; exit 0 for every outcome, 2 usage.',
  );
  return process.exit(2);
};

const manual = (reason: string): ApplyResult => ({ action: 'manual', reason, attempts: 0 });

const positiveInt = (flags: Flags, name: string): number => {
  const value = requireFlag(flags, name);
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer, got "${value}"`);
  return n;
};

const run = async (argv: string[]): Promise<ApplyResult> => {
  const flags = parseFlags(argv);
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();
  let repo: string, targetBranch: string, childPr: number, parentPr: number;
  try {
    repo = requireFlag(flags, 'repo-slug');
    targetBranch = requireFlag(flags, 'target-branch');
    childPr = positiveInt(flags, 'child-pr');
    parentPr = positiveInt(flags, 'parent-pr');
  } catch (error) {
    return usage((error as Error).message);
  }
  const repoRoot = path.resolve(typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd());
  const campaignDir = path.join(repoRoot, '.blackhole');
  const status = readRecordedStackApi(campaignDir);
  const stackApi = { status, reason: null };
  // Decided before any read: a repo whose stack API is not `available` makes no REST call at all.
  if (!useNativeStack(stackApi)) return manual(`stack API is not available (${status})`);
  guardCheckout(repoRoot, { forge: 'github', repo });
  const adapter = createForgeAdapter({ repo, forge: 'github' });
  const snapshot = await buildOpenPrSnapshot(adapterSnapshotIo(adapter, repoRoot, path.join(campaignDir, 'pr-files-cache.json'), status));
  if (snapshot.status !== 'ok') return manual(`open PR snapshot unknown: ${snapshot.reason}`);
  const child = snapshot.prs.find((p) => p.number === childPr);
  const decision = decideNativeStack({
    stackApi,
    repo,
    targetBranch,
    child: { pr: childPr, headRepo: !child || child.isFork ? null : repo },
    parent: parentFromSnapshot(snapshot, repo, parentPr),
  });
  return applyNativeStack(decision, { repo, parentPr, childPr });
};

if (import.meta.main) {
  const result = await run(process.argv.slice(2)).catch((err: Error) => manual(`native stack read failed: ${err.message}`));
  console.log(JSON.stringify(result));
}
