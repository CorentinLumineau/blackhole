import * as fs from 'fs';
import * as path from 'path';
import type { CheckResult } from '../checks/check-utils.ts';
import { parseIndexTableRows } from './check-common.ts';
import type { ArchiveRule } from './doc-contract.ts';
import { buildDocIndexRows, diffDocIndex, MISORDERED_INDEX, type DocIndexDiff } from './doc-index-generate.ts';

// Pure root INDEX.md parity evaluators (V-DOCHEALTH-01 dangling rows, V-DOCHEALTH-02 orphan
// docs, V-DOCHEALTH-04 stale/misordered rows) split out of scripts/checks/doc-health.check.ts (#3426).

// Issue #573: shared root-INDEX row parser (V-DOCHEALTH-01/02/03).
export const parseRootIndexRows = parseIndexTableRows;

// Issue #832 (ADR-031 Phase 2): V-DOCHEALTH-01/02/04 all consume one shared diff
// (`diffDocIndex`, doc-index-generate.ts) between the committed INDEX.md rows and the
// generator's own frontmatter-derived rows, computed once per call — retargeted off the former
// raw file-tree-walk set comparison so a doc's frontmatter is the single source of truth for
// what its INDEX.md row should say. `null` (INDEX.md absent) is the pre-existing SKIP branch.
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

// V-DOCHEALTH-04 (new, blocking, issue #832 ADR-031 Phase 2): a path present on both sides whose
// row content diverges from its own doc's frontmatter. Retires evaluateGeneratedIndexParity's
// round-trip-parity duty (Phase 1, advisory, folded under V-DOCHEALTH-03) — the same comparison,
// now blocking and under its own code, sharing docIndexDiff with V-DOCHEALTH-01/02 above.
export const findStaleIndexRows = (diff: DocIndexDiff): string[] => diff.stale;

export const evaluateStaleIndexContent = (docsDir: string, rule?: ArchiveRule): CheckResult => {
  const diff = docIndexDiff(docsDir, rule);
  const stale = diff ? findStaleIndexRows(diff) : [];
  const detail = stale.length ? `INDEX.md row content stale vs. frontmatter: ${stale.join(', ')}` : diff?.misordered && MISORDERED_INDEX;
  return detail ? { id: 'V-DOCHEALTH-04', ok: false, detail } : { id: 'V-DOCHEALTH-04', ok: true };
};
