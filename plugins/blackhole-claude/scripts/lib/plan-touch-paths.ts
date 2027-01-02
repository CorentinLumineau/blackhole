import path from 'node:path';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { isSameRepoKey } from './campaign-status/queue.ts';
import { headingSectionsOnce } from './markdown-headings.ts';
import { declaredTouchPaths } from './plan-touch-path-ssot-pairs.ts';

// Markdown plan frontmatter, package_root, and Scope-Amendments touch-path parser and queue loaders.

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

const CLOSED_STATUSES = new Set(['merged', 'closed']);
const AMENDMENT = /^- .*? — (widen|narrow) — `([^`]+)`/;

export const isOpenPr = (v: StackCandidate | undefined): boolean =>
  !!v && v.pr != null && !CLOSED_STATUSES.has(v.status ?? '');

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
  const value = raw.replace(/(?:^|\s+)#.*$/, '').replace(/^(['"])(.*)\1$/, '$2').trim();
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

const loadPlanTouchPaths = (readPlan: (issue: number) => string | null, issue: number): string[] => {
  const plan = readPlan(issue);
  return plan === null ? [] : planTouchPaths(plan);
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
      if (!isSameRepoKey(k)) return [k, v];
      const paths = loadPlanTouchPaths(readPlan, Number(k));
      return [k, paths.length ? { ...v, touch_paths: paths } : v];
    }),
  );

const needsDispatchPlan = (
  key: string,
  targetKey: string,
  entry: StackCandidate,
  parentFiles: Record<string, string[]> | undefined,
): boolean => key !== targetKey && isOpenPr(entry) && !parentFiles?.[key]?.length && isSameRepoKey(key);

const applyPlanEntry = (
  base: Record<string, StackCandidate>,
  out: Record<string, StackCandidate> | null,
  key: string,
  n: number,
  entry: StackCandidate,
  readPlan: (issue: number) => string | null,
): Record<string, StackCandidate> | null => {
  const paths = loadPlanTouchPaths(readPlan, n);
  if (!paths.length) return out;
  const next = out ?? { ...base };
  next[key] = { ...entry, touch_paths: paths };
  return next;
};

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
  let out = applyPlanEntry(issues, null, targetKey, issue, me, readPlan);
  for (const [key, entry] of Object.entries(issues)) {
    if (needsDispatchPlan(key, targetKey, entry, parentFiles)) {
      out = applyPlanEntry(issues, out, key, Number(key), entry, readPlan);
    }
  }
  return out ?? issues;
};
