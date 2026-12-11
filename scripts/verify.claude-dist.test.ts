import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  evaluateClaudeDistributionBundle,
  evaluateClaudeRootManifests,
  evaluateClaudeRulesBudget,
  runChecks,
} from './checks/claude-dist.check.ts';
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

describe('evaluateClaudeRootManifests (V-CLAUDE-DIST-02)', () => {
  test('passes when root .claude-plugin/{plugin,marketplace}.json are valid and aligned', () => {
    withTempDir('blackhole-claude-root-test', (rootDir) => {
      const dir = path.join(rootDir, '.claude-plugin');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'plugin.json'),
        JSON.stringify({ name: 'blackhole', version: '1.0.0', description: 'desc' }),
        'utf-8',
      );
      fs.writeFileSync(
        path.join(dir, 'marketplace.json'),
        JSON.stringify({ plugins: [{ name: 'blackhole', version: '1.0.0', source: './plugins/blackhole-claude' }] }),
        'utf-8',
      );
      expect(evaluateClaudeRootManifests(rootDir)).toEqual([]);
    });
  });

  test('fails when marketplace.json is missing or misaligned with plugin.json', () => {
    withTempDir('blackhole-claude-root-test', (rootDir) => {
      const dir = path.join(rootDir, '.claude-plugin');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'plugin.json'),
        JSON.stringify({ name: 'blackhole', version: '1.0.0', description: 'desc' }),
        'utf-8',
      );
      fs.writeFileSync(
        path.join(dir, 'marketplace.json'),
        JSON.stringify({ plugins: [{ name: 'blackhole', version: '2.0.0', source: './other' }] }),
        'utf-8',
      );
      const errors = evaluateClaudeRootManifests(rootDir);
      expect(errors.some((e) => e.includes('source'))).toBe(true);
      expect(errors.some((e) => e.includes('version'))).toBe(true);
    });
  });

  test('runChecks emits V-CLAUDE-DIST-01, V-CLAUDE-DIST-02, and V-CLAUDE-RULES-01 on the live repo', () => {
    const prev = process.env.VERIFY_SKIP_BUILD;
    process.env.VERIFY_SKIP_BUILD = '1';
    try {
      const results = runChecks();
      expect(results.map((r) => r.id)).toEqual(['V-CLAUDE-DIST-01', 'V-CLAUDE-DIST-02', 'V-CLAUDE-RULES-01']);
      expect(results.every((r) => r.ok)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.VERIFY_SKIP_BUILD;
      else process.env.VERIFY_SKIP_BUILD = prev;
    }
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
