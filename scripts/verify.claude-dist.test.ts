import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { evaluateClaudeDistributionBundle, evaluateClaudeRulesBudget } from './checks/claude-dist.check.ts';
import { CLAUDE_RULES_BYTE_CEILING } from './lib/build/facts.ts';
import { populateClaudeFixtureTree, withTempDir } from './lib/test-fixtures.ts';

// ADR-009 (issue #262): Claude Code marketplace distribution bundle — the inverse invariant of
// evaluateDistributionBundle in gemini-build.check.ts (REQUIRES agents/, manifest lives at
// .claude-plugin/plugin.json).
describe('evaluateClaudeDistributionBundle', () => {
  test('passes (empty error list) on a correctly-built bundle with agents/ present', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      expect(evaluateClaudeDistributionBundle(destRoot)).toEqual([]);
    });
  });

  test('fails when agents/ is absent — inverse of AC4, Claude bundles must ship agents', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      fs.rmSync(path.join(destRoot, 'agents'), { recursive: true, force: true });
      const errors = evaluateClaudeDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('expected') && e.includes('agent'))).toBe(true);
    });
  });

  test('fails with a clear message when .claude-plugin/plugin.json is absent', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      fs.unlinkSync(path.join(destRoot, '.claude-plugin', 'plugin.json'));
      const errors = evaluateClaudeDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('plugin.json'))).toBe(true);
    });
  });
});

describe('evaluateClaudeRulesBudget', () => {
  test('passes on a Claude bundle rules/ directory under the byte ceiling', () => {
    withTempDir('blackhole-rules-budget', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      expect(evaluateClaudeRulesBudget(path.join(destRoot, 'rules'), 'rules/', CLAUDE_RULES_BYTE_CEILING)).toEqual([]);
    });
  });

  test('fails when an unscoped rule pushes rules/ over the byte ceiling', () => {
    withTempDir('blackhole-rules-budget', (destRoot) => {
      const rulesDir = path.join(destRoot, 'rules');
      fs.mkdirSync(rulesDir, { recursive: true });
      fs.writeFileSync(path.join(rulesDir, 'blackhole-protocol.md'), 'a'.repeat(500), 'utf-8');
      fs.writeFileSync(path.join(rulesDir, 'opportunistic-fix.md'), 'b'.repeat(500), 'utf-8');
      fs.writeFileSync(path.join(rulesDir, 'blackhole-vcodes.md'), 'c'.repeat(500), 'utf-8');
      const errors = evaluateClaudeRulesBudget(rulesDir, '.claude/rules/', 1_200);
      expect(errors.some((e) => e.includes('unexpected always-on rule blackhole-vcodes.md'))).toBe(true);
      expect(errors.some((e) => e.includes('1500 bytes exceeds ceiling 1200 bytes'))).toBe(true);
    });
  });
});
