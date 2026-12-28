import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { stripTsCommentsAndStrings, tokenizeTsSpans, type TsTokenKind } from '../lib/ts-tokens.ts';

// V-TESTHYG-01 — test-suite hygiene gate. Scans every `*.test.ts` file in the repository for
// patterns that cause flakiness, cross-platform failures, or temp-directory leaks:
//   1. `no-bun-sleep`: `Bun.sleep(...)` or `Bun.sleepSync(...)` (inject a clock or use deadlines).
//   2. `no-hardcoded-tmp`: hardcoded `/tmp/` path literals (use `withTempDir` / `os.tmpdir()`).
//   3. `no-uncleaned-tempdir`: `mkdtempSync(...)` or `makeTempDir(...)` without guaranteed cleanup
//      via `afterEach`/`afterAll` or `finally { ... rmSync/rmdirSync/rm ... }` (prefer
//      `withTempDir` / `withTempDirAsync` from `scripts/lib/test-fixtures.ts`).
// Legitimate exceptions (pure-string `/tmp/` fixtures that never touch the filesystem) must be
// explicitly listed in `TEST_HYGIENE_ALLOWLIST` with a reason; stale entries fail the check.

export type TestFile = { path: string; content: string };
export type TestHygieneRule = 'no-bun-sleep' | 'no-hardcoded-tmp' | 'no-uncleaned-tempdir';
export type TestHygieneExemption = { file: string; rule: TestHygieneRule | '*'; why: string };

const BUN_SLEEP_RE = /\bBun\.sleep(?:Sync)?\s*\(/;
const TEMPDIR_CALL_RE = /\b(?:mkdtempSync|makeTempDir)\s*\(/;
const CLEANUP_HOOK_RE = /\b(?:afterEach|afterAll)\s*\(/;
const RM_CALL_RE = /\b(?:rmSync|rmdirSync|rm)\s*\(/;
const FINALLY_RE = /\bfinally\s*\{/;
const STRING_TOKEN_KINDS = new Set<TsTokenKind>(['string', 'template_head', 'template_middle', 'template_tail']);

export const TEST_HYGIENE_ALLOWLIST: TestHygieneExemption[] = [
  { file: 'scripts/campaign-status.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string CLI arg fixture for parseStatusArgs()' },
  { file: 'scripts/forge-scope.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string CAMPAIGN_CONFIG env resolution fixture' },
  { file: 'scripts/lib/campaign-status/launch-config-rows.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string scratchpad_dir config row fixture' },
  { file: 'scripts/lib/campaign-status/test-host-env.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string HOME/CLAUDE_CONFIG_DIR env override fixtures' },
  { file: 'scripts/lib/e2e/golden.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string golden output normalization fixture' },
  { file: 'scripts/lib/e2e/normalize.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string path-scrubbing input for normalize()' },
  { file: 'scripts/lib/eval/transcript-sanitizer.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string path-scrubbing input for scrubText() and sanitizeTranscript()' },
  { file: 'scripts/verify.playbook-invocation.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string playbook command regex fixture' },
  { file: 'scripts/verify.prose-heredoc.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string heredoc redirect regex fixture' },
  { file: 'scripts/verify.queue-coherence.test.ts', rule: 'no-hardcoded-tmp', why: 'pure-string in-memory queue worktree fixture' },
  { file: 'scripts/verify.test-hygiene.test.ts', rule: '*', why: 'unit tests for V-TESTHYG-01 containing intentional prohibited-pattern fixtures' },
];

/** Every `*.test.ts` file in the repo (excluding `node_modules`), repo-relative POSIX paths, sorted. */
export const testFiles = (): TestFile[] => {
  const glob = new Bun.Glob('**/*.test.ts');
  const paths: string[] = [];
  for (const rel of glob.scanSync({ cwd: root })) {
    const posix = rel.split(path.sep).join('/');
    if (posix.startsWith('node_modules/') || posix.includes('/node_modules/')) continue;
    paths.push(posix);
  }
  paths.sort();
  return paths.map((p) => ({ path: p, content: fs.readFileSync(path.join(root, p), 'utf-8') }));
};

const lineNumberAt = (src: string, offset: number): number => {
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
};

const findLineRuleViolations = (file: TestFile): Array<{ rule: TestHygieneRule; detail: string }> => {
  const hits: Array<{ rule: TestHygieneRule; detail: string }> = [];
  const stripped = stripTsCommentsAndStrings(file.content);
  const codeLines = stripped.split('\n');
  const tempDirCallLines: number[] = [];
  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i]!;
    const lineNo = i + 1;
    if (BUN_SLEEP_RE.test(line)) {
      hits.push({ rule: 'no-bun-sleep', detail: `${file.path}:${lineNo}: Bun.sleep/Bun.sleepSync is prohibited in tests` });
    }
    if (TEMPDIR_CALL_RE.test(line)) {
      tempDirCallLines.push(lineNo);
    }
  }
  const seenTmpLines = new Set<number>();
  for (const tok of tokenizeTsSpans(file.content)) {
    if (!STRING_TOKEN_KINDS.has(tok.kind) || !tok.value.includes('/tmp/')) continue;
    const startLine = lineNumberAt(file.content, tok.start);
    const raw = file.content.slice(tok.start, tok.end);
    if (raw.includes('/tmp/')) {
      const rawLines = raw.split('\n');
      for (let j = 0; j < rawLines.length; j++) {
        if (!rawLines[j]!.includes('/tmp/')) continue;
        const lineNo = startLine + j;
        if (!seenTmpLines.has(lineNo)) {
          seenTmpLines.add(lineNo);
          hits.push({ rule: 'no-hardcoded-tmp', detail: `${file.path}:${lineNo}: hardcoded /tmp/ path is prohibited in tests` });
        }
      }
    } else if (!seenTmpLines.has(startLine)) {
      seenTmpLines.add(startLine);
      hits.push({ rule: 'no-hardcoded-tmp', detail: `${file.path}:${startLine}: hardcoded /tmp/ path is prohibited in tests` });
    }
  }
  if (tempDirCallLines.length > 0) {
    const hasHookCleanup = CLEANUP_HOOK_RE.test(stripped) && RM_CALL_RE.test(stripped);
    const hasFinallyCleanup = FINALLY_RE.test(stripped) && RM_CALL_RE.test(stripped);
    if (!hasHookCleanup && !hasFinallyCleanup) {
      hits.push({
        rule: 'no-uncleaned-tempdir',
        detail: `${file.path}:${tempDirCallLines[0]}: mkdtempSync/makeTempDir without guaranteed cleanup (use withTempDir/withTempDirAsync)`,
      });
    }
  }
  return hits;
};

/**
 * Pure detector returning one error per unexempted test-hygiene violation and one per stale
 * allowlist entry that no longer matches any violation.
 */
export const findTestHygieneViolations = (files: TestFile[], allow: TestHygieneExemption[]): string[] => {
  const used = new Set<TestHygieneExemption>();
  const errors: string[] = [];
  for (const file of files) {
    for (const hit of findLineRuleViolations(file)) {
      const entry = allow.find((a) => a.file === file.path && (a.rule === '*' || a.rule === hit.rule));
      if (entry) used.add(entry);
      else errors.push(hit.detail);
    }
  }
  for (const a of allow) {
    if (!used.has(a)) {
      errors.push(`allowlist entry ${a.file} (${a.rule}) matches no violation`);
    }
  }
  return errors;
};

export const checkTestHygiene = (): CheckResult => {
  const errors = findTestHygieneViolations(testFiles(), TEST_HYGIENE_ALLOWLIST);
  return errors.length ? { id: 'V-TESTHYG-01', ok: false, detail: errors.join('; ') } : { id: 'V-TESTHYG-01', ok: true };
};

// ADR-007 T5/R2': domain entrypoint, glob-discovered by scripts/verify.ts.
export const runChecks = (): CheckResult[] => [checkTestHygiene()];
