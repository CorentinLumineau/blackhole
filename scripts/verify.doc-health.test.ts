import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { root } from './checks/check-utils.ts';
import { runChecks } from './checks/doc-health.check.ts';
import { BUNDLED_DOC_CONTRACT } from './lib/doc-contract.ts';

// Issue #462 (ADR-021 D6 Scope 1) — verify contract tests for scripts/checks/doc-health.check.ts.
// Pure evaluator and primitive unit tests live in their paired scripts/lib/doc-health-*.test.ts
// files (#3426).

describe('runChecks (real repo, structural shape)', () => {
  test('returns exactly the 6 contract CheckResults, all non-blocking on the current tree', () => {
    const results = runChecks();
    expect(results.map((r) => r.id)).toEqual([
      'V-DOC-GOV-02',
      'V-DOC-GOV-03',
      'V-DOCHEALTH-01',
      'V-DOCHEALTH-02',
      'V-DOCHEALTH-03',
      'V-DOCHEALTH-04',
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
  });
});

// doc-governance.md's stated threshold numbers match the bundled contract —
// numeric-fact SSOT (Codebase Conventions), never independently hardcoded and eyeballed.
describe('doc-governance.md threshold prose matches the bundled contract', () => {
  test('all 4 thresholds are stated in prose and agree with the live constants', () => {
    const content = fs.readFileSync(path.join(root, 'src/references/doc-governance.md'), 'utf-8');

    const lineCeiling = content.match(/(\d+)-line single-doc ceiling/);
    const rowCeiling = content.match(/(\d+)-row root-INDEX ceiling/);
    const treeAdvisory = content.match(/(\d+)-file tree-size advisory/);
    const deprecationWindow = content.match(/(\d+)-day deprecation window/);

    expect(lineCeiling).not.toBeNull();
    expect(rowCeiling).not.toBeNull();
    expect(treeAdvisory).not.toBeNull();
    expect(deprecationWindow).not.toBeNull();

    expect(Number(lineCeiling![1])).toBe(BUNDLED_DOC_CONTRACT.thresholds.single_doc_lines);
    expect(Number(rowCeiling![1])).toBe(BUNDLED_DOC_CONTRACT.thresholds.root_index_rows);
    expect(Number(treeAdvisory![1])).toBe(BUNDLED_DOC_CONTRACT.thresholds.tree_files_advisory);
    expect(Number(deprecationWindow![1])).toBe(BUNDLED_DOC_CONTRACT.thresholds.deprecation_window_days);
  });

  test('both new sections are present', () => {
    const content = fs.readFileSync(path.join(root, 'src/references/doc-governance.md'), 'utf-8');
    expect(content).toContain('## Doc-Tree Health Signal');
    expect(content).toContain('## INDEX.md Maintenance');
  });
});
