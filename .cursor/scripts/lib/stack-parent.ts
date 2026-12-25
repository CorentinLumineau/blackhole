import path from 'node:path';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { parseCampaignWorkerBranch } from './campaign-branch.ts';
import { LANE_NAME, laneOfLabel } from './lane.ts';
import { headingSectionsOnce } from './markdown-headings.ts';
import type { OpenPrSnapshot } from './open-pr-snapshot.ts';
import { declaredTouchPaths } from './plan-touch-path-ssot-pairs.ts';
import { childBranchFor } from './stack-merge.ts';
import { chainTip as graphChainTip, effectiveParent, reachesNode, REGENERATED_PATHS, withoutRegenerated, type StackGraph } from './stack-overlap.ts';

// Dispatch-time stack-parent selection (queue-dag.md § Step 3b). A ready issue whose touch_paths
// overlap an issue that already has an open, unmerged PR is cut from that PR's branch instead of
// the target branch, so overlapping work forms a chain rather than independent siblings.

export type StackCandidate = {
  status?: string;
  pr?: number | null;
  touch_paths?: string[];
  labels?: string[];
  stacked_on?: number | null;
  /** External stack edge: the open PR number this issue's PR is based on, queue issue or not. */
  stacked_on_pr?: number | null;
  parent_branch?: string | null;
};

export type StackParentPick = {
  parent: number;
  parentBranch: string;
  parentPr: number;
  /** Pre-merge PR bodies use `Part of #N`; the retarget to the target branch switches to `Closes #N`. */
  issueLinkKeyword: 'Part of';
};

const CLOSED_STATUSES = new Set(['merged', 'closed']);

// A bracket is no wildcard: a plan names dynamic routes such as `app/[id]/page.tsx`. In a config it may also be a character
// class, and nothing tells the two apart, so a match by either reading counts: a wrong yes only delays an issue.
const WILDCARD = /[*?{]/;
const globMatches = (glob: string, file: string): boolean =>
  new Bun.Glob(glob).match(file) || (glob.includes('[') && new Bun.Glob(glob.replace(/[[\]]/g, '\\$&')).match(file));

const staticPrefix = (glob: string): string => {
  const cut = glob.search(WILDCARD);
  return (cut === -1 ? glob : glob.slice(0, cut)).replace(/\/+$/, '');
};

const hasWildcard = (glob: string): boolean => WILDCARD.test(glob);

/** Broad = a wildcard with at most one literal path segment before it (`**`, `*.md`, `src/**`). */
const isBroad = (glob: string): boolean =>
  hasWildcard(glob) && !staticPrefix(glob).includes('/');

/** The directories before the first wildcard, or before the file name. */
const literalDir = (glob: string): string => /^[^*?[{]*\//.exec(glob)?.[0].slice(0, -1) ?? '';
const contains = (dir: string, path: string): boolean => dir === '' || dir === path || path.startsWith(`${dir}/`);
const looksLikeFile = (path: string): boolean => /[^/]\.[^/.]+$/.test(path);

/**
 * Whether a declared path can reach a file that `glob` matches. It says yes when it cannot tell: a pattern or a directory
 * reaches the glob when the literal directories of either lie inside the other. A glob that names a directory means all of
 * it, and case is not looked at, since a disk may ignore it.
 */
export const mayTouch = (declared: string, pattern: string): boolean => {
  const clean = (name: string): string => path.posix.normalize(name).replace(/^\/+|\/+$/g, '').replace(/^\.$/, '').toLowerCase();
  const [file, glob] = [clean(declared), clean(pattern)];
  const zone = literalDir(glob);
  if (hasWildcard(file) || !looksLikeFile(file)) {
    const from = hasWildcard(file) ? literalDir(file) : file;
    return contains(from, zone) || contains(zone, from);
  }
  return [glob, `${glob}/**`].some((g) => globMatches(g, file)) || contains(file, zone);
};

/** A path that names one file, not a pattern or a directory. */
export const isFilePath = (declared: string): boolean => !hasWildcard(declared) && looksLikeFile(declared);

/** True when every path is one somebody narrowed: none is a config default (`default_touch_paths`) or broad, and there is at least one. */
export const narrowPaths = (paths: string[], defaults: string[] = []): boolean =>
  paths.length > 0 && paths.every((g) => !defaults.includes(g) && !isBroad(g));

const BRACE_GROUP = /\{([^{}]*,[^{}]*)\}/;
/** Brace groups multiply: past this many spellings a glob is not compared. */
const MAX_SPELLINGS = 256;

/** Every alternative of a glob's brace groups; null when there are too many to compare. */
const expandBraces = (glob: string): string[] | null => {
  const seen = new Set([glob]);
  // A Set's iteration also visits what is added during it.
  for (const spelling of seen) {
    const group = BRACE_GROUP.exec(spelling);
    if (!group) continue;
    for (const alt of group[1].split(',')) seen.add(spelling.slice(0, group.index) + alt + spelling.slice(group.index + group[0].length));
    if (seen.size > MAX_SPELLINGS) return null;
  }
  return [...seen].filter((s) => !BRACE_GROUP.test(s));
};

/** Whether one path segment can stand for both. Two patterns are apart only when their literal heads or tails differ. */
const segmentsMeet = (a: string, b: string): boolean => {
  if (a === b) return true;
  const [wa, wb] = [hasWildcard(a), hasWildcard(b)];
  if (!wa && !wb) return globMatches(a, b) || globMatches(b, a);
  if (!wa) return globMatches(b, a);
  if (!wb) return globMatches(a, b);
  const head = (s: string): string => s.slice(0, s.search(/[*?{[]/));
  const tail = (s: string): string => s.split(/[*?}\]]/).at(-1)!;
  return (head(a).startsWith(head(b)) || head(b).startsWith(head(a))) && (tail(a).endsWith(tail(b)) || tail(b).endsWith(tail(a)));
};

/** Whether two brace-free globs can reach one file. A path that ends first names a directory, so all of it. */
const pathsMeet = (a: string, b: string): boolean => {
  if (a === b) return true;
  // A pattern with no literal head reaches only a named file it matches; a bare `**` says nothing.
  if (staticPrefix(a) === '' || staticPrefix(b) === '') {
    const [root, other] = staticPrefix(a) === '' ? [a, b] : [b, a];
    return !hasWildcard(other) && root !== '**' && globMatches(root, other);
  }
  const [sa, sb] = [a, b].map((g) => g.replace(/^(\.\/)+|\/+$/g, '').split('/'));
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    if (sa[i] === '**' || sb[i] === '**') return true;
    if (!segmentsMeet(sa[i], sb[i])) return false;
  }
  return true;
};

/** Overlap between two glob lists, segment by segment; used only when no concrete files are known. */
export const touchPathsOverlap = (a: string[], b: string[]): boolean => {
  const [left, right] = [a.map(expandBraces), b.map(expandBraces)];
  // A glob too large to compare counts as overlapping: a wrong yes only delays an issue.
  if (left.includes(null) || right.includes(null)) return a.length > 0 && b.length > 0;
  const spellings = right.flat() as string[];
  return (left.flat() as string[]).some((ga) => spellings.some((gb) => pathsMeet(ga, gb)));
};

/** True when any of `globs` matches any concrete file path. A path without a wildcard may name a directory: it covers every file below it. */
export const globsMatchFiles = (globs: string[], files: string[]): boolean =>
  globs.some((g) => {
    if (!hasWildcard(g)) {
      const named = g.replace(/\/+$/, '');
      return files.some((f) => f === named || f.startsWith(`${named}/`) || (named.includes('[') && [named, `${named}/**`].some((n) => globMatches(n, f))));
    }
    return files.some((f) => globMatches(g, f));
  });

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

const AMENDMENT = /^- .*? — (widen|narrow) — `([^`]+)`/;

/** The text of the first section whose heading is exactly `name` (case-insensitive), or ''. */
const planSection = (plan: string, name: string): string =>
  headingSectionsOnce(plan, (h) => h.text.toLowerCase() === name, () => false).primary?.text ?? '';

/**
 * The plan's `package_root` frontmatter value as a repo-relative directory without leading `./` or
 * trailing `/`; '' when absent, null, empty or `.` (the paths are already repo-relative), and also
 * when it is not a plain repo-relative directory: absolute, holding a `..` segment, or containing
 * `<`, `|` or whitespace (an unfilled template placeholder).
 */
export const planPackageRoot = (plan: string): string => {
  const raw = parseFrontmatterFields(parseMdFrontmatter(plan).frontmatter).package_root ?? '';
  const value = raw.replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2').trim();
  if (value === 'null' || value === '~') return '';
  if (value.startsWith('/') || /[<|\s]/.test(value) || value.split('/').includes('..')) return '';
  return value.replace(/^(\.\/)+/, '').replace(/\/+$/, '').replace(/^\.$/, '');
};

/**
 * One plan path in repo-relative form: a leading `/` marks an explicit repo-root path (the slash is
 * dropped and the root is not joined); a path equal to or under `root` is kept; any other path is
 * joined to `root`. A leading `./` is ignored and the result is normalized; null when it
 * normalizes above the repo root (`..`), so no such path is ever matched.
 */
export const underRoot = (root: string, p: string): string | null => {
  const rel = p.replace(/^(\.\/)+/, '');
  const joined = p.startsWith('/')
    ? p.replace(/^\/+/, '')
    : root === '' || rel === root || rel.startsWith(`${root}/`)
      ? rel
      : `${root}/${rel}`;
  const out = path.posix.normalize(joined);
  return out === '..' || out.startsWith('../') ? null : out;
};

/**
 * A plan's effective Touch-Paths: the `declaredTouchPaths` of `## Touch-Paths`, plus each `widen` and
 * minus each `narrow` line under `## Scope Amendments` (plan-template.md), in order, deduplicated.
 * A plan whose `package_root` names a sub-package lists its paths relative to it; every path,
 * amendments included, is resolved by `underRoot` before the amendments apply, so a narrow written
 * package- or repo-relative removes the same entry.
 */
export const planTouchPaths = (plan: string): string[] => {
  const root = planPackageRoot(plan);
  const resolve = (p: string): string | null => underRoot(root, p);
  const paths = new Set(declaredTouchPaths(planSection(plan, 'touch-paths')).map(resolve));
  for (const line of planSection(plan, 'scope amendments').split('\n')) {
    const m = AMENDMENT.exec(line.trim());
    if (m?.[1] === 'widen') paths.add(resolve(m[2]));
    else if (m) paths.delete(resolve(m[2]));
  }
  paths.delete(null);
  return [...paths] as string[];
};

/**
 * Queue issues with `touch_paths` replaced by their plan's Touch-Paths wherever `readPlan` returns a
 * plan that declares some: a planned issue still carrying the config default globs would otherwise
 * match every open PR touching `src/**` or `scripts/**`.
 */
export const withPlanTouchPaths = (
  issues: Record<string, StackCandidate>,
  readPlan: (issue: number) => string | null,
): Record<string, StackCandidate> =>
  Object.fromEntries(
    Object.entries(issues).map(([k, v]) => {
      const plan = readPlan(Number(k));
      const paths = plan === null ? [] : planTouchPaths(plan);
      return [k, paths.length ? { ...v, touch_paths: paths } : v];
    }),
  );

/**
 * Scoped plan loader for `pickStackParent`: reads plan Touch-Paths only for `issue` itself
 * (when present and not already stacked) and open-PR candidate parents that lack non-empty
 * `parentFiles`. Skips merged, closed, non-PR, and file-backed open-PR entries completely.
 */
export const withDispatchPlanTouchPaths = (
  issues: Record<string, StackCandidate>,
  issue: number,
  readPlan: (issue: number) => string | null,
  parentFiles?: Record<string, string[]>,
): Record<string, StackCandidate> => {
  const targetKey = String(issue);
  const me = issues[targetKey];
  if (!me || me.stacked_on != null || me.stacked_on_pr != null) return issues;
  let out: Record<string, StackCandidate> | null = null;
  const applyPlan = (key: string, n: number, entry: StackCandidate): void => {
    const plan = readPlan(n);
    if (plan === null) return;
    const paths = planTouchPaths(plan);
    if (!paths.length) return;
    out ??= { ...issues };
    out[key] = { ...entry, touch_paths: paths };
  };
  applyPlan(targetKey, issue, me);
  for (const [key, entry] of Object.entries(issues)) {
    if (key === targetKey || !isOpenPr(entry) || parentFiles?.[key]?.length) continue;
    const n = Number(key);
    if (!Number.isInteger(n)) continue;
    applyPlan(key, n, entry);
  }
  return out ?? issues;
};

/** Narrowed paths only: each default member, regenerated file and broad/root-only glob is dropped individually. */
const knownPaths = (paths: string[] | undefined, defaults: string[] | undefined, buildOutput = false): string[] =>
  withoutRegenerated(paths ?? [], REGENERATED_PATHS, buildOutput).filter((g) => !defaults?.includes(g) && !isBroad(g));

/** Paths that may match concrete files: broad globs count here, as real files are evidence; prefixless and regenerated ones never do. */
const matchablePaths = (paths: string[] | undefined, defaults: string[] | undefined, buildOutput = false): string[] =>
  withoutRegenerated(paths ?? [], REGENERATED_PATHS, buildOutput).filter((g) => !defaults?.includes(g) && staticPrefix(g) !== '');

/** The open-PR issues of a queue as a stack graph: edges are `stacked_on`, nodes are issues with an open PR. */
const queueGraph = (issues: Record<string, StackCandidate>): StackGraph => ({
  nodes: () => Object.keys(issues).map(Number).filter((n) => isOpenPr(issues[String(n)])),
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

const isValidBranchRef = (ref: string | undefined | null): ref is string =>
  typeof ref === 'string' && ref !== '' && !ref.startsWith('-') && !/\s/.test(ref);

export { isValidBranchRef };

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
    if (!isOpenPr(issue)) continue;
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
  const mine = knownPaths(me.touch_paths, opts.defaultTouchPaths, opts.buildOutput);
  const matchable = matchablePaths(me.touch_paths, opts.defaultTouchPaths, opts.buildOutput);
  if (!matchable.length) return null;
  const roots = Object.entries(issues)
    .map(([k, v]) => ({ n: Number(k), v }))
    .filter(({ n, v }) => {
      if (n === issue || v.pr == null || CLOSED_STATUSES.has(v.status ?? '')) return false;
      const files = opts.parentFiles?.[String(n)];
      // A list holding only regenerated files filters to empty: a known no-overlap, not unknown.
      if (files?.length) {
        const exempt = new Set(opts.pureAdditions?.[String(n)]);
        return globsMatchFiles(matchable, withoutRegenerated(files, REGENERATED_PATHS, opts.buildOutput).filter((f) => !exempt.has(f)));
      }
      const theirs = knownPaths(v.touch_paths, opts.defaultTouchPaths, opts.buildOutput);
      return mine.length > 0 && theirs.length > 0 && touchPathsOverlap(mine, theirs);
    })
    .sort((x, y) => x.n - y.n);
  const root = roots[0];
  if (!root) return null;
  const parent = chainTip(issues, root.n);
  if (parent === issue || reachesNode(queueGraph(issues), parent, issue)) return null;
  return {
    parent,
    parentBranch: resolveParentBranch(parent, issues[String(parent)], opts.parentBranches),
    parentPr: issues[String(parent)]!.pr as number,
    issueLinkKeyword: 'Part of',
  };
};

export type StackStep = { issue: number; stackedOn: number | null };

export const isOpenPr = (v: StackCandidate | undefined): boolean =>
  !!v && v.pr != null && !CLOSED_STATUSES.has(v.status ?? '');

/**
 * Merge order of every open stacked PR chain. A stack is rooted at an open-PR issue whose parent is
 * absent or already merged/closed; children follow depth-first, lowest-numbered branch first (the
 * same tie-break `chainTip` uses). Roots with no open child are independent PRs and are omitted.
 */
export const stackMergeOrder = (issues: Record<string, StackCandidate>): StackStep[][] => {
  const open = Object.entries(issues)
    .filter(([, v]) => isOpenPr(v))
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
