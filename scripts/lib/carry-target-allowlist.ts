import * as fs from 'fs';
import * as path from 'path';
import { planPackageRoot } from './stack-parent.ts';

/** Known monorepo workspace parent directories whose immediate subdirectories may host package docs. */
const WORKSPACE_PARENTS = new Set(['apps', 'services', 'packages']);

/**
 * A caller-supplied package root as a safe repo-relative directory, or '' when it is absent or
 * unsafe. Reuses the plan `package_root` sanitizer (`planPackageRoot`, V-INT-02) and additionally
 * refuses a newline (it would forge a second frontmatter key) and the `.git` / `.github` trees,
 * whose writes the campaign or CI executes.
 */
export const safePackageRoot = (value: string | undefined): string => {
  if (!value || /[\r\n\\]/.test(value)) return '';
  // `planPackageRoot` rejects a leading `/` before it strips `./`, so `.//.git` survives as
  // `/.git`; the structural checks below run on the stripped result and refuse every such form.
  const stripped = planPackageRoot(`---\npackage_root: ${value}\n---\n`) || '.';
  const root = path.posix.normalize(stripped);
  if (root === '.' || path.posix.isAbsolute(stripped) || stripped.includes('//')) return '';
  const forbidden = (segment: string): boolean => segment === '' || segment === '..' || /^\.git(hub)?$/i.test(segment);
  return root.split('/').some(forbidden) ? '' : root;
};

/**
 * Infers a safe per-entry package root for a normalized target path when no global `--package-root`
 * was provided. Only admits a verified `<parent>/<pkg>` directory on disk under a known monorepo
 * workspace parent (`apps`, `services`, `packages`) whose realpath stays inside `repoRoot` and
 * passes `safePackageRoot`.
 */
export const inferWorkspacePackageRoot = (normalizedTargetPath: string, repoRoot: string | undefined): string => {
  if (!repoRoot) return '';
  const segments = normalizedTargetPath.split('/');
  if (segments.length < 3) return '';
  const [parent, pkg] = segments;
  if (!WORKSPACE_PARENTS.has(parent) || !pkg) return '';
  const candidate = safePackageRoot(`${parent}/${pkg}`);
  if (!candidate) return '';
  if (normalizedTargetPath !== `${candidate}/ARCHITECTURE.md` && !normalizedTargetPath.startsWith(`${candidate}/documentation/`)) {
    return '';
  }
  try {
    const absRepo = fs.realpathSync(repoRoot);
    const absPkg = path.resolve(absRepo, candidate);
    if (!fs.existsSync(absPkg) || !fs.statSync(absPkg).isDirectory()) return '';
    const realPkg = fs.realpathSync(absPkg);
    if (realPkg !== absRepo && !realPkg.startsWith(`${absRepo}${path.sep}`)) return '';
    return candidate;
  } catch {
    return '';
  }
};

/** Normalizes a manifest `target_path` to POSIX separators with `.` and `..` segments collapsed. */
export const normalizeCarryTargetPath = (targetPath: string): string =>
  path.posix.normalize(targetPath.replace(/\\/g, '/'));

/**
 * Whether the carry step may write `targetPath`. Staying inside the repo is not enough:
 * `package.json`, `.github/workflows/*.yml` and `.git/hooks/pre-commit` are all inside it, and the
 * campaign or CI executes them right after the carry. So only two root families are legal,
 * `documentation/**` and `ARCHITECTURE.md`, the only ones `artifact-contract.md`'s route→artifact
 * table declares.
 *
 * `packageRoot` (a monorepo plan's `package_root`) additionally admits that package's own
 * `documentation/**` and `ARCHITECTURE.md`; without an explicit `packageRoot`, passing `repoRoot`
 * infers a verified workspace package root on disk (`apps/<pkg>`, `services/<pkg>`, `packages/<pkg>`).
 * Without either, the set is exactly the two root families above.
 */
export function isCarryTargetAllowed(targetPath: string, packageRoot?: string, repoRoot?: string): boolean {
  // Traversal bypass: a target_path like `documentation/../package.json` starts with the literal
  // prefix `documentation/`, so a raw-string prefix test admits it, then resolves to
  // `<repoRoot>/package.json` — genuinely inside repoRoot, so isWithinRoot's resolved-path
  // containment check admits it too. Both gates reasoned about a different notion of the same
  // path (raw string vs. resolved path); `path.posix.normalize` collapses `..` segments before
  // this predicate answers, closing that mismatch without rejecting `..` outright (a legitimate
  // `documentation/a/../b.md` must still resolve to an allowed target).
  const normalized = normalizeCarryTargetPath(targetPath);
  if (normalized === 'ARCHITECTURE.md' || normalized.startsWith('documentation/')) return true;
  const root = packageRoot !== undefined && packageRoot !== '' ? safePackageRoot(packageRoot) : inferWorkspacePackageRoot(normalized, repoRoot);
  return root !== '' && (normalized === `${root}/ARCHITECTURE.md` || normalized.startsWith(`${root}/documentation/`));
}
