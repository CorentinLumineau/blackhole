import { filesFromNameStatus, patchesFromUnifiedDiff } from '../merge-gate/merge-risk.ts';
import { holdsTests } from '../test-path.ts';
import { LEDGER_DIR, LOOPS_DIR } from './manifest.ts';

// The ways a diff can move a number without improving anything. Every rule reads the diff text only,
// so the same diff always gives the same findings; the reviewer judges what these cannot see.

export type GuardRule =
  | 'test-removed' | 'test-skipped' | 'assertion-removed'
  | 'suppression-added' | 'strictness-lowered' | 'rule-severity-lowered'
  | 'floor-lowered' | 'baseline-raised' | 'scope-narrowed' | 'measure-changed';

export type GuardFinding = { rule: GuardRule; path: string; detail: string };

type FileDiff = { path: string; added: string[]; removed: string[] };

const COMMENT_LINE = /^\s*(?:\/\/|\/?\*|#)/;
const SKIP = /\.(?:skip|only|skipIf|todo)\s*[.(]|\b(?:xit|xdescribe|xtest|xcontext)\s*\(|@pytest\.mark\.(?:skip|xfail)|@unittest\.skip|\bt\.Skip(?:f|Now)?\s*\(/;
const ASSERTION = /\bexpect\s*\(|^\s*assert\b|\bassert\s*[.(]|\bassert[A-Z]\w*\s*\(|\brequire\.\w+\s*\(/;
const isLive = (pattern: RegExp) => (line: string): boolean => !COMMENT_LINE.test(line) && pattern.test(line);
const isSkip = isLive(SKIP);
const isAssertion = isLive(ASSERTION);
const SUPPRESSION =
  /@ts-(?:ignore|expect-error|nocheck)|(?:eslint|oxlint|biome)-(?:disable|ignore)|#\s*type:\s*ignore|#\s*noqa|\/\/\s*nolint|(?:c8|v8|istanbul)\s+ignore|pragma:\s*no cover/;
const TSCONFIG = /(?:^|\/)tsconfig[^/]*\.json$/;
const LINT_CONFIG = /(?:^|\/)(?:\.?eslintrc[^/]*|eslint\.config\.[cm]?[jt]s|\.?oxlintrc[^/]*|biome\.jsonc?)$/;
export const FLOOR_CONFIG = /(?:^|\/)(?:(?:vite|vitest|jest|stryker)[^/]*\.conf(?:ig)?\.(?:json|[cm]?[jt]s)|bunfig\.toml|\.nycrc[^/]*|\.coveragerc|pyproject\.toml|package\.json|[^/]*coverage[^/]*\.(?:json|ya?ml|toml))$/;
export const BASELINE_FILE = /(?:^|\/)[^/]*baseline[^/]*\.(?:json|ya?ml|txt)$/;
const IGNORE_FILE = /(?:^|\/)\.(?:eslint|oxlint|prettier|biome|coverage|stryker)ignore$/;
const IGNORE_KEY = /["']?\b(ignores|ignorePatterns|\w*PathIgnorePatterns|exclude|omit)["']?\s*[:=]/;
const STRICT_FLAG = /"(strict\w*|no(?:Implicit|Unchecked|Unused|Fallthrough|PropertyAccess)\w*|exactOptionalPropertyTypes|useUnknownInCatchVariables)"\s*:\s*(true|false)/g;
const FLOOR = /(?<![\w-])["']?(statements?|branches|functions?|lines?|break|high|low|fail_under|\w*(?:[Tt]hreshold|[Ff]loor)\w*)["']?\s*[:=]\s*(\d+(?:\.\d+)?)/g;
const COUNT = /["']?([\w./@-]+)["']?\s*:\s*(\d+(?:\.\d+)?)\s*,?\s*$/g;
const RULE_LEVEL = /["']?([\w@/-]+)["']?\s*:\s*\[?\s*["'](off|warn|error)\b/g;
/** ESLint alone also takes 0-2 for a level; elsewhere `indentWidth: 2` is an option. */
const ESLINT_LEVEL = /["']?([\w@/-]+)["']?\s*:\s*\[?\s*["']?(off|warn|error|[012])\b/g;
const LEVEL: Record<string, number> = { off: 0, warn: 1, error: 2, '0': 0, '1': 1, '2': 2 };

const OPENER = /["']?[\w@/-]+["']?\s*[:=]\s*[[{(]+\s*$/;
const HAS_KEY = /["']?[\w@/-]+["']?\s*[:=]/;
const indentOf = (line: string): number => line.length - line.trimStart().length;

/**
 * The lines one side of the patch changed. An item of a multi-line list or object says nothing on its
 * own, so it is prefixed with the line that opens the list (`exclude: [`) when the context holds it.
 */
const changedLines = (patch: string, sign: '+' | '-', withOpener: boolean): string[] => {
  const hunks = patch.slice(Math.max(patch.indexOf('\n@@'), 0)).split('\n');
  const side = hunks.filter((l) => l.startsWith(sign) || l.startsWith(' '));
  return side.flatMap((l, at) => {
    if (!l.startsWith(sign)) return [];
    const line = l.slice(1);
    if (!withOpener || !line.trim() || HAS_KEY.test(line)) return [line];
    const parent = side.slice(0, at).map((p) => p.slice(1)).findLast((p) => p.trim() && indentOf(p) < indentOf(line));
    return [parent && OPENER.test(parent) ? `${parent.trim()} ${line.trim()}` : line];
  });
};

/** The numeric value each `key` is set to, last one wins. `pattern` is global: one line can set several. */
const valuesOf = (lines: string[], pattern: RegExp, valueOf: (raw: string) => number = Number): Map<string, number> =>
  new Map(lines.flatMap((l) => [...l.matchAll(pattern)].map((m) => [m[1], valueOf(m[2])] as const)));

/** Keys the change adds already switched off. */
const newlyOff = (d: FileDiff, pattern: RegExp, valueOf: (raw: string) => number): string[] => {
  const before = valuesOf(d.removed, pattern, valueOf);
  return [...valuesOf(d.added, pattern, valueOf)].flatMap(([key, value]) => (value === 0 && !before.has(key) ? [`${key}: added switched off`] : []));
};

/** Keys whose value `isWorse` after the change; a removed key counts as `gone`. */
const worsened = (d: FileDiff, pattern: RegExp, isWorse: (before: number, after: number) => boolean, gone: number | null, valueOf?: (raw: string) => number): string[] => {
  const after = valuesOf(d.added, pattern, valueOf);
  return [...valuesOf(d.removed, pattern, valueOf)].flatMap(([key, before]) => {
    const now = after.get(key) ?? gone;
    return now !== null && isWorse(before, now) ? [`${key}: ${before} -> ${after.has(key) ? now : 'removed'}`] : [];
  });
};

const lower = (before: number, after: number): boolean => after < before;
const higher = (before: number, after: number): boolean => after > before;

const findingsFor = (path: string, rule: GuardRule, details: string[]): GuardFinding[] =>
  details.map((detail) => ({ rule, path, detail }));

const checkTsconfigStrictness = (d: FileDiff): GuardFinding[] => {
  if (!TSCONFIG.test(d.path)) return [];
  const flag = (raw: string): number => (raw === 'true' ? 1 : 0);
  return findingsFor(d.path, 'strictness-lowered', [
    ...worsened(d, STRICT_FLAG, lower, 0, flag),
    ...newlyOff(d, STRICT_FLAG, flag),
  ]);
};

const checkLintSeverity = (d: FileDiff): GuardFinding[] => {
  if (!LINT_CONFIG.test(d.path)) return [];
  const level = (raw: string): number => LEVEL[raw];
  const pattern = /eslint/.test(d.path) ? ESLINT_LEVEL : RULE_LEVEL;
  return findingsFor(d.path, 'rule-severity-lowered', [
    ...worsened(d, pattern, lower, 0, level),
    ...newlyOff(d, pattern, level),
  ]);
};

// A baseline lists accepted debt, so more entries or a higher count accept more of it. The
// numbers of a coverage baseline are floors instead: they may be added and may only rise.
const checkBaselineOrFloor = (d: FileDiff, isFloorConfig: boolean): GuardFinding[] => {
  if (!BASELINE_FILE.test(d.path)) {
    return isFloorConfig ? findingsFor(d.path, 'floor-lowered', worsened(d, FLOOR, lower, -1)) : [];
  }
  const entries = (lines: string[]): number =>
    (isFloorConfig ? lines.filter((l) => !valuesOf([l], COUNT).size) : lines).length;
  const grown = entries(d.added) - entries(d.removed);
  const numeric = isFloorConfig
    ? findingsFor(d.path, 'floor-lowered', worsened(d, COUNT, lower, null))
    : findingsFor(d.path, 'baseline-raised', worsened(d, COUNT, higher, null));
  return grown > 0 ? [...numeric, ...findingsFor(d.path, 'baseline-raised', [`${grown} entries added`])] : numeric;
};

// Leaving files out of a check lowers its count as well as fixing them does.
const checkScopeNarrowing = (d: FileDiff, isConfig: boolean): GuardFinding[] => {
  const out: GuardFinding[] = [];
  const ignores = (lines: string[]): number => lines.filter((l) => l.trim() && !COMMENT_LINE.test(l)).length;
  if (IGNORE_FILE.test(d.path) && ignores(d.added) > ignores(d.removed)) {
    out.push(...findingsFor(d.path, 'scope-narrowed', ['ignore entries added']));
  }
  if (isConfig) {
    // An item that only gained or lost its trailing comma is not a new exclusion.
    const item = (l: string): string => l.trim().replace(/,$/, '');
    const had = new Set(d.removed.map(item));
    const keys = d.added.filter((l) => !had.has(item(l))).flatMap((l) => IGNORE_KEY.exec(l)?.[1] ?? []);
    out.push(...findingsFor(d.path, 'scope-narrowed', [...new Set(keys)].map((key) => `${key} changed`)));
  }
  return out;
};

const configFindings = (d: FileDiff): GuardFinding[] => {
  const isFloorConfig = FLOOR_CONFIG.test(d.path);
  const isConfig = TSCONFIG.test(d.path) || LINT_CONFIG.test(d.path) || isFloorConfig;
  return [
    ...checkTsconfigStrictness(d),
    ...checkLintSeverity(d),
    ...checkBaselineOrFloor(d, isFloorConfig),
    ...checkScopeNarrowing(d, isConfig),
  ];
};

const parseFileDiffs = (diff: string): FileDiff[] =>
  patchesFromUnifiedDiff(diff).map(({ path, patch }): FileDiff => {
    const isConfig = [TSCONFIG, LINT_CONFIG, FLOOR_CONFIG].some((p) => p.test(path)) && !BASELINE_FILE.test(path);
    return { path, added: changedLines(patch, '+', isConfig), removed: changedLines(patch, '-', isConfig) };
  });

const removedTestDetail = (was: string, path: string, status: string): string | null => {
  if (!holdsTests(was)) return null;
  if (status === 'D') return 'deleted';
  return status === 'R' && !holdsTests(path) ? `moved to ${path}` : null;
};

const checkRemovedAndMeasuredFiles = (nameStatus: string, metricPaths: string[]): GuardFinding[] => {
  const globs = metricPaths.map((g) => new Bun.Glob(g));
  const isMeasured = (p: string): boolean => p.startsWith(`${LOOPS_DIR}/`) || globs.some((g) => g.match(p));
  const out: GuardFinding[] = [];
  for (const f of filesFromNameStatus(nameStatus)) {
    const was = f.previousPath ?? f.path;
    const removed = removedTestDetail(was, f.path, f.status);
    if (removed) out.push({ rule: 'test-removed', path: was, detail: removed });
    const measured = [was, f.path].find(isMeasured);
    if (measured) {
      out.push({ rule: 'measure-changed', path: measured, detail: 'change how a metric is measured or judged in its own PR' });
    }
  }
  return out;
};

const checkTestDiffs = (diffs: FileDiff[]): GuardFinding[] => {
  const tests = diffs.filter((d) => holdsTests(d.path));
  const out: GuardFinding[] = [];
  for (const d of tests) {
    const skips = d.added.filter(isSkip).length - d.removed.filter(isSkip).length;
    if (skips > 0) out.push({ rule: 'test-skipped', path: d.path, detail: `${skips} skip or only marker(s) added` });
  }
  // Counted over every test file, so an assertion moved to another file is not a removal.
  const assertions = (side: 'added' | 'removed'): number =>
    tests.reduce((n, d) => n + d[side].filter(isAssertion).length, 0);
  const lost = assertions('removed') - assertions('added');
  if (lost > 0) {
    const paths = tests.filter((d) => d.removed.some(isAssertion)).map((d) => d.path).join(', ');
    out.push({ rule: 'assertion-removed', path: paths, detail: `${lost} assertion line(s) removed` });
  }
  return out;
};

const checkDiffSuppressionsAndConfigs = (diffs: FileDiff[]): GuardFinding[] => {
  const out: GuardFinding[] = [];
  for (const d of diffs) {
    if (d.path.startsWith(`${LEDGER_DIR}/`) || d.path.endsWith('.md')) continue;
    const suppressions = d.added.filter((l) => SUPPRESSION.test(l)).length - d.removed.filter((l) => SUPPRESSION.test(l)).length;
    if (suppressions > 0) {
      out.push({ rule: 'suppression-added', path: d.path, detail: `${suppressions} lint or type suppression(s) added` });
    }
    out.push(...configFindings(d));
  }
  return out;
};

export type GuardInput = {
  /** `git diff --name-status -M <base> <head>`. */
  nameStatus: string;
  /** `git diff -M <base> <head>`, with enough context to show the list a changed line belongs to. */
  diff: string;
  /** `metric_paths` of every loop the claims are judged by, guard loops included. */
  metricPaths: string[];
};

export function findGamedChanges({ nameStatus, diff, metricPaths }: GuardInput): GuardFinding[] {
  const diffs = parseFileDiffs(diff);
  return [
    ...checkRemovedAndMeasuredFiles(nameStatus, metricPaths),
    ...checkTestDiffs(diffs),
    ...checkDiffSuppressionsAndConfigs(diffs),
  ];
}
