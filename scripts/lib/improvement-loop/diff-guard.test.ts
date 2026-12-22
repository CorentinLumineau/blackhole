import { describe, expect, test } from 'bun:test';
import { findGamedChanges } from './diff-guard.ts';

type Change = { path: string; status?: string; from?: string; del?: string[]; add?: string[] };

const rulesOf = (changes: Change[], metricPaths: string[] = []): string[] => {
  const nameStatus = changes.map((c) => (c.from ? `R090\t${c.from}\t${c.path}` : `${c.status ?? 'M'}\t${c.path}`)).join('\n');
  const diff = changes
    .map((c) => [`diff --git a/${c.from ?? c.path} b/${c.path}`, `--- a/${c.from ?? c.path}`, `+++ b/${c.path}`, '@@ -1 +1 @@', ...(c.del ?? []).map((l) => `-${l}`), ...(c.add ?? []).map((l) => `+${l}`)].join('\n'))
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
    ['assertion-removed', { path: 'src/a.test.ts', del: ['  expect(a).toBe(1);'] }],
    ['suppression-added', { path: 'src/a.ts', add: ['// @ts-expect-error'] }],
    ['suppression-added', { path: 'src/a.ts', add: ['/* eslint-disable no-console */'] }],
    ['suppression-added', { path: 'src/a.py', add: ['x = f()  # type: ignore'] }],
    ['strictness-lowered', { path: 'tsconfig.json', del: ['    "strict": true,'], add: ['    "strict": false,'] }],
    ['strictness-lowered', { path: 'tsconfig.base.json', del: ['    "noImplicitAny": true,'] }],
    ['strictness-lowered', { path: 'tsconfig.json', add: ['    "strictNullChecks": false,'] }],
    ['rule-severity-lowered', { path: '.oxlintrc.json', del: ['  "no-console": "error",'], add: ['  "no-console": "warn",'] }],
    ['rule-severity-lowered', { path: 'eslint.config.mjs', add: ["  'no-console': ['off'],"] }],
    ['floor-lowered', { path: 'vitest.config.ts', del: ['      branches: 80,'], add: ['      branches: 70,'] }],
    ['floor-lowered', { path: 'stryker.conf.json', del: ['    "break": 60'] }],
    ['baseline-raised', { path: 'dead-code-baseline.json', add: ['  "src/a.ts",'] }],
    ['baseline-raised', { path: 'dead-code-baseline.json', del: ['  "unused": 3,'], add: ['  "unused": 4,'] }],
    ['measure-changed', { path: '.blackhole/loops/debt.json', add: ['  "min_delta": 1,'] }],
    ['measure-changed', { path: 'scripts/metrics/debt.ts', add: ['// tweak'] }],
  ])('%s: %j', (rule, change) => expect(rulesOf([change], ['scripts/metrics/**'])).toEqual([rule]));
});

describe('findGamedChanges allows', () => {
  test.each<[string, Change[]]>([
    ['an assertion moved to another test file', [{ path: 'a.test.ts', del: ['expect(a).toBe(1);'] }, { path: 'b.test.ts', add: ['expect(a).toBe(1);'] }]],
    ['a renamed test', [{ path: 'b.test.ts', from: 'a.test.ts' }]],
    ['an un-skipped test', [{ path: 'a.test.ts', del: ["test.skip('x', f)"], add: ["test('x', f)"] }]],
    ['stricter config', [{ path: 'tsconfig.json', add: ['"strict": true,'] }, { path: '.oxlintrc.json', del: ['"no-console": "warn",'], add: ['"no-console": "error",'] }]],
    ['a raised floor and a shrunk baseline', [{ path: 'vitest.config.ts', del: ['lines: 80,'], add: ['lines: 85,'] }, { path: 'dead-code-baseline.json', del: ['"src/a.ts",'] }]],
    ['tsconfig flags that are not strictness', [{ path: 'tsconfig.json', add: ['"noEmit": false,'] }]],
    ['documentation that names a suppression', [{ path: 'docs/lint.md', add: ['Never write eslint-disable.'] }]],
  ])('%s', (_, changes) => expect(rulesOf(changes)).toEqual([]));
});
