#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import {
  activeSubfolderIndexes,
  buildDocIndexRows,
  buildSubfolderIndexRows,
  damagedSubfolderIndexes,
  hasRootIndexTitleBlock,
  isRegenerableRootIndex,
  renderDocIndexTable,
  renderFullIndexFile,
  renderRootIndexFile,
  renderSubfolderIndexFile,
  ROOT_DOC_INDEX_PATH,
  SUBFOLDER_DOC_INDEXES,
} from './lib/doc-index-generate.ts';
import { root } from './checks/check-utils.ts';
import { booleanFlag, parseFlags, unknownFlagKeys, validateFlagShape } from './lib/argv-flags.ts';
import { resolveDocContract, type ArchiveRule } from './lib/doc-contract.ts';

// Issue #811 (ADR-031 Phase 1, Task 6) — thin CLI wrapper over doc-index-generate.ts. Default
// invocation prints the full generated markdown table (header + separator + rendered rows) to
// stdout. `--check` diffs the generated table's row block against the committed
// documentation/INDEX.md's row block and exits 1 on mismatch, 0 on match — a standalone manual
// tool, distinct from `bun run verify`'s own V-DOCHEALTH-01/02/04 gate (doc-health.check.ts,
// glob-discovered independently). Issue #832 (ADR-031 Phase 2, Task 5) hoisted the
// table-rendering logic into doc-index-generate.ts's `renderFullIndexFile` — this file's own
// local `renderFullTable`/`HEADER` retired in favor of it. `--write` regenerates the committed
// file in place through the same renderer the carry-step uses (`renderRootIndexFile`); it is the
// mechanical resolution for a conflict on that file (merge-conflict-protocol.md).

const DOCS_DIR = path.join(root, 'documentation');
// Own tree only: the same candidates as doc-health.check.ts, or `--write` could emit an index `verify` rejects.
const ARCHIVE_RULE = resolveDocContract(root, { mercureContractPaths: [] }).contract.archive;

/**
 * Regenerates per-folder indexes for any existing `SUBFOLDER_DOC_INDEXES` directories under
 * `docsDir`, then regenerates the root `INDEX.md`. Returns the repo-relative paths written.
 */
export const writeAllDocIndexes = (docsDir: string, rule?: ArchiveRule): string[] => {
  const written: string[] = [];
  for (const spec of SUBFOLDER_DOC_INDEXES) {
    const folderDir = path.join(docsDir, spec.folder);
    if (!fs.existsSync(folderDir) || !fs.statSync(folderDir).isDirectory()) continue;
    const subPath = path.join(docsDir, spec.relPath);
    const existing = fs.existsSync(subPath) ? fs.readFileSync(subPath, 'utf-8') : null;
    fs.writeFileSync(subPath, renderSubfolderIndexFile(existing, docsDir, spec, rule));
    written.push(spec.repoPath);
  }
  const rootIndexPath = path.join(docsDir, 'INDEX.md');
  const existingRoot = fs.existsSync(rootIndexPath) ? fs.readFileSync(rootIndexPath, 'utf-8') : null;
  fs.writeFileSync(rootIndexPath, renderRootIndexFile(existingRoot, docsDir, rule));
  written.push(ROOT_DOC_INDEX_PATH);
  return written;
};

function runWrite(): number {
  let written: string[];
  try {
    written = writeAllDocIndexes(DOCS_DIR, ARCHIVE_RULE);
  } catch (err) {
    process.stderr.write(`generate-doc-index --write: cannot write doc indexes: ${(err as Error).message}\n`);
    return 1;
  }
  process.stdout.write(`generate-doc-index --write: regenerated ${written.join(', ')}\n`);
  return 0;
}

export type CheckDocIndexResult =
  | { ok: true }
  | { ok: false; reason: 'missing-title' }
  | { ok: false; reason: 'damaged' }
  | { ok: false; reason: 'row-mismatch'; committedRowBlock: string; generated: string };

/** One failing index reported by `checkAllDocIndexes`, pairing its repo-relative path with the mismatch reason. */
export type DocIndexCheckFailure = {
  repoPath: string;
  result: Exclude<CheckDocIndexResult, { ok: true }>;
};

/** Aggregate outcome of `checkAllDocIndexes` across root `documentation/INDEX.md` and active per-folder indexes. */
export type CheckAllDocIndexesResult =
  | { ok: true; checked: string[] }
  | { ok: false; failures: DocIndexCheckFailure[] };

/**
 * Compares the committed root index against its generated row block. When the index is one
 * blackhole generates (`isRegenerableRootIndex`), a missing two-line title block (heading + blank
 * line) fails as `missing-title`; a foreign index is left alone.
 */
export const checkDocIndexContent = (committed: string, generated: string): CheckDocIndexResult => {
  // Extract the committed file's row block (everything between the header separator line and
  // the next non-`|`-prefixed line), so the diff compares row content only — not surrounding
  // prose/title, which the generator's output never includes.
  const lines = committed.split('\n');
  const separatorIdx = lines.findIndex((l) => /^\|\s*-+\s*\|/.test(l.trim()));
  const rowLines: string[] = [];
  if (separatorIdx !== -1) {
    for (let i = separatorIdx + 1; i < lines.length && lines[i]!.trim().startsWith('|'); i++) {
      rowLines.push(lines[i]!);
    }
  }
  const committedRowBlock = rowLines.join('\n');

  if (generated !== committedRowBlock) {
    return { ok: false, reason: 'row-mismatch', committedRowBlock, generated };
  }
  if (isRegenerableRootIndex(committed) && !hasRootIndexTitleBlock(committed)) {
    return { ok: false, reason: 'missing-title' };
  }
  return { ok: true };
};

/** Checks root `INDEX.md` and every active per-folder index under `docsDir`. */
export const checkAllDocIndexes = (docsDir: string, rule?: ArchiveRule): CheckAllDocIndexesResult => {
  const targets: Array<{ repoPath: string; filePath: string; generated: string }> = [
    {
      repoPath: ROOT_DOC_INDEX_PATH,
      filePath: path.join(docsDir, 'INDEX.md'),
      generated: renderDocIndexTable(buildDocIndexRows(docsDir, rule)),
    },
    ...activeSubfolderIndexes(docsDir).map((spec) => ({
      repoPath: spec.repoPath,
      filePath: path.join(docsDir, spec.relPath),
      generated: renderDocIndexTable(buildSubfolderIndexRows(docsDir, spec.folder, rule)),
    })),
  ];

  const damaged = new Set(damagedSubfolderIndexes(docsDir).map((spec) => spec.repoPath));
  const failures: DocIndexCheckFailure[] = [];
  for (const target of targets) {
    if (damaged.has(target.repoPath)) {
      failures.push({ repoPath: target.repoPath, result: { ok: false, reason: 'damaged' } });
      continue;
    }
    const committed = fs.existsSync(target.filePath) ? fs.readFileSync(target.filePath, 'utf-8') : '';
    const result = checkDocIndexContent(committed, target.generated);
    if (!result.ok) failures.push({ repoPath: target.repoPath, result });
  }
  return failures.length === 0 ? { ok: true, checked: targets.map((t) => t.repoPath) } : { ok: false, failures };
};

function runCheck(): number {
  const check = checkAllDocIndexes(DOCS_DIR, ARCHIVE_RULE);

  if (check.ok) {
    process.stdout.write('generate-doc-index --check: OK — generated output matches committed documentation/INDEX.md\n');
    return 0;
  }

  for (const { repoPath, result } of check.failures) {
    if (result.reason === 'missing-title') {
      process.stdout.write(
        `generate-doc-index --check: MISMATCH — ${repoPath} is missing its title block (heading + blank line); run bun scripts/generate-doc-index.ts --write\n`,
      );
      continue;
    }
    if (result.reason === 'damaged') {
      process.stdout.write(
        `generate-doc-index --check: MISMATCH — ${repoPath} is damaged (merge conflict markers or hand edits); run bun scripts/generate-doc-index.ts --write\n`,
      );
      continue;
    }
    process.stdout.write(`generate-doc-index --check: MISMATCH (${repoPath})\n`);
    process.stdout.write('--- committed ---\n');
    process.stdout.write(`${result.committedRowBlock}\n`);
    process.stdout.write('--- generated ---\n');
    process.stdout.write(`${result.generated}\n`);
  }
  return 1;
}

const KNOWN_FLAGS = ['check', 'write'];
const USAGE = 'Usage: bun run scripts/generate-doc-index.ts [--check | --write]';

export type DocIndexCliMode = 'print' | 'check' | 'write';

function failUsage(message: string): never {
  process.stderr.write(`generate-doc-index: ${message}\n${USAGE}\n`);
  process.exit(2);
}

export function parseCliMode(argv: string[], onError: (message: string) => never = failUsage): DocIndexCliMode {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) {
    onError(`unknown flag(s): ${unknown.map((key) => `--${key}`).join(', ')}`);
  }

  const check = booleanFlag(flags, 'check', onError);
  const write = booleanFlag(flags, 'write', onError);

  const problem = validateFlagShape(argv, { valueFlags: [], booleanFlags: KNOWN_FLAGS });
  if (problem) onError(problem);

  if (check && write) {
    onError('--check and --write cannot be combined');
  }
  if (check) return 'check';
  if (write) return 'write';
  return 'print';
}

function main(argv: string[] = process.argv.slice(2)): void {
  const mode = parseCliMode(argv);
  if (mode === 'check') {
    process.exit(runCheck());
  }
  if (mode === 'write') {
    process.exit(runWrite());
  }
  process.stdout.write(renderFullIndexFile(DOCS_DIR, ARCHIVE_RULE));
}

if (import.meta.main) {
  main();
}
