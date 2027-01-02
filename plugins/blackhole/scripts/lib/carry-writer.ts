import * as fs from 'fs';
import * as path from 'path';
import { realPathRefusal } from './carry-staged-artifacts.path-guard.ts';
import { normalizeCarryTargetPath } from './carry-target-allowlist.ts';
import type { ArchiveRule } from './doc-contract.ts';
import {
  ROOT_DOC_INDEX_PATH,
  SUBFOLDER_DOC_INDEXES,
  isRegenerableRootIndex,
  renderRootIndexFile,
  renderSubfolderIndexFile,
  subfolderIndexForRelPath,
  subfolderIndexSpecByRepoPath,
} from './doc-index-generate.ts';

// Disk write pass and post-carry `documentation/INDEX.md` regeneration for `carryManifest`.
// Strictly acyclic (`carry-staged-artifacts.ts` -> here -> `carry-staged-artifacts.path-guard.ts`).

export type WriteCarryResult = { ok: true } | { ok: false; message: string };

export type PlannedCarryEntry = {
  index: number;
  target_path: string;
  target_kind: 'new_file' | 'append_row';
  targetAbs: string;
};

export type ExecuteCarryContext = {
  repoRoot: string;
  packageRoot?: string;
  archiveRule: ArchiveRule;
};

export type ExecuteCarryResult = {
  carriedPaths: string[];
  skippedEntries: Array<{ index: number; reason: string }>;
  notes: string[];
};

/**
 * Shared write step for carried targets — identical mkdir/write/catch shape. Never throws: it
 * resolves to `{ ok: false }` so write failures stay entry-scoped rather than fatal.
 */
export const writeCarryTarget = (targetAbs: string, content: string): WriteCarryResult => {
  try {
    fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
    fs.writeFileSync(targetAbs, content);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message };
  }
};

/**
 * True when a carried entry triggers root `documentation/INDEX.md` regeneration (issue #832,
 * ADR-031 Phase 2, Task 7b): a `new_file` entry under `documentation/` outside
 * `documentation/decisions/` (which is governed by its own per-folder INDEX.md).
 */
export const shouldRegenerateRootIndex = (entry: { target_kind: string; target_path: string }): boolean => {
  const normalized = normalizeCarryTargetPath(entry.target_path);
  return (
    entry.target_kind === 'new_file' &&
    normalized.startsWith('documentation/') &&
    !normalized.startsWith('documentation/decisions/')
  );
};

const UNAMBIGUOUS_CONFLICT_MARKER_LINE = /^(?:<{7,}|>{7,}|\|{7,})(?:[ \t].*)?$/;
const CONFLICT_SEPARATOR_LINE = /^={7,}$/;

const BLACKHOLE_INDEX_HEADER_CELLS = 'path,summary,type,status,review_trigger';

const isNonSetextPredecessor = (prev: string | undefined): boolean => {
  if (prev === undefined) return true;
  const trimmed = prev.trim();
  return trimmed === '' || trimmed.startsWith('|') || /^#{1,6}(?:[ \t]|$)/.test(trimmed);
};

const hasConflictMarker = (content: string): boolean => {
  const lines = content.split(/\r?\n/);
  if (lines.some((line) => UNAMBIGUOUS_CONFLICT_MARKER_LINE.test(line))) return true;
  return lines.some((line, i) => CONFLICT_SEPARATOR_LINE.test(line) && isNonSetextPredecessor(lines[i - 1]));
};

const pipeRowCells = (line: string): string[] =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

const hasBlackholeTableHeader = (content: string): boolean =>
  content
    .split(/\r?\n/)
    .some((line) => line.trimStart().startsWith('|') && pipeRowCells(line).join(',') === BLACKHOLE_INDEX_HEADER_CELLS);

/**
 * Auto-regenerates one generated documentation index (`documentation/INDEX.md`,
 * `documentation/plans/INDEX.md`, or `documentation/reviews/INDEX.md`), preserving its leading
 * title block and refusing regeneration if the file has merge conflict markers, is not a
 * regenerable blackhole index, or fails the symlink/protected-tree gate. A consumer's own index
 * (foreign header / custom layout without conflict markers) is a lasting, correct state and is
 * returned as a note; conflict markers or a damaged blackhole index are recorded as skipped
 * entries so the caller surfaces them as findings rather than silently ignoring them.
 */
const regenerateDocIndexFile = (
  repoRoot: string,
  packageRoot: string | undefined,
  indexRepoPath: string,
  render: (existing: string | null) => string,
  carriedPaths: string[],
  skipped: Array<{ index: number; reason: string }>,
): string | null => {
  const indexAbs = path.join(repoRoot, indexRepoPath);
  const indexRefusal = realPathRefusal(indexAbs, indexRepoPath, repoRoot, packageRoot);
  if (indexRefusal !== null) {
    skipped.push({ index: -1, reason: indexRefusal });
    return null;
  }
  let existing: string | null = null;
  if (fs.existsSync(indexAbs)) {
    try {
      existing = fs.readFileSync(indexAbs, 'utf-8');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      skipped.push({ index: -1, reason: `read failed for target_path "${indexRepoPath}": ${message}` });
      return null;
    }
  }
  if (existing !== null && hasConflictMarker(existing)) {
    skipped.push({
      index: -1,
      reason: `${indexRepoPath} contains merge conflict markers; regeneration skipped`,
    });
    return null;
  }
  if (!isRegenerableRootIndex(existing)) {
    if (existing !== null && hasBlackholeTableHeader(existing)) {
      skipped.push({
        index: -1,
        reason: `${indexRepoPath} has blackhole's table header but damaged or non-regenerable content; regeneration skipped`,
      });
      return null;
    }
    return `${indexRepoPath} is not a blackhole-generated index (foreign header or custom layout); left as it is`;
  }
  const written = writeCarryTarget(indexAbs, render(existing));
  if (written.ok) {
    carriedPaths.push(indexRepoPath);
  } else {
    skipped.push({ index: -1, reason: `write failed for target_path "${indexRepoPath}": ${written.message}` });
  }
  return null;
};

/**
 * Auto-regenerates `documentation/INDEX.md` once after the per-entry write pass.
 */
export const regenerateRootDocIndex = (
  repoRoot: string,
  packageRoot: string | undefined,
  archiveRule: ArchiveRule,
  carriedPaths: string[],
  skipped: Array<{ index: number; reason: string }>,
): string | null =>
  regenerateDocIndexFile(
    repoRoot,
    packageRoot,
    ROOT_DOC_INDEX_PATH,
    (existing) => renderRootIndexFile(existing, path.join(repoRoot, 'documentation'), archiveRule),
    carriedPaths,
    skipped,
  );

/**
 * Executes a planned carry batch: each unique target path is written once with its final chained
 * content, write-step FS errors remain entry-scoped (issue #784 AC2/AC3), and each owning
 * generated documentation index (`documentation/plans/INDEX.md`, `documentation/reviews/INDEX.md`,
 * or root `documentation/INDEX.md`) is regenerated once at the end when triggered.
 */
export const executeCarryPlan = (
  planned: PlannedCarryEntry[],
  pendingContent: ReadonlyMap<string, string>,
  ctx: ExecuteCarryContext,
): ExecuteCarryResult => {
  const carriedPaths: string[] = [];
  const skippedEntries: Array<{ index: number; reason: string }> = [];
  const writeOutcomes = new Map<string, WriteCarryResult>();
  const indexesToRegenerate = new Set<string>();
  const docsDir = path.join(ctx.repoRoot, 'documentation');

  for (const entry of planned) {
    let written = writeOutcomes.get(entry.targetAbs);
    if (!written) {
      written = writeCarryTarget(entry.targetAbs, pendingContent.get(entry.targetAbs) ?? '');
      writeOutcomes.set(entry.targetAbs, written);
    }
    if (!written.ok) {
      skippedEntries.push({ index: entry.index, reason: `write failed for target_path "${entry.target_path}": ${written.message}` });
      continue;
    }
    carriedPaths.push(entry.target_path);
    if (shouldRegenerateRootIndex(entry)) {
      const relUnderDocs = normalizeCarryTargetPath(entry.target_path).slice('documentation/'.length);
      const sub = subfolderIndexForRelPath(docsDir, relUnderDocs);
      indexesToRegenerate.add(sub ? sub.repoPath : ROOT_DOC_INDEX_PATH);
    }
  }

  const notes: string[] = [];
  const orderedTargets = [...SUBFOLDER_DOC_INDEXES.map((s) => s.repoPath), ROOT_DOC_INDEX_PATH].filter((p) =>
    indexesToRegenerate.has(p),
  );
  for (const indexRepoPath of orderedTargets) {
    const sub = subfolderIndexSpecByRepoPath(indexRepoPath);
    const note = sub
      ? regenerateDocIndexFile(
          ctx.repoRoot,
          ctx.packageRoot,
          sub.repoPath,
          (existing) => renderSubfolderIndexFile(existing, docsDir, sub, ctx.archiveRule),
          carriedPaths,
          skippedEntries,
        )
      : regenerateRootDocIndex(ctx.repoRoot, ctx.packageRoot, ctx.archiveRule, carriedPaths, skippedEntries);
    if (note !== null) notes.push(note);
  }

  return { carriedPaths, skippedEntries, notes };
};
