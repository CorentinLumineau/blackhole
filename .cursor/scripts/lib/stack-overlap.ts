import { isGeneratedBuildPath } from './build/paths.ts';
import { isSameRepoKey } from './campaign-status/queue.ts';
import { GENERATED_DOC_INDEX_PATHS } from './doc-index-generate.ts';
import type { GitResult, OpenPrSnapshot, SnapshotPr } from './open-pr-snapshot.ts';
import { guardNativeMember } from './native-member-guard.ts';

// Stack-parent selection over the forge's PR graph (ADR-051). Pure: the snapshot and the
// merge-tree decider are inputs. A shared changed file is only a prefilter; two PRs are stacked
// only when `git merge-tree` of their heads reports a real conflict (owner decision D1).

/** Longest stack the campaign builds. A constant, not a config key: a key is the start of an opt-out. */
export const STACK_DEPTH_CAP = 4;

/**
 * Files that are never a stack overlap (ADR-055): each is regenerated wholesale from the merged
 * tree, and a blocking verify check fails when it is stale, so a conflict confined to them is
 * resolved by regenerating, never by ordering the PRs. A constant, like `STACK_DEPTH_CAP`.
 */
export const REGENERATED_PATHS: ReadonlySet<string> = new Set(GENERATED_DOC_INDEX_PATHS);

/**
 * Row tables whose conflict is not a stack overlap while both PRs only add rows
 * (ADR-055 amendments). Unlike `REGENERATED_PATHS` no tool regenerates them, so the exemption
 * is conditional: it holds only when neither side removed or edited a row (`onlyAddsLines`).
 */
export const APPEND_ONLY_PATHS: ReadonlySet<string> = new Set(['documentation/decisions/INDEX.md', 'documentation/reference/decision-log.md']);

/**
 * `files` minus the exact members of `regenerated` and, when `buildOutput` holds, every path in a
 * committed build-output tree (ADR-055 amendment: those are rebuilt from `src/`, so a conflict
 * confined to them is resolved by `bun run build`, never by ordering the PRs); the one filter every
 * overlap site applies. `buildOutput` is true only in the repo that owns the build (`ownsBuildOutput`);
 * it defaults to false, so a consumer repo's hand-written trees stay overlaps.
 */
export const withoutRegenerated = (
  files: readonly string[],
  regenerated: ReadonlySet<string> = REGENERATED_PATHS,
  buildOutput = false,
): string[] => files.filter((f) => !regenerated.has(f) && !(buildOutput && isGeneratedBuildPath(f)));

export type ConflictVerdict = 'conflict' | 'clean' | 'unknown';

// ---- graph helpers over a parent-edge function, shared with the queue-based dispatch pick ----

export type StackGraph = {
  nodes(): Iterable<number>;
  has(node: number): boolean;
  /** The node this one is based on, or null/undefined for a root. */
  parentOf(node: number): number | null | undefined;
};

/** True when walking parent edges from `from` reaches `target`; a loop in the data ends the walk. */
export const reachesNode = (graph: StackGraph, from: number, target: number): boolean => {
  const seen = new Set<number>();
  for (let cur: number | null | undefined = from; cur != null && !seen.has(cur); cur = graph.parentOf(cur)) {
    if (cur === target) return true;
    seen.add(cur);
  }
  return false;
};

/** Depth of `node` in its chain: a root is 1. A loop in the data stops counting where it repeats. */
export const chainDepth = (graph: StackGraph, node: number): number => {
  const seen = new Set<number>();
  let depth = 0;
  for (let cur: number | null | undefined = node; cur != null && !seen.has(cur) && graph.has(cur); cur = graph.parentOf(cur)) {
    seen.add(cur);
    depth++;
  }
  return depth;
};

/**
 * Deepest descendant of `root` outside `exclude`, following child edges downward; the lowest number
 * breaks ties. With `prefer`, the walk first descends toward the preferred nodes (lowest-numbered
 * child that is, or leads to, one) and only then extends to the deepest tip below where it stopped,
 * so the result lies inside the branch holding them instead of in an unrelated sibling branch.
 */
export const chainTip = (
  graph: StackGraph,
  root: number,
  exclude: ReadonlySet<number> = new Set(),
  prefer: ReadonlySet<number> = new Set(),
): number => {
  const all = [...graph.nodes()];
  const childrenOf = (n: number, seen: ReadonlySet<number>): number[] =>
    all.filter((c) => graph.parentOf(c) === n && !seen.has(c) && !exclude.has(c)).sort((x, y) => x - y);

  const visited = new Set<number>([root]);
  let start = root;
  for (;;) {
    const next = childrenOf(start, visited).find((c) => [...prefer].some((p) => reachesNode(graph, p, c)));
    if (next === undefined) break;
    visited.add(next);
    start = next;
  }

  const deepest = (node: number, seen: ReadonlySet<number>): { tip: number; depth: number } => {
    let best = { tip: node, depth: 0 };
    for (const c of childrenOf(node, seen)) {
      const sub = deepest(c, new Set([...seen, c]));
      if (sub.depth + 1 > best.depth) best = { tip: sub.tip, depth: sub.depth + 1 };
    }
    return best;
  };
  return deepest(start, visited).tip;
};

// ---- merge-tree decider ----

/**
 * `git merge-tree --write-tree` of two revisions. Exit 0 merges clean. Exit 1 means conflicts only
 * when stdout opens with the result tree id: git also exits 1 for a revision it cannot resolve, and
 * an old git without `--write-tree` fails another way. Neither of those is ever read as clean.
 * A conflict is clean only when its conflicted-path list (the lines after the tree id, up to the
 * first blank line) is non-empty and every path is in `regenerated`, or in `appendOnly` with both
 * sides only adding lines to it; an empty list stays a conflict. `buildOutput` as in `withoutRegenerated`.
 * `touched` (the files both PRs changed) drops conflicts on any other path: those come from a stale
 * base, not from the pair. It is widened with the rename sources and targets of both sides, since a
 * rename-vs-edit or rename-vs-rename conflict is reported under the source path, which a new-names
 * file list never carries; when that rename probe fails nothing is dropped. Omitted, every
 * conflicted path counts. `ownBases` as in `onlyAddsLines`; a caller that compares two PRs passes it.
 */
export const mergeTreeVerdict = (
  git: (args: string[]) => GitResult,
  a: string,
  b: string,
  regenerated: ReadonlySet<string> = REGENERATED_PATHS,
  appendOnly: ReadonlySet<string> = APPEND_ONLY_PATHS,
  buildOutput = false,
  touched?: ReadonlySet<string>,
  ownBases?: readonly [readonly string[], readonly string[]],
): ConflictVerdict => {
  const r = git(['merge-tree', '--write-tree', '--no-messages', '--name-only', a, b]);
  if (r.code === 0) return 'clean';
  const lines = r.stdout.split('\n');
  if (r.code !== 1 || !/^[0-9a-f]{40,64}$/.test(lines[0].trim())) return 'unknown';
  const blank = lines.indexOf('', 1);
  const conflicted = lines.slice(1, blank === -1 ? lines.length : blank);
  if (conflicted.length === 0) return 'conflict';
  const scope = touched && withRenames(git, a, b, touched);
  const relevant = scope ? conflicted.filter((f) => scope.has(f)) : conflicted;
  const rest = withoutRegenerated(relevant, regenerated, buildOutput);
  return rest.every((f) => appendOnly.has(f) && onlyAddsLines(git, a, b, f, ownBases)) ? 'clean' : 'conflict';
};

/** `touched` plus both columns of every rename `a` and `b` make since their merge base; undefined when the probe fails. */
const withRenames = (git: (args: string[]) => GitResult, a: string, b: string, touched: ReadonlySet<string>): ReadonlySet<string> | undefined => {
  const mb = git(['merge-base', a, b]);
  const base = mb.stdout.trim();
  if (mb.code !== 0 || !base) return undefined;
  const widened = new Set(touched);
  for (const rev of [a, b]) {
    const r = git(['diff', '--name-status', '-M', '--diff-filter=R', '-z', base, rev]);
    if (r.code !== 0) return undefined;
    // -z layout: `R<score>\0<source>\0<target>\0` per rename.
    const parts = r.stdout.split('\0');
    for (let i = 0; i + 2 < parts.length; i += 3) {
      widened.add(parts[i + 1]);
      widened.add(parts[i + 2]);
    }
  }
  return widened;
};

const mergeBases = (git: (args: string[]) => GitResult, a: string, b: string): string[] => {
  const r = git(['merge-base', '--all', a, b]);
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : [];
};

/** The `commits` that no other commit of `within` contains. One git cannot place stays. */
const notContainedIn = (git: (args: string[]) => GitResult, within: string[], commits: string[]): string[] =>
  [...new Set(commits)].filter((c) => !within.some((w) => w !== c && git(['merge-base', '--is-ancestor', c, w]).code === 0));

/**
 * True when both `a` and `b` only add lines to `file` (`addsLinesSince`), measured against every merge base of the
 * pair and, with `ownBases` (`prBaseRevs` of `a` and of `b`), against each side's merge bases with its own. The
 * pair alone is not enough: a row that landed after the older side forked is missing from the pair's merge base, so
 * a younger side that edits or removes it would look like a pure addition. A base is left out when a newer one of the
 * pair, or of the side's target branch (the last of its own bases), contains it: what lies between the two is shared by
 * both sides or has landed. The tip of a parent PR leaves nothing out, since what the parent did to a row is still open.
 * Any doubt is false.
 */
export const onlyAddsLines = (
  git: (args: string[]) => GitResult,
  a: string,
  b: string,
  file: string,
  ownBases?: readonly [readonly string[], readonly string[]],
): boolean => {
  const pair = mergeBases(git, a, b);
  if (pair.length === 0) return false;
  return [a, b].every((rev, i) => {
    const own = ownBases?.[i].map((base) => mergeBases(git, base, rev));
    if (own && (own.length === 0 || own.some((found) => found.length === 0))) return false;
    return notContainedIn(git, [...pair, ...(own?.at(-1) ?? [])], [...pair, ...(own ?? []).flat()]).every((base) => addsLinesSince(git, base, rev, file));
  });
};

/**
 * True when `rev` adds lines to `file` and deletes none since `base`, a new `last_updated:` date aside: the writer
 * of the decision log sets that line to the day of the run, so the first append of a day replaces it. Absent at the
 * base means the file is created, an add/add conflict candidate and never a row addition. Any doubt is false.
 */
const addsLinesSince = (git: (args: string[]) => GitResult, base: string, rev: string, file: string): boolean => {
  if (git(['cat-file', '-e', `${base}:${file}`]).code !== 0) return false;
  const r = git(['diff', '--numstat', '--no-renames', base, rev, '--', file]);
  const m = /^(\d+)\t(\d+)\t/.exec(r.stdout);
  if (r.code !== 0 || m === null) return false;
  const [added, deleted] = [Number(m[1]), Number(m[2])];
  return added > deleted && (deleted === 0 || (deleted === 1 && replacesDate(git, base, rev, file)));
};

/** True when the diff of `file` replaces one `last_updated:` date line by another in place: a hunk of exactly these two lines. */
const replacesDate = (git: (args: string[]) => GitResult, base: string, rev: string, file: string): boolean => {
  const r = git(['diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-renames', base, rev, '--', file]);
  return r.code === 0 && /^@@ -\d+ \+\d+ @@.*\n-last_updated: \d{4}-\d{2}-\d{2}\n\+last_updated: \d{4}-\d{2}-\d{2}$/m.test(r.stdout);
};

/**
 * The `files` (restricted to `appendOnly` members) that the PR at `rev` only adds rows to, measured
 * against its merge base with `baseRef`. Dispatch has no second PR to merge-tree against, so this
 * numstat is the evidence that a parent PR touching an append-only file is a pure row addition.
 */
export const pureAdditionFiles = (
  git: (args: string[]) => GitResult,
  baseRef: string,
  rev: string,
  files: readonly string[],
  appendOnly: ReadonlySet<string> = APPEND_ONLY_PATHS,
): string[] => {
  const candidates = files.filter((f) => appendOnly.has(f));
  if (!candidates.length) return [];
  const mb = git(['merge-base', baseRef, rev]);
  const base = mb.stdout.trim();
  if (mb.code !== 0 || !base) return [];
  return candidates.filter((f) => addsLinesSince(git, base, rev, f));
};

/** The files both PRs changed, for `mergeTreeVerdict`'s `touched`; undefined (no narrowing) when either list is unreadable. */
export const sharedFiles = (a: { files?: readonly string[] | null }, b: { files?: readonly string[] | null }): ReadonlySet<string> | undefined => {
  if (!a.files || !b.files) return undefined;
  const other = new Set(b.files);
  return new Set(a.files.filter((f) => other.has(f)));
};

/** True when the local ref of a PR is at the head the snapshot reports; a ref left by an earlier fetch is not. */
export const prRefAtHead = (git: (args: string[]) => GitResult, refPrefix: string, pr: { number: number; headSha: string }): boolean => {
  const r = git(['rev-parse', '--verify', '--quiet', `${refPrefix}${pr.number}^{commit}`]);
  return r.code === 0 && r.stdout.trim() === pr.headSha;
};

/** `unknown` unless both PR refs pass `prRefAtHead`. */
export const verifiedPrMergeTree = (
  git: (args: string[]) => GitResult,
  refPrefix: string,
  me: { number: number; headSha: string; files?: readonly string[] | null },
  other: { number: number; headSha: string; files?: readonly string[] | null },
  baseRevsOf: (pr: number) => readonly string[],
  buildOutput = false,
): ConflictVerdict => {
  if (![me, other].every((pr) => prRefAtHead(git, refPrefix, pr))) return 'unknown';
  return mergeTreeVerdict(git, `${refPrefix}${me.number}`, `${refPrefix}${other.number}`, REGENERATED_PATHS, APPEND_ONLY_PATHS, buildOutput, sharedFiles(me, other), [
    baseRevsOf(me.number),
    baseRevsOf(other.number),
  ]);
};

export type StackEdgeFields = { pr?: number | null; stacked_on?: number | null; stacked_on_pr?: number | null };

/**
 * The queue issue an issue is stacked on: `stacked_on`, else the issue whose open PR is
 * `stacked_on_pr` (an edge recorded from a PR number alone). Null when neither resolves.
 */
export const effectiveParent = (issues: Record<string, StackEdgeFields>, issue: StackEdgeFields): number | null => {
  if (issue.stacked_on != null) return issue.stacked_on;
  if (issue.stacked_on_pr == null) return null;
  const hit = Object.entries(issues).find(([k, v]) => isSameRepoKey(k) && v.pr === issue.stacked_on_pr);
  return hit ? Number(hit[0]) : null;
};

// ---- PR-graph pick ----

export type PickParentOptions = {
  /** Decides whether two PRs with a shared file would conflict. Called only for file-overlapping pairs. */
  conflicts: (me: SnapshotPr, other: SnapshotPr) => ConflictVerdict;
  maxDepth?: number;
  /** True in the repo that owns the build (`ownsBuildOutput`): build-output trees are then no overlap. */
  buildOutput?: boolean;
};

export type PickParentResult =
  | { kind: 'none' }
  | { kind: 'stack'; parent: number; parentBranch: string; alsoOverlaps: number[]; depth: number }
  /** `me` stays on its open parent; the PRs it overlaps in other chains are named. */
  | { kind: 'keep'; parent: number; parentBranch: string; alsoOverlaps: number[] }
  | { kind: 'defer'; reason: 'depth' | 'native-stack'; parent: number }
  | { kind: 'unstackable'; reason: 'fork'; parent: number }
  | { kind: 'unknown'; reason: string };

const shares = (a: string[], b: string[]): boolean => (sharedFiles({ files: a }, { files: b })?.size ?? 0) > 0;

/**
 * The parent PR `meNumber` must be stacked on, or why none is chosen. Edges come from each PR's
 * base branch; the parent is the tip of the branch holding the overlapping PRs of the lowest-numbered root, and any other
 * overlapping chain is reported in `alsoOverlaps`. A PR that is already an ancestor of `me`, or a
 * descendant of it, is not an overlap to act on. When `me` has an open parent, only the PRs stacked
 * above that parent can move it: a PR holds one base, so following an overlap in another chain would
 * drop the parent's work and bring its overlap back on the next check.
 */
export const pickParent = (meNumber: number, snapshot: OpenPrSnapshot, opts: PickParentOptions): PickParentResult => {
  if (snapshot.status !== 'ok') return { kind: 'unknown', reason: snapshot.reason };
  const byNumber = new Map(snapshot.prs.map((p) => [p.number, p]));
  const me = byNumber.get(meNumber);
  if (!me) return { kind: 'unknown', reason: `PR #${meNumber} is not in the open-PR snapshot` };
  if (me.files === null) return { kind: 'unknown', reason: `files of PR #${meNumber} could not be read` };

  const byHeadBranch = new Map(snapshot.prs.filter((p) => !p.isFork).map((p) => [p.headRefName, p]));
  const graph: StackGraph = {
    nodes: () => byNumber.keys(),
    has: (n) => byNumber.has(n),
    parentOf: (n) => {
      const p = byNumber.get(n);
      return p ? byHeadBranch.get(p.baseRefName)?.number : undefined;
    },
  };
  const everyNode = snapshot.prs.map((p) => p.number);

  const overlapping: SnapshotPr[] = [];
  let unreadable = false;
  const undecided: SnapshotPr[] = [];
  for (const other of snapshot.prs) {
    if (other.number === meNumber) continue;
    if (reachesNode(graph, other.number, meNumber) || reachesNode(graph, meNumber, other.number)) continue;
    if (other.files === null) {
      unreadable = true;
      continue;
    }
    if (!shares(withoutRegenerated(me.files, REGENERATED_PATHS, opts.buildOutput), withoutRegenerated(other.files, REGENERATED_PATHS, opts.buildOutput))) continue;
    const verdict = opts.conflicts(me, other);
    if (verdict === 'conflict') overlapping.push(other);
    else if (verdict === 'unknown') undecided.push(other);
  }

  const rootOf = (n: number): number | null => {
    const seen = new Set<number>();
    let cur = n;
    for (;;) {
      if (seen.has(cur)) return null;
      seen.add(cur);
      const up = graph.parentOf(cur);
      if (up == null) return cur;
      cur = up;
    }
  };

  const parent = byNumber.get(graph.parentOf(meNumber) ?? NaN);
  const movable = parent ? overlapping.filter((o) => reachesNode(graph, o.number, parent.number)) : overlapping;
  const roots = new Map<number, SnapshotPr[]>();
  for (const o of overlapping) {
    const root = rootOf(o.number);
    if (root === null) return { kind: 'unknown', reason: `PR #${o.number} sits in a base-branch cycle` };
    if (movable.includes(o)) roots.set(root, [...(roots.get(root) ?? []), o]);
  }
  const chosenRoot = [...roots.keys()].sort((a, b) => a - b)[0];

  const numbersOf = (prs: SnapshotPr[]): number[] => prs.map((p) => p.number).sort((a, b) => a - b);
  if (chosenRoot === undefined) {
    if (undecided.length > 0) return { kind: 'unknown', reason: `merge-tree could not decide a file overlap with PR ${numbersOf(undecided).map((n) => `#${n}`).join(', ')}` };
    if (unreadable) return { kind: 'unknown', reason: 'files of an open PR could not be read' };
    if (parent && overlapping.length > 0) return { kind: 'keep', parent: parent.number, parentBranch: parent.headRefName, alsoOverlaps: numbersOf(overlapping) };
    return { kind: 'none' };
  }

  // The tip may not be me or anything stacked on me: those are on my side of the graph.
  const mine = new Set(everyNode.filter((n) => n === meNumber || reachesNode(graph, n, meNumber)));
  const tip = chainTip(graph, chosenRoot, mine, new Set(roots.get(chosenRoot)!.map((o) => o.number)));
  const tipPr = byNumber.get(tip)!;
  const alsoOverlaps = numbersOf(overlapping.filter((o) => !roots.get(chosenRoot)!.includes(o)));

  if (tipPr.isFork) return { kind: 'unstackable', reason: 'fork', parent: tip };
  // A member below the top of a native stack cannot take a child: stacking on it would fork the stack.
  if (!guardNativeMember('parent', tipPr).allowed) return { kind: 'defer', reason: 'native-stack', parent: tip };
  const depth = chainDepth(graph, tip) + 1;
  if (depth > (opts.maxDepth ?? STACK_DEPTH_CAP)) return { kind: 'defer', reason: 'depth', parent: tip };
  return { kind: 'stack', parent: tip, parentBranch: tipPr.headRefName, alsoOverlaps, depth };
};
