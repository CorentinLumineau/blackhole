import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';
import { waiverLintTargets } from '../dispatch-waiver-lint.ts';
import { withTempDir } from '../test-fixtures.ts';
import { assembleCampaignChains, CAMPAIGN_CHAINS_PARTS, CAMPAIGN_CHAINS_SRC_SUBDIR, syncCampaignChains } from './campaign-chains.ts';
import { root } from './paths.ts';
import { copyWorkflows } from './trees.ts';

const WORKFLOWS_DIR = path.join(root, 'workflows');
const PARTS_DIR = path.join(WORKFLOWS_DIR, CAMPAIGN_CHAINS_SRC_SUBDIR);
const committed = fs.readFileSync(path.join(WORKFLOWS_DIR, 'campaign-chains.js'), 'utf-8');

describe('campaign-chains parts', () => {
  test('the assembled parts equal the committed workflow, one script that starts with export const meta', () => {
    expect(assembleCampaignChains()).toBe(committed);
    expect(committed.startsWith('export const meta = {')).toBe(true);
    expect(committed.match(/^export /gm)).toHaveLength(1);
    expect(committed).not.toMatch(/^import /m);
  });

  test('every file of the parts directory is on the list, so none is left out of the workflow', () => {
    expect(fs.readdirSync(PARTS_DIR).sort()).toEqual([...CAMPAIGN_CHAINS_PARTS].sort());
  });

  test('no part is longer than 300 lines', () => {
    const lines = CAMPAIGN_CHAINS_PARTS.map((file) => [file, fs.readFileSync(path.join(PARTS_DIR, file), 'utf-8').trimEnd().split('\n').length] as const);
    expect(lines.filter(([, count]) => count > 300)).toEqual([]);
  });

  test('a missing part is an error that names it', () => {
    for (const missing of CAMPAIGN_CHAINS_PARTS) {
      withTempDir('campaign-chains-missing-', (dir) => {
        for (const part of CAMPAIGN_CHAINS_PARTS) if (part !== missing) fs.writeFileSync(path.join(dir, part), `// ${part}\n`);
        expect(() => assembleCampaignChains(dir)).toThrow(`assembleCampaignChains: missing source part ${path.join(dir, missing)}`);
      });
    }
  });

  test('the sync overwrites a hand edit, reads CRLF parts as LF and is idempotent', () => {
    withTempDir('campaign-chains-sync-', (dir) => {
      const parts = path.join(dir, CAMPAIGN_CHAINS_SRC_SUBDIR);
      fs.mkdirSync(parts, { recursive: true });
      for (const part of CAMPAIGN_CHAINS_PARTS) {
        fs.writeFileSync(path.join(parts, part), fs.readFileSync(path.join(PARTS_DIR, part), 'utf-8').replace(/\r?\n/g, '\r\n'));
      }
      const target = path.join(dir, 'campaign-chains.js');
      fs.writeFileSync(target, `${committed}// a hand edit\n`);
      expect(syncCampaignChains(dir)).toBe(committed);
      expect(syncCampaignChains(dir)).toBe(committed);
      expect(fs.readFileSync(target, 'utf-8')).toBe(committed);
    });
  });

  test('the shipped copy and the waiver lint see the assembled file and no part', () => {
    withTempDir('campaign-chains-ship-', (dest) => {
      copyWorkflows(dest);
      expect(fs.readdirSync(path.join(dest, 'workflows'))).toContain('campaign-chains.js');
      expect(fs.readdirSync(path.join(dest, 'workflows'))).not.toContain('src');
    });
    const linted = waiverLintTargets(root).map((file) => path.relative(WORKFLOWS_DIR, path.resolve(root, file)));
    expect(linted).toContain('campaign-chains.js');
    expect(linted.filter((file) => file.startsWith('src'))).toEqual([]);
  });
});

const BRANCHES = new Set([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
]);
const SHORT_CIRCUITS = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);

/** Cyclomatic complexity of each top-level function of `source`, its own count first and then the count of every function nested in it. */
const complexities = (source: string): Map<string, number[]> => {
  const count = (fn: ts.Node, counts: number[]): number[] => {
    const at = counts.push(1) - 1;
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return void count(node, counts);
      if (BRANCHES.has(node.kind) || (ts.isBinaryExpression(node) && SHORT_CIRCUITS.has(node.operatorToken.kind))) counts[at]! += 1;
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn, visit);
    return counts;
  };
  const found = new Map<string, number[]>();
  for (const statement of ts.createSourceFile('source.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS).statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (initializer && ts.isFunctionLike(initializer)) found.set(name.getText(), count(initializer, []));
    }
  }
  return found;
};

describe('campaign-chains complexity', () => {
  test('the counter finds every kind of branch and counts a nested function on its own', () => {
    const counts = complexities(`
      const branches = (a) => { if (a && a.b) { for (const x of a) { while (x) {} } } else if (a || a.c) {} try { return a ? 1 : a ?? 2 } catch { return 3 } }
      const outer = (list) => list.map((x) => (x ? 1 : 2))
      const cases = (a) => { switch (a) { case 1: return 1; case 2: return 2; default: return 3 } }
      const value = 1
    `);
    expect([...counts]).toEqual([['branches', [10]], ['outer', [1, 2]], ['cases', [3]]]);
  });

  test('validate, designOne and their helpers have a cyclomatic complexity of at most 10', () => {
    const counts = complexities(committed);
    const names = [
      ...['nonEmpty', 'argsProblem', 'issuesProblem', 'wellFormedMilestone', 'milestonesProblem', 'validate'],
      ...['hasStatus', 'scoresProblem', 'aggregateProblem', 'blockedVerdict', 'afterPromote', 'designOne'],
    ];
    expect(names.filter((name) => !counts.has(name))).toEqual([]);
    expect(names.filter((name) => Math.max(...counts.get(name)!) > 10)).toEqual([]);
  });
});
