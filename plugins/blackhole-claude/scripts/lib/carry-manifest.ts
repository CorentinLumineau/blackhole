import * as fs from 'fs';
import { readJsonFile } from './fs.ts';
import { isObject } from './worker-json/predicates.ts';

// Manifest loading (shape guard) and per-entry field validation for the carry step.
// Strictly acyclic (`carry-staged-artifacts.ts` -> here -> `fs.ts`, `worker-json/predicates.ts`).

export type ManifestEntry = {
  route: string;
  sub_mode: string | null;
  produced_by: string;
  declared_at: string;
  staged_path: string;
  target_path: string;
  target_kind: string;
  // Issue #832 (ADR-031 Phase 2, Task 7c): optional — authored directly on a `new_file` entry
  // (investigator notes, durable plans) in place of the retired paired `append_row` root-INDEX
  // entry. `rewriteInvestigatorFrontmatter` writes it onto the promoted note when present.
  summary?: string;
  [key: string]: unknown;
};

export type Manifest = {
  issue: number;
  updated_at: string;
  entries: ManifestEntry[];
};

export type ValidEntry = ManifestEntry & { target_kind: 'new_file' | 'append_row' };

export type SkippedEntry = { index: number; reason: string };

const REQUIRED_FIELDS = [
  'route',
  'sub_mode',
  'produced_by',
  'declared_at',
  'staged_path',
  'target_path',
  'target_kind',
] as const;

/**
 * Manifest shape guard (`implementer.md` § Carry Staged Artifacts, Defensive shape guard). An
 * absent manifest is a distinct, non-error no-op ("nothing was staged for this issue") —
 * `readJsonFile` covers the zero-byte/unparseable case once existence is confirmed, closing the
 * `jq empty` pitfall documented at `blackhole-state.md` § Write protocol (never conflate the two
 * — a failed staging write must not be silently read as "nothing staged").
 *
 * An entry that is not an object is refused on stderr and becomes `{}`: every reader may then read a
 * field of it, the other entries keep their index, and `validateEntries` still skips it, so a carry
 * of nothing else keeps failing.
 */
export const parseManifestFile = (manifestPath: string): Manifest | null => {
  if (!fs.existsSync(manifestPath)) return null;
  let parsed: unknown;
  try {
    parsed = readJsonFile(manifestPath, manifestPath);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${reason} — staging write failed; do not skip the carry (zero-byte or unparseable manifest)`);
  }
  const shape = Array.isArray(parsed) ? 'a bare array' : parsed === null ? 'null' : typeof parsed;
  if (shape !== 'object' || !Array.isArray((parsed as { entries?: unknown }).entries)) {
    throw new Error(
      `${manifestPath}: a staging manifest is an object {issue, updated_at, entries: [...]} ` +
        `(blackhole-state.md § Staging), got ${shape === 'object' ? 'an object with no entries array' : shape}`,
    );
  }
  const manifest = parsed as Manifest;
  const entries = manifest.entries.map((entry: unknown, index) => {
    if (isObject(entry)) return entry as ManifestEntry;
    console.error(`${manifestPath}: refused entries[${index}]: not an object`);
    return {} as ManifestEntry;
  });
  return { ...manifest, entries };
};

/**
 * Per-entry field validation. A malformed entry (missing required field, or an out-of-enum
 * `target_kind`) is skipped with a reason and never fatal to the rest of the manifest.
 */
export const validateEntries = (
  entries: unknown[],
): { valid: ValidEntry[]; skipped: SkippedEntry[] } => {
  const valid: ValidEntry[] = [];
  const skipped: SkippedEntry[] = [];

  entries.forEach((raw, index) => {
    const entry: Record<string, unknown> = isObject(raw) ? raw : {};
    const missing = REQUIRED_FIELDS.filter((field) => {
      if (field === 'sub_mode') return !(field in entry); // sub_mode may be null but must be present
      const value = entry[field];
      return value === undefined || value === null || value === '';
    });
    if (missing.length > 0) {
      skipped.push({ index, reason: `missing required field(s): ${missing.join(', ')}` });
      return;
    }
    if (entry.target_kind !== 'new_file' && entry.target_kind !== 'append_row') {
      skipped.push({
        index,
        reason: `target_kind must be "new_file" or "append_row", got ${JSON.stringify(entry.target_kind)}`,
      });
      return;
    }
    valid.push(entry as ValidEntry);
  });

  return { valid, skipped };
};
