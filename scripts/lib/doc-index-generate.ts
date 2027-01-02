import * as path from 'path';
import * as fs from 'fs';
import { isArchivedDocPath, type ArchiveRule } from './doc-contract.ts';
import {
  byPathByteOrder,
  findTableBlock,
  parseIndexTableRows,
  splitUnescapedPipes,
  walkMdFilesAbs,
  type RootIndexRow,
} from './check-common.ts';
import {
  activeSubfolderIndexes,
  buildSubfolderIndexRows,
  damagedSubfolderIndexes,
  docIndexRow,
  GENERATED_DOC_INDEX_PATHS,
  hasBlackholeTableHeader,
  hasConflictMarker,
  hasRootIndexTitleBlock,
  INDEX_TABLE_HEADER,
  isRegenerableRootIndex,
  PLANS_DOC_INDEX_PATH,
  renderDocIndexTable,
  renderFullSubfolderIndexFile,
  renderIndexFileWithTitle,
  renderSubfolderIndexFile,
  REVIEWS_DOC_INDEX_PATH,
  ROOT_DOC_INDEX_PATH,
  SUBFOLDER_DOC_INDEXES,
  subfolderIndexForRelPath,
  subfolderIndexSpecByRepoPath,
  type SubfolderDocIndex,
} from './doc-index-subfolders.ts';

// Issue #811 (ADR-031 Phase 1) — pure generator half of the "generated-artifact + drift-check"
// pattern (Codebase Conventions table): tree walk + frontmatter read + sorted row build. Reuses
// walkMdFilesAbs, parseMdFrontmatter/parseFrontmatterFields, byPathByteOrder, and
// renderIndexRowLine from existing modules — no new tree-walk, parse, sort, or render logic
// (V-INT-02). Per-folder split specs, discovery, and rendering live in `doc-index-subfolders.ts`
// and are re-exported here so existing importers keep one seam.

// The archive predicate lives in the doc contract (`doc-contract.ts`); re-exported so existing
// importers keep one seam.
export { isArchivedDocPath };

export {
  activeSubfolderIndexes,
  buildSubfolderIndexRows,
  damagedSubfolderIndexes,
  docIndexRow,
  GENERATED_DOC_INDEX_PATHS,
  hasBlackholeTableHeader,
  hasConflictMarker,
  hasRootIndexTitleBlock,
  isRegenerableRootIndex,
  PLANS_DOC_INDEX_PATH,
  renderDocIndexTable,
  renderFullSubfolderIndexFile,
  renderSubfolderIndexFile,
  REVIEWS_DOC_INDEX_PATH,
  ROOT_DOC_INDEX_PATH,
  SUBFOLDER_DOC_INDEXES,
  subfolderIndexForRelPath,
  subfolderIndexSpecByRepoPath,
  type SubfolderDocIndex,
};

const isExcludedPath = (relPath: string, rule?: ArchiveRule): boolean =>
  relPath === 'INDEX.md' || relPath.startsWith('decisions/') || isArchivedDocPath(relPath, rule);

// Walks `docsDir`, excluding decisions/**, archived docs (_archive/** at any depth, legacy
// milestones/_archived/**), INDEX.md itself, and any folder split out by its own
// per-folder INDEX.md (`activeSubfolderIndexes`, (replaced by one pointer row to `<folder>/INDEX.md`), and
// builds one RootIndexRow per remaining doc from its frontmatter.
export const buildDocIndexRows = (docsDir: string, rule?: ArchiveRule): RootIndexRow[] => {
  const active = activeSubfolderIndexes(docsDir);
  const activeFolders = new Set(active.map((s) => s.folder));
  const rows: RootIndexRow[] = walkMdFilesAbs(docsDir)
    .map((abs) => path.relative(docsDir, abs).split(path.sep).join('/'))
    .filter((relPath) => !isExcludedPath(relPath, rule) && !activeFolders.has(relPath.split('/')[0]!))
    .map((relPath) => docIndexRow(relPath, fs.readFileSync(path.join(docsDir, relPath), 'utf-8')));

  for (const spec of active) {
    rows.push({
      path: spec.relPath,
      summary: spec.summary,
      type: 'reference',
      status: 'current',
      reviewTrigger: 'on file change',
    });
  }

  return rows.sort(byPathByteOrder);
};

/**
 * The root-index row for one doc, from its own frontmatter. `relPath` is relative to
 * `documentation/`. Returns null when the path is excluded from the root index (decisions/**,
 * archived docs per `isArchivedDocPath`, INDEX.md itself).
 */
export const rootIndexRowFor = (relPath: string, content: string, rule?: ArchiveRule): RootIndexRow | null =>
  isExcludedPath(relPath, rule) ? null : docIndexRow(relPath, content);

// Issue #832 (ADR-031 Phase 2, Task 5) — hoisted from scripts/generate-doc-index.ts's former
// local `renderFullTable`/`HEADER` (title row + separator row + generated rows), so both the CLI
// and the carry-time auto-regeneration call one shared renderer rather than two (V-INT-02/V-DRY-01).
export const renderFullIndexFile = (docsDir: string, rule?: ArchiveRule): string =>
  `${INDEX_TABLE_HEADER}\n${renderDocIndexTable(buildDocIndexRows(docsDir, rule))}\n`;

const DEFAULT_TITLE_BLOCK = '# Documentation Index\n\n';

/**
 * The whole root index file: the existing file's two-line title block (heading + blank line) when
 * it has one (or its leading heading with a blank line restored when the table immediately follows
 * it), or the default title block otherwise, followed by the generated table. Writes nothing; each
 * caller owns its own file write.
 */
export const renderRootIndexFile = (existing: string | null, docsDir: string, rule?: ArchiveRule): string =>
  renderIndexFileWithTitle(existing, DEFAULT_TITLE_BLOCK, renderFullIndexFile(docsDir, rule));

// Informational detail for a foreign root INDEX; doc-health-signal.ts excludes it from the doc_debt decision.
export const FOREIGN_INDEX_NOTE = 'foreign root INDEX, row ceiling not evaluated';

// Issue #832 (ADR-031 Phase 2) — the one shared diff `doc-health.check.ts`'s V-DOCHEALTH-01/02/04
// checks all consume, computed once against the same `RootIndexRow[]` shape both the committed
// table (`parseRootIndexRows`) and the generator (`buildDocIndexRows`) already produce, rather
// than three separate comparisons of the same two arrays (V-DRY-01/V-INT-02).
export type DocIndexDiff = { dangling: string[]; orphan: string[]; stale: string[]; misordered?: true };

export const MISORDERED_INDEX = 'INDEX.md rows out of the generated order or repeated: run bun scripts/generate-doc-index.ts --write';

export const diffDocIndexRows = (committed: RootIndexRow[], generated: RootIndexRow[]): DocIndexDiff => {
  const committedByPath = new Map(committed.map((r) => [r.path, r]));
  const generatedByPath = new Map(generated.map((r) => [r.path, r]));

  const dangling = committed.map((r) => r.path).filter((p) => !generatedByPath.has(p));
  const orphan = generated.map((r) => r.path).filter((p) => !committedByPath.has(p));
  const stale = committed
    .map((r) => r.path)
    .filter((p) => generatedByPath.has(p))
    .filter((p) => {
      const c = committedByPath.get(p)!;
      const g = generatedByPath.get(p)!;
      return c.summary !== g.summary || c.type !== g.type || c.status !== g.status || c.reviewTrigger !== g.reviewTrigger;
    });

  return { dangling, orphan, stale };
};

/** `diffDocIndexRows` for a whole INDEX file, plus its row order. Only a table blackhole can regenerate is judged for order. */
export const diffDocIndex = (content: string, generated: RootIndexRow[]): DocIndexDiff => {
  const committed = parseIndexTableRows(content);
  const diff = diffDocIndexRows(committed, generated);
  const complete = !diff.dangling.length && !diff.orphan.length && !diff.stale.length;
  const ordered = committed.length === generated.length && committed.every((r, i) => r.path === generated[i]!.path);
  return complete && !ordered && isRegenerableRootIndex(content) ? { ...diff, misordered: true } : diff;
};

// Row path as the INDEX renders it (bare, or a markdown link, optionally `./`- or
// `documentation/`-prefixed) reduced to the doc's path relative to `documentation/`.
const indexCellPath = (cell: string): string => {
  const trimmed = cell.trim();
  const link = /^\[[^\]]*\]\((.*)\)$/.exec(trimmed);
  return (link ? link[1] : trimmed).replace(/^\.\//, '').replace(/^documentation\//, '');
};

/**
 * Sets one doc's Status cell in an INDEX table, touching nothing else: the table is located by its
 * separator row, the `path` and `status` columns by header name (path falls back to column 0), and
 * only that one cell's text is replaced, keeping its padding. An absent row, an absent status
 * column or an already-matching cell leaves the content unchanged.
 */
export const setIndexStatusCell = (
  content: string,
  relPath: string,
  status: string,
): { content: string; changed: boolean } => {
  const unchanged = { content, changed: false };
  const lines = content.split('\n');
  const { separatorIdx, blockEnd } = findTableBlock(lines);
  if (separatorIdx < 1) return unchanged;

  const header = splitUnescapedPipes(lines[separatorIdx - 1]).slice(1).map((c) => c.trim().toLowerCase());
  const statusCol = header.indexOf('status');
  if (statusCol === -1) return unchanged;
  const pathCol = Math.max(header.indexOf('path'), 0);

  for (let i = separatorIdx + 1; i < blockEnd; i++) {
    const cells = splitUnescapedPipes(lines[i]);
    if (indexCellPath(cells[pathCol + 1] ?? '') !== relPath) continue;
    const cell = cells[statusCol + 1];
    if (cell === undefined || cell.trim() === status) return unchanged;
    const lead = /^\s*/.exec(cell)![0];
    const trail = /\s*$/.exec(cell)![0];
    cells[statusCol + 1] = `${lead || ' '}${status}${trail || ' '}`;
    lines[i] = cells.join('|');
    return { content: lines.join('\n'), changed: true };
  }
  return unchanged;
};
