import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import { AGENT_NAMES } from './facts.ts';
import { ROLE_PROMPTS_DIR } from './paths.ts';
import {
  ANTIGRAVITY_PLUGIN_ROOT_NOTE,
  ANTIGRAVITY_PLUGIN_ROOT_SHELL_EXPR,
  ANTIGRAVITY_PLUGIN_ROOT_TOKEN,
  ANTIGRAVITY_RULE_MAX_BYTES,
  antigravityPluginRuntimeErrors,
  buildAntigravityRulesAgentsMd,
  compactAntigravityRuleIfOversized,
  finalizeAntigravityPluginBundle,
  finalizeAntigravityRules,
  finalizeAntigravityWorkspaceSkill,
  rewriteAntigravityScriptInvocations,
  stripDisableModelInvocation,
} from './antigravity-plugin-runtime.ts';

describe('stripDisableModelInvocation', () => {
  test('removes disable-model-invocation: true from frontmatter while keeping other fields', () => {
    const input = '---\nname: blackhole\ndisable-model-invocation: true\ndescription: test\n---\n\n# Body\n';
    const out = stripDisableModelInvocation(input);
    expect(out).not.toContain('disable-model-invocation');
    expect(out).toContain('name: blackhole');
    expect(out).toContain('description: test');
    expect(out).toContain('# Body');
  });

  test('leaves content without frontmatter or without the key untouched', () => {
    const plain = '# No frontmatter\ndisable-model-invocation: true\n';
    expect(stripDisableModelInvocation(plain)).toBe(plain);
  });
});

describe('rewriteAntigravityScriptInvocations', () => {
  test('rewrites bun, bun run, bun run --cwd, and bash scripts/ invocations', () => {
    const input = [
      'bun scripts/usage.ts',
      'bun run scripts/run-context.ts --tools agent',
      'bun run --cwd /repo scripts/lib/companion-file-sync.ts',
      'bash scripts/detect-frontend.sh',
    ].join('\n');
    const out = rewriteAntigravityScriptInvocations(input);
    expect(out).toContain(`bun ${ANTIGRAVITY_PLUGIN_ROOT_SHELL_EXPR}/scripts/usage.ts`);
    expect(out).toContain(`bun run ${ANTIGRAVITY_PLUGIN_ROOT_SHELL_EXPR}/scripts/run-context.ts --tools agent`);
    expect(out).toContain(`bun run --cwd /repo ${ANTIGRAVITY_PLUGIN_ROOT_SHELL_EXPR}/scripts/lib/companion-file-sync.ts`);
    expect(out).toContain(`bash ${ANTIGRAVITY_PLUGIN_ROOT_SHELL_EXPR}/scripts/detect-frontend.sh`);
  });
});

describe('buildAntigravityRulesAgentsMd', () => {
  test('emits frontmatter-free AGENTS.md under 24 KB indexing all rules', () => {
    const md = buildAntigravityRulesAgentsMd();
    expect(md.startsWith('# ')).toBe(true);
    expect(Buffer.byteLength(md, 'utf-8')).toBeLessThan(24_000);
    expect(md).toContain('opportunistic-fix.md');
    expect(md).toContain('blackhole-protocol.md');
    expect(md).toContain('blackhole-vcodes.md');
  });
});

describe('finalizeAntigravityPluginBundle', () => {
  test('strips disable-model-invocation, copies scripts, rewrites invocations, and emits rules/AGENTS.md', () => {
    withTempDir('blackhole-agy-bundle', (destRoot) => {
      const skillDir = path.join(destRoot, 'skills', 'blackhole');
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        '---\nname: blackhole\ndisable-model-invocation: true\n---\n\nBinding runbook: `references/blackhole-protocol.md`.\n\nRun `bun run scripts/usage.ts`.\n',
        'utf-8',
      );
      finalizeAntigravityPluginBundle(destRoot);

      const skill = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8');
      expect(skill).not.toContain('disable-model-invocation');
      expect(skill).toContain(ANTIGRAVITY_PLUGIN_ROOT_NOTE.trim());
      expect(skill).toContain(`bun run ${ANTIGRAVITY_PLUGIN_ROOT_SHELL_EXPR}/scripts/usage.ts`);
      expect(fs.existsSync(path.join(destRoot, 'scripts', 'usage.ts'))).toBe(true);
      expect(fs.existsSync(path.join(destRoot, 'rules', 'AGENTS.md'))).toBe(true);
    });
  });

  test('compacts oversized rules/*.md under 24 KB while keeping references full and small rules verbatim', () => {
    withTempDir('blackhole-agy-bundle-rules', (destRoot) => {
      const rulesDir = path.join(destRoot, 'rules');
      const refsDir = path.join(destRoot, 'skills', 'blackhole', 'references');
      fs.mkdirSync(rulesDir, { recursive: true });
      fs.mkdirSync(refsDir, { recursive: true });

      const oversized = [
        '# Blackhole V-Code Findings Catalog',
        '',
        '## Severity Tiers',
        '',
        'Details.',
        '',
        '## Catalog',
        '',
        'x'.repeat(25_000),
      ].join('\n');
      const small = '# Opportunistic Fix\n\nKeep small rules intact.\n';

      fs.writeFileSync(path.join(rulesDir, 'blackhole-vcodes.md'), oversized, 'utf-8');
      fs.writeFileSync(path.join(refsDir, 'blackhole-vcodes.md'), oversized, 'utf-8');
      fs.writeFileSync(path.join(rulesDir, 'opportunistic-fix.md'), small, 'utf-8');

      finalizeAntigravityPluginBundle(destRoot);

      const compacted = fs.readFileSync(path.join(rulesDir, 'blackhole-vcodes.md'), 'utf-8');
      expect(Buffer.byteLength(compacted, 'utf-8')).toBeLessThanOrEqual(ANTIGRAVITY_RULE_MAX_BYTES);
      expect(compacted).toContain('# Blackhole V-Code Findings Catalog');
      expect(compacted).toContain('../skills/blackhole/references/blackhole-vcodes.md');
      expect(compacted).toContain('Severity Tiers');
      expect(compacted).toContain('Catalog');
      expect(compacted).toContain('GENERATED by scripts/build.ts from scripts/lib/build/antigravity-plugin-runtime.ts');

      expect(fs.readFileSync(path.join(refsDir, 'blackhole-vcodes.md'), 'utf-8')).toBe(oversized);
      expect(fs.readFileSync(path.join(rulesDir, 'opportunistic-fix.md'), 'utf-8')).toBe(small);
    });
  });

  test('rewrites bundled templates/ paths to ${BLACKHOLE_PLUGIN_ROOT:-.} without touching templates/hooks/ or double-prefixing', () => {
    withTempDir('blackhole-agy-bundle-templates', (destRoot) => {
      const skillDir = path.join(destRoot, 'skills', 'blackhole');
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        [
          '---',
          'name: blackhole',
          '---',
          '',
          'Scaffold `templates/companion-files/{name}.template` and `templates/status-dashboard/index.html`.',
          'Already prefixed: `${BLACKHOLE_PLUGIN_ROOT:-.}/templates/companion-files/README.md`.',
          'Hooks stay bare: `templates/hooks/README.md`.',
        ].join('\n'),
        'utf-8',
      );

      finalizeAntigravityPluginBundle(destRoot);
      const skill = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8');
      expect(skill).toContain(`\`${ANTIGRAVITY_PLUGIN_ROOT_TOKEN}/templates/companion-files/{name}.template\``);
      expect(skill).toContain(`\`${ANTIGRAVITY_PLUGIN_ROOT_TOKEN}/templates/status-dashboard/index.html\``);
      expect(skill).toContain(`\`${ANTIGRAVITY_PLUGIN_ROOT_TOKEN}/templates/companion-files/README.md\``);
      expect(skill).not.toContain(`${ANTIGRAVITY_PLUGIN_ROOT_TOKEN}/${ANTIGRAVITY_PLUGIN_ROOT_TOKEN}`);
      expect(skill).toContain('`templates/hooks/README.md`');
    });
  });

  test('ANTIGRAVITY_PLUGIN_ROOT_NOTE documents ${BLACKHOLE_PLUGIN_ROOT} for both Markdown paths and shell commands', () => {
    expect(ANTIGRAVITY_PLUGIN_ROOT_NOTE).toContain('${BLACKHOLE_PLUGIN_ROOT}');
    expect(ANTIGRAVITY_PLUGIN_ROOT_NOTE).toContain('${BLACKHOLE_PLUGIN_ROOT:-.}');
    expect(ANTIGRAVITY_PLUGIN_ROOT_NOTE).toContain('SKILL.md');
  });
});

describe('finalizeAntigravityWorkspaceSkill', () => {
  test('strips disable-model-invocation, compacts oversized rules, emits rules/AGENTS.md, and does not copy scripts/', () => {
    withTempDir('blackhole-agy-workspace', (destRoot) => {
      const skillDir = path.join(destRoot, 'skills', 'blackhole');
      const rulesDir = path.join(destRoot, 'rules');
      fs.mkdirSync(skillDir, { recursive: true });
      fs.mkdirSync(rulesDir, { recursive: true });

      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        '---\nname: blackhole\ndisable-model-invocation: true\n---\n\nRun `bun run scripts/usage.ts`.\n',
        'utf-8',
      );
      const oversized = '# Blackhole State\n\n## Write protocol\n\n' + 'x'.repeat(25_000);
      const small = '# Opportunistic Fix\n\nKeep small rules intact.\n';
      fs.writeFileSync(path.join(rulesDir, 'blackhole-state.md'), oversized, 'utf-8');
      fs.writeFileSync(path.join(rulesDir, 'opportunistic-fix.md'), small, 'utf-8');

      finalizeAntigravityWorkspaceSkill(destRoot);

      const skill = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8');
      expect(skill).not.toContain('disable-model-invocation');
      expect(skill).toContain('bun run scripts/usage.ts');
      expect(fs.existsSync(path.join(destRoot, 'scripts'))).toBe(false);

      const compacted = fs.readFileSync(path.join(rulesDir, 'blackhole-state.md'), 'utf-8');
      expect(Buffer.byteLength(compacted, 'utf-8')).toBeLessThanOrEqual(ANTIGRAVITY_RULE_MAX_BYTES);
      expect(compacted).toContain('../skills/blackhole/references/blackhole-state.md');
      expect(fs.readFileSync(path.join(rulesDir, 'opportunistic-fix.md'), 'utf-8')).toBe(small);

      const agentsMd = fs.readFileSync(path.join(rulesDir, 'AGENTS.md'), 'utf-8');
      expect(agentsMd).toContain('blackhole-state.md');
      expect(agentsMd).toContain('blackhole-vcodes.md');
      expect(agentsMd).toContain('doc-governance.md');
    });
  });
});

describe('finalizeAntigravityRules', () => {
  test('compacts oversized rules and writes rules/AGENTS.md', () => {
    withTempDir('blackhole-agy-rules', (destRoot) => {
      const rulesDir = path.join(destRoot, 'rules');
      fs.mkdirSync(rulesDir, { recursive: true });
      fs.writeFileSync(path.join(rulesDir, 'doc-governance.md'), '# Doc Governance\n\n' + 'y'.repeat(25_000), 'utf-8');

      finalizeAntigravityRules(destRoot);

      const compacted = fs.readFileSync(path.join(rulesDir, 'doc-governance.md'), 'utf-8');
      expect(Buffer.byteLength(compacted, 'utf-8')).toBeLessThanOrEqual(ANTIGRAVITY_RULE_MAX_BYTES);
      expect(fs.existsSync(path.join(rulesDir, 'AGENTS.md'))).toBe(true);
    });
  });
});

describe('antigravityPluginRuntimeErrors', () => {
  test('returns empty list for a clean finalized bundle', () => {
    withTempDir('blackhole-agy-runtime-ok', (destRoot) => {
      const skillDir = path.join(destRoot, 'skills', 'blackhole');
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        '---\nname: blackhole\n---\n\nRunbook: `${BLACKHOLE_PLUGIN_ROOT}/skills/blackhole/references/blackhole-protocol.md`.\n\nRun `bun run scripts/usage.ts`.\n',
        'utf-8',
      );
      finalizeAntigravityPluginBundle(destRoot);
      fs.mkdirSync(path.join(destRoot, 'hooks', 'patterns'), { recursive: true });
      fs.writeFileSync(path.join(destRoot, 'hooks', 'patterns', 'file-patterns.json'), '{}');
      fs.mkdirSync(path.join(destRoot, ROLE_PROMPTS_DIR), { recursive: true });
      for (const name of AGENT_NAMES) fs.writeFileSync(path.join(destRoot, ROLE_PROMPTS_DIR, `${name}.md`), name);

      expect(antigravityPluginRuntimeErrors(destRoot)).toEqual([]);
    });
  });

  test('detects repo-relative plugins/blackhole/ citations, unrewritten script calls, and missing runtime scripts', () => {
    withTempDir('blackhole-agy-runtime-bad', (destRoot) => {
      const skillDir = path.join(destRoot, 'skills', 'blackhole');
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        '---\nname: blackhole\n---\n\nRunbook: `plugins/blackhole/skills/blackhole/references/blackhole-protocol.md`.\n\nRun `bun run scripts/usage.ts`.\n',
        'utf-8',
      );

      const errors = antigravityPluginRuntimeErrors(destRoot);
      expect(errors.some((e) => e.includes('missing runtime script scripts/usage.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('cites repo-relative plugins/blackhole/'))).toBe(true);
      expect(errors.some((e) => e.includes('runs repo-relative scripts/usage.ts'))).toBe(true);
    });
  });
});

describe('compactAntigravityRuleIfOversized', () => {
  test('uses 24,000 byte limit and leaves rules within limit unchanged', () => {
    expect(ANTIGRAVITY_RULE_MAX_BYTES).toBe(24_000);
    const small = '# Short Rule\n\n## Section\n\nBody.\n';
    expect(compactAntigravityRuleIfOversized('blackhole-protocol.md', small)).toBe(small);
  });

  test('compacts oversized rule to a compact pointer stub under 24,000 bytes', () => {
    const oversized = [
      '# Blackhole State',
      '',
      '## Write protocol',
      '',
      'a'.repeat(13_000),
      '',
      '## Staging',
      '',
      'b'.repeat(13_000),
    ].join('\n');
    const out = compactAntigravityRuleIfOversized('blackhole-state.md', oversized);
    expect(Buffer.byteLength(out, 'utf-8')).toBeLessThanOrEqual(ANTIGRAVITY_RULE_MAX_BYTES);
    expect(out).toContain('# Blackhole State');
    expect(out).toContain('Write protocol');
    expect(out).toContain('Staging');
    expect(out).toContain('../skills/blackhole/references/blackhole-state.md');
    expect(out).toContain('GENERATED by scripts/build.ts from scripts/lib/build/antigravity-plugin-runtime.ts');
  });
});
