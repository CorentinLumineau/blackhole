import * as fs from 'fs';
import * as path from 'path';
import type { CheckResult } from '../checks/check-utils.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { walkMdFilesAbs } from './check-common.ts';
import { BUNDLED_DOC_CONTRACT, type ArchiveRule, type DocContract } from './doc-contract.ts';
import { isArchivedDocPath } from './doc-index-generate.ts';

// Pure doc-governance evaluators (V-DOC-GOV-02 frontmatter presence, V-DOC-GOV-03 canonical
// filename) and the shared doc-file collector split out of scripts/checks/doc-health.check.ts (#3426).

export type DocFile = { relPath: string; content: string };

export const isIndexFile = (relPath: string): boolean => path.basename(relPath) === 'INDEX.md';

// Walks `docsDir` (fixture in tests, DOCS_DIR in production) via the shared tree-walker (V-INT-02).
export const collectDocFiles = (docsDir: string): DocFile[] =>
  walkMdFilesAbs(docsDir).map((abs) => ({
    relPath: path.relative(docsDir, abs).split(path.sep).join('/'),
    content: fs.readFileSync(abs, 'utf-8'),
  }));

// V-DOC-GOV-02 (reused): lifecycle frontmatter present on every doc, excluding INDEX.md and archived docs (`isArchivedDocPath`).
// `present` maps each key the doc contract requires (`lifecycle.required_keys`) to whether the doc carries it.
export type FrontmatterPresence = {
  relPath: string;
  present: Record<string, boolean>;
};

export type MissingFrontmatter = { relPath: string; keys: string[] };

// Single V-DOC-GOV-02 decision: every candidate doc (INDEX.md and archived docs excluded) with its missing keys.
export const findMissingFrontmatter = (
  files: FrontmatterPresence[],
  requiredKeys: readonly string[] = BUNDLED_DOC_CONTRACT.lifecycle.required_keys,
  rule?: ArchiveRule,
): MissingFrontmatter[] =>
  files
    .filter((f) => !isIndexFile(f.relPath) && !isArchivedDocPath(f.relPath, rule))
    .map((f) => ({ relPath: f.relPath, keys: requiredKeys.filter((key) => !f.present[key]) }))
    .filter((m) => m.keys.length > 0);

export const evaluateFrontmatterPresence = (docsDir: string, contract: DocContract = BUNDLED_DOC_CONTRACT): CheckResult => {
  const presence = collectDocFiles(docsDir).map((f): FrontmatterPresence => {
    const fm = parseFrontmatterFields(parseMdFrontmatter(f.content).frontmatter);
    return { relPath: f.relPath, present: Object.fromEntries(contract.lifecycle.required_keys.map((key) => [key, !!fm[key]])) };
  });
  const missing = findMissingFrontmatter(presence, contract.lifecycle.required_keys, contract.archive).map((m) => `${m.relPath} (${m.keys.join(', ')})`);
  return missing.length
    ? { id: 'V-DOC-GOV-02', ok: true, detail: `missing lifecycle frontmatter: ${missing.join(', ')}` }
    : { id: 'V-DOC-GOV-02', ok: true };
};

// V-DOC-GOV-03 (reused): canonical filename — no `-YYYY-MM-DD` suffix; ADR-*.md/INDEX.md exempt.
const ADR_FILENAME = /^ADR-\d+-.*\.md$/;
const DATE_STAMP_SUFFIX = /-\d{4}-\d{2}-\d{2}\.md$/;

export const findDateStampedFilenames = (relPaths: string[]): string[] =>
  relPaths.filter((p) => {
    const base = path.basename(p);
    if (base === 'INDEX.md' || ADR_FILENAME.test(base)) return false;
    return DATE_STAMP_SUFFIX.test(base);
  });

export const evaluateCanonicalNaming = (docsDir: string): CheckResult => {
  const violating = findDateStampedFilenames(collectDocFiles(docsDir).map((f) => f.relPath));
  return violating.length
    ? { id: 'V-DOC-GOV-03', ok: true, detail: `date-stamped filenames: ${violating.join(', ')}` }
    : { id: 'V-DOC-GOV-03', ok: true };
};
