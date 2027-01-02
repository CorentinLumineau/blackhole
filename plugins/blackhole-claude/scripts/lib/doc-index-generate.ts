import * as path from 'path';
import * as fs from 'fs';
import { parseMdFrontmatter, parseFrontmatterFields } from './build/content.ts';
import { isArchivedDocPath, type ArchiveRule } from './doc-contract.ts';
import {
  byPathByteOrder,
  findTableBlock,
  parseIndexTableRows,
  renderIndexRowLine,
  splitUnescapedPipes,
  walkMdFilesAbs,
  type RootIndexRow,
} from './check-common.ts';

// Issue #811 (ADR-031 Phase 1) — pure generator half of the "generated-artifact + drift-check"
// pattern (Codebase Conventions table): tree walk + frontmatter read + sorted row build. Reuses
// walkMdFilesAbs, parseMdFrontmatter/parseFrontmatterFields, byPathByteOrder, and
// renderIndexRowLine from existing modules — no new tree-walk, parse, sort, or render logic
// (V-INT-02). Phase 2 wires this into a blocking `bun run verify` gate; Phase 1 only proves the
// generator's output round-trips against the hand-appended committed file (scripts/generate-doc-
// index.ts's --check flag, and doc-health.check.ts's advisory evaluateGeneratedIndexParity).

// `summary:`/`review_trigger:` frontmatter values are written as JSON-quoted YAML double-quoted
// scalars (the same convention `review_trigger`/`target` already use in-tree — see
// documentation/architecture.md) so a value containing a colon, a double quote, or a backtick
// round-trips safely through a single frontmatter line. JSON.stringify/JSON.parse is a strict
// subset of YAML's double-quoted scalar syntax, so reusing it here is not a second escaping
// implementation — it is the language's own JSON codec, not a repo utility (V-INT-02 governs
// reimplementing this repo's own helpers, not calling a built-in).
// Only a JSON string is decoded: an unquoted `null`, `true`, `2026` or `{}` is plain YAML text here.
const decodeYamlScalar = (raw: string): string => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'string' ? parsed : raw;
  } catch {
    return raw;
  }
};

// The archive predicate lives in the doc contract (`doc-contract.ts`); re-exported so existing
// importers keep one seam.
export { isArchivedDocPath };

/** Repo-relative path of the root index this module generates. */
export const ROOT_DOC_INDEX_PATH = 'documentation/INDEX.md';

/** Repo-relative path of the per-folder plans index (ADR-031 amendment, #4047). */
export const PLANS_DOC_INDEX_PATH = 'documentation/plans/INDEX.md';

/** Repo-relative path of the per-folder reviews index (ADR-031 amendment, #4047). */
export const REVIEWS_DOC_INDEX_PATH = 'documentation/reviews/INDEX.md';

export type SubfolderDocIndex = {
  /** Folder name under `documentation/`, e.g. `'plans'`. */
  readonly folder: string;
  /** Path relative to `documentation/`, e.g. `'plans/INDEX.md'`. */
  readonly relPath: string;
  /** Repo-relative path, e.g. `'documentation/plans/INDEX.md'`. */
  readonly repoPath: string;
  /** Default heading when the file is created or lacks a title block. */
  readonly defaultTitle: string;
  /** Static summary for the pointer row in the root `documentation/INDEX.md`. */
  readonly summary: string;
};

/** Per-folder generated indexes split out of the root index when present on disk (#4047). */
export const SUBFOLDER_DOC_INDEXES: readonly SubfolderDocIndex[] = [
  {
    folder: 'plans',
    relPath: 'plans/INDEX.md',
    repoPath: PLANS_DOC_INDEX_PATH,
    defaultTitle: '# Plans Index',
    summary: 'Per-folder index of durable implementation plans',
  },
  {
    folder: 'reviews',
    relPath: 'reviews/INDEX.md',
    repoPath: REVIEWS_DOC_INDEX_PATH,
    defaultTitle: '# Reviews Index',
    summary: 'Per-folder index of promoted PR review artifacts',
  },
];

/** Every generated documentation index path owned by this module (root + per-folder splits). */
export const GENERATED_DOC_INDEX_PATHS: readonly string[] = [
  ROOT_DOC_INDEX_PATH,
  ...SUBFOLDER_DOC_INDEXES.map((s) => s.repoPath),
];

/** Per-folder indexes currently active (committed on disk) under `docsDir`. */
export const activeSubfolderIndexes = (docsDir: string): SubfolderDocIndex[] =>
  SUBFOLDER_DOC_INDEXES.filter((spec) => fs.existsSync(path.join(docsDir, spec.relPath)));

/** Owning active per-folder index for a path relative to `documentation/`, or null when root owns it. */
export const subfolderIndexForRelPath = (docsDir: string, relPath: string): SubfolderDocIndex | null =>
  activeSubfolderIndexes(docsDir).find((spec) => relPath.startsWith(`${spec.folder}/`)) ?? null;

/** Looks up a per-folder index spec by its repo-relative path (`documentation/<folder>/INDEX.md`). */
export const subfolderIndexSpecByRepoPath = (repoPath: string): SubfolderDocIndex | undefined =>
  SUBFOLDER_DOC_INDEXES.find((spec) => spec.repoPath === repoPath);

const isExcludedPath = (relPath: string, rule?: ArchiveRule): boolean =>
  relPath === 'INDEX.md' || relPath.startsWith('decisions/') || isArchivedDocPath(relPath, rule);

// A doc authored without a `summary:` key still gets a useful row: its first H1, flattened to one
// line with `|` replaced, since a row cell cannot hold either (parseIndexTableRows splits on `|`).
const h1Fallback = (body: string): string => {
  const h1 = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/m.exec(body)?.[1] ?? '';
  return h1.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
};

// Walks `docsDir`, excluding decisions/**, archived docs (_archive/** at any depth, legacy
// milestones/_archived/**), INDEX.md itself, and any folder whose own per-folder INDEX.md exists
// on disk (replaced by one pointer row to `<folder>/INDEX.md`), and builds one RootIndexRow per
// remaining doc from its frontmatter.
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
 * Walks `path.join(docsDir, folder)`, excluding `INDEX.md` itself and archived docs, and builds
 * folder-relative `RootIndexRow`s (same bare-filename convention as `decisions/INDEX.md`), sorted
 * by `byPathByteOrder`.
 */
export const buildSubfolderIndexRows = (docsDir: string, folder: string, rule?: ArchiveRule): RootIndexRow[] => {
  const folderDir = path.join(docsDir, folder);
  if (!fs.existsSync(folderDir)) return [];
  const rows: RootIndexRow[] = walkMdFilesAbs(folderDir)
    .map((abs) => path.relative(folderDir, abs).split(path.sep).join('/'))
    .filter((subRel) => subRel !== 'INDEX.md' && !isArchivedDocPath(`${folder}/${subRel}`, rule))
    .map((subRel) => docIndexRow(subRel, fs.readFileSync(path.join(folderDir, subRel), 'utf-8')));

  return rows.sort(byPathByteOrder);
};

/**
 * The root-index row for one doc, from its own frontmatter. `relPath` is relative to
 * `documentation/`. Returns null when the path is excluded from the root index (decisions/**,
 * archived docs per `isArchivedDocPath`, INDEX.md itself).
 */
export const rootIndexRowFor = (relPath: string, content: string, rule?: ArchiveRule): RootIndexRow | null =>
  isExcludedPath(relPath, rule) ? null : docIndexRow(relPath, content);

/** One root-index row built from a doc's own frontmatter (summary falls back to the first H1). */
export const docIndexRow = (relPath: string, content: string): RootIndexRow => {
  const { frontmatter, body } = parseMdFrontmatter(content);
  const fm = parseFrontmatterFields(frontmatter);
  return {
    path: relPath,
    summary: (fm.summary ? decodeYamlScalar(fm.summary) : '') || h1Fallback(body),
    type: fm.type ?? '',
    status: fm.status ?? '',
    reviewTrigger: fm.review_trigger ? decodeYamlScalar(fm.review_trigger) : '',
  };
};

export const renderDocIndexTable = (rows: RootIndexRow[]): string => rows.map(renderIndexRowLine).join('\n');

// Issue #832 (ADR-031 Phase 2, Task 5) — hoisted from scripts/generate-doc-index.ts's former
// local `renderFullTable`/`HEADER` (title row + separator row + generated rows), so both the CLI
// and the carry-time auto-regeneration (carry-staged-artifacts.ts, Task 7) call one shared
// renderer rather than two (V-INT-02/V-DRY-01). Callers overwriting the whole
// documentation/INDEX.md file are responsible for the document's own leading `# Documentation
// Index` heading + blank line, which this function does not include (this renders the table
// portion only, exactly matching the CLI's pre-existing default output).
const INDEX_TABLE_HEADER =
  '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|';

export const renderFullIndexFile = (docsDir: string, rule?: ArchiveRule): string =>
  `${INDEX_TABLE_HEADER}\n${renderDocIndexTable(buildDocIndexRows(docsDir, rule))}\n`;

export const renderFullSubfolderIndexFile = (docsDir: string, folder: string, rule?: ArchiveRule): string =>
  `${INDEX_TABLE_HEADER}\n${renderDocIndexTable(buildSubfolderIndexRows(docsDir, folder, rule))}\n`;

const DEFAULT_TITLE_BLOCK = '# Documentation Index\n\n';

const isMarkdownHeading = (line: string): boolean => /^#{1,6}[ \t]+\S/.test(line.trim());

/**
 * Whether `content` starts with a two-line title block (a Markdown heading followed by a blank
 * line).
 */
export const hasRootIndexTitleBlock = (content: string): boolean => {
  const lines = content.split('\n');
  if (lines.length < 2) return false;
  return isMarkdownHeading(lines[0]!) && lines[1]!.trim() === '';
};

const renderIndexFileWithTitle = (existing: string | null, defaultTitleBlock: string, fullTable: string): string => {
  const lines = existing === null ? [] : existing.split('\n');
  const keepHeading =
    existing !== null &&
    (hasRootIndexTitleBlock(existing) ||
      (isMarkdownHeading(lines[0] ?? '') && (lines[1] ?? '').trimStart().startsWith('|')));
  const titleBlock = keepHeading ? `${lines[0]!.trimEnd()}\n\n` : defaultTitleBlock;
  return `${titleBlock}${fullTable}`;
};

/**
 * The whole root index file: the existing file's two-line title block (heading + blank line) when
 * it has one (or its leading heading with a blank line restored when the table immediately follows
 * it), or the default title block otherwise, followed by the generated table. Writes nothing; each
 * caller owns its own file write.
 */
export const renderRootIndexFile = (existing: string | null, docsDir: string, rule?: ArchiveRule): string =>
  renderIndexFileWithTitle(existing, DEFAULT_TITLE_BLOCK, renderFullIndexFile(docsDir, rule));

/**
 * The whole per-folder index file (e.g. `documentation/plans/INDEX.md`): preserves any existing
 * leading heading or falls back to `spec.defaultTitle`, followed by the generated folder table.
 */
export const renderSubfolderIndexFile = (
  existing: string | null,
  docsDir: string,
  spec: SubfolderDocIndex,
  rule?: ArchiveRule,
): string => renderIndexFileWithTitle(existing, `${spec.defaultTitle}\n\n`, renderFullSubfolderIndexFile(docsDir, spec.folder, rule));

// Informational detail for a foreign root INDEX; doc-health-signal.ts excludes it from the doc_debt decision.
export const FOREIGN_INDEX_NOTE = 'foreign root INDEX, row ceiling not evaluated';

/**
 * Whether `renderRootIndexFile` may overwrite `existing` without destroying content it cannot
 * reproduce. `renderRootIndexFile` keeps only the first two lines when they are a title block and
 * rebuilds one bare-path table, so the file is regenerable only when everything else is that table
 * or blank: an absent file, a title-only file, or one table whose header cells are exactly
 * blackhole's (case-sensitive) and whose data rows carry bare path cells (with an optional
 * single heading on line 0 and blank line 1). A foreign header, a markdown-link path cell, prose
 * or a heading below line 0, non-heading prose before the table, or a second table belongs to the
 * consumer's own index convention and must be left alone.
 */
export const isRegenerableRootIndex = (existing: string | null): boolean => {
  if (existing === null) return true;
  const lines = existing.split('\n');
  const { separatorIdx, blockEnd } = findTableBlock(lines);
  if (separatorIdx === 0) return false;
  const cells = (line: string): string[] => line.split('|').map((c) => c.trim()).slice(1, -1);
  const TITLE_BLOCK_LINES = 2;
  const tableStart = separatorIdx === -1 ? -1 : separatorIdx - 1;
  const outsideIsBlank = lines.every(
    (l, i) => i < TITLE_BLOCK_LINES || (i >= tableStart && i < blockEnd) || l.trim() === ''
  );
  if (!outsideIsBlank) return false;
  const preambleEnd = separatorIdx === -1 ? TITLE_BLOCK_LINES : Math.min(TITLE_BLOCK_LINES, tableStart);
  if (preambleEnd >= 1) {
    const first = lines[0] ?? '';
    if (first.trim() !== '' && !isMarkdownHeading(first)) return false;
  }
  if (preambleEnd >= 2 && (lines[1] ?? '').trim() !== '') return false;
  if (separatorIdx === -1) return true;
  if (cells(lines[tableStart] ?? '').join(',') !== cells(INDEX_TABLE_HEADER.split('\n')[0]).join(',')) return false;
  return lines.slice(separatorIdx + 1, blockEnd).every((row) => !/^\[.*\]\(.*\)$/.test(cells(row)[0] ?? ''));
};

// Issue #832 (ADR-031 Phase 2) — the one shared diff `doc-health.check.ts`'s V-DOCHEALTH-01/02/04
// checks all consume, computed once against the same `RootIndexRow[]` shape both the committed
// table (`parseRootIndexRows`) and the generator (`buildDocIndexRows`) already produce, rather
// than three separate comparisons of the same two arrays (V-DRY-01/V-INT-02). `dangling` = a
// committed row whose path has no corresponding generated row (the file no longer exists, or was
// never eligible per `isExcludedPath`); `orphan` = a generated row with no corresponding
// committed row (a doc with no INDEX.md entry); `stale` = a path present on both sides whose
// `summary`/`type`/`status`/`reviewTrigger` content differs — the round-trip-parity duty
// `evaluateGeneratedIndexParity` (Phase 1, advisory) retired in favor of this blocking bucket.
// `misordered` = every row is there and correct, but the table is not the generated one: rows swapped or repeated.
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
