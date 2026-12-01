import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import {
  ANTIGRAVITY_PLUGIN_ROOT_NOTE,
  ANTIGRAVITY_PLUGIN_ROOT_SHELL_EXPR,
  buildAntigravityRulesAgentsMd,
  finalizeAntigravityPluginBundle,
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
});
