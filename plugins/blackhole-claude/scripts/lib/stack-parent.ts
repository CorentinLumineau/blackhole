import { parseCampaignWorkerBranch } from './campaign-branch.ts';
import { isSameRepoKey } from './campaign-status/queue.ts';
import { LANE_NAME, laneOfLabel } from './lane.ts';
import type { OpenPrSnapshot } from './open-pr-snapshot.ts';
import {
  isOpenPr,
  planPackageRoot,
  planTouchPaths,
  underRoot,
  withDispatchPlanTouchPaths,
  withPlanTouchPaths,
  type StackCandidate,
} from './plan-touch-paths.ts';
import { childBranchFor } from './stack-merge.ts';
import {
  chainTip as graphChainTip,
  effectiveParent,
  reachesNode,
  REGENERATED_PATHS,
  withoutRegenerated,
  type StackGraph,
} from './stack-overlap.ts';
import {
  globsMatchFiles,
  isBroad,
  isFilePath,
  mayTouch,
  narrowPaths,
  staticPrefix,
  touchPathsOverlap,
} from './touch-path-glob.ts';

// Dispatch-time stack-parent selection (queue-dag.md § Step 3b). A ready issue whose touch_paths
// overlap an issue that already has an open, unmerged PR is cut from that PR's branch instead of
// the target branch, so overlapping work forms a chain rather than independent siblings.

export {
  globsMatchFiles,
  isFilePath,
  isOpenPr,
  mayTouch,
  narrowPaths,
  planPackageRoot,
  planTouchPaths,
  touchPathsOverlap,
  underRoot,
  withDispatchPlanTouchPaths,
  withPlanTouchPaths,
  type StackCandidate,
};

export type StackParentPick = {
  parent: number;
  parentBranch: string;
  parentPr: number;
  /** Pre-merge PR bodies use `Part of #N`; the retarget to the target branch switches to `Closes #N`. */
  issueLinkKeyword: 'Part of';
};

export type StackParentOptions = {
  /** Config `default_touch_paths`: each member is the unnarrowed default, i.e. unknown. */
  defaultTouchPaths?: string[];
  /**
   * Parent issue -> files its open PR actually changes. A non-empty list is matched as concrete
   * files; an empty or absent list is unknown (not "no overlap") and falls back to the parent's
   * narrowed touch_paths.
   */
  parentFiles?: Record<string, string[]>;
  /**
   * Parent issue -> `APPEND_ONLY_PATHS` files its open PR only adds rows to (`pureAdditionFiles`).
   * Those files are not an overlap with that parent: two PRs adding rows to the same index merge
   * clean. Absent or unlisted means unknown, so the file still counts.
   */
  pureAdditions?: Record<string, string[]>;
  /** Parent issue -> open PR `headRefName` (e.g. `antigravity/issue-2065`), overriding lane/default fallback. */
  parentBranches?: Record<string, string>;
  /** True in the repo that owns the build (`ownsBuildOutput`): build-output trees are then no overlap. */
  buildOutput?: boolean;
};

/** Narrowed paths only: each default member, regenerated file and broad/root-only glob is dropped individually. */
export const knownPaths = (paths: string[] | undefined, defaults: string[] | undefined, buildOutput = false): string[] =>
  withoutRegenerated(paths ?? [], REGENERATED_PATHS, buildOutput).filter((g) => !defaults?.includes(g) && !isBroad(g));

/** Paths that may match concrete files: broad globs count here, as real files are evidence; prefixless and regenerated ones never do. */
const matchablePaths = (paths: string[] | undefined, defaults: string[] | undefined, buildOutput = false): string[] =>
  withoutRegenerated(paths ?? [], REGENERATED_PATHS, buildOutput).filter((g) => !defaults?.includes(g) && staticPrefix(g) !== '');

/** The open-PR issues of a queue as a stack graph: edges are `stacked_on`, nodes are issues with an open PR. */
const queueGraph = (issues: Record<string, StackCandidate>): StackGraph => ({
  nodes: () => Object.keys(issues).filter(isSameRepoKey).map(Number).filter((n) => isOpenPr(issues[String(n)])),
  has: (n) => issues[String(n)] !== undefined,
  parentOf: (n) => {
    const v = issues[String(n)];
    return v === undefined ? undefined : effectiveParent(issues, v);
  },
});

const chainTip = (issues: Record<string, StackCandidate>, root: number): number => graphChainTip(queueGraph(issues), root);

/** Unique valid campaign lane from `labels` (`in-progress:*` / `agent:*`), or null when zero or ambiguous. */
export const uniqueLaneFromLabels = (labels: readonly string[] | undefined): string | null => {
  if (!labels?.length) return null;
  const lanes = new Set(
    labels.map(laneOfLabel).filter((l): l is string => l !== null && LANE_NAME.test(l)),
  );
  return lanes.size === 1 ? [...lanes][0] : null;
};

export const isValidBranchRef = (ref: string | undefined | null): ref is string =>
  typeof ref === 'string' && ref !== '' && !ref.startsWith('-') && !/\s/.test(ref);

const resolveParentBranch = (
  parent: number,
  entry: StackCandidate | undefined,
  parentBranches: Record<string, string> | undefined,
): string => {
  const explicit = parentBranches?.[String(parent)];
  if (isValidBranchRef(explicit)) return explicit;
  return childBranchFor(parent, uniqueLaneFromLabels(entry?.labels));
};

/** Head branch names of each open queue issue's PR, read from the open-PR snapshot. */
export const snapshotParentBranches = (
  issues: Record<string, StackCandidate>,
  snapshot: OpenPrSnapshot,
): Record<string, string> => {
  if (snapshot.status !== 'ok') return {};
  const byPr = new Map(snapshot.prs.map((p) => [p.number, p.headRefName]));
  const out: Record<string, string> = {};
  for (const [id, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(id) || !isOpenPr(issue)) continue;
    const headRefName = byPr.get(issue.pr as number);
    if (isValidBranchRef(headRefName)) out[id] = headRefName;
  }
  return out;
};

/** True when `branch` is a `<lane>/issue-<N>[-<slug>]` campaign worker branch whose issue exists in `issues`. */
export const isOwnedQueueBranch = (branch: string, issues: Record<string, StackCandidate>): boolean => {
  const parsed = parseCampaignWorkerBranch(branch);
  return parsed !== null && Object.hasOwn(issues, String(parsed.issue));
};

const candidateOverlaps = (
  n: number,
  candidate: StackCandidate,
  mine: string[],
  matchable: string[],
  opts: StackParentOptions,
): boolean => {
  const files = opts.parentFiles?.[String(n)];
  // A list holding only regenerated files filters to empty: a known no-overlap, not unknown.
  if (files?.length) {
    const exempt = new Set(opts.pureAdditions?.[String(n)]);
    const effective = withoutRegenerated(files, REGENERATED_PATHS, opts.buildOutput).filter((f) => !exempt.has(f));
    return globsMatchFiles(matchable, effective);
  }
  const theirs = knownPaths(candidate.touch_paths, opts.defaultTouchPaths, opts.buildOutput);
  return mine.length > 0 && theirs.length > 0 && touchPathsOverlap(mine, theirs);
};

const findOverlapRoot = (
  issues: Record<string, StackCandidate>,
  issue: number,
  mine: string[],
  matchable: string[],
  opts: StackParentOptions,
): number | null => {
  const roots = Object.entries(issues)
    .filter(([k]) => isSameRepoKey(k))
    .map(([k, v]) => ({ n: Number(k), v }))
    .filter(({ n, v }) => n !== issue && isOpenPr(v) && candidateOverlaps(n, v, mine, matchable, opts))
    .sort((x, y) => x.n - y.n);
  return roots[0]?.n ?? null;
};

/**
 * Parent for `issue`: among other open-PR issues whose changed files (`parentFiles`) or narrowed
 * touch_paths overlap, the lowest-numbered is the chain root and the parent is that chain's tip, so
 * a third overlapping issue extends the stack instead of forking from its root. Returns null when
 * nothing overlaps, `issue` already has a stack edge, the edge would close a cycle, or the paths
 * are unknown (defaults / root-only globs never trigger stacking on their own).
 */
export const pickStackParent = (
  issues: Record<string, StackCandidate>,
  issue: number,
  opts: StackParentOptions = {},
): StackParentPick | null => {
  const me = issues[String(issue)];
  if (!me || me.stacked_on != null || me.stacked_on_pr != null) return null;
  const matchable = matchablePaths(me.touch_paths, opts.defaultTouchPaths, opts.buildOutput);
  if (!matchable.length) return null;
  const mine = knownPaths(me.touch_paths, opts.defaultTouchPaths, opts.buildOutput);
  const root = findOverlapRoot(issues, issue, mine, matchable, opts);
  if (root === null) return null;
  const parent = chainTip(issues, root);
  if (parent === issue || reachesNode(queueGraph(issues), parent, issue)) return null;
  return {
    parent,
    parentBranch: resolveParentBranch(parent, issues[String(parent)], opts.parentBranches),
    parentPr: issues[String(parent)]!.pr as number,
    issueLinkKeyword: 'Part of',
  };
};

export type StackStep = { issue: number; stackedOn: number | null };

/**
 * Merge order of every open stacked PR chain. A stack is rooted at an open-PR issue whose parent is
 * absent or already merged/closed; children follow depth-first, lowest-numbered branch first (the
 * same tie-break `chainTip` uses). Roots with no open child are independent PRs and are omitted.
 */
export const stackMergeOrder = (issues: Record<string, StackCandidate>): StackStep[][] => {
  const open = Object.entries(issues)
    .filter(([k, v]) => isSameRepoKey(k) && isOpenPr(v))
    .map(([k, v]) => ({ n: Number(k), parent: effectiveParent(issues, v) }))
    .sort((a, b) => a.n - b.n);
  const openSet = new Set(open.map((o) => o.n));
  const childrenOf = (p: number) => open.filter((o) => o.parent === p).map((o) => o.n);
  const stacks: StackStep[][] = [];
  for (const root of open.filter((o) => o.parent == null || !openSet.has(o.parent))) {
    const steps: StackStep[] = [];
    const seen = new Set<number>();
    const walk = (n: number, parent: number | null): void => {
      if (seen.has(n)) return;
      seen.add(n);
      steps.push({ issue: n, stackedOn: parent });
      for (const c of childrenOf(n)) walk(c, n);
    };
    walk(root.n, null);
    if (steps.length > 1) stacks.push(steps);
  }
  return stacks;
};

/** One line per stack: `merge #A, then #B (stacked on #A), then #C (stacked on #B)`. */
export const formatStackMergeOrder = (stack: StackStep[]): string =>
  stack
    .map((s, i) => {
      const base = i === 0 ? `merge #${s.issue}` : `then #${s.issue}`;
      return s.stackedOn == null ? base : `${base} (stacked on #${s.stackedOn})`;
    })
    .join(', ');
