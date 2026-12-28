import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { walkFilesAbs } from '../lib/fs.ts';
import { stripTsCommentsAndStrings } from '../lib/ts-tokens.ts';

// V-JSONWRITE-01: pins the class of inline atomic JSON write bypasses across `scripts/**`.
// Any inline temp-file write + rename pair that serializes JSON outside `scripts/lib/fs.ts`
// bypasses `writeJsonAtomic` (V-INT-02) and risks diverging on formatting, directory creation,
// or error cleanup. Modeled on `read-json-file.check.ts` (V-JSONREAD-01).
const WRITE_SYNC_RE = /\b(?:fs\.)?writeFileSync\s*\(/;
const RENAME_SYNC_RE = /\b(?:fs\.)?renameSync\s*\(/;
const JSON_STRINGIFY_RE = /\bJSON\.stringify\s*\(/;
const STATE_GUARD_RE = /\bvalidateStateWrite\s*\(/;
const IDENT_ARG_RE = /^\s*([A-Za-z_$][\w$]*)\s*(?:,|\))/;

const scriptsDir = path.join(root, 'scripts');

// Exempt infrastructure modules:
// - `scripts/lib/fs.ts`: SSOT definition of `writeJsonAtomic` and `writeJsonlCapped`.
// - `scripts/lib/state-write-guard.ts`: guarded state installer with archive snapshots and validation.
const EXEMPT_REL_PATHS = new Set(['scripts/lib/fs.ts', 'scripts/lib/state-write-guard.ts']);

// Strips comments, strings, and regex literals while preserving `${...}` template interpolation
// code so `` `${JSON.stringify(x)}\n` `` still registers as a JSON write.
export const stripCommentsAndStringsPreservingTemplates = (line: string): string =>
  stripTsCommentsAndStrings(line);

// Extracts the second argument identifier of `writeFileSync(firstArg, secondArg, ...)`,
// tracking paren/bracket/brace depth so nested commas (e.g. `path.join(dir, tmpName)`)
// inside the first argument are skipped.
const extractWriteSecondArgIdent = (src: string): string | undefined => {
  const match = WRITE_SYNC_RE.exec(src);
  if (!match) return undefined;
  let depth = 0;
  for (let idx = match.index + match[0].length; idx < src.length; idx++) {
    const ch = src[idx];
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) return undefined;
      depth--;
    } else if (ch === ',' && depth === 0) {
      return IDENT_ARG_RE.exec(src.slice(idx + 1))?.[1];
    }
  }
  return undefined;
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
  const writeMatch = WRITE_SYNC_RE.exec(codeLines[writeIdx]);
  if (writeMatch && RENAME_SYNC_RE.test(codeLines[writeIdx].slice(writeMatch.index + writeMatch[0].length))) {
    return writeIdx;
  }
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

    const inlineStringify = JSON_STRINGIFY_RE.test(codeLines.slice(i, Math.max(renameIdx, i + 1)).join('\n'));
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
