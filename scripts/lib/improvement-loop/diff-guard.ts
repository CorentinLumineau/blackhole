import { filesFromNameStatus, isTestPath as isJsTestPath, patchesFromUnifiedDiff } from '../merge-gate/merge-risk.ts';
import { LEDGER_DIR, LOOPS_DIR } from './manifest.ts';

// The ways a diff can move a number without improving anything. Every rule reads the diff text only,
// so the same diff always gives the same findings; the reviewer judges what these cannot see.

export type GuardRule =
  | 'test-removed' | 'test-skipped' | 'assertion-removed'
  | 'suppression-added' | 'strictness-lowered' | 'rule-severity-lowered'
  | 'floor-lowered' | 'baseline-raised' | 'measure-changed';

export type GuardFinding = { rule: GuardRule; path: string; detail: string };

type FileDiff = { path: string; added: string[]; removed: string[] };

/** `isTestPath` knows the JS and directory conventions; a consumer repo also has Go and Python tests. */
const isTestPath = (p: string): boolean => isJsTestPath(p) || /(?:_test\.(?:go|py)|(?:^|\/)test_[^/]+\.py)$/.test(p);

const SKIP = /\.(?:skip|only|skipIf|todo)\s*\(|\b(?:xit|xdescribe|xtest|xcontext)\s*\(|@pytest\.mark\.(?:skip|xfail)|@unittest\.skip|\bt\.Skip(?:f|Now)?\s*\(/;
const ASSERTION = /\bexpect\s*\(|\bassert\b|\bassert[A-Z]\w*\s*\(|\brequire\.\w+\s*\(/;
const SUPPRESSION = /@ts-(?:ignore|expect-error|nocheck)|(?:eslint|oxlint|biome)-(?:disable|ignore)|#\s*type:\s*ignore|#\s*noqa|\/\/\s*nolint/;
const TSCONFIG = /(?:^|\/)tsconfig[^/]*\.json$/;
const LINT_CONFIG = /(?:^|\/)(?:\.?eslintrc[^/]*|eslint\.config\.[cm]?[jt]s|\.?oxlintrc[^/]*|biome\.jsonc?)$/;
const FLOOR_CONFIG = /(?:^|\/)(?:(?:vitest|jest|stryker)[^/]*\.(?:json|[cm]?[jt]s)|bunfig\.toml|\.nycrc[^/]*|[^/]*coverage[^/]*\.(?:json|ya?ml|toml|[cm]?[jt]s))$/;
const BASELINE = /(?:^|\/)[^/]*baseline[^/]*\.(?:json|ya?ml|txt)$/;
const STRICT_FLAG = /"(strict\w*|no(?:Implicit|Unchecked|Unused|Fallthrough|PropertyAccess)\w*|exactOptionalPropertyTypes|useUnknownInCatchVariables)"\s*:\s*(true|false)/;
const FLOOR = /["']?(statements|branches|functions|lines|break|high|low|\w*(?:[Tt]hreshold|[Ff]loor)\w*)["']?\s*[:=]\s*(\d+(?:\.\d+)?)/;
const COUNT = /["']?([\w./@-]+)["']?\s*:\s*(\d+(?:\.\d+)?)\s*,?\s*$/;
const RULE_LEVEL = /["']([\w@/-]+)["']\s*:\s*\[?\s*["']?(off|warn|error|[012])\b/;
const LEVEL: Record<string, number> = { off: 0, warn: 1, error: 2, '0': 0, '1': 1, '2': 2 };

const changedLines = (patch: string, sign: '+' | '-'): string[] => {
  const hunks = patch.slice(Math.max(patch.indexOf('\n@@'), 0));
  return hunks.split('\n').filter((l) => l.startsWith(sign)).map((l) => l.slice(1));
};

/** The numeric value each `key` line sets, last one wins. */
const valuesOf = (lines: string[], pattern: RegExp, valueOf: (raw: string) => number = Number): Map<string, number> =>
  new Map(lines.flatMap((l) => {
    const m = pattern.exec(l);
    return m ? [[m[1], valueOf(m[2])] as const] : [];
  }));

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

const configFindings = (d: FileDiff): GuardFinding[] => {
  const as = (rule: GuardRule, details: string[]): GuardFinding[] => details.map((detail) => ({ rule, path: d.path, detail }));
  const out: GuardFinding[] = [];
  if (TSCONFIG.test(d.path)) {
    const flag = (raw: string): number => (raw === 'true' ? 1 : 0);
    const newlyOff = d.added.flatMap((l) => {
      const m = STRICT_FLAG.exec(l);
      return m?.[2] === 'false' && !d.removed.some((r) => STRICT_FLAG.exec(r)?.[1] === m[1]) ? [`${m[1]}: false added`] : [];
    });
    out.push(...as('strictness-lowered', [...worsened(d, STRICT_FLAG, lower, 0, flag), ...newlyOff]));
  }
  if (LINT_CONFIG.test(d.path)) {
    const level = (raw: string): number => LEVEL[raw];
    const newlyOff = d.added.flatMap((l) => {
      const m = RULE_LEVEL.exec(l);
      return m && LEVEL[m[2]] === 0 && !d.removed.some((r) => RULE_LEVEL.exec(r)?.[1] === m[1]) ? [`${m[1]}: off added`] : [];
    });
    out.push(...as('rule-severity-lowered', [...worsened(d, RULE_LEVEL, lower, 0, level), ...newlyOff]));
  }
  if (BASELINE.test(d.path)) {
    // A baseline lists accepted debt, so more entries or a higher count accepts more of it.
    const grown = d.added.length > d.removed.length ? [`${d.added.length - d.removed.length} entries added`] : [];
    out.push(...as('baseline-raised', [...worsened(d, COUNT, higher, null), ...grown]));
  } else if (FLOOR_CONFIG.test(d.path)) {
    out.push(...as('floor-lowered', worsened(d, FLOOR, lower, -1)));
  }
  return out;
};

export type GuardInput = {
  /** `git diff --name-status -M <base> <head>`. */
  nameStatus: string;
  /** `git diff -M -U0 <base> <head>`. */
  diff: string;
  /** `metric_paths` of the loops the change claims an improvement for. */
  metricPaths: string[];
};

export function findGamedChanges({ nameStatus, diff, metricPaths }: GuardInput): GuardFinding[] {
  const files = filesFromNameStatus(nameStatus);
  const diffs = patchesFromUnifiedDiff(diff).map(({ path, patch }): FileDiff => ({ path, added: changedLines(patch, '+'), removed: changedLines(patch, '-') }));
  const out: GuardFinding[] = [];

  for (const f of files) {
    const was = f.previousPath ?? f.path;
    if (isTestPath(was) && (f.status === 'D' || (f.status === 'R' && !isTestPath(f.path)))) out.push({ rule: 'test-removed', path: was, detail: f.status === 'D' ? 'deleted' : `moved to ${f.path}` });
    const measured = [was, f.path].find((p) => p.startsWith(`${LOOPS_DIR}/`) || metricPaths.some((g) => new Bun.Glob(g).match(p)));
    if (measured) out.push({ rule: 'measure-changed', path: measured, detail: 'change how a metric is measured or judged in its own PR' });
  }

  const tests = diffs.filter((d) => isTestPath(d.path));
  for (const d of tests) {
    const skips = d.added.filter((l) => SKIP.test(l)).length - d.removed.filter((l) => SKIP.test(l)).length;
    if (skips > 0) out.push({ rule: 'test-skipped', path: d.path, detail: `${skips} skip or only marker(s) added` });
  }
  // Counted over every test file, so an assertion moved to another file is not a removal.
  const assertions = (side: 'added' | 'removed'): number => tests.reduce((n, d) => n + d[side].filter((l) => ASSERTION.test(l)).length, 0);
  const lost = assertions('removed') - assertions('added');
  if (lost > 0) out.push({ rule: 'assertion-removed', path: tests.filter((d) => d.removed.some((l) => ASSERTION.test(l))).map((d) => d.path).join(', '), detail: `${lost} assertion line(s) removed` });

  for (const d of diffs) {
    if (d.path.startsWith(`${LEDGER_DIR}/`) || d.path.endsWith('.md')) continue;
    const suppressions = d.added.filter((l) => SUPPRESSION.test(l)).length - d.removed.filter((l) => SUPPRESSION.test(l)).length;
    if (suppressions > 0) out.push({ rule: 'suppression-added', path: d.path, detail: `${suppressions} lint or type suppression(s) added` });
    out.push(...configFindings(d));
  }
  return out;
}
