import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';
import { ownsBuildOutput } from './lib/build/paths.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import { campaignSlug } from './lib/forge-adapter/pr-landing.ts';
import type { ForgeType } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { readRecordedStackApi } from './lib/native-stack.ts';
import { adapterSnapshotIo, buildOpenPrSnapshot, prBaseRevs, PR_REF_PREFIX, type OpenPrSnapshot } from './lib/open-pr-snapshot.ts';
import { recheckStack, snapshotParentFiles } from './lib/stack-lifecycle.ts';
import { prRefAtHead, pureAdditionFiles, verifiedPrMergeTree } from './lib/stack-overlap.ts';
import {
  isOwnedQueueBranch,
  pickStackParent,
  planTouchPaths,
  snapshotParentBranches,
  withDispatchPlanTouchPaths,
  type StackCandidate,
} from './lib/stack-parent.ts';

// CLI for queue-dag.md Step 3b and Step 0.4. Both modes read the same bounded open-PR snapshot
// (one fetch of the open PRs' heads, no per-PR API call).
//   --issue <N>  dispatch pick: prints the stack parent for one queue issue as JSON (`null` when none).
//   --pr <N>     re-check of an open campaign PR: prints the restack decision as JSON; exit 3 when
//                the snapshot could not be read in full, because "could not look" is not "no overlap".
// --repo-slug <owner/repo> and --repo-root <abs> locate the forge and the checkout; --forge defaults to github.
// --open-prs <path> reads a prebuilt OpenPrSnapshot JSON fixture instead of querying the forge.
// --parent-branches <json> overrides open PR head branches by parent issue ID in --issue mode.
// --plans-dir <abs> (default: `plans/` beside the queue file): in --issue mode, an issue whose
// `issue-<N>.md` (else `<N>.md`) plan declares Touch-Paths is matched on those paths, not its queue touch_paths;
// a plan `package_root` frontmatter joins sub-package-relative paths to that root.
//   --plan-touch-paths <N>  prints that plan's effective Touch-Paths as JSON (`null` when none), the
//                           value phase-plan.md writes into the queue entry's touch_paths.
const flags = parseFlags(process.argv.slice(2));
const queuePath = requireFlag(flags, 'queue');
const queue = readJsonFile(queuePath, queuePath) as { issues?: Record<string, StackCandidate> };
const issues = queue.issues ?? {};

// --parent-files: JSON {"<parent issue>": ["changed/file", ...]}, replaces the snapshot's file lists; with no
// snapshot read it gives no append-only exemption (`pureAdditions`);
// --default-touch-paths: JSON array; default: `default_touch_paths` of the config.json beside the queue.
const jsonFlag = (name: string): unknown => {
  const v = flags[name];
  return typeof v === 'string' ? JSON.parse(v) : undefined;
};

const defaultTouchPaths = (): string[] | undefined => {
  const explicit = jsonFlag('default-touch-paths') as string[] | undefined;
  if (explicit !== undefined) return explicit;
  const configPath = path.join(path.dirname(queuePath), 'config.json');
  if (!existsSync(configPath)) return undefined;
  const value = (readJsonFile(configPath, configPath) as { default_touch_paths?: unknown }).default_touch_paths;
  return Array.isArray(value) ? (value as string[]) : undefined;
};

const plansDir = typeof flags['plans-dir'] === 'string' ? flags['plans-dir'] : path.join(path.dirname(queuePath), 'plans');
const readPlan = (n: number): string | null => {
  const file = [`issue-${n}.md`, `${n}.md`].map((name) => path.join(plansDir, name)).find((f) => existsSync(f));
  return file === undefined ? null : readFileSync(file, 'utf8');
};

const repoRoot = path.resolve(typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd());

const buildOutput = ownsBuildOutput(repoRoot);

const readSnapshot = async (): Promise<OpenPrSnapshot> => {
  const forge = (typeof flags.forge === 'string' ? flags.forge : 'github') as ForgeType;
  const adapter = createForgeAdapter({ repo: campaignSlug(forge, requireFlag(flags, 'repo-slug'), { queue: queuePath, checkout: repoRoot }), forge, checkout: repoRoot });
  return buildOpenPrSnapshot(
    adapterSnapshotIo(adapter, repoRoot, path.join(repoRoot, '.blackhole', 'pr-files-cache.json'), readRecordedStackApi(path.join(repoRoot, '.blackhole'))),
  );
};

const readSnapshotFile = (file: string): OpenPrSnapshot => {
  try {
    const parsed = readJsonFile(file, file) as OpenPrSnapshot;
    if (parsed?.status === 'ok' && Array.isArray(parsed.prs)) return parsed;
    if (parsed?.status === 'unknown') return parsed;
    return { status: 'unknown', reason: `${file} is not a readable open-PR snapshot` };
  } catch (err) {
    return { status: 'unknown', reason: `${file} could not be read: ${err instanceof Error ? err.message : String(err)}` };
  }
};

const snapshotForRun = async (): Promise<OpenPrSnapshot> =>
  typeof flags['open-prs'] === 'string' ? readSnapshotFile(flags['open-prs']) : readSnapshot();

const recheck = async (pr: number): Promise<number> => {
  if (typeof flags['open-prs'] !== 'string') requireFlag(flags, 'repo-slug');
  const snapshot = await snapshotForRun().catch(
    (err: unknown): OpenPrSnapshot => ({ status: 'unknown', reason: err instanceof Error ? err.message : String(err) }),
  );
  const baseRevsOf = prBaseRevs(snapshot);
  const decision = recheckStack(pr, snapshot, {
    isOwned: (branch) => isOwnedQueueBranch(branch, issues),
    conflicts: (me, other) =>
      verifiedPrMergeTree(git, PR_REF_PREFIX, me, other, baseRevsOf, buildOutput),
    buildOutput,
  });
  console.log(JSON.stringify(decision));
  return decision.action === 'unknown' ? 3 : 0;
};

const git = (args: string[]) => {
  const r = Bun.spawnSync(['git', ...args], { cwd: repoRoot });
  return { code: r.exitCode ?? 1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
};

const targetBranch = (): string => {
  const configPath = path.join(path.dirname(queuePath), 'config.json');
  const value = existsSync(configPath) ? (readJsonFile(configPath, configPath) as { target_branch?: unknown }).target_branch : undefined;
  return typeof value === 'string' && value !== '' ? value : 'main';
};

/**
 * Per parent issue, the append-only files its PR only adds rows to; read from the PR ref in the repo-root checkout.
 * A parent whose ref is not at the snapshot's head, or that no snapshot was read for, has none: the pick stacks on it.
 */
const pureAdditions = (parentFiles: Record<string, string[]>, snapshot: OpenPrSnapshot | null): Record<string, string[]> => {
  const base = `origin/${targetBranch()}`;
  const openPrs = new Map(snapshot?.status === 'ok' ? snapshot.prs.map((p) => [p.number, p]) : []);
  const out: Record<string, string[]> = {};
  for (const [id, files] of Object.entries(parentFiles)) {
    const pr = openPrs.get(issues[id]?.pr ?? -1);
    const pure = pr && prRefAtHead(git, PR_REF_PREFIX, pr) ? pureAdditionFiles(git, base, `${PR_REF_PREFIX}${pr.number}`, files) : [];
    if (pure.length) out[id] = pure;
  }
  return out;
};

const dispatch = async (issue: number): Promise<number> => {
  let parentFiles = jsonFlag('parent-files') as Record<string, string[]> | undefined;
  let parentBranches = jsonFlag('parent-branches') as Record<string, string> | undefined;
  const hasSnapshotSource = typeof flags['open-prs'] === 'string' || flags['repo-slug'] !== undefined;
  let snapshot: OpenPrSnapshot | null = null;
  if (hasSnapshotSource && (parentFiles === undefined || parentBranches === undefined)) {
    snapshot = await snapshotForRun();
    if (parentFiles === undefined) parentFiles = snapshotParentFiles(issues, snapshot);
    if (parentBranches === undefined) parentBranches = snapshotParentBranches(issues, snapshot);
  }
  const planned = withDispatchPlanTouchPaths(issues, issue, readPlan, parentFiles);
  // No snapshot and no --parent-files: every open PR's files are unknown, so declared touch_paths decide.
  console.log(
    JSON.stringify(
      pickStackParent(planned, issue, {
        parentFiles: parentFiles ?? {},
        parentBranches,
        pureAdditions: pureAdditions(parentFiles ?? {}, snapshot),
        defaultTouchPaths: defaultTouchPaths(),
        buildOutput,
      }),
    ),
  );
  return 0;
};

const printPlanTouchPaths = (issue: number): number => {
  const plan = readPlan(issue);
  const paths = plan === null ? [] : planTouchPaths(plan);
  console.log(JSON.stringify(paths.length ? paths : null));
  return 0;
};

const pr = flags.pr;
const planIssue = flags['plan-touch-paths'];
process.exit(
  typeof pr === 'string'
    ? await recheck(Number(pr))
    : typeof planIssue === 'string'
      ? printPlanTouchPaths(Number(planIssue))
      : await dispatch(Number(requireFlag(flags, 'issue'))),
);
