import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  checkEnforcementInventoryCoverage,
  checkFixtureStalenessLocks,
  checkOfflineBehaviourReplay,
} from './checks/enforcement-coverage.check.ts';
import {
  COVERAGE_MAP_PATH,
  EXEMPTION_BUDGET_PATH,
  VCODES_PATH,
  writeInventory,
} from './lib/eval/enforcement-inventory.ts';
import { DEFAULT_EVALS_REL, buildLock, lockPath, serializeLock } from './lib/eval/fixture-lock.ts';
import { SCORE_BASELINE_PATH, collectScoreInputs, scoreDimensions } from './lib/eval/scorer.ts';

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function makeCheckedRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-eval-verify-'));
  writeFile(
    dir,
    VCODES_PATH,
    [
      '| Code | Rule | Severity | Enforcement site |',
      '|---|---|---|---|',
      '| V-SEC-01 | No SQL injection | BLOCK | `src/references/audits/security.md` |',
      '| V-UX-01 | No slop values | WARN | `src/references/audits/ux.md` |',
      '',
    ].join('\n'),
  );
  writeFile(dir, 'src/references/audits/security.md', '---\nsection: Security\nvcodes: [V-SEC-01]\n---\nV-SEC-01\n');
  writeFile(dir, 'src/references/audits/ux.md', '---\nsection: UX\nvcodes: [V-UX-01]\n---\nV-UX-01\n');
  writeFile(dir, 'src/agents/reviewer.md', '# Reviewer\n\n### Security\nV-SEC-01\n\n### UX\nV-UX-01\n');

  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/sqli/meta.json`,
    JSON.stringify({ id: 'sqli', kind: 'incident', expected_vcodes: ['V-SEC-01'] }, null, 2),
  );
  writeFile(dir, `${DEFAULT_EVALS_REL}/incidents/sqli/diff.patch`, '+db.query(raw)\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/sqli/transcript.jsonl`,
    `${JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: JSON.stringify({
        status: 'complete',
        findings: [{ vcode: 'V-SEC-01', severity: 'BLOCK', file: 'a.ts', line: 1, summary: 'sqli' }],
        loaded_modules: [],
      }),
    })}\n`,
  );

  writeFile(
    dir,
    COVERAGE_MAP_PATH,
    JSON.stringify(
      {
        schema: 1,
        rows: {
          'V-SEC-01': {
            tests: [
              { path: `${DEFAULT_EVALS_REL}/incidents/sqli`, strength: 'row', kind: 'behavioural' },
            ],
          },
          'V-UX-01': {
            exemption: { reason: 'pending-fixture', note: 'queued for eval wave', milestone: 'eval-wave-1' },
          },
        },
      },
      null,
      2,
    ),
  );
  writeFile(
    dir,
    EXEMPTION_BUDGET_PATH,
    JSON.stringify({ schema: 1, budget: 0, pendingFixture: 1, minRows: 2 }, null, 2),
  );

  writeInventory(dir);
  const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
  fs.writeFileSync(lockPath(evalsRoot), serializeLock(buildLock(dir, evalsRoot)), 'utf-8');
  return dir;
}

describe('verify enforcement-coverage.check.ts', () => {
  it('passes all 3 checks (V-EVAL-01, V-EVAL-02, V-EVAL-03) on the real repository', () => {
    expect(checkEnforcementInventoryCoverage().ok).toBe(true);
    expect(checkFixtureStalenessLocks().ok).toBe(true);
    expect(checkOfflineBehaviourReplay().ok).toBe(true);
  });

  it('fails V-EVAL-01 on unmapped V-code or budget breach, and V-EVAL-02 on stale lock', () => {
    const dir = makeCheckedRepo();
    try {
      expect(checkEnforcementInventoryCoverage(dir).ok).toBe(true);
      expect(checkFixtureStalenessLocks(dir).ok).toBe(true);
      expect(checkOfflineBehaviourReplay(dir).ok).toBe(true);

      // 1. Breach pendingFixture budget (set budget to 0 while 1 row is pending-fixture)
      writeFile(
        dir,
        EXEMPTION_BUDGET_PATH,
        JSON.stringify({ schema: 1, budget: 0, pendingFixture: 0, minRows: 2 }, null, 2),
      );
      const budgetFail = checkEnforcementInventoryCoverage(dir);
      expect(budgetFail.ok).toBe(false);
      expect(budgetFail.detail).toContain('pending-fixture rows (1) exceed budget (0)');

      // Restore budget, then remove exemption to create an unmapped V-code
      writeFile(
        dir,
        EXEMPTION_BUDGET_PATH,
        JSON.stringify({ schema: 1, budget: 0, pendingFixture: 1, minRows: 2 }, null, 2),
      );
      writeFile(
        dir,
        COVERAGE_MAP_PATH,
        JSON.stringify(
          {
            schema: 1,
            rows: {
              'V-SEC-01': {
                tests: [
                  { path: `${DEFAULT_EVALS_REL}/incidents/sqli`, strength: 'row', kind: 'behavioural' },
                ],
              },
            },
          },
          null,
          2,
        ),
      );
      writeInventory(dir);
      const unmappedFail = checkEnforcementInventoryCoverage(dir);
      expect(unmappedFail.ok).toBe(false);
      expect(unmappedFail.detail).toContain('V-UX-01');

      // 2. Modify security.md to stale the fixture lock
      writeFile(dir, 'src/references/audits/security.md', '---\nsection: Security\nvcodes: [V-SEC-01]\n---\nChanged!\n');
      const lockFail = checkFixtureStalenessLocks(dir);
      expect(lockFail.ok).toBe(false);
      expect(lockFail.detail).toContain('sqli');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes V-EVAL-02 while naming old recordings and scores below the baseline', () => {
    const dir = makeCheckedRepo();
    try {
      const baseline = scoreDimensions(collectScoreInputs(dir));
      baseline.reviewer.liveCoverage.covered += 1;
      writeFile(dir, SCORE_BASELINE_PATH, JSON.stringify(baseline));
      expect(checkFixtureStalenessLocks(dir)).toEqual({
        id: 'V-EVAL-02',
        ok: true,
        detail: `advisory: not re-recorded: sqli; advisory: eval score below ${SCORE_BASELINE_PATH}: reviewer: liveCoverage.covered dropped from 1 to 0`,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports clean fixture BLOCK findings and non-complete reviewer status in V-EVAL-03 detail', () => {
    const dir = makeCheckedRepo();
    try {
      const cleanRel = `${DEFAULT_EVALS_REL}/clean/clean-fp`;
      writeFile(
        dir,
        `${cleanRel}/meta.json`,
        JSON.stringify({ id: 'clean-fp', kind: 'clean', expected_vcodes: [] }, null, 2),
      );
      writeFile(dir, `${cleanRel}/diff.patch`, '+export const x = 1;\n');
      writeFile(
        dir,
        `${cleanRel}/transcript.jsonl`,
        `${JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: JSON.stringify({
            status: 'complete',
            findings: [{ vcode: 'V-SEC-01', severity: 'BLOCK', file: 'a.ts', line: 1, summary: 'false positive' }],
            loaded_modules: [],
          }),
        })}\n`,
      );

      const cleanBlockFail = checkOfflineBehaviourReplay(dir);
      expect(cleanBlockFail).toEqual({
        id: 'V-EVAL-03',
        ok: false,
        detail: 'reviewer/clean-fp: 1 unexpected BLOCK finding(s) on clean fixture',
      });

      writeFile(
        dir,
        `${cleanRel}/transcript.jsonl`,
        `${JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: JSON.stringify({
            status: 'error',
            findings: [],
            loaded_modules: [],
          }),
        })}\n`,
      );

      const nonCompleteFail = checkOfflineBehaviourReplay(dir);
      expect(nonCompleteFail).toEqual({
        id: 'V-EVAL-03',
        ok: false,
        detail: 'reviewer/clean-fp: non-complete reviewer status',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
