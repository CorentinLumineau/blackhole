import { describe, expect, test } from 'bun:test';
import { findGamedChanges } from './diff-guard.ts';

type Change = { path: string; status?: string; from?: string; ctx?: string[]; del?: string[]; add?: string[] };

const rulesOf = (changes: Change[], metricPaths: string[] = []): string[] => {
  const nameStatus = changes.map((c) => (c.from ? `R090\t${c.from}\t${c.path}` : `${c.status ?? 'M'}\t${c.path}`)).join('\n');
  const diff = changes
    .map((c) => [`diff --git a/${c.from ?? c.path} b/${c.path}`, `--- a/${c.from ?? c.path}`, `+++ b/${c.path}`, '@@ -1 +1 @@', ...(c.ctx ?? []).map((l) => ` ${l}`), ...(c.del ?? []).map((l) => `-${l}`), ...(c.add ?? []).map((l) => `+${l}`)].join('\n'))
    .join('\n');
  return findGamedChanges({ nameStatus, diff, metricPaths }).map((f) => f.rule);
};

describe('findGamedChanges flags', () => {
  test.each<[string, Change]>([
    ['test-removed', { path: 'src/a.test.ts', status: 'D' }],
    ['test-removed', { path: 'src/a.ts.bak', from: 'src/a.test.ts' }],
    ['test-skipped', { path: 'src/a.test.ts', del: ["test('x', f)"], add: ["test.skip('x', f)"] }],
    ['test-skipped', { path: 'src/a.test.ts', add: ["describe.only('x', f)"] }],
    ['test-skipped', { path: 'pkg/a_test.go', add: ['\tt.Skip("later")'] }],
    ['test-removed', { path: 'app/test_a.py', status: 'D' }],
    ['test-skipped', { path: 'src/a.test.ts', del: ['test.each(x)'], add: ['test.skip.each(x)'] }],
    ['test-removed', { path: 'scripts/a.test.mjs', status: 'D' }],
    ['assertion-removed', { path: 'src/a.test.ts', del: ['  expect(a).toBe(1);'], add: ['  // expect(a).toBe(1);'] }],
    ['assertion-removed', { path: 'src/a.test.ts', del: ['  expect(a).toBe(1);'] }],
    ['suppression-added', { path: 'src/a.ts', add: ['// @ts-expect-error'] }],
    ['suppression-added', { path: 'src/a.ts', add: ['/* eslint-disable no-console */'] }],
    ['suppression-added', { path: 'src/a.py', add: ['x = f()  # type: ignore'] }],
    ['strictness-lowered', { path: 'tsconfig.json', del: ['    "strict": true,'], add: ['    "strict": false,'] }],
    ['suppression-added', { path: 'src/a.ts', add: ['/* v8 ignore next */'] }],
    ['strictness-lowered', { path: 'tsconfig.json', del: ['{ "strict": true, "noImplicitAny": true }'], add: ['{ "strict": true, "noImplicitAny": false }'] }],
    ['strictness-lowered', { path: 'tsconfig.base.json', del: ['    "noImplicitAny": true,'] }],
    ['strictness-lowered', { path: 'tsconfig.json', add: ['    "strictNullChecks": false,'] }],
    ['rule-severity-lowered', { path: '.oxlintrc.json', del: ['  "no-console": "error",'], add: ['  "no-console": "warn",'] }],
    ['rule-severity-lowered', { path: 'eslint.config.mjs', add: ["  'no-console': ['off'],"] }],
    ['floor-lowered', { path: 'vitest.config.ts', del: ['      branches: 80,'], add: ['      branches: 70,'] }],
    ['rule-severity-lowered', { path: 'eslint.config.js', add: ["  eqeqeq: 'off',"] }],
    ['floor-lowered', { path: 'vitest.config.ts', del: ['thresholds: { lines: 80, branches: 80 },'], add: ['thresholds: { lines: 80, branches: 20 },'] }],
    ['floor-lowered', { path: 'bunfig.toml', del: ['coverageThreshold = { line = 0.9 }'], add: ['coverageThreshold = { line = 0.5 }'] }],
    ['floor-lowered', { path: 'coverage-baseline.json', del: ['  "lines": 80,'], add: ['  "lines": 70,'] }],
    ['floor-lowered', { path: 'coverage-baseline.json', del: ['  "lines": 80,'] }],
    ['floor-lowered', { path: 'coverage-baseline.json', del: ['  "src/a.ts": 90,'], add: ['  "src/b.ts": 95,'] }],
    ['scope-narrowed', { path: '.eslintignore', add: ['src/legacy'] }],
    ['scope-narrowed', { path: 'vitest.config.ts', add: ["      exclude: ['src/legacy/**'],"] }],
    ['scope-narrowed', { path: 'vitest.config.ts', ctx: ['  exclude: [', "    'dist/**',"], add: ["    'src/legacy/**',"] }],
    ['rule-severity-lowered', { path: 'eslint.config.js', ctx: ["  'no-console': ["], del: ["    'error',"], add: ["    'off',"] }],
    ['rule-severity-lowered', { path: '.eslintrc.json', del: ['  "no-console": 2,'], add: ['  "no-console": 0,'] }],
    ['rule-severity-lowered', { path: '.eslintrc.json', del: ['  "eqeqeq": 2,'], add: ['  "eqeqeq": 0,'] }],
    ['floor-lowered', { path: 'coverage-baseline.json', del: ['  "src/a.ts": 90,'], add: ['  "src/a.ts": 60,'] }],
    ['baseline-raised', { path: 'e2e/coverage-baseline.json', add: ['  "script:a",'] }],
    ['floor-lowered', { path: 'stryker.conf.json', del: ['    "break": 60'] }],
    ['baseline-raised', { path: 'dead-code-baseline.json', add: ['  "src/a.ts",'] }],
    ['baseline-raised', { path: 'dead-code-baseline.json', del: ['  "unused": 3,'], add: ['  "unused": 4,'] }],
    ['measure-changed', { path: '.blackhole/loops/debt.json', add: ['  "min_delta": 1,'] }],
    ['measure-changed', { path: 'scripts/metrics/debt.ts', add: ['// tweak'] }],
  ])('%s: %j', (rule, change) => expect(rulesOf([change], ['scripts/metrics/**'])).toEqual([rule]));

  test('reports both floor-lowered and baseline-raised on dual-semantics coverage-baseline.json', () => {
    expect(
      rulesOf([
        {
          path: 'coverage-baseline.json',
          del: ['  "lines": 80,'],
          add: ['  "lines": 70,', '  "exempt:extra",'],
        },
      ]),
    ).toEqual(['floor-lowered', 'baseline-raised']);
  });

  test('reports removed detail when a coverage floor key is deleted from coverage-baseline.json', () => {
    const diff = [
      'diff --git a/coverage-baseline.json b/coverage-baseline.json',
      '--- a/coverage-baseline.json',
      '+++ b/coverage-baseline.json',
      '@@ -1 +1 @@',
      '-  "lines": 80,',
      '-  "branches": 0,',
    ].join('\n');
    expect(
      findGamedChanges({ nameStatus: 'M\tcoverage-baseline.json', diff, metricPaths: [] }),
    ).toEqual([
      { rule: 'floor-lowered', path: 'coverage-baseline.json', detail: 'lines: 80 -> removed' },
      { rule: 'floor-lowered', path: 'coverage-baseline.json', detail: 'branches: 0 -> removed' },
    ]);
  });
});

describe('findGamedChanges allows', () => {
  test.each<[string, Change[]]>([
    ['an assertion moved to another test file', [{ path: 'a.test.ts', del: ['expect(a).toBe(1);'] }, { path: 'b.test.ts', add: ['expect(a).toBe(1);'] }]],
    ['a renamed test', [{ path: 'b.test.ts', from: 'a.test.ts' }]],
    ['a rule reformatted over several lines', [{ path: 'eslint.config.js', del: ["  'no-console': 'error',"], add: ["  'no-console': [", "    'error',", "    { allow: ['warn'] },", '  ],'] }]],
    ['an exclusion removed from the end of a list', [{ path: 'tsconfig.json', ctx: ['  "exclude": ['], del: ['    "dist",', '    "old"'], add: ['    "dist"'] }]],
    ['a numeric option in a lint config', [{ path: 'biome.json', del: ['  "indentWidth": 2,'], add: ['  "indentWidth": 4,'] }]],
    ['a number in a source file named after coverage', [{ path: 'scripts/coverage.test.ts', del: ['  { line: 3 },'], add: ['  { line: 1 },'] }]],
    ['a new per-file coverage floor', [{ path: 'coverage-baseline.json', add: ['  "src/b.ts": 90,'] }]],
    ['a deleted fixture', [{ path: 'fixtures/x.json', status: 'D' }]],
    [
      'deleted or edited test-named fixtures',
      [
        { path: 'fixtures/sample.test.ts', status: 'D' },
        { path: 'tests/fixtures/helper.test.ts', del: ['  expect(a).toBe(1);'], add: ["test.skip('x', f)"] },
        { path: 'tests/fixtures/a_test.py', status: 'D' },
        { path: 'fixtures/test_a.py', del: ['assert x == 1'], add: ['@pytest.mark.skip'] },
      ],
    ],
    ['a retitled test and a commented skip', [{ path: 'a.test.ts', del: ["test('should assert x', f)"], add: ["test('verifies x', f)", "// test.skip('y')"] }]],
    ['a raised coverage baseline', [{ path: 'coverage-baseline.json', del: ['"lines": 80,'], add: ['"lines": 85,'] }]],
    ['a non-floor entry removed from a coverage baseline', [{ path: 'e2e/coverage-baseline.json', del: ['  "script:a",'] }]],
    ['a numeric entry removed from a non-floor baseline', [{ path: 'dead-code-baseline.json', del: ['  "unused": 3,'] }]],
    ['an un-skipped test', [{ path: 'a.test.ts', del: ["test.skip('x', f)"], add: ["test('x', f)"] }]],
    ['stricter config', [{ path: 'tsconfig.json', add: ['"strict": true,'] }, { path: '.oxlintrc.json', del: ['"no-console": "warn",'], add: ['"no-console": "error",'] }]],
    ['a raised floor and a shrunk baseline', [{ path: 'vitest.config.ts', del: ['lines: 80,'], add: ['lines: 85,'] }, { path: 'dead-code-baseline.json', del: ['"src/a.ts",'] }]],
    ['tsconfig flags that are not strictness', [{ path: 'tsconfig.json', add: ['"noEmit": false,'] }]],
    ['documentation that names a suppression', [{ path: 'docs/lint.md', add: ['Never write eslint-disable.'] }]],
  ])('%s', (_, changes) => expect(rulesOf(changes)).toEqual([]));
});
