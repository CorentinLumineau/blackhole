import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  claudePluginRuntimeErrors,
  hardcodedClaudeRootErrors,
  listRuntimeScriptEntrypoints,
  runtimeScriptClosure,
} from './claude-plugin-runtime.ts';
import { withTempDir } from '../test-fixtures.ts';

describe('scripts/check-pr-body.ts runtime bundling', () => {
  test('listRuntimeScriptEntrypoints discovers scripts/check-pr-body.ts from src/', () => {
    expect(listRuntimeScriptEntrypoints()).toContain('scripts/check-pr-body.ts');
  });

  test('runtimeScriptClosure bundles transitive relative imports of scripts/check-pr-body.ts', () => {
    const closure = runtimeScriptClosure(['scripts/check-pr-body.ts']);
    expect(closure).toContain('scripts/check-pr-body.ts');
    expect(closure).toContain('scripts/lib/argv-flags.ts');
    expect(closure).toContain('scripts/lib/build/content.ts');
    expect(closure).toContain('scripts/lib/markdown-headings.ts');
  });
});

describe('hardcodedClaudeRootErrors', () => {
  test('flags hardcoded ${CLAUDE_PLUGIN_ROOT} shell expansions in source markdown and allows BLACKHOLE_PLUGIN_ROOT prose', () => {
    withTempDir('hardcoded-claude-root', (dir) => {
      fs.mkdirSync(path.join(dir, 'references', 'gate-modules'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'references', 'gate-modules', '04-bugfix-gate.md'),
        'run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/check-pr-body.ts`\n' +
          'or `${CLAUDE_PLUGIN_ROOT}/scripts/other.ts`\n',
      );
      fs.writeFileSync(
        path.join(dir, 'references', 'hook-schemas.md'),
        'SessionStart exports `BLACKHOLE_PLUGIN_ROOT` and runs `bun run scripts/check-pr-body.ts`.\n',
      );
      expect(hardcodedClaudeRootErrors(dir)).toEqual([
        'Claude bundle: src/references/gate-modules/04-bugfix-gate.md:1 hardcodes ${CLAUDE_PLUGIN_ROOT}; use a bare scripts/... invocation',
        'Claude bundle: src/references/gate-modules/04-bugfix-gate.md:2 hardcodes ${CLAUDE_PLUGIN_ROOT}; use a bare scripts/... invocation',
      ]);
    });
  });

  test('reports no hardcoded ${CLAUDE_PLUGIN_ROOT} expansions in src/', () => {
    expect(hardcodedClaudeRootErrors()).toEqual([]);
  });

  test('claudePluginRuntimeErrors surfaces hardcoded ${CLAUDE_PLUGIN_ROOT} in repoRoot/src', () => {
    withTempDir('runtime-hardcoded-root', (tmpRepo) => {
      const destRoot = path.join(tmpRepo, 'bundle');
      fs.mkdirSync(path.join(tmpRepo, 'src', 'references'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, 'src', 'references', 'bad.md'),
        'bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?unset}}"/scripts/check-pr-body.ts\n',
      );
      fs.mkdirSync(path.join(destRoot, 'hooks'), { recursive: true });
      fs.writeFileSync(path.join(destRoot, 'hooks', 'hooks.json'), '{"BLACKHOLE_PLUGIN_ROOT":1}');
      fs.mkdirSync(path.join(destRoot, 'hooks', 'patterns'), { recursive: true });
      fs.writeFileSync(path.join(destRoot, 'hooks', 'patterns', 'file-patterns.json'), '{}');
      expect(claudePluginRuntimeErrors(destRoot, tmpRepo)).toEqual([
        'Claude bundle: src/references/bad.md:1 hardcodes ${CLAUDE_PLUGIN_ROOT}; use a bare scripts/... invocation',
      ]);
    });
  });
});
