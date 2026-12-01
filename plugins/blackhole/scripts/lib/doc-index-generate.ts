import * as path from 'path';
import * as fs from 'fs';
import { parseMdFrontmatter, parseFrontmatterFields } from './build/content.ts';
import { byPathByteOrder, findTableBlock, renderIndexRowLine, walkMdFilesAbs, type RootIndexRow } from './check-common.ts';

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
const decodeYamlScalar = (raw: string): string => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

// The archival terminus is `documentation/_archive/<original path>`; any `_archive` path segment
// counts (mercure's rotation target `reference/_archive/` included). `milestones/_archived/` is
// the legacy terminus, still excluded so its existing docs stay out of the live index.
export const isArchivedDocPath = (relPath: string): boolean =>
  relPath.split('/').includes('_archive') || relPath.startsWith('milestones/_archived/');

const isExcludedPath = (relPath: string): boolean =>
  relPath === 'INDEX.md' || relPath.startsWith('decisions/') || isArchivedDocPath(relPath);

// A doc authored without a `summary:` key still gets a useful row: its first H1, flattened to one
// line with `|` replaced, since a row cell cannot hold either (parseIndexTableRows splits on `|`).
const h1Fallback = (body: string): string => {
  const h1 = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/m.exec(body)?.[1] ?? '';
  return h1.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
};

// Walks `docsDir`, excluding decisions/**, archived docs (_archive/** at any depth, legacy milestones/_archived/**), and INDEX.md itself
// (Touch-Paths scope), and builds one RootIndexRow per remaining doc from its frontmatter.
export const buildDocIndexRows = (docsDir: string): RootIndexRow[] => {
  const rows: RootIndexRow[] = walkMdFilesAbs(docsDir)
    .map((abs) => path.relative(docsDir, abs).split(path.sep).join('/'))
    .filter((relPath) => !isExcludedPath(relPath))
    .map((relPath) => docIndexRow(relPath, fs.readFileSync(path.join(docsDir, relPath), 'utf-8')));

  return rows.sort(byPathByteOrder);
};

/**
 * The root-index row for one doc, from its own frontmatter. `relPath` is relative to
 * `documentation/`. Returns null when the path is excluded from the root index (decisions/**,
 * archived docs per `isArchivedDocPath`, INDEX.md itself).
 */
export const rootIndexRowFor = (relPath: string, content: string): RootIndexRow | null =>
  isExcludedPath(relPath) ? null : docIndexRow(relPath, content);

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

export const renderFullIndexFile = (docsDir: string): string =>
  `${INDEX_TABLE_HEADER}\n${renderDocIndexTable(buildDocIndexRows(docsDir))}\n`;

/** Repo-relative path of the root index this module generates. */
export const ROOT_DOC_INDEX_PATH = 'documentation/INDEX.md';

/**
 * The whole root index file: the existing file's two-line title block (heading + blank line), or a
 * default one when there is no file yet, followed by the generated table. Writes nothing; each
 * caller owns its own file write.
 */
export const renderRootIndexFile = (existing: string | null, docsDir: string): string => {
  const titleBlock = existing === null ? '# Documentation Index\n\n' : `${existing.split('\n').slice(0, 2).join('\n')}\n`;
  return `${titleBlock}${renderFullIndexFile(docsDir)}`;
};

// Informational detail for a foreign root INDEX; doc-health-signal.ts excludes it from the doc_debt decision.
export const FOREIGN_INDEX_NOTE = 'foreign root INDEX, row ceiling not evaluated';

/**
 * Whether `renderRootIndexFile` may overwrite `existing` without destroying content it cannot
 * reproduce. `renderRootIndexFile` keeps only the first two lines (the title block) and rebuilds
 * one bare-path table, so the file is regenerable only when everything else is that table or
 * blank: an absent file, a title-only file, or one table whose header cells are exactly
 * blackhole's (case-sensitive) and whose data rows carry bare path cells. A foreign header, a
 * markdown-link path cell, prose or a heading below the title block, or a second table belongs
 * to the consumer's own index convention and must be left alone.
 */
export const isRegenerableRootIndex = (existing: string | null): boolean => {
  if (existing === null) return true;
  const lines = existing.split('\n');
  const { separatorIdx, blockEnd } = findTableBlock(lines);
  const cells = (line: string): string[] => line.split('|').map((c) => c.trim()).slice(1, -1);
  const TITLE_BLOCK_LINES = 2;
  const tableStart = separatorIdx === -1 ? -1 : separatorIdx - 1;
  const outsideIsBlank = lines.every(
    (l, i) => i < TITLE_BLOCK_LINES || (i >= tableStart && i < blockEnd) || l.trim() === ''
  );
  if (!outsideIsBlank) return false;
  if (separatorIdx === -1) return lines.slice(0, TITLE_BLOCK_LINES).every((l) => l.trim() === '' || l.trimStart().startsWith('#'));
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
export type DocIndexDiff = { dangling: string[]; orphan: string[]; stale: string[] };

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
