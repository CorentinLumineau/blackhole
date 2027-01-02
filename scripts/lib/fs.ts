import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// ADR-007 R6 — the one shared tree-walker + fixture kit. build.ts, verify checks, tree-shape
// tests, and bun:test fixtures across scripts/ migrate onto these three primitives instead of
// each defining its own recursive walk / temp-dir / cleanup loop (V-INT-02).

// Recursive, directory-safe file walk rooted at an absolute directory. Guards each entry with
// isDirectory() (following symlinks via statSync so a symlinked directory is recursed into and
// a symlinked file is returned like any other file) before recursing, so a subdirectory never
// reaches a file-read call site and triggers EISDIR (#216). Returns [] for a directory that
// does not exist. A dangling symlink (target does not exist) is skipped rather than stat'ed —
// fs.statSync() follows the link and throws ENOENT synchronously for an unresolvable target, and
// no caller catches it, so an unresolvable link is treated as neither dir nor file (#274).
export const walkFilesAbs = (absDir: string): string[] => {
  if (!fs.existsSync(absDir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const full = path.join(absDir, entry.name);
    if (entry.isSymbolicLink() && !fs.existsSync(full)) {
      console.error(`walkFilesAbs: skipping broken symlink ${full}`);
      continue;
    }
    const isDir = entry.isSymbolicLink() ? fs.statSync(full).isDirectory() : entry.isDirectory();
    if (isDir) out.push(...walkFilesAbs(full));
    else out.push(full);
  }
  return out;
};

// Shared bun:test fixture helper: creates a fresh, empty temp directory under the OS tmpdir.
// `prefix` is cosmetic (helps a human spot a leaked fixture dir by name) and defaults to a
// generic prefix when a caller doesn't need a distinguishing name.
export const makeTempDir = (prefix = 'blackhole-test'): string =>
  fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));

// Directory-safe empty-out: removes every entry directly under `dir` (files and
// subdirectories alike) without removing `dir` itself. Generalizes the inline cleanup loop
// that assumed every entry was a plain file and threw on a subdirectory (#226).
export const cleanupDirEntries = (dir: string): void => {
  for (const entry of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
};

// Labeled JSON file read: reads and parses `path`, prefixing any read/parse failure with
// `label` so the caller gets a clear "which file, what went wrong" message instead of a bare
// ENOENT/SyntaxError. The one shared helper for this concern (V-INT-02) — call sites across
// scripts/ previously hand-rolled near-identical try/catch wrappers or did a bare
// JSON.parse(fs.readFileSync(...)) with no error context (#280). Returns `unknown`; callers
// cast to their expected shape same as they did with the bare JSON.parse before this helper.
export const readJsonFile = (filePath: string, label: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${label}: ${message}`);
  }
};

/** The file's text, or null when there is no such file. Any other read error throws, so a writer never takes the file for an empty one and replaces what it holds. */
export const readTextIfPresent = (filePath: string): string | null => {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

// JSON-lines log read: one parsed value per line that passes `isValid`. A missing file reads as
// no lines; a torn or foreign line is skipped, and dropped on the next `writeJsonlCapped`. A log is
// a diagnostic, so one that cannot be read never stops its reader: it reads as no lines, with a warning.
export const readJsonl = <T>(filePath: string, isValid: (v: unknown) => v is T): T[] => {
  let raw = '';
  try {
    raw = readTextIfPresent(filePath) ?? '';
  } catch (error) {
    console.error(`${filePath}: cannot be read, taken as empty: ${error instanceof Error ? error.message : String(error)}`);
  }
  const out: T[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isValid(parsed)) out.push(parsed);
    } catch {
      // Skipped: see above.
    }
  }
  return out;
};

/** Appends `records` to a JSON-lines log on lines of their own, after a line a crash cut short. */
export const appendJsonl = (filePath: string, records: unknown[]): void => {
  const torn = !/(^|\n)$/.test(readTextIfPresent(filePath)?.slice(-1) ?? '');
  fs.appendFileSync(filePath, `${torn ? '\n' : ''}${records.map((r) => `${JSON.stringify(r)}\n`).join('')}`);
};

// Atomic JSON-lines rewrite keeping the newest `maxLines` records (pace-log.jsonl, usage-history.jsonl).
// `records` came from `readJsonl`, so a log that cannot be read is refused here.
export const writeJsonlCapped = (filePath: string, records: unknown[], maxLines: number): void => {
  readTextIfPresent(filePath);
  const kept = maxLines <= 0 ? [] : records.slice(-maxLines);
  const content = kept.length === 0 ? '' : `${kept.map((r) => JSON.stringify(r)).join('\n')}\n`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
};

export type WriteJsonAtomicOptions = {
  /** JSON.stringify indentation spaces (default: 2; pass 0 for compact single-line JSON). */
  indent?: number;
  /** Append a trailing `\n` after serialized JSON (default: true). */
  trailingNewline?: boolean;
  /** Recursively create the parent directory before writing (default: false). */
  ensureDir?: boolean;
  /** Use `<filePath>.<pid>.tmp` instead of `<filePath>.tmp` (default: false). */
  pidScopedTmp?: boolean;
  /** Read and parse the temp file back via `readJsonFile` before renaming (default: false). */
  verifyReadBack?: boolean;
  /** Remove the temp file on write/verify/rename error before rethrowing (default: false). */
  cleanupTmpOnError?: boolean;
};

// Atomic single-document JSON write: serializes `value` to a sibling temp file with explicit
// utf-8 encoding and renames it over `filePath`. The one shared helper for this concern
// (V-INT-02) so formatting, temp naming, verification, and cleanup stay centralized.
export const writeJsonAtomic = (
  filePath: string,
  value: unknown,
  options: WriteJsonAtomicOptions = {},
): void => {
  const {
    indent = 2,
    trailingNewline = true,
    ensureDir = false,
    pidScopedTmp = false,
    verifyReadBack = false,
    cleanupTmpOnError = false,
  } = options;

  const serialized = JSON.stringify(value, null, indent > 0 ? indent : undefined);
  const text = trailingNewline ? `${serialized}\n` : serialized;
  const tmpPath = pidScopedTmp ? `${filePath}.${process.pid}.tmp` : `${filePath}.tmp`;

  if (ensureDir) fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const writeAndRename = (): void => {
    fs.writeFileSync(tmpPath, text, 'utf-8');
    if (verifyReadBack) readJsonFile(tmpPath, tmpPath);
    fs.renameSync(tmpPath, filePath);
  };

  if (!cleanupTmpOnError) {
    writeAndRename();
    return;
  }

  try {
    writeAndRename();
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
};

