import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import { evaluateCursorRuntime } from '../../checks/cursor-runtime.check.ts';
import { AGENT_NAMES } from './facts.ts';
import { antigravityPluginRuntimeErrors } from './antigravity-plugin-runtime.ts';
import { pluginRuntimeErrors } from './plugin-runtime-checks.ts';
import { skillsRootInvocationErrors } from './skills-plugin-runtime.ts';
import {
  buildAntigravity, buildClaude, buildSkillsInstall, installCursor, runInConsumer,
} from './installed-bundle-fixtures.ts';

// What an install carries: each harness bundle is compiled into a temp dir and exercised there.

describe('audit contract', () => {
  const builtInto = (build: (dest: string) => void) => (tmp: string) => {
    const bundle = path.join(tmp, 'bundle');
    build(bundle);
    return bundle;
  };
  const installs = [
    ['Claude', builtInto(buildClaude)],
    ['Antigravity', builtInto(buildAntigravity)],
    ['Cursor (README install)', (tmp: string) => installCursor(tmp, path.join(tmp, 'consumer'))],
  ] as const;
  for (const [label, install] of installs) {
    test(`#3020 audit-route.ts target runs from a ${label} bundle`, () => {
      withTempDir('bh-bundle-audit', (tmp) => {
        const bundle = install(tmp);
        const consumer = path.join(tmp, 'consumer');
        fs.mkdirSync(consumer, { recursive: true });
        fs.writeFileSync(path.join(consumer, 'issue.json'), JSON.stringify({ number: 1, title: '[audit] x-analyze security — app', body: 'dimension: security', labels: [{ name: 'audit' }] }));
        fs.writeFileSync(path.join(consumer, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
        const r = runInConsumer(consumer, [path.join(bundle, 'scripts', 'audit-route.ts'), 'target', '--issue-file', 'issue.json', '--config-file', 'config.json']);
        expect(r.stderr).toBe('');
        expect(JSON.parse(r.stdout).dimension).toBe('security');
        expect(fs.existsSync(path.join(bundle, 'documentation'))).toBe(false);
      });
    });
  }

  test('#3020 the bundle check names an import.meta-relative file the bundle lacks', () => {
    withTempDir('bh-bundle-meta', (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dest = path.join(tmp, 'dest');
      for (const [file, text] of [
        ['src/a.md', 'bun run scripts/x.ts\n'],
        ['scripts/x.ts', "export const P = path.join(import.meta.dirname, '..', 'data', 'f.json');\n"],
        ['data/f.json', '{}'],
      ]) {
        fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        fs.writeFileSync(path.join(repo, file), text);
      }
      fs.mkdirSync(path.join(dest, 'scripts'), { recursive: true });
      fs.copyFileSync(path.join(repo, 'scripts/x.ts'), path.join(dest, 'scripts/x.ts'));
      expect(pluginRuntimeErrors({ label: 'B', destRoot: dest, repoRoot: repo }).join('; ')).toContain('B: scripts/x.ts reads data/f.json');
    });
  });
});

describe('skills.sh install', () => {
  test('#3020 the sensitive-filename list resolves from a consumer project', () => {
    withTempDir('bh-bundle-skills', (tmp) => {
      const install = path.join(tmp, '.agents', 'skills', 'blackhole');
      buildSkillsInstall(install);
      for (const rel of ['agents/implementer.md', 'agents/reviewer.md']) {
        const text = fs.readFileSync(path.join(install, rel), 'utf-8');
        const cited = /`([^`\n]*\/patterns\/file-patterns\.json)`/.exec(text)?.[1] ?? '';
        const r = spawnSync('sh', ['-c', `ls "${cited}"`], { cwd: tmp, encoding: 'utf-8', env: { PATH: process.env.PATH } });
        expect(`${rel}: ${cited}: ${r.status}`).toBe(`${rel}: ${cited}: 0`);
      }
      expect(skillsRootInvocationErrors(install)).toEqual([]);
    });
  });

  test('#3020 the root-tree check refuses a filesystem-root hooks path and a bare template path', () => {
    withTempDir('bh-bundle-skills-check', (tmp) => {
      fs.writeFileSync(path.join(tmp, 'SKILL.md'), 'Read `/hooks/patterns/x.json` and `templates/companion-files/a.template`.\n');
      const errors = skillsRootInvocationErrors(tmp).join('; ');
      expect(errors).toContain('/hooks/');
      expect(errors).toContain('templates/companion-files/a.template');
    });
  });
});

describe('Antigravity role prompts', () => {
  test('#3020 every role prompt ships as a reference file, is required, and is what a spawn is told to pass', () => {
    withTempDir('bh-bundle-agy', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildAntigravity(bundle);
      const refs = path.join(bundle, 'skills', 'blackhole', 'references');
      expect(AGENT_NAMES.filter((n) => !fs.existsSync(path.join(refs, 'agents', `${n}.md`)))).toEqual([]);
      for (const file of ['multitask-mode.md', 'campaign-prompt.md']) {
        expect(fs.readFileSync(path.join(refs, file), 'utf-8')).toContain('references/agents/');
      }
      expect(fs.readFileSync(path.join(bundle, 'skills', 'blackhole', 'SKILL.md'), 'utf-8')).toContain('references/agents/coordinator.md');
      expect(antigravityPluginRuntimeErrors(bundle)).toEqual([]);
      fs.rmSync(path.join(refs, 'agents', 'implementer.md'));
      expect(antigravityPluginRuntimeErrors(bundle).join('; ')).toContain('references/agents/implementer.md');
    });
  });
});

describe('Antigravity role prompts without BLACKHOLE_PLUGIN_ROOT', () => {
  test('#3020 a role file says where the plugin root is, and the staging gate list is there', () => {
    withTempDir('bh-bundle-agy-root', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildAntigravity(bundle);
      const refs = path.join(bundle, 'skills', 'blackhole', 'references');
      for (const name of AGENT_NAMES) {
        const body = fs.readFileSync(path.join(refs, 'agents', `${name}.md`), 'utf-8').replace(/^---\n[\s\S]*?\n---\n\s*/, '');
        expect(body.split('\n')[0]).toContain('four directories above the one holding this file');
      }
      const derived = path.resolve(refs, 'agents', '..', '..', '..', '..');
      const implementer = fs.readFileSync(path.join(refs, 'agents', 'implementer.md'), 'utf-8');
      const cited = /`\$\{BLACKHOLE_PLUGIN_ROOT\}(\/[^`\n]*file-patterns\.json)`/.exec(implementer)?.[1] ?? 'not cited';
      expect(fs.existsSync(path.join(derived, cited))).toBe(true);
      for (const file of ['multitask-mode.md', 'campaign-prompt.md']) {
        expect(fs.readFileSync(path.join(refs, file), 'utf-8')).toContain('BLACKHOLE_PLUGIN_ROOT=<absolute plugin root>');
      }
      expect(fs.readFileSync(path.join(bundle, 'skills', 'blackhole', 'SKILL.md'), 'utf-8')).toContain('BLACKHOLE_PLUGIN_ROOT=<absolute plugin root>');
    });
  });
});

describe('Cursor hook fragments', () => {
  test('#3020 hook-schemas.md cites files the bundle carries', () => {
    withTempDir('bh-bundle-cursor', (tmp) => {
      const bundle = installCursor(tmp, path.join(tmp, 'consumer'));
      const doc = fs.readFileSync(path.join(bundle, 'skills', 'blackhole', 'references', 'hook-schemas.md'), 'utf-8');
      for (const name of ['subagent-stop-validate.json', 'subagent-stop-resume.json', 'README.md']) {
        expect(doc).toContain(`/templates/hooks/${name}`);
        expect(fs.existsSync(path.join(bundle, 'templates', 'hooks', name))).toBe(true);
      }
      expect(fs.existsSync(path.join(bundle, 'templates', 'hooks', 'pretooluse'))).toBe(false);
      const readme = fs.readFileSync(path.join(bundle, 'templates', 'hooks', 'README.md'), 'utf-8');
      const links = [...readme.matchAll(/\]\(([^)#]+)\)/g)].map((m) => m[1]);
      expect(links.filter((l) => !fs.existsSync(path.join(bundle, 'templates', 'hooks', l)))).toEqual([]);
      fs.rmSync(path.join(bundle, 'templates', 'hooks', 'README.md'));
      expect(evaluateCursorRuntime(bundle).join('; ')).toContain('lacks templates/hooks/README.md');
    });
  });
});
