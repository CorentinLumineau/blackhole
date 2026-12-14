import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  validatePluginTreeShape,
  geminiWorkspaceTreeErrors,
  distributionTreeErrors,
  claudeDistributionTreeErrors,
  claudeRootManifestErrors,
  codexTreeErrors,
  cursorTreeErrors,
  INSTRUCTIONS_MARKER,
  hasInstructionsBlock,
  standaloneSkillErrors,
  agentPluginsTreeErrors,
  minimalTreeErrors,
  piTreeErrors,
} from './tree-shape.ts';
import { compileGeminiTree } from './lib/build/trees.ts';
import { listStandaloneSkillNames } from './lib/build/paths.ts';
import { CLAUDE_RULES_LIST, RULES_LIST, AGENT_NAMES } from './lib/build/facts.ts';
import { makeTempDir, cleanupDirEntries } from './lib/fs.ts';
import { populateClaudeFixtureTree, populateGeminiDistributionTree } from './lib/test-fixtures.ts';

describe('validatePluginTreeShape', () => {
  test('returns [] on a fully-populated fixture tree', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      const errors = validatePluginTreeShape(
        destRoot,
        path.join(destRoot, 'plugin.json'),
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors).toEqual([]);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports a missing rule file by name', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'rules', 'blackhole-state.md'));
      const errors = validatePluginTreeShape(
        destRoot,
        path.join(destRoot, 'plugin.json'),
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors.some((e) => e.includes('blackhole-state.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports a missing SKILL.md', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'));
      const errors = validatePluginTreeShape(
        destRoot,
        path.join(destRoot, 'plugin.json'),
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors.some((e) => e.includes('SKILL.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports a missing bundled shadcn skill even when blackhole is present', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.rmSync(path.join(destRoot, 'skills', 'shadcn'), { recursive: true, force: true });
      const errors = validatePluginTreeShape(
        destRoot,
        path.join(destRoot, 'plugin.json'),
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors.some((e) => e.includes('skills/shadcn/SKILL.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports an empty references/ directory', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      const refsDir = path.join(destRoot, 'skills', 'blackhole', 'references');
      cleanupDirEntries(refsDir);
      const errors = validatePluginTreeShape(
        destRoot,
        path.join(destRoot, 'plugin.json'),
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors.some((e) => e.includes('references/'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  // Regression #226: references/ may contain a subdirectory (e.g. src/references/hunt/ added
  // by #198), and the cleanup loop must not assume every entry is a plain file.
  test('cleanup handles a subdirectory under references/ without throwing (regression #226)', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      const refsDir = path.join(destRoot, 'skills', 'blackhole', 'references');
      const subDir = path.join(refsDir, 'hunt');
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(path.join(subDir, 'nested.md'), '# nested\n', 'utf-8');
      expect(() => cleanupDirEntries(refsDir)).not.toThrow();
      expect(fs.readdirSync(refsDir)).toEqual([]);
      const errors = validatePluginTreeShape(
        destRoot,
        path.join(destRoot, 'plugin.json'),
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors.some((e) => e.includes('references/'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('skips manifest checks entirely when manifestPath is null', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'plugin.json'));
      const errors = validatePluginTreeShape(
        destRoot,
        null,
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors.some((e) => e.includes('plugin.json'))).toBe(false);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports a missing manifest when manifestPath is provided', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'plugin.json'));
      const errors = validatePluginTreeShape(
        destRoot,
        path.join(destRoot, 'plugin.json'),
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors.some((e) => e.includes('plugin.json'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports an invalid manifest missing required fields', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.writeFileSync(path.join(destRoot, 'plugin.json'), JSON.stringify({ name: 'x' }), 'utf-8');
      const errors = validatePluginTreeShape(
        destRoot,
        path.join(destRoot, 'plugin.json'),
        { treePrefix: '', manifest: 'plugin.json' },
        RULES_LIST
      );
      expect(errors.some((e) => e.includes('missing'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

describe('geminiWorkspaceTreeErrors', () => {
  const populateWorkspaceTree = (destRoot: string) => {
    compileGeminiTree(destRoot, '.agents/build', '.agents/build/rules/blackhole-vcodes.md');
  };

  test('returns [] on a fully-populated workspace tree (count derived from AGENT_NAMES)', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateWorkspaceTree(destRoot);
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents'));
      expect(agentFiles.length).toBe(AGENT_NAMES.length);
      expect(geminiWorkspaceTreeErrors(destRoot, 'workspace', RULES_LIST, agentFiles, AGENT_NAMES.length)).toEqual([]);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports an agent-count error when fewer than expectedAgentCount agents are present', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateWorkspaceTree(destRoot);
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents')).slice(0, 4);
      const errors = geminiWorkspaceTreeErrors(destRoot, 'workspace', RULES_LIST, agentFiles, AGENT_NAMES.length);
      expect(errors.some((e) => e.includes(`expected ${AGENT_NAMES.length} agent`))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports both an agent-count error and a missing-rule error together', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateWorkspaceTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'rules', 'blackhole-state.md'));
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents')).slice(0, 4);
      const errors = geminiWorkspaceTreeErrors(destRoot, 'workspace', RULES_LIST, agentFiles, AGENT_NAMES.length);
      expect(errors.some((e) => e.includes(`expected ${AGENT_NAMES.length} agent`))).toBe(true);
      expect(errors.some((e) => e.includes('blackhole-state.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('does not require a manifest to exist (build-time call, manifest not yet written)', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateWorkspaceTree(destRoot);
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents'));
      // No plugin.json written anywhere under destRoot — must still pass.
      expect(geminiWorkspaceTreeErrors(destRoot, 'workspace', RULES_LIST, agentFiles, AGENT_NAMES.length)).toEqual([]);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('a mismatched expectedAgentCount still errors even when agentFiles is fully populated (mismatch still errors)', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateWorkspaceTree(destRoot);
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents'));
      const errors = geminiWorkspaceTreeErrors(destRoot, 'workspace', RULES_LIST, agentFiles, AGENT_NAMES.length + 1);
      expect(errors.some((e) => e.includes(`expected ${AGENT_NAMES.length + 1} agent`))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

describe('distributionTreeErrors', () => {
  test('returns [] on a correctly-built distribution tree', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      expect(distributionTreeErrors(destRoot, path.join(destRoot, 'plugin.json'), RULES_LIST)).toEqual([]);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports AC4 violation when agents/ is present in the distribution bundle', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.mkdirSync(path.join(destRoot, 'agents'));
      const errors = distributionTreeErrors(destRoot, path.join(destRoot, 'plugin.json'), RULES_LIST);
      expect(errors.some((e) => e.includes('AC4'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports a missing manifest', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'plugin.json'));
      const errors = distributionTreeErrors(destRoot, path.join(destRoot, 'plugin.json'), RULES_LIST);
      expect(errors.some((e) => e.includes('plugin.json'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports incomplete rules/', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'rules', 'blackhole-state.md'));
      const errors = distributionTreeErrors(destRoot, path.join(destRoot, 'plugin.json'), RULES_LIST);
      expect(errors.some((e) => e.includes('blackhole-state.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports a missing SKILL.md', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateGeminiDistributionTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'));
      const errors = distributionTreeErrors(destRoot, path.join(destRoot, 'plugin.json'), RULES_LIST);
      expect(errors.some((e) => e.includes('SKILL.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

// ADR-009 (issue #262): Claude Code marketplace distribution bundle — the inverse invariant of
// distributionTreeErrors above (requires agents/ rather than forbidding it).
describe('claudeDistributionTreeErrors', () => {
  test('returns [] on a fully-populated bundle with agents/ present (count derived from AGENT_NAMES)', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateClaudeFixtureTree(destRoot);
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents'));
      expect(agentFiles.length).toBe(AGENT_NAMES.length);
      expect(claudeDistributionTreeErrors(destRoot, agentFiles, AGENT_NAMES.length, CLAUDE_RULES_LIST)).toEqual([]);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports an agent-count error when agents/ is empty — inverse of AC4 (Claude bundles must ship agents)', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateClaudeFixtureTree(destRoot);
      const errors = claudeDistributionTreeErrors(destRoot, [], AGENT_NAMES.length, CLAUDE_RULES_LIST);
      expect(errors.some((e) => e.includes(`expected ${AGENT_NAMES.length} agent`))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports a missing .claude-plugin/plugin.json', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateClaudeFixtureTree(destRoot);
      fs.unlinkSync(path.join(destRoot, '.claude-plugin', 'plugin.json'));
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents'));
      const errors = claudeDistributionTreeErrors(destRoot, agentFiles, AGENT_NAMES.length, CLAUDE_RULES_LIST);
      expect(errors.some((e) => e.includes('.claude-plugin/plugin.json'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports incomplete rules/', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateClaudeFixtureTree(destRoot);
      fs.unlinkSync(path.join(destRoot, 'rules', 'blackhole-protocol.md'));
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents'));
      const errors = claudeDistributionTreeErrors(destRoot, agentFiles, AGENT_NAMES.length, CLAUDE_RULES_LIST);
      expect(errors.some((e) => e.includes('blackhole-protocol.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });

  test('reports unexpected demoted rule files in rules/', () => {
    const destRoot = makeTempDir('tree-shape-test');
    try {
      populateClaudeFixtureTree(destRoot);
      fs.writeFileSync(path.join(destRoot, 'rules', 'blackhole-vcodes.md'), '# leaked\n', 'utf-8');
      const agentFiles = fs.readdirSync(path.join(destRoot, 'agents'));
      const errors = claudeDistributionTreeErrors(destRoot, agentFiles, AGENT_NAMES.length, CLAUDE_RULES_LIST);
      expect(errors.some((e) => e.includes('unexpected rule rules/blackhole-vcodes.md'))).toBe(true);
    } finally {
      fs.rmSync(destRoot, { recursive: true, force: true });
    }
  });
});

describe('codexTreeErrors', () => {
  const populateCodexTree = (rootDir: string) => {
    fs.mkdirSync(path.join(rootDir, 'codex-agents'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'codex-skills', 'blackhole', 'references'), { recursive: true });
    for (const name of AGENT_NAMES) {
      fs.writeFileSync(
        path.join(rootDir, 'codex-agents', `${name}.yaml`),
        `name: ${name}\ninstructions: |\n  hello\n`,
        'utf-8'
      );
    }
    fs.writeFileSync(path.join(rootDir, 'codex-skills', 'blackhole', 'SKILL.md'), '# SKILL\n', 'utf-8');
    fs.mkdirSync(path.join(rootDir, 'codex-skills', 'shadcn'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'codex-skills', 'shadcn', 'SKILL.md'), '# shadcn\n', 'utf-8');
    for (const skill of listStandaloneSkillNames()) {
      fs.mkdirSync(path.join(rootDir, 'codex-skills', skill), { recursive: true });
      fs.writeFileSync(path.join(rootDir, 'codex-skills', skill, 'SKILL.md'), `# ${skill}\n`, 'utf-8');
    }
    fs.writeFileSync(
      path.join(rootDir, 'codex-skills', 'blackhole', 'references', 'x.md'),
      '# ref\n',
      'utf-8'
    );
  };

  test('returns [] on a fully-populated codex tree (count derived from AGENT_NAMES, 8th agent passes)', () => {
    const rootDir = makeTempDir('tree-shape-test');
    try {
      populateCodexTree(rootDir);
      const agentFiles = fs.readdirSync(path.join(rootDir, 'codex-agents'));
      expect(agentFiles.length).toBe(AGENT_NAMES.length);
      expect(codexTreeErrors(rootDir, agentFiles, AGENT_NAMES.length)).toEqual([]);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports an agent-count error when fewer than expectedAgentCount yaml files are present', () => {
    const rootDir = makeTempDir('tree-shape-test');
    try {
      populateCodexTree(rootDir);
      const agentFiles = fs.readdirSync(path.join(rootDir, 'codex-agents')).slice(0, 4);
      const errors = codexTreeErrors(rootDir, agentFiles, AGENT_NAMES.length);
      expect(errors.some((e) => e.includes(`expected ${AGENT_NAMES.length} agent`))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('a mismatched expectedAgentCount still errors even when agentFiles is fully populated (mismatch still errors)', () => {
    const rootDir = makeTempDir('tree-shape-test');
    try {
      populateCodexTree(rootDir);
      const agentFiles = fs.readdirSync(path.join(rootDir, 'codex-agents'));
      const errors = codexTreeErrors(rootDir, agentFiles, AGENT_NAMES.length + 1);
      expect(errors.some((e) => e.includes(`expected ${AGENT_NAMES.length + 1} agent`))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports a missing instructions block scalar', () => {
    const rootDir = makeTempDir('tree-shape-test');
    try {
      populateCodexTree(rootDir);
      fs.writeFileSync(path.join(rootDir, 'codex-agents', 'coordinator.yaml'), 'name: coordinator\n', 'utf-8');
      const agentFiles = fs.readdirSync(path.join(rootDir, 'codex-agents'));
      const errors = codexTreeErrors(rootDir, agentFiles, AGENT_NAMES.length);
      expect(errors.some((e) => e.includes('instructions'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports a missing SKILL.md', () => {
    const rootDir = makeTempDir('tree-shape-test');
    try {
      populateCodexTree(rootDir);
      fs.unlinkSync(path.join(rootDir, 'codex-skills', 'blackhole', 'SKILL.md'));
      const agentFiles = fs.readdirSync(path.join(rootDir, 'codex-agents'));
      const errors = codexTreeErrors(rootDir, agentFiles, AGENT_NAMES.length);
      expect(errors.some((e) => e.includes('SKILL.md'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports an empty references directory', () => {
    const rootDir = makeTempDir('tree-shape-test');
    try {
      populateCodexTree(rootDir);
      fs.unlinkSync(path.join(rootDir, 'codex-skills', 'blackhole', 'references', 'x.md'));
      const agentFiles = fs.readdirSync(path.join(rootDir, 'codex-agents'));
      const errors = codexTreeErrors(rootDir, agentFiles, AGENT_NAMES.length);
      expect(errors.some((e) => e.includes('references'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

describe('INSTRUCTIONS_MARKER / hasInstructionsBlock', () => {
  test('INSTRUCTIONS_MARKER is the Codex YAML instructions scalar marker', () => {
    expect(INSTRUCTIONS_MARKER).toBe('instructions: |');
  });

  test('hasInstructionsBlock detects presence and absence', () => {
    expect(hasInstructionsBlock('name: x\ninstructions: |\n  hi\n')).toBe(true);
    expect(hasInstructionsBlock('name: x\n')).toBe(false);
  });
});

// Coupling contract: scripts/verify.ts partitions codexTreeErrors' output by substring match
// ('SKILL.md', 'references', 'agent YAML files') to route errors to the correct V-code. These
// tests pin the exact substrings that partition depends on — a wording change here that breaks
// one of them must fail a test, not silently empty verify.ts's filter. The agent-count substring
// is deliberately count-agnostic ('agent YAML files', not e.g. '7 agent') since expectedAgentCount
// is now a caller-supplied parameter (issue #199) rather than a hardcoded literal.
describe('codexTreeErrors message contract (verify.ts substring partition)', () => {
  test('agent-count error contains "agent YAML files"', () => {
    const errors = codexTreeErrors(makeTempDir('tree-shape-test'), [], AGENT_NAMES.length);
    expect(errors.some((e) => e.includes('agent YAML files'))).toBe(true);
  });

  test('missing SKILL.md error contains "SKILL.md"', () => {
    const rootDir = makeTempDir('tree-shape-test');
    try {
      fs.mkdirSync(path.join(rootDir, 'codex-skills', 'blackhole', 'references'), { recursive: true });
      fs.writeFileSync(path.join(rootDir, 'codex-skills', 'blackhole', 'references', 'x.md'), '# ref\n', 'utf-8');
      const errors = codexTreeErrors(rootDir, [], AGENT_NAMES.length);
      expect(errors.some((e) => e.includes('SKILL.md'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('missing/empty references error contains "references"', () => {
    const rootDir = makeTempDir('tree-shape-test');
    try {
      fs.mkdirSync(path.join(rootDir, 'codex-skills', 'blackhole'), { recursive: true });
      fs.writeFileSync(path.join(rootDir, 'codex-skills', 'blackhole', 'SKILL.md'), '# SKILL\n', 'utf-8');
      const errors = codexTreeErrors(rootDir, [], AGENT_NAMES.length);
      expect(errors.some((e) => e.includes('references'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

describe('cursorTreeErrors', () => {
  const populateCursorTree = (rootDir: string) => {
    fs.mkdirSync(path.join(rootDir, '.cursor', 'agents'), { recursive: true });
    for (const name of AGENT_NAMES) {
      fs.writeFileSync(path.join(rootDir, '.cursor', 'agents', `${name}.md`), `# ${name}\n`, 'utf-8');
    }
    for (const dir of ['.cursor/rules', 'rules']) {
      fs.mkdirSync(path.join(rootDir, dir), { recursive: true });
      for (const rule of RULES_LIST) {
        fs.writeFileSync(path.join(rootDir, dir, rule.replace(/\.md$/, '.mdc')), `# ${rule}\n`, 'utf-8');
      }
    }
    for (const prefix of ['', '.cursor']) {
      const base = prefix ? path.join(rootDir, prefix) : rootDir;
      fs.mkdirSync(path.join(base, 'skills', 'blackhole', 'references'), { recursive: true });
      fs.writeFileSync(path.join(base, 'skills', 'blackhole', 'SKILL.md'), '# SKILL\n', 'utf-8');
      fs.writeFileSync(path.join(base, 'skills', 'blackhole', 'references', 'x.md'), '# ref\n', 'utf-8');
      fs.mkdirSync(path.join(base, 'skills', 'shadcn'), { recursive: true });
      fs.writeFileSync(path.join(base, 'skills', 'shadcn', 'SKILL.md'), '# shadcn\n', 'utf-8');
      for (const skill of listStandaloneSkillNames()) {
        fs.mkdirSync(path.join(base, 'skills', skill), { recursive: true });
        fs.writeFileSync(path.join(base, 'skills', skill, 'SKILL.md'), `# ${skill}\n`, 'utf-8');
      }
    }
    fs.writeFileSync(path.join(rootDir, '.cursor', 'environment.json'), JSON.stringify({ name: 'Blackhole' }), 'utf-8');
    fs.writeFileSync(path.join(rootDir, '.cursor', 'settings.json'), JSON.stringify({ plugins: {} }), 'utf-8');
  };

  test('returns [] on a fully-populated cursor tree', () => {
    const rootDir = makeTempDir('tree-shape-cursor-');
    try {
      populateCursorTree(rootDir);
      const agentFiles = fs.readdirSync(path.join(rootDir, '.cursor', 'agents'));
      expect(cursorTreeErrors(rootDir, agentFiles, AGENT_NAMES.length, RULES_LIST)).toEqual([]);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports missing .cursor/rules/*.mdc, root rules/*.mdc, and SKILL.md trees', () => {
    const rootDir = makeTempDir('tree-shape-cursor-');
    try {
      populateCursorTree(rootDir);
      fs.unlinkSync(path.join(rootDir, '.cursor', 'rules', 'blackhole-state.mdc'));
      fs.unlinkSync(path.join(rootDir, 'rules', 'blackhole-protocol.mdc'));
      fs.unlinkSync(path.join(rootDir, '.cursor', 'skills', 'blackhole', 'SKILL.md'));
      fs.unlinkSync(path.join(rootDir, 'skills', 'blackhole', 'references', 'x.md'));
      const agentFiles = fs.readdirSync(path.join(rootDir, '.cursor', 'agents')).slice(0, 2);
      const errors = cursorTreeErrors(rootDir, agentFiles, AGENT_NAMES.length, RULES_LIST);
      expect(errors.some((e) => e.includes(`expected ${AGENT_NAMES.length} agents`))).toBe(true);
      expect(errors.some((e) => e.includes('.cursor/rules/blackhole-state.mdc'))).toBe(true);
      expect(errors.some((e) => e.includes('rules/blackhole-protocol.mdc'))).toBe(true);
      expect(errors.some((e) => e.includes('.cursor/skills/blackhole/SKILL.md'))).toBe(true);
      expect(errors.some((e) => e.includes('skills/blackhole/references/'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports missing or invalid .cursor/environment.json and .cursor/settings.json', () => {
    const rootDir = makeTempDir('tree-shape-cursor-');
    try {
      populateCursorTree(rootDir);
      fs.unlinkSync(path.join(rootDir, '.cursor', 'environment.json'));
      fs.writeFileSync(path.join(rootDir, '.cursor', 'settings.json'), '{not-json', 'utf-8');
      const agentFiles = fs.readdirSync(path.join(rootDir, '.cursor', 'agents'));
      const errors = cursorTreeErrors(rootDir, agentFiles, AGENT_NAMES.length, RULES_LIST);
      expect(errors.some((e) => e.includes('missing .cursor/environment.json'))).toBe(true);
      expect(errors.some((e) => e.includes('.cursor/settings.json invalid JSON'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

describe('claudeRootManifestErrors', () => {
  const EXPECTED_SOURCE = './plugins/blackhole-claude';

  const populateClaudeRootManifests = (rootDir: string) => {
    const dir = path.join(rootDir, '.claude-plugin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'plugin.json'),
      JSON.stringify({ name: 'blackhole', version: '1.2.3', description: 'desc' }),
      'utf-8',
    );
    fs.writeFileSync(
      path.join(dir, 'marketplace.json'),
      JSON.stringify({ plugins: [{ name: 'blackhole', version: '1.2.3', source: EXPECTED_SOURCE }] }),
      'utf-8',
    );
  };

  test('returns [] when plugin.json and marketplace.json are valid and aligned', () => {
    const rootDir = makeTempDir('tree-shape-claude-root-');
    try {
      populateClaudeRootManifests(rootDir);
      expect(claudeRootManifestErrors(rootDir, EXPECTED_SOURCE)).toEqual([]);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports missing required fields in plugin.json', () => {
    const rootDir = makeTempDir('tree-shape-claude-root-');
    try {
      populateClaudeRootManifests(rootDir);
      fs.writeFileSync(path.join(rootDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'blackhole' }), 'utf-8');
      const errors = claudeRootManifestErrors(rootDir, EXPECTED_SOURCE);
      expect(errors.some((e) => e.includes('missing version'))).toBe(true);
      expect(errors.some((e) => e.includes('missing description'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports source and version drift in marketplace.json', () => {
    const rootDir = makeTempDir('tree-shape-claude-root-');
    try {
      populateClaudeRootManifests(rootDir);
      fs.writeFileSync(
        path.join(rootDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify({ plugins: [{ name: 'blackhole', version: '9.9.9', source: './wrong' }] }),
        'utf-8',
      );
      const errors = claudeRootManifestErrors(rootDir, EXPECTED_SOURCE);
      expect(errors.some((e) => e.includes('plugins[0].source'))).toBe(true);
      expect(errors.some((e) => e.includes('plugins[0].version'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('reports missing manifests', () => {
    const rootDir = makeTempDir('tree-shape-claude-root-');
    try {
      const errors = claudeRootManifestErrors(rootDir, EXPECTED_SOURCE);
      expect(errors.some((e) => e.includes('missing .claude-plugin/plugin.json'))).toBe(true);
      expect(errors.some((e) => e.includes('missing .claude-plugin/marketplace.json'))).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

describe('standaloneSkillErrors', () => {
  test('reports a missing standalone skill and passes when present', () => {
    const tmp = makeTempDir('tree-shape-standalone');
    try {
      expect(standaloneSkillErrors(tmp, ['fixture-skill'], 'x/')).toEqual(['missing x/skills/fixture-skill/SKILL.md']);
      fs.mkdirSync(path.join(tmp, 'skills', 'fixture-skill'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'skills', 'fixture-skill', 'SKILL.md'), 'x');
      expect(standaloneSkillErrors(tmp, ['fixture-skill'], 'x/')).toEqual([]);
      expect(standaloneSkillErrors(tmp, [], 'x/')).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('a skillsDir argument selects the Codex codex-skills layout', () => {
    const tmp = makeTempDir('tree-shape-standalone');
    try {
      expect(standaloneSkillErrors(tmp, ['fixture-skill'], '', 'codex-skills')).toEqual([
        'missing codex-skills/fixture-skill/SKILL.md',
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('standalone skill call sites report an injected skill missing from the tree', () => {
  const withEmptyTree = (fn: (dir: string) => void) => {
    const dir = makeTempDir('tree-shape-callsite');
    try {
      fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('validatePluginTreeShape', () => {
    withEmptyTree((dir) => {
      const errors = validatePluginTreeShape(dir, null, { treePrefix: 'p/', manifest: '' }, [], ['fixture-skill']);
      expect(errors).toContain('missing p/skills/fixture-skill/SKILL.md');
    });
  });

  test('agentPluginsTreeErrors', () => {
    withEmptyTree((dir) => {
      const errors = agentPluginsTreeErrors(dir, path.join(dir, 'plugin.json'), ['fixture-skill']);
      expect(errors).toContain('missing skills/fixture-skill/SKILL.md');
    });
  });

  test('codexTreeErrors', () => {
    withEmptyTree((dir) => {
      const errors = codexTreeErrors(dir, [], 0, ['fixture-skill']);
      expect(errors).toContain('Codex: missing codex-skills/fixture-skill/SKILL.md');
    });
  });

  test('cursorTreeErrors', () => {
    withEmptyTree((dir) => {
      const errors = cursorTreeErrors(dir, [], 0, [], ['fixture-skill']);
      expect(errors).toContain('Cursor: missing skills/fixture-skill/SKILL.md');
      expect(errors).toContain('Cursor: missing .cursor/skills/fixture-skill/SKILL.md');
    });
  });
});

describe('minimalTreeErrors', () => {
  const put = (dir: string, rel: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), 'x\n', 'utf-8');
  };
  const clean = (dir: string) => {
    for (const f of ['SKILL.md', 'references/a.md', 'agents/b.md', 'scripts/c.ts']) put(dir, f);
  };
  const withTree = (fn: (dir: string) => void) => {
    const dir = makeTempDir('minimal-tree-shape');
    try {
      clean(dir);
      fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('returns [] on a clean tree', () => withTree((dir) => expect(minimalTreeErrors(dir)).toEqual([])));
  test('flags a nested hooks/ directory', () =>
    withTree((dir) => {
      put(dir, 'scripts/hooks/h.ts');
      expect(minimalTreeErrors(dir)).toContain('forbidden hooks/ at scripts/hooks');
    }));
  test('flags a plugin.json', () =>
    withTree((dir) => {
      put(dir, 'plugin.json');
      expect(minimalTreeErrors(dir)).toContain('forbidden plugin.json in minimal tree');
    }));
  test('flags an unlisted top-level entry', () =>
    withTree((dir) => {
      put(dir, 'extra/x.md');
      expect(minimalTreeErrors(dir)).toContain('unlisted top-level entry extra');
    }));
  test('flags missing required entries', () => {
    const dir = makeTempDir('minimal-tree-shape');
    try {
      expect(minimalTreeErrors(dir)).toEqual(['missing SKILL.md', 'missing or empty references/', 'missing or empty agents/', 'missing scripts/']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('piTreeErrors', () => {
  const put = (dir: string, rel: string, body = 'x\n') => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body, 'utf-8');
  };
  const manifest = { name: 'blackhole', keywords: ['pi-package'], pi: { skills: ['./skills'] } };
  const withTree = (fn: (dir: string) => void, pkg: unknown = manifest) => {
    const dir = makeTempDir('pi-tree-shape');
    try {
      put(dir, 'package.json', JSON.stringify(pkg));
      put(dir, 'skills/blackhole/SKILL.md');
      put(dir, 'skills/blackhole/references/a.md');
      fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('returns [] on a clean tree', () => withTree((dir) => expect(piTreeErrors(dir)).toEqual([])));
  test('flags a missing pi-package keyword', () =>
    withTree((dir) => expect(piTreeErrors(dir)).toContain('package.json keywords must include pi-package'), { ...manifest, keywords: [] }));
  test('flags missing pi.skills', () =>
    withTree((dir) => expect(piTreeErrors(dir)).toContain('package.json pi.skills must include ./skills'), { name: 'blackhole', keywords: ['pi-package'] }));
  test('flags a missing SKILL.md and empty references', () =>
    withTree((dir) => {
      fs.rmSync(path.join(dir, 'skills/blackhole/SKILL.md'));
      fs.rmSync(path.join(dir, 'skills/blackhole/references/a.md'));
      expect(piTreeErrors(dir)).toEqual(['missing skills/blackhole/SKILL.md', 'missing or empty skills/blackhole/references/']);
    }));
  test.each(['agents', 'rules', '.claude-plugin'])('flags forbidden %s/', (entry) =>
    withTree((dir) => {
      put(dir, `${entry}/x.md`);
      expect(piTreeErrors(dir)).toContain(`forbidden ${entry} at bundle root`);
    }));
  test('flags a missing package.json', () =>
    withTree((dir) => {
      fs.rmSync(path.join(dir, 'package.json'));
      expect(piTreeErrors(dir)).toContain('missing package.json');
    }));
});

