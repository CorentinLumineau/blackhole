import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { CHECKOUT_ROOT } from './scenarios.ts';
import { withTempDir } from '../test-fixtures.ts';
import { checkE2eCoverage } from '../../checks/e2e-coverage.check.ts';
import { collectTags, evaluateCoverage } from './coverage.ts';
import { loadBaseline, loadEvalCases, loadInventory, loadScenarios } from './coverage-inputs.ts';

const write = (root: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};

describe('loadEvalCases', () => {
  test('a case dir is one holding prompt.md; its covers tags ride an assertion whose golden is its first grader', () => {
    withTempDir('e2e-evals', (root) => {
      write(root, 'e2e/evals/reviewer/solid-02/prompt.md', 'p');
      write(root, 'e2e/evals/reviewer/solid-02/graders/criteria.md', 'g');
      write(root, 'e2e/evals/reviewer/solid-02/covers.json', JSON.stringify({ covers: ['vcode:V-SOLID-02#trigger'] }));
      write(root, 'e2e/evals/notes/readme.md', 'not a case');
      expect(loadEvalCases(root)).toEqual([
        { id: 'evals/reviewer/solid-02', tier: 'T5', assert: [{ covers: ['vcode:V-SOLID-02#trigger'], golden: 'graders/criteria.md' }] },
      ]);
    });
  });

  test('a case with no grader gives its tags no golden, so the coverage model rejects it', () => {
    withTempDir('e2e-evals', (root) => {
      write(root, 'e2e/evals/c/prompt.md', 'p');
      write(root, 'e2e/evals/c/covers.json', JSON.stringify({ covers: ['vcode:V-SOLID-02#trigger'] }));
      const { problems } = collectTags(loadEvalCases(root));
      expect(problems).toEqual(['evals/c assertion 1: carries covers but no golden or expect, so it cannot fail']);
    });
  });

  test('an absent evals dir and a case without covers.json give no tags', () => {
    withTempDir('e2e-evals', (root) => {
      expect(loadEvalCases(root)).toEqual([]);
      write(root, 'e2e/evals/c/prompt.md', 'p');
      expect(loadEvalCases(root)).toEqual([{ id: 'evals/c', tier: 'T5', assert: [] }]);
    });
  });

  test('a covers.json that is not { covers: string[] } is refused by name', () => {
    withTempDir('e2e-evals', (root) => {
      write(root, 'e2e/evals/c/prompt.md', 'p');
      write(root, 'e2e/evals/c/covers.json', JSON.stringify({ covers: 'vcode:V-SOLID-02#trigger' }));
      expect(() => loadEvalCases(root)).toThrow('evals/c/covers.json');
    });
  });
});

describe('the repository coverage inputs', () => {
  test('reviewer-judgment codes are T5 units and every other code stays T2', () => {
    const vcodes = loadInventory(CHECKOUT_ROOT).filter((u) => u.kind === 'vcode');
    const t5 = vcodes.filter((u) => u.tier === 'T5').map((u) => u.id);
    expect(t5).toContain('V-SOLID-02');
    expect(vcodes.find((u) => u.id === 'V-E2E-01')?.tier).toBeUndefined();
    expect(t5.length).toBeGreaterThan(50);
  });

  test('every V-code of the table is a unit, multi-segment codes included', () => {
    const units = loadInventory(CHECKOUT_ROOT).filter((u) => u.kind === 'vcode').map((u) => u.id);
    expect(units).toEqual(expect.arrayContaining(['V-DOC-GOV-01', 'V-DOC-GOV-02', 'V-DOC-GOV-03', 'V-DOC-GOV-04', 'V-QA-LIVE-01']));
    const table = fs.readFileSync(path.join(CHECKOUT_ROOT, 'src/references/blackhole-vcodes.md'), 'utf8');
    const named = [...table.matchAll(/^\|\s*(V-[^|]*?)\s*\|/gm)].flatMap((m) => m[1].split(/\s*\/\s*/)).filter((code) => code.startsWith('V-'));
    expect(named.filter((code) => !units.includes(code))).toEqual([]);
  });

  test('committed reviewer eval pairs tag both halves, so those units are covered and no longer baselined', () => {
    const evalTags = collectTags(loadEvalCases(CHECKOUT_ROOT)).tags;
    expect(evalTags.map((t) => t.raw).sort()).toEqual([
      'vcode:V-AUTO-03#near-miss',
      'vcode:V-AUTO-03#trigger',
      'vcode:V-DOC-08#near-miss',
      'vcode:V-DOC-08#trigger',
      'vcode:V-DOC-GOV-01#near-miss',
      'vcode:V-DOC-GOV-01#trigger',
      'vcode:V-DOC-GOV-02#near-miss',
      'vcode:V-DOC-GOV-02#trigger',
      'vcode:V-DOC-GOV-03#near-miss',
      'vcode:V-DOC-GOV-03#trigger',
      'vcode:V-DOC-GOV-04#near-miss',
      'vcode:V-DOC-GOV-04#trigger',
      'vcode:V-QA-LIVE-01#near-miss',
      'vcode:V-QA-LIVE-01#trigger',
      'vcode:V-SOLID-02#near-miss',
      'vcode:V-SOLID-02#trigger',
    ]);
    expect(loadBaseline(CHECKOUT_ROOT).uncovered).not.toContain('vcode:V-SOLID-02');
    expect(loadBaseline(CHECKOUT_ROOT).uncovered).not.toContain('vcode:V-DOC-08');
    expect(evaluateCoverage({ inventory: loadInventory(CHECKOUT_ROOT), scenarios: loadScenarios(CHECKOUT_ROOT), baseline: loadBaseline(CHECKOUT_ROOT) })).toEqual([]);
    expect(checkE2eCoverage().ok).toBe(true);
  });
});
