import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { copyWorkflows } from './trees.ts';
import { CLAUDE_NATIVE_GENERATED_DIRS, isGeneratedBuildPath, root } from './paths.ts';
import { claudePluginRuntimeErrors } from './claude-plugin-runtime.ts';
import { populateClaudeFixtureTree, withTempDir } from '../test-fixtures.ts';

describe('copyWorkflows', () => {
  test('copies every .js verbatim and ships no test file', () => {
    withTempDir('wf-ship-src', (repo) => {
      withTempDir('wf-ship-dest', (dest) => {
        fs.mkdirSync(path.join(repo, 'workflows'));
        fs.writeFileSync(path.join(repo, 'workflows', 'a.js'), 'export const meta = {}\n');
        fs.writeFileSync(path.join(repo, 'workflows', 'b.js'), 'x\n');
        fs.writeFileSync(path.join(repo, 'workflows', 'a.test.ts'), 'test\n');
        fs.writeFileSync(path.join(repo, 'workflows', 'notes.md'), 'n\n');
        copyWorkflows(dest, repo);
        expect(fs.readdirSync(path.join(dest, 'workflows')).sort()).toEqual(['a.js', 'b.js']);
        expect(fs.readFileSync(path.join(dest, 'workflows', 'a.js'), 'utf-8')).toBe('export const meta = {}\n');
      });
    });
  });

  test('a repo with no workflows directory ships nothing', () => {
    withTempDir('wf-ship-none', (repo) => {
      withTempDir('wf-ship-dest2', (dest) => {
        copyWorkflows(dest, repo);
        expect(fs.existsSync(path.join(dest, 'workflows'))).toBe(false);
      });
    });
  });
});

describe('claude-native generated dirs', () => {
  test('cover .claude/workflows so clean and the generated-path check include it', () => {
    expect(CLAUDE_NATIVE_GENERATED_DIRS).toContain('.claude/workflows');
    expect(isGeneratedBuildPath('.claude/workflows/campaign-chains.js')).toBe(true);
  });
});

describe('claude bundle workflows', () => {
  test('ships the workflow scripts byte-identical, no test file, and reports a missing one', () => {
    withTempDir('runtime-bundle-workflows', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      expect(claudePluginRuntimeErrors(destRoot)).toEqual([]);
      const shipped = path.join(destRoot, 'workflows', 'campaign-chains.js');
      expect(fs.readFileSync(shipped, 'utf-8')).toBe(fs.readFileSync(path.join(root, 'workflows', 'campaign-chains.js'), 'utf-8'));
      expect(fs.readdirSync(path.join(destRoot, 'workflows')).some((n) => n.endsWith('.test.ts'))).toBe(false);
      fs.rmSync(shipped);
      expect(claudePluginRuntimeErrors(destRoot)).toContain('Claude bundle: missing workflow workflows/campaign-chains.js');
    });
  });
});
