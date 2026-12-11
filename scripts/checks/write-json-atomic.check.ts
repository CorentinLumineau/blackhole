import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { walkFilesAbs } from '../lib/fs.ts';

// V-JSONWRITE-01: pins the class of inline atomic JSON write bypasses across `scripts/**`.
// Any inline temp-file write + rename pair that serializes JSON outside `scripts/lib/fs.ts`
// bypasses `writeJsonAtomic` (V-INT-02) and risks diverging on formatting, directory creation,
// or error cleanup. Modeled on `read-json-file.check.ts` (V-JSONREAD-01).
const WRITE_SYNC_RE = /\b(?:fs\.)?writeFileSync\s*\(/;
const RENAME_SYNC_RE = /\b(?:fs\.)?renameSync\s*\(/;
const JSON_STRINGIFY_RE = /\bJSON\.stringify\s*\(/;
const STATE_GUARD_RE = /\bvalidateStateWrite\s*\(/;
const WRITE_SECOND_ARG_IDENT_RE = /\b(?:fs\.)?writeFileSync\s*\([^,]+,\s*([A-Za-z_$][\w$]*)\s*[,)]/;

const scriptsDir = path.join(root, 'scripts');

// Exempt infrastructure modules:
// - `scripts/lib/fs.ts`: SSOT definition of `writeJsonAtomic` and `writeJsonlCapped`.
// - `scripts/lib/state-write-guard.ts`: guarded state installer with archive snapshots and validation.
const EXEMPT_REL_PATHS = new Set(['scripts/lib/fs.ts', 'scripts/lib/state-write-guard.ts']);

// Strips comments and string literals from a single line while preserving `${...}` template
// literal interpolation code so `` `${JSON.stringify(x)}\n` `` still registers as a JSON write.
export const stripCommentsAndStringsPreservingTemplates = (line: string): string => {
  let out = '';
  let inString: '"' | "'" | '`' | null = null;
  const templateBraceDepths: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];

    if (inString) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (inString === '`' && ch === '$' && next === '{') {
        templateBraceDepths.push(0);
        inString = null;
        i++;
        continue;
      }
      if (ch === inString) inString = null;
      continue;
    }

    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1]++;
      } else if (ch === '}') {
        if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
          templateBraceDepths.pop();
          inString = '`';
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1]--;
      }
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === '/' && next === '/') break;
    if (ch === '/' && next === '*') {
      const close = line.indexOf('*/', i + 2);
      if (close === -1) break;
      i = close + 1;
      continue;
    }
    out += ch;
  }
  return out;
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

// Scans `content` for inline `writeFileSync` + nearby `renameSync` pairs that serialize JSON,
// returning `label:lineNumber` locations. Non-JSON writes (HTML/Markdown/raw rollback) and
// `validateStateWrite`-guarded installs are ignored.
export const findInlineAtomicJsonWriteBypasses = (content: string, label: string): string[] => {
  const codeLines = content.split('\n').map(stripCommentsAndStringsPreservingTemplates);
  const violations: string[] = [];

  for (let i = 0; i < codeLines.length; i++) {
    if (!WRITE_SYNC_RE.test(codeLines[i])) continue;

    const maxLookahead = Math.min(codeLines.length - 1, i + 8);
    let renameIdx = -1;
    for (let j = i + 1; j <= maxLookahead; j++) {
      if (RENAME_SYNC_RE.test(codeLines[j])) {
        renameIdx = j;
        break;
      }
    }
    if (renameIdx === -1) continue;

    const pairSlice = codeLines.slice(i, renameIdx + 1).join('\n');
    if (STATE_GUARD_RE.test(pairSlice)) continue;

    const inlineStringify = JSON_STRINGIFY_RE.test(codeLines.slice(i, renameIdx).join('\n'));
    const secondArg = codeLines[i].match(WRITE_SECOND_ARG_IDENT_RE)?.[1];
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
