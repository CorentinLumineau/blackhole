import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  checkGeminiBuild,
  evaluateAntigravityRules,
  evaluateDistributionBundle,
} from './checks/gemini-build.check.ts';
import { finalizeAntigravityWorkspaceSkill } from './lib/build/antigravity-plugin-runtime.ts';
import { buildGeminiPluginManifest } from './lib/build/manifests.ts';
import { AGENTS_BUILD_AGENT_DIR, AGENTS_BUILD_ROOT, AGENTS_BUILD_VCODES } from './lib/build/paths.ts';
import { compileGeminiTree, writeGeminiManifest } from './lib/build/trees.ts';
import { leakedPlatformConditionalMarkers } from './lib/check-common.ts';
import { populateGeminiDistributionTree, withTempDir } from './lib/test-fixtures.ts';

const populateGeminiWorkspaceTree = (repoRoot: string): void => {
  const buildRoot = path.join(repoRoot, AGENTS_BUILD_ROOT);
  compileGeminiTree(buildRoot, AGENTS_BUILD_AGENT_DIR, AGENTS_BUILD_VCODES);
  finalizeAntigravityWorkspaceSkill(buildRoot);
  writeGeminiManifest(path.join(repoRoot, '.gemini-plugin', 'plugin.json'), buildGeminiPluginManifest('1.0.0'));
};

describe('evaluateDistributionBundle', () => {
  test('passes (empty error list) on a correctly-built tree', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      expect(evaluateDistributionBundle(destRoot)).toEqual([]);
    });
  });

  test('fails with a clear message when plugin.json is absent', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'plugin.json'));
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('plugin.json'))).toBe(true);
    });
  });

  test('fails with a clear message when rules/ is incomplete', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'rules', 'blackhole-state.md'));
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('blackhole-state.md'))).toBe(true);
    });
  });

  test('fails with a clear message when skills/blackhole/SKILL.md is missing', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'));
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('SKILL.md'))).toBe(true);
    });
  });

  test('fails with a clear message when a rules/*.md file exceeds 24,000 bytes', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      fs.writeFileSync(
        path.join(destRoot, 'rules', 'blackhole-state.md'),
        '# State\n' + 'x'.repeat(24_500),
        'utf-8',
      );
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('blackhole-state.md') && (e.includes('24000') || e.includes('24,000')))).toBe(true);
    });
  });

  test('fails when rules/AGENTS.md is missing', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'rules', 'AGENTS.md'));
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('rules/AGENTS.md'))).toBe(true);
    });
  });

  test('fails when a Markdown file cites repo-relative plugins/blackhole/', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      const refPath = path.join(destRoot, 'skills', 'blackhole', 'references', 'blackhole-protocol.md');
      fs.appendFileSync(refPath, '\nSee `plugins/blackhole/rules/blackhole-vcodes.md`.\n', 'utf-8');
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('cites repo-relative plugins/blackhole/'))).toBe(true);
    });
  });

  test('fails when a Markdown file runs an unrewritten scripts/ command', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      const skillPath = path.join(destRoot, 'skills', 'blackhole', 'SKILL.md');
      fs.appendFileSync(skillPath, '\nRun `bun run scripts/usage.ts`.\n', 'utf-8');
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('runs repo-relative scripts/usage.ts'))).toBe(true);
    });
  });

  test('fails when a bundled runtime script is missing', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'scripts', 'usage.ts'));
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('missing runtime script scripts/usage.ts'))).toBe(true);
    });
  });

  test('fails when a compiled markdown file cites a bare bundled templates/ path', () => {
    withTempDir('blackhole-verify-test', (destRoot) => {
      populateGeminiDistributionTree(destRoot);
      fs.appendFileSync(
        path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'),
        '\nSee `templates/status-dashboard/index.html`.\n',
        'utf-8',
      );
      const errors = evaluateDistributionBundle(destRoot);
      expect(errors.some((e) => e.includes('cites bare templates/status-dashboard/index.html'))).toBe(true);
    });
  });
});

describe('evaluateAntigravityRules (V-GEMINI-01 workspace rules guard)', () => {
  test('passes when rules/AGENTS.md exists and all rules are at or below 24,000 bytes', () => {
    withTempDir('blackhole-verify-ws-rules', (destRoot) => {
      const rulesDir = path.join(destRoot, 'rules');
      fs.mkdirSync(rulesDir, { recursive: true });
      fs.writeFileSync(path.join(rulesDir, 'AGENTS.md'), '# Index\n', 'utf-8');
      fs.writeFileSync(path.join(rulesDir, 'blackhole-state.md'), '# State\n', 'utf-8');
      expect(evaluateAntigravityRules(destRoot, '.agents/build/')).toEqual([]);
    });
  });

  test('fails when .agents/build/rules/AGENTS.md is missing', () => {
    withTempDir('blackhole-verify-ws-rules', (destRoot) => {
      const rulesDir = path.join(destRoot, 'rules');
      fs.mkdirSync(rulesDir, { recursive: true });
      fs.writeFileSync(path.join(rulesDir, 'blackhole-state.md'), '# State\n', 'utf-8');
      const errors = evaluateAntigravityRules(destRoot, '.agents/build/');
      expect(errors.some((e) => e.includes('.agents/build/rules/AGENTS.md'))).toBe(true);
    });
  });

  test('fails when any .agents/build/rules/*.md file exceeds 24,000 bytes', () => {
    withTempDir('blackhole-verify-ws-rules', (destRoot) => {
      const rulesDir = path.join(destRoot, 'rules');
      fs.mkdirSync(rulesDir, { recursive: true });
      fs.writeFileSync(path.join(rulesDir, 'AGENTS.md'), '# Index\n', 'utf-8');
      fs.writeFileSync(path.join(rulesDir, 'blackhole-vcodes.md'), '# Vcodes\n' + 'x'.repeat(24_500), 'utf-8');
      const errors = evaluateAntigravityRules(destRoot, '.agents/build/');
      expect(errors.some((e) => e.includes('.agents/build/rules/blackhole-vcodes.md') && e.includes('24000'))).toBe(true);
    });
  });
});

// Regression for issue #327: checkGeminiBuild previously only tested for a
// leaked {{#cursor}} or {{#claude}} marker (two platforms) — a leaked {{#skills}} or
// {{#gemini}} block in Cursor output, or a leaked {{#skills}} block in Gemini output, went
// silently undetected. leakedPlatformConditionalMarkers is PLATFORM_TARGETS-driven and closes
// that gap; it's exported for direct unit coverage because its callers close over the repo-root
// filesystem and can't be exercised in isolation.
describe('leakedPlatformConditionalMarkers (V-GEMINI-01 gap — #327)', () => {
  test('detects a leaked {{#skills}} marker in Gemini output — previously undetected', () => {
    const leaked = leakedPlatformConditionalMarkers('before {{#skills}}leftover{{/skills}} after', 'gemini');
    expect(leaked).toContain('skills');
  });

  test('detects a leaked {{#gemini}} marker in Cursor output — previously undetected', () => {
    const leaked = leakedPlatformConditionalMarkers('before {{#gemini}}leftover{{/gemini}} after', 'cursor');
    expect(leaked).toContain('gemini');
  });

  test('still detects the previously-checked cursor/claude leaks (no regression)', () => {
    expect(leakedPlatformConditionalMarkers('{{#cursor}}x{{/cursor}}', 'gemini')).toContain('cursor');
    expect(leakedPlatformConditionalMarkers('{{#claude}}x{{/claude}}', 'gemini')).toContain('claude');
  });

  test('does not flag the active target\'s own marker', () => {
    expect(leakedPlatformConditionalMarkers('{{#gemini}}content{{/gemini}}', 'gemini')).toEqual([]);
  });

  test('returns [] for content with no unresolved markers', () => {
    expect(leakedPlatformConditionalMarkers('plain content, no markers', 'gemini')).toEqual([]);
  });
});

// Regression for issue #3877: checkGeminiBuild previously called read() unconditionally on
// .agents/build/rules/blackhole-protocol.md, throwing an unhandled ENOENT instead of returning a
// structured failed V-GEMINI-01 CheckResult with accumulated diagnostics.
describe('checkGeminiBuild (V-GEMINI-01)', () => {
  test('passes on a correctly-built Gemini workspace tree', () => {
    withTempDir('blackhole-verify-gemini-build', (repoRoot) => {
      populateGeminiWorkspaceTree(repoRoot);
      expect(checkGeminiBuild(repoRoot)).toEqual({ id: 'V-GEMINI-01', ok: true });
    });
  });

  test('returns a failed V-GEMINI-01 CheckResult without throwing ENOENT when blackhole-protocol.md is missing', () => {
    withTempDir('blackhole-verify-gemini-build', (repoRoot) => {
      populateGeminiWorkspaceTree(repoRoot);
      fs.unlinkSync(path.join(repoRoot, AGENTS_BUILD_ROOT, 'rules', 'blackhole-protocol.md'));
      const result = checkGeminiBuild(repoRoot);
      expect(result.id).toBe('V-GEMINI-01');
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('missing .agents/build/rules/blackhole-protocol.md');
    });
  });

  test('returns a failed V-GEMINI-01 CheckResult without throwing ENOENT when .agents/build is absent', () => {
    withTempDir('blackhole-verify-gemini-build', (repoRoot) => {
      const result = checkGeminiBuild(repoRoot);
      expect(result.id).toBe('V-GEMINI-01');
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('missing .agents/build/rules/blackhole-protocol.md');
    });
  });

  test('reports Entry section failure when blackhole-protocol.md lacks Multitask/coordinator content', () => {
    withTempDir('blackhole-verify-gemini-build', (repoRoot) => {
      populateGeminiWorkspaceTree(repoRoot);
      fs.writeFileSync(
        path.join(repoRoot, AGENTS_BUILD_ROOT, 'rules', 'blackhole-protocol.md'),
        '# Protocol\n\n## Entry\nSingle-mode only.\n## Five phases\nDone.\n',
        'utf-8',
      );
      const result = checkGeminiBuild(repoRoot);
      expect(result.id).toBe('V-GEMINI-01');
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('blackhole-protocol.md Entry section missing Multitask/gemini content');
    });
  });
});
