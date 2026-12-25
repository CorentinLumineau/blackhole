import * as fs from 'fs';
import * as path from 'path';
import type { CheckResult } from '../checks/check-utils.ts';
import { parseIndexTableRows } from './check-common.ts';
import type { ArchiveRule } from './doc-contract.ts';
import { buildDocIndexRows, diffDocIndex, MISORDERED_INDEX, type DocIndexDiff } from './doc-index-generate.ts';

// Pure root INDEX.md parity evaluators (V-DOCHEALTH-01 dangling rows, V-DOCHEALTH-02 orphan
// docs, V-DOCHEALTH-04 stale/misordered rows) used by scripts/checks/doc-health.check.ts.

// Shared root-INDEX row parser (V-DOCHEALTH-01, V-DOCHEALTH-02, V-DOCHEALTH-03).
export const parseRootIndexRows = parseIndexTableRows;

// V-DOCHEALTH-01, V-DOCHEALTH-02, and V-DOCHEALTH-04 all consume one shared diff
// (`diffDocIndex`, doc-index-generate.ts) between the committed INDEX.md rows and the
// generator's own frontmatter-derived rows, computed once per call — so a doc's frontmatter
// is the single source of truth for what its INDEX.md row should say. `null` (INDEX.md absent)
// is the SKIP branch.
const docIndexDiff = (docsDir: string, rule?: ArchiveRule): DocIndexDiff | null => {
  const indexAbs = path.join(docsDir, 'INDEX.md');
  if (!fs.existsSync(indexAbs)) return null;
  return diffDocIndex(fs.readFileSync(indexAbs, 'utf-8'), buildDocIndexRows(docsDir, rule));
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
  const diff = docIndexDiff(docsDir, rule);
  const stale = diff ? findStaleIndexRows(diff) : [];
  const detail = stale.length ? `INDEX.md row content stale vs. frontmatter: ${stale.join(', ')}` : diff?.misordered && MISORDERED_INDEX;
  return detail ? { id: 'V-DOCHEALTH-04', ok: false, detail } : { id: 'V-DOCHEALTH-04', ok: true };
};
