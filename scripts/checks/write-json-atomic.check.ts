import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { walkFilesAbs } from '../lib/fs.ts';
import { scanTopLevelPunct, stripTsCommentsAndStrings, tokenizeTsSource } from '../lib/ts-tokens.ts';

// V-JSONWRITE-01: pins the class of inline atomic JSON write bypasses across `scripts/**`.
// Any inline temp-file write + rename pair that serializes JSON outside `scripts/lib/fs.ts`
// bypasses `writeJsonAtomic` (V-INT-02) and risks diverging on formatting, directory creation,
// or error cleanup. Modeled on `read-json-file.check.ts` (V-JSONREAD-01).
const WRITE_SYNC_RE = /\b(?:fs\.)?writeFileSync\s*\(/;
const RENAME_SYNC_RE = /\b(?:fs\.)?renameSync\s*\(/;
const JSON_STRINGIFY_RE = /\bJSON\.stringify\s*\(/;
const STATE_GUARD_RE = /\bvalidateStateWrite\s*\(/;

const scriptsDir = path.join(root, 'scripts');

// Exempt infrastructure modules:
// - `scripts/lib/fs.ts`: SSOT definition of `writeJsonAtomic` and `writeJsonlCapped`.
// - `scripts/lib/state-write-guard.ts`: guarded state installer with archive snapshots and validation.
const EXEMPT_REL_PATHS = new Set(['scripts/lib/fs.ts', 'scripts/lib/state-write-guard.ts']);

// Strips comments, strings, and regex literals while preserving `${...}` template interpolation
// code so `` `${JSON.stringify(x)}\n` `` still registers as a JSON write.
export const stripCommentsAndStringsPreservingTemplates = (line: string): string =>
  stripTsCommentsAndStrings(line);

// The second argument of the first `writeFileSync(...)` call when it is a plain identifier. A comma
// nested in the first argument (`path.join(dir, tmpName)`) does not separate the two.
const extractWriteSecondArgIdent = (src: string): string | undefined => {
  const tokens = tokenizeTsSource(src);
  const open = tokens.findIndex((t, i) => t.value === '(' && tokens[i - 1]?.value === 'writeFileSync');
  const comma = open === -1 ? -1 : scanTopLevelPunct(tokens, open + 1, ',', false);
  if (comma === -1) return undefined;
  const [arg, next] = [tokens[comma + 1], tokens[comma + 2]];
  return arg?.kind === 'ident' && (next?.value === ',' || next?.value === ')') ? arg.value : undefined;
};

// Where the first `renameSync` after the write on the same line starts, or -1.
const sameLineRenameAt = (line: string): number => {
  const write = WRITE_SYNC_RE.exec(line);
  if (!write) return -1;
  const from = write.index + write[0].length;
  const rename = RENAME_SYNC_RE.exec(line.slice(from));
  return rename ? from + rename.index : -1;
};

const isAssignedFromJsonStringify = (codeLines: string[], lineIndex: number, ident: string): boolean => {
  const escaped = ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const assignRe = new RegExp(`\\b(?:const|let|var)?\\s*${escaped}\\s*=`);
  const start = Math.max(0, lineIndex - 15);
  for (let k = lineIndex - 1; k >= start; k--) {
    if (assignRe.test(codeLines[k]) && JSON_STRINGIFY_RE.test(codeLines[k])) return true;
  }
  return false;
};

const findNearbyRename = (codeLines: string[], writeIdx: number): number => {
  if (sameLineRenameAt(codeLines[writeIdx]) !== -1) return writeIdx;
  const maxLookahead = Math.min(codeLines.length - 1, writeIdx + 8);
  for (let j = writeIdx + 1; j <= maxLookahead; j++) {
    if (RENAME_SYNC_RE.test(codeLines[j])) return j;
  }
  return -1;
};

// Scans `content` for inline `writeFileSync` + nearby `renameSync` pairs that serialize JSON,
// returning `label:lineNumber` locations. Non-JSON writes (HTML/Markdown/raw rollback) and
// `validateStateWrite`-guarded installs are ignored.
export const findInlineAtomicJsonWriteBypasses = (content: string, label: string): string[] => {
  const codeLines = stripTsCommentsAndStrings(content).split('\n');
  const violations: string[] = [];

  for (let i = 0; i < codeLines.length; i++) {
    if (!WRITE_SYNC_RE.test(codeLines[i])) continue;

    const renameIdx = findNearbyRename(codeLines, i);
    if (renameIdx === -1) continue;

    const pairSlice = codeLines.slice(i, renameIdx + 1).join('\n');
    if (STATE_GUARD_RE.test(pairSlice)) continue;

    const beforeRename = renameIdx === i ? codeLines[i].slice(0, sameLineRenameAt(codeLines[i])) : codeLines.slice(i, renameIdx).join('\n');
    const inlineStringify = JSON_STRINGIFY_RE.test(beforeRename);
    const secondArg = extractWriteSecondArgIdent(pairSlice);
    const varStringify = secondArg !== undefined && isAssignedFromJsonStringify(codeLines, i, secondArg);

    if (inlineStringify || varStringify) {
      violations.push(`${label}:${i + 1}`);
    }
  }
  return violations;
};

const checkWriteJsonAtomic = (): CheckResult => {
  const violations = walkFilesAbs(scriptsDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => path.relative(root, f).split(path.sep).join('/'))
    .filter((rel) => !EXEMPT_REL_PATHS.has(rel))
    .flatMap((rel) => findInlineAtomicJsonWriteBypasses(fs.readFileSync(path.join(root, rel), 'utf-8'), rel));
  if (violations.length) return { id: 'V-JSONWRITE-01', ok: false, detail: violations.join('; ') };
  return { id: 'V-JSONWRITE-01', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — pure, no side effects, glob-discovered by scripts/verify.ts.
export const runChecks = (): CheckResult[] => [checkWriteJsonAtomic()];
