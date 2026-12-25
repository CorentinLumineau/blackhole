import * as fs from 'fs';
import * as path from 'path';
import type { CheckResult } from '../checks/check-utils.ts';
import { findAdrsMissingIndexRow } from './adr-index-presence.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { parseIndexTableRows } from './check-common.ts';
import { BUNDLED_DOC_CONTRACT, type ArchiveRule, type DocContract } from './doc-contract.ts';
import { collectDocFiles, isIndexFile } from './doc-health-governance.ts';
import { FOREIGN_INDEX_NOTE, isArchivedDocPath, isRegenerableRootIndex } from './doc-index-generate.ts';
import { adrStatusDetail, docTypeDetail, nonEnumStatusDetail } from './doc-status-vocabulary.ts';
import { malformedTriggerDetail } from './review-trigger-grammar.ts';

// Pure doc-tree health evaluators (V-DOCHEALTH-03, advisory — never blocking) split out of
// scripts/checks/doc-health.check.ts (#3426). Thresholds, types and statuses come from the doc
// contract, never hardcoded here.

export type ParsedDoc = { relPath: string; fm: Record<string, string> };

export const findOversizedDocs = (files: { relPath: string; lineCount: number }[], ceiling: number): string[] =>
  files.filter((f) => !isIndexFile(f.relPath) && f.lineCount > ceiling).map((f) => f.relPath);

export const isRootIndexRowCeilingExceeded = (rowCount: number, ceiling: number): boolean => rowCount > ceiling;

export const isTreeSizeAdvisoryExceeded = (fileCount: number, advisory: number): boolean => fileCount > advisory;

export const findStaleDeprecatedDocs = (
  files: { relPath: string; status: string; lastUpdated: string }[],
  windowDays: number,
  now: Date = new Date(),
  rule?: ArchiveRule,
): string[] =>
  files
    .filter((f) => !isIndexFile(f.relPath) && !f.relPath.startsWith('decisions/') && !isArchivedDocPath(f.relPath, rule))
    .map((f) => ({ relPath: f.relPath, status: f.status, updatedAt: Date.parse(f.lastUpdated) }))
    .filter((f) => f.status === 'deprecated' && !Number.isNaN(f.updatedAt) && (now.getTime() - f.updatedAt) / 86_400_000 > windowDays)
    .map((f) => f.relPath);

export const rootIndexRowCeilingDetail = (docsDir: string, ceiling: number): string | null => {
  const indexAbs = path.join(docsDir, 'INDEX.md');
  if (!fs.existsSync(indexAbs)) return null;
  const indexContent = fs.readFileSync(indexAbs, 'utf-8');
  // A foreign index is not blackhole's table, so counting its rows would invent a number.
  if (!isRegenerableRootIndex(indexContent)) return FOREIGN_INDEX_NOTE;
  const rowCount = parseIndexTableRows(indexContent).length;
  return isRootIndexRowCeilingExceeded(rowCount, ceiling)
    ? `INDEX.md row count ${rowCount} exceeds ${ceiling}`
    : null;
};

export const collectVocabularyDetails = (docs: ParsedDoc[], contract: DocContract): string[] => {
  const live = docs.filter((d) => !isIndexFile(d.relPath) && !isArchivedDocPath(d.relPath, contract.archive));
  return [
    malformedTriggerDetail(live),
    nonEnumStatusDetail(live, contract.frontmatter.status),
    adrStatusDetail(live, contract.adr.status),
    docTypeDetail(live, contract.frontmatter.type),
  ].filter((detail): detail is string => Boolean(detail));
};

const staleDeprecatedDetail = (docs: ParsedDoc[], windowDays: number, rule: ArchiveRule): string | null => {
  const stale = findStaleDeprecatedDocs(
    docs.map((d) => ({ relPath: d.relPath, status: d.fm.status ?? '', lastUpdated: d.fm.last_updated ?? '' })),
    windowDays,
    new Date(),
    rule,
  );
  return stale.length ? `deprecated past ${windowDays}-day window: ${stale.join(', ')}` : null;
};

export const evaluateDocTreeHealth = (docsDir: string, contract: DocContract = BUNDLED_DOC_CONTRACT): CheckResult => {
  const { thresholds, archive: rule } = contract;
  const files = collectDocFiles(docsDir);
  const docs = files.map((f): ParsedDoc => ({
    relPath: f.relPath,
    fm: parseFrontmatterFields(parseMdFrontmatter(f.content).frontmatter),
  }));

  const oversized = findOversizedDocs(
    files.map((f) => ({ relPath: f.relPath, lineCount: f.content.split('\n').length })),
    thresholds.single_doc_lines,
  );
  const noRow = findAdrsMissingIndexRow(docsDir);

  const details = [
    oversized.length ? `over ${thresholds.single_doc_lines}-line ceiling: ${oversized.join(', ')}` : null,
    rootIndexRowCeilingDetail(docsDir, thresholds.root_index_rows),
    noRow.length ? `ADR files with no decisions/INDEX.md row: ${noRow.join(', ')}` : null,
    isTreeSizeAdvisoryExceeded(files.length, thresholds.tree_files_advisory)
      ? `tree file count ${files.length} exceeds ${thresholds.tree_files_advisory}`
      : null,
    staleDeprecatedDetail(docs, thresholds.deprecation_window_days, rule),
    ...collectVocabularyDetails(docs, contract),
  ].filter((detail): detail is string => Boolean(detail));

  return details.length ? { id: 'V-DOCHEALTH-03', ok: true, detail: details.join('; ') } : { id: 'V-DOCHEALTH-03', ok: true };
};
