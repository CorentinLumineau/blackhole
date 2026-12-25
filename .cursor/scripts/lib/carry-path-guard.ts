import * as fs from 'fs';
import * as path from 'path';
import { isCarryTargetAllowed } from './carry-target-allowlist.ts';

// Symlink-safe path containment, allowlist, and protected-tree security gates for the carry step.
// Strictly acyclic (`carry-staged-artifacts.ts` / `carry-writer.ts` -> here -> `carry-target-allowlist.ts`).

// Trees the campaign or CI executes; a carry never lands under one, whatever the allowlist says
// about the raw string (a `--package-root` of `hooks` admits `hooks/documentation/**`).
export const PROTECTED_CARRY_PREFIXES = ['.git', '.github', 'package.json', 'hooks'] as const;

/**
 * Realpath of the nearest existing ancestor of `p` — `p` itself when it already exists (resolved
 * through, if it is itself a symlink), otherwise the nearest parent that does. A `new_file`
 * target routinely does not exist yet, so a bare `fs.realpathSync` would throw, while any
 * intermediate directory on the way to it may be a symlink pointing out of the root — the walk-up
 * is what lets the containment comparison below run on resolved paths in both cases.
 */
export const resolveExistingAncestor = (p: string): string => {
  let current = path.resolve(p);
  for (;;) {
    try {
      return fs.realpathSync(current);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
};

/**
 * True when `candidate` resolves inside (or as) `root`, both sides resolved through
 * `resolveExistingAncestor` first — either side may traverse a symlink (an OS tmpdir routinely
 * is one), so a raw `path.resolve` + `startsWith` comparison decides containment on unresolved
 * strings and misses exactly the symlinked-ancestor case.
 */
export const isWithinRoot = (candidate: string, root: string): boolean => {
  const realCandidate = resolveExistingAncestor(candidate);
  const realRoot = resolveExistingAncestor(root);
  return realCandidate === realRoot || realCandidate.startsWith(realRoot + path.sep);
};

export const isProtectedCarryPath = (relPath: string): boolean =>
  PROTECTED_CARRY_PREFIXES.some((prefix) => relPath === prefix || relPath.startsWith(`${prefix}/`));

/**
 * The target's real path relative to the real repo root (posix), or null when it cannot be
 * judged: a dangling symlink on the way, or an unreadable component. Resolves the deepest
 * existing ancestor and re-appends the not-yet-existing tail, so a symlinked directory or file is
 * judged by where it really lands, not by its lexical name.
 */
export const realTargetRelative = (targetAbs: string, repoRoot: string): string | null => {
  let existing = targetAbs;
  const tail: string[] = [];
  for (;;) {
    let stat: fs.Stats | undefined;
    try {
      stat = fs.lstatSync(existing);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const parent = path.dirname(existing);
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === existing) return null;
      tail.unshift(path.basename(existing));
      existing = parent;
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        fs.realpathSync(existing);
      } catch {
        return null;
      }
    }
    break;
  }
  const realTarget = path.join(resolveExistingAncestor(existing), ...tail);
  return path.relative(resolveExistingAncestor(repoRoot), realTarget).split(path.sep).join('/');
};

/**
 * The refusal reason when a write to `targetAbs` would land outside the carry allowlist or inside
 * a protected tree once symlinks are resolved (or the path cannot be resolved), else null. The one
 * gate every carry write passes: the per-entry planner and the root index regeneration.
 */
export const realPathRefusal = (
  targetAbs: string,
  displayPath: string,
  repoRoot: string,
  packageRoot: string | undefined,
): string | null => {
  const realRel = realTargetRelative(targetAbs, repoRoot);
  if (realRel === null) {
    return `target_path "${displayPath}" cannot be resolved (dangling symlink or unreadable component)`;
  }
  if (!isCarryTargetAllowed(realRel, packageRoot) || isProtectedCarryPath(realRel)) {
    return `target_path "${displayPath}" resolves through a symlink outside the carry allowlist (real path "${realRel}", protected or non-allowlisted)`;
  }
  return null;
};

/**
 * Runs the four entry-scoped path security gates in order: stagingRoot containment, repoRoot
 * containment, raw-path carry allowlist, and symlink-resolved allowlist + protected-tree check.
 * Returns a human-readable skip reason on refusal, or null when safe to proceed.
 */
export const checkCarryPathAccess = (
  stagedAbs: string,
  targetAbs: string,
  entry: { staged_path: string; target_path: string },
  roots: { stagingRoot: string; repoRoot: string; packageRoot?: string },
): string | null => {
  if (!isWithinRoot(stagedAbs, roots.stagingRoot)) {
    return `staged_path "${entry.staged_path}" resolves outside stagingRoot ${roots.stagingRoot}`;
  }
  if (!isWithinRoot(targetAbs, roots.repoRoot)) {
    return `target_path "${entry.target_path}" resolves outside repoRoot ${roots.repoRoot}`;
  }
  // Allowlist (issue #784 AC1): containment alone leaves every in-repo path writable —
  // `package.json`, `.github/workflows/*.yml`, `.git/hooks/*` all pass `isWithinRoot`.
  if (!isCarryTargetAllowed(entry.target_path, roots.packageRoot)) {
    return `target_path "${entry.target_path}" is outside the carry allowlist (documentation/** or root ARCHITECTURE.md, or the same under --package-root)`;
  }
  // Real-path gate: re-judge allowlist and protected trees after resolving symlinks.
  return realPathRefusal(targetAbs, entry.target_path, roots.repoRoot, roots.packageRoot);
};
