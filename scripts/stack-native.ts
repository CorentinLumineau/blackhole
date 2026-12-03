import path from 'node:path';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import { applyNativeStack, decideNativeStack, useNativeStack, type ApplyResult, type NativeStackParent, type StackApiStatus } from './lib/native-stack.ts';
import { adapterSnapshotIo, buildOpenPrSnapshot, type OpenPrSnapshot } from './lib/open-pr-snapshot.ts';

// CLI for queue-dag.md Step 3b, run once the child PR of a stacked PR is open. Prints the
// ApplyResult as JSON and exits 0 for every outcome, `manual` included: a `manual` result leaves the
// base-branch stack the child was opened on exactly as it is. It writes no campaign state.
//   --repo-slug <owner/repo>  --child-pr <N>  --parent-pr <N>  --target-branch <name>
//   --stack-api <available|unavailable|unknown>  the status `run-context.json` records
//   --repo-root <abs>  checkout for the snapshot's cache and git fetch (default: cwd)
const flags = parseFlags(process.argv.slice(2));

const manual = (reason: string): ApplyResult => ({ action: 'manual', reason, attempts: 0 });

const parentFromSnapshot = (snapshot: OpenPrSnapshot & { status: 'ok' }, repo: string, parentPr: number): NativeStackParent | null => {
  const parent = snapshot.prs.find((p) => p.number === parentPr);
  if (!parent) return null;
  const ref = parent.nativeStack;
  const bottom = ref ? snapshot.prs.find((p) => p.number === ref.bottom) : undefined;
  return {
    pr: parent.number,
    headRepo: parent.isFork ? null : repo,
    baseRef: parent.baseRefName,
    headRef: parent.headRefName,
    nativeStack: ref ? { number: ref.number, position: ref.unsupported || !bottom ? 0 : ref.position, size: ref.unsupported || !bottom ? 0 : ref.size, base: bottom?.baseRefName ?? '' } : null,
    openChildren: snapshot.prs.filter((p) => p.baseRefName === parent.headRefName).map((p) => p.number),
  };
};

// Read before `run`, so a missing flag is a usage error and never swallowed into a `manual` result.
const repo = requireFlag(flags, 'repo-slug');
const childPr = Number(requireFlag(flags, 'child-pr'));
const parentPr = Number(requireFlag(flags, 'parent-pr'));
const targetBranch = requireFlag(flags, 'target-branch');
const status = requireFlag(flags, 'stack-api') as StackApiStatus;

const run = async (): Promise<ApplyResult> => {
  const stackApi = { status, reason: null };
  // Decided before any read: a repo whose stack API is not `available` makes no REST call at all.
  if (!useNativeStack(stackApi)) return manual(`stack API is not available (${status})`);
  const repoRoot = path.resolve(typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd());
  const adapter = createForgeAdapter({ repo, forge: 'github' });
  const snapshot = await buildOpenPrSnapshot(adapterSnapshotIo(adapter, repoRoot, path.join(repoRoot, '.blackhole', 'pr-files-cache.json'), status));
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

const result = await run().catch((err: Error) => manual(`native stack read failed: ${err.message}`));
console.log(JSON.stringify(result));
