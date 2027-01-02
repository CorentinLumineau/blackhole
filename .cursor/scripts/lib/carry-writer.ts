import * as fs from 'fs';
import * as path from 'path';
import { realPathRefusal } from './carry-staged-artifacts.path-guard.ts';
import { normalizeCarryTargetPath } from './carry-target-allowlist.ts';
import type { ArchiveRule } from './doc-contract.ts';
import { ROOT_DOC_INDEX_PATH, isRegenerableRootIndex, renderRootIndexFile } from './doc-index-generate.ts';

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
  ownRootIndex?: boolean;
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
 * Auto-regenerates `documentation/INDEX.md` once after the per-entry write pass, preserving
 * whatever leading title block the existing file has and refusing regeneration if the file has
 * merge conflict markers, is not a regenerable blackhole index, or fails the symlink/protected-
 * tree gate. A consumer's own index (foreign header / custom layout without conflict markers) is
 * a lasting, correct state and is returned as a note; conflict markers or a damaged blackhole
 * index (blackhole's table header with non-regenerable content) are recorded as skipped entries
 * so the caller surfaces them as findings rather than silently ignoring them.
 */
export const regenerateRootDocIndex = (
  repoRoot: string,
  packageRoot: string | undefined,
  archiveRule: ArchiveRule,
  carriedPaths: string[],
  skipped: Array<{ index: number; reason: string }>,
): string | null => {
  const indexAbs = path.join(repoRoot, ROOT_DOC_INDEX_PATH);
  const indexRefusal = realPathRefusal(indexAbs, ROOT_DOC_INDEX_PATH, repoRoot, packageRoot);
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
      skipped.push({ index: -1, reason: `read failed for target_path "${ROOT_DOC_INDEX_PATH}": ${message}` });
      return null;
    }
  }
  if (existing !== null && hasConflictMarker(existing)) {
    skipped.push({
      index: -1,
      reason: `${ROOT_DOC_INDEX_PATH} contains merge conflict markers; regeneration skipped`,
    });
    return null;
  }
  if (!isRegenerableRootIndex(existing)) {
    if (existing !== null && hasBlackholeTableHeader(existing)) {
      skipped.push({
        index: -1,
        reason: `${ROOT_DOC_INDEX_PATH} has blackhole's table header but damaged or non-regenerable content; regeneration skipped`,
      });
      return null;
    }
    return `${ROOT_DOC_INDEX_PATH} is not a blackhole-generated index (foreign header or custom layout); left as it is`;
  }
  const written = writeCarryTarget(indexAbs, renderRootIndexFile(existing, path.join(repoRoot, 'documentation'), archiveRule));
  if (written.ok) {
    carriedPaths.push(ROOT_DOC_INDEX_PATH);
  } else {
    skipped.push({ index: -1, reason: `write failed for target_path "${ROOT_DOC_INDEX_PATH}": ${written.message}` });
  }
  return null;
};

/**
 * Executes a planned carry batch: each unique target path is written once with its final chained
 * content, write-step FS errors remain entry-scoped (issue #784 AC2/AC3), and root
 * `documentation/INDEX.md` is regenerated once at the end when triggered, unless the repo owns it.
 */
export const executeCarryPlan = (
  planned: PlannedCarryEntry[],
  pendingContent: ReadonlyMap<string, string>,
  ctx: ExecuteCarryContext,
): ExecuteCarryResult => {
  const carriedPaths: string[] = [];
  const skippedEntries: Array<{ index: number; reason: string }> = [];
  const writeOutcomes = new Map<string, WriteCarryResult>();
  let regenerateRootIndex = false;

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
    if (!ctx.ownRootIndex && shouldRegenerateRootIndex(entry)) regenerateRootIndex = true;
  }

  const note = regenerateRootIndex ? regenerateRootDocIndex(ctx.repoRoot, ctx.packageRoot, ctx.archiveRule, carriedPaths, skippedEntries) : null;

  return { carriedPaths, skippedEntries, notes: note === null ? [] : [note] };
};
