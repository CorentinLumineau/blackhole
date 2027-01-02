import * as fs from 'fs';
import * as path from 'path';
import type { CheckResult } from '../checks/check-utils.ts';
import { parseIndexTableRows } from './check-common.ts';
import type { ArchiveRule } from './doc-contract.ts';
import {
  activeSubfolderIndexes,
  buildDocIndexRows,
  buildSubfolderIndexRows,
  damagedSubfolderIndexes,
  diffDocIndex,
  MISORDERED_INDEX,
  type DocIndexDiff,
} from './doc-index-generate.ts';

// Pure root + per-folder INDEX.md parity evaluators (V-DOCHEALTH-01 dangling rows, V-DOCHEALTH-02
// orphan docs, V-DOCHEALTH-04 stale/misordered rows) used by scripts/checks/doc-health.check.ts.

// Shared root-INDEX row parser (V-DOCHEALTH-01, V-DOCHEALTH-02, V-DOCHEALTH-03).
export const parseRootIndexRows = parseIndexTableRows;

const prefixFolder = (folder: string, paths: string[]): string[] => paths.map((p) => `${folder}/${p}`);

// V-DOCHEALTH-01, V-DOCHEALTH-02, and V-DOCHEALTH-04 all consume one shared diff
// (`diffDocIndex`, doc-index-generate.ts) across the root INDEX.md and any active per-folder
// indexes (plans/INDEX.md, reviews/INDEX.md) vs. their frontmatter-derived rows — so every doc's
// frontmatter is the single source of truth for its owning index row. `null` (no generated index
// present) is the SKIP branch.
const docIndexDiff = (docsDir: string, rule?: ArchiveRule): DocIndexDiff | null => {
  const indexAbs = path.join(docsDir, 'INDEX.md');
  const activeSubs = activeSubfolderIndexes(docsDir);
  if (!fs.existsSync(indexAbs) && activeSubs.length === 0) return null;

  const dangling: string[] = [];
  const orphan: string[] = [];
  const stale: string[] = [];
  let misordered = false;

  if (fs.existsSync(indexAbs)) {
    const rootDiff = diffDocIndex(fs.readFileSync(indexAbs, 'utf-8'), buildDocIndexRows(docsDir, rule));
    dangling.push(...rootDiff.dangling);
    orphan.push(...rootDiff.orphan);
    stale.push(...rootDiff.stale);
    if (rootDiff.misordered) misordered = true;
  }

  for (const spec of activeSubs) {
    const subAbs = path.join(docsDir, spec.relPath);
    const subDiff = diffDocIndex(fs.readFileSync(subAbs, 'utf-8'), buildSubfolderIndexRows(docsDir, spec.folder, rule));
    dangling.push(...prefixFolder(spec.folder, subDiff.dangling));
    orphan.push(...prefixFolder(spec.folder, subDiff.orphan));
    stale.push(...prefixFolder(spec.folder, subDiff.stale));
    if (subDiff.misordered) misordered = true;
  }

  return misordered ? { dangling, orphan, stale, misordered: true } : { dangling, orphan, stale };
};

// V-DOCHEALTH-01 (blocking): every INDEX.md row resolves to an existing, eligible file.
export const findDanglingIndexRows = (diff: DocIndexDiff): string[] => diff.dangling;

export const evaluateIndexDangling = (docsDir: string, rule?: ArchiveRule): CheckResult => {
  const diff = docIndexDiff(docsDir, rule);
  const dangling = diff ? findDanglingIndexRows(diff) : [];
  return dangling.length
    ? { id: 'V-DOCHEALTH-01', ok: false, detail: `INDEX.md rows with no matching file: ${dangling.join(', ')}` }
    : { id: 'V-DOCHEALTH-01', ok: true };
};

// V-DOCHEALTH-02 (blocking): every eligible doc has a corresponding INDEX.md row (decisions/**,
// INDEX.md itself, and archived docs are excluded from the generator's own walk).
export const findOrphanDocs = (diff: DocIndexDiff): string[] => diff.orphan;

export const evaluateOrphanFiles = (docsDir: string, rule?: ArchiveRule): CheckResult => {
  const diff = docIndexDiff(docsDir, rule);
  const orphans = diff ? findOrphanDocs(diff) : [];
  return orphans.length
    ? { id: 'V-DOCHEALTH-02', ok: false, detail: `files missing an INDEX.md row: ${orphans.join(', ')}` }
    : { id: 'V-DOCHEALTH-02', ok: true };
};

// V-DOCHEALTH-04 (blocking): a path present on both sides whose row content diverges from its
// own doc's frontmatter, sharing docIndexDiff with V-DOCHEALTH-01 and V-DOCHEALTH-02 above.
export const findStaleIndexRows = (diff: DocIndexDiff): string[] => diff.stale;

export const evaluateStaleIndexContent = (docsDir: string, rule?: ArchiveRule): CheckResult => {
  const damaged = damagedSubfolderIndexes(docsDir).map((spec) => `${spec.relPath} is damaged`);
  if (damaged.length) {
    return { id: 'V-DOCHEALTH-04', ok: false, detail: `${damaged.join(', ')} (merge conflict markers or hand edits)` };
  }
  const diff = docIndexDiff(docsDir, rule);
  const stale = diff ? findStaleIndexRows(diff) : [];
  const detail = stale.length ? `INDEX.md row content stale vs. frontmatter: ${stale.join(', ')}` : diff?.misordered && MISORDERED_INDEX;
  return detail ? { id: 'V-DOCHEALTH-04', ok: false, detail } : { id: 'V-DOCHEALTH-04', ok: true };
};
