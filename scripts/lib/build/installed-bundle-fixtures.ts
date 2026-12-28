import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runGit } from '../test-fixtures.ts';
import { compileFolder, processFile } from './content.ts';
import { compileGeminiTree, writeGeminiManifest } from './trees.ts';
import { buildGeminiPluginManifest } from './manifests.ts';
import { finalizeClaudePluginBundle } from './claude-plugin-runtime.ts';
import { finalizeAntigravityPluginBundle } from './antigravity-plugin-runtime.ts';
import { finalizeCursorBundle } from './cursor-plugin-runtime.ts';
import { finalizeSkillsRootTrees } from './skills-plugin-runtime.ts';
import {
  CLAUDE_DISTRIBUTION_CITED_VCODES, CLAUDE_PLUGIN_ROOT_TOKEN,
  DISTRIBUTION_CITED_AGENT_DIR, DISTRIBUTION_CITED_VCODES, root, srcDir,
} from './paths.ts';

// Each harness bundle is compiled into a temp dir, then exercised there the way an install is.

export const buildClaude = (dest: string) => {
  compileGeminiTree(dest, CLAUDE_PLUGIN_ROOT_TOKEN, CLAUDE_DISTRIBUTION_CITED_VCODES, { includeAgents: true, target: 'claude' });
  finalizeClaudePluginBundle(dest);
};

export const buildAntigravity = (dest: string) => {
  compileGeminiTree(dest, DISTRIBUTION_CITED_AGENT_DIR, DISTRIBUTION_CITED_VCODES, { includeAgents: false });
  finalizeAntigravityPluginBundle(dest);
  writeGeminiManifest(path.join(dest, 'plugin.json'), buildGeminiPluginManifest('1.0.0'));
};

export const buildCursor = (dest: string) => {
  compileFolder('references', path.join(dest, 'skills', 'blackhole', 'references'), '.cursor', '.cursor/rules/blackhole-vcodes.mdc', 'cursor', false, dest);
  finalizeCursorBundle(dest);
};

/** Installs the Cursor bundle the way the README tells it: only the folders its `cp -R` line lists. */
export const installCursor = (tmp: string, consumer: string): string => {
  const built = path.join(tmp, 'clone', '.cursor');
  buildCursor(built);
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf-8');
  const listed = /cp -R "\$tmp"\/\.cursor\/\{([\w,-]+)\}/.exec(readme)?.[1].split(',') ?? [];
  if (!listed.includes('scripts')) throw new Error('README lists no Cursor copy folders');
  const installed = path.join(consumer, '.cursor');
  for (const dir of listed) {
    if (fs.existsSync(path.join(built, dir))) fs.cpSync(path.join(built, dir), path.join(installed, dir), { recursive: true });
  }
  return installed;
};

export const buildSkillsInstall = (dest: string) => {
  processFile(path.join(srcDir, 'SKILL.md'), path.join(dest, 'SKILL.md'), '', 'references/blackhole-vcodes.md', 'skills');
  compileFolder('references', path.join(dest, 'references'), '', 'references/blackhole-vcodes.md', 'skills');
  compileFolder('agents', path.join(dest, 'agents'), '', 'rules/blackhole-vcodes.mdc', 'skills', true);
  finalizeSkillsRootTrees(dest);
  fs.cpSync(path.join(root, 'templates'), path.join(dest, 'templates'), { recursive: true });
};

/** Runs a bundled script from a consumer repo that is not the bundle. */
export const runInConsumer = (consumer: string, args: string[]) => {
  fs.mkdirSync(consumer, { recursive: true });
  runGit(consumer, ['init', '-q']);
  const env = { ...process.env };
  delete env.BLACKHOLE_PLUGIN_ROOT;
  return spawnSync('bun', args, { cwd: consumer, encoding: 'utf-8', env });
};
