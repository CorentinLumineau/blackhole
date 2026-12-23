import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runGit, withTempDir } from '../test-fixtures.ts';
import { evaluateCursorRuntime } from '../../checks/cursor-runtime.check.ts';
import { AGENT_NAMES } from './facts.ts';
import { compileFolder, processFile } from './content.ts';
import { compileGeminiTree, writeGeminiManifest } from './trees.ts';
import { buildGeminiPluginManifest } from './manifests.ts';
import { finalizeClaudePluginBundle } from './claude-plugin-runtime.ts';
import { antigravityPluginRuntimeErrors, finalizeAntigravityPluginBundle } from './antigravity-plugin-runtime.ts';
import {
  finalizeCursorBundle,
  finalizeSkillsRootTrees,
  pluginRuntimeErrors,
  skillsRootInvocationErrors,
} from './plugin-runtime.ts';
import {
  CLAUDE_DISTRIBUTION_CITED_VCODES, CLAUDE_PLUGIN_ROOT_TOKEN,
  DISTRIBUTION_CITED_AGENT_DIR, DISTRIBUTION_CITED_VCODES, root, srcDir,
} from './paths.ts';

// Each harness bundle is compiled into a temp dir, then exercised there the way an install is.

const buildClaude = (dest: string) => {
  compileGeminiTree(dest, CLAUDE_PLUGIN_ROOT_TOKEN, CLAUDE_DISTRIBUTION_CITED_VCODES, { includeAgents: true, target: 'claude' });
  finalizeClaudePluginBundle(dest);
};

const buildAntigravity = (dest: string) => {
  compileGeminiTree(dest, DISTRIBUTION_CITED_AGENT_DIR, DISTRIBUTION_CITED_VCODES, { includeAgents: false });
  finalizeAntigravityPluginBundle(dest);
  writeGeminiManifest(path.join(dest, 'plugin.json'), buildGeminiPluginManifest('1.0.0'));
};

const buildCursor = (dest: string) => {
  compileFolder('references', path.join(dest, 'skills', 'blackhole', 'references'), '.cursor', '.cursor/rules/blackhole-vcodes.mdc', 'cursor', false, dest);
  finalizeCursorBundle(dest);
};

const buildSkillsInstall = (dest: string) => {
  processFile(path.join(srcDir, 'SKILL.md'), path.join(dest, 'SKILL.md'), '', 'references/blackhole-vcodes.md', 'skills');
  compileFolder('references', path.join(dest, 'references'), '', 'references/blackhole-vcodes.md', 'skills');
  compileFolder('agents', path.join(dest, 'agents'), '', 'rules/blackhole-vcodes.mdc', 'skills', true);
  finalizeSkillsRootTrees(dest);
  fs.cpSync(path.join(root, 'templates'), path.join(dest, 'templates'), { recursive: true });
};

/** Runs a bundled script from a consumer repo that is not the bundle. */
const runInConsumer = (consumer: string, args: string[]) => {
  fs.mkdirSync(consumer, { recursive: true });
  runGit(consumer, ['init', '-q']);
  const env = { ...process.env };
  delete env.BLACKHOLE_PLUGIN_ROOT;
  return spawnSync('bun', args, { cwd: consumer, encoding: 'utf-8', env });
};

describe('audit contract', () => {
  for (const [label, build] of [['Claude', buildClaude], ['Antigravity', buildAntigravity], ['Cursor', buildCursor]] as const) {
    test(`#3020 audit-route.ts target runs from a ${label} bundle`, () => {
      withTempDir('bh-bundle-audit', (tmp) => {
        const bundle = path.join(tmp, 'bundle');
        build(bundle);
        const consumer = path.join(tmp, 'consumer');
        fs.mkdirSync(consumer);
        fs.writeFileSync(path.join(consumer, 'issue.json'), JSON.stringify({ number: 1, title: '[audit] x-analyze security — app', body: 'dimension: security', labels: [{ name: 'audit' }] }));
        fs.writeFileSync(path.join(consumer, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
        const r = runInConsumer(consumer, [path.join(bundle, 'scripts', 'audit-route.ts'), 'target', '--issue-file', 'issue.json', '--config-file', 'config.json']);
        expect(r.stderr).toBe('');
        expect(JSON.parse(r.stdout).dimension).toBe('security');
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

describe('Cursor hook fragments', () => {
  test('#3020 hook-schemas.md cites files the bundle carries', () => {
    withTempDir('bh-bundle-cursor', (tmp) => {
      const bundle = path.join(tmp, '.cursor');
      buildCursor(bundle);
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

describe('plugin update signal', () => {
  const signalFrom = (bundle: string, tmp: string) => {
    const origin = path.join(tmp, 'origin');
    fs.mkdirSync(origin);
    runGit(origin, ['init', '-q']);
    runGit(origin, ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'x']);
    runGit(origin, ['tag', 'v99.0.0']);
    return runInConsumer(path.join(tmp, 'consumer'), [path.join(bundle, 'scripts', 'plugin-update-signal.ts'), '--remote', origin]).stdout.trim();
  };

  test('#3020 an Antigravity bundle reports the update and says how to take it', () => {
    withTempDir('bh-bundle-update', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildAntigravity(bundle);
      const out = signalFrom(bundle, tmp);
      expect(out).toContain('update available: 1.0.0 -> 99.0.0; run git pull');
      expect(out).not.toContain('/plugin update');
    });
  });

  test('#3020 a Cursor bundle is told to copy again, a skills.sh install to re-add', () => {
    for (const [dir, expected] of [['.cursor', 'README § Cursor'], [path.join('skills', 'blackhole'), 'npx skills add']] as const) {
      withTempDir('bh-bundle-update-host', (tmp) => {
        const bundle = path.join(tmp, dir);
        buildCursor(bundle);
        fs.writeFileSync(path.join(bundle, 'package.json'), JSON.stringify({ version: '1.0.0' }));
        expect(signalFrom(bundle, tmp)).toContain(expected);
      });
    }
  });

  test('#3020 an unreadable running version is `unknown`, not `current`', () => {
    withTempDir('bh-bundle-update-unknown', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildCursor(bundle);
      expect(signalFrom(bundle, tmp)).toStartWith('plugin_update=unknown running=unknown');
    });
  });
});

describe('printed follow-up commands', () => {
  test('#3020 the stale-check refresh command names a script that exists in the bundle', () => {
    withTempDir('bh-bundle-printed', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildClaude(bundle);
      const consumer = path.join(tmp, 'consumer');
      fs.mkdirSync(path.join(consumer, '.blackhole'), { recursive: true });
      const r = runInConsumer(consumer, [path.join(bundle, 'scripts', 'campaign-status.ts'), '--stale-check']);
      const script = /Refresh: bun run "([^"]+)"/.exec(r.stdout)?.[1] ?? r.stdout;
      expect(script).toBe(path.join(fs.realpathSync(bundle), 'scripts', 'campaign-status.ts'));
    });
  });

  test('#3020 no shipped script prints a repo-relative command for the agent to run', () => {
    withTempDir('bh-bundle-printed-scan', (tmp) => {
      const bundle = path.join(tmp, 'bundle');
      buildClaude(bundle);
      const offenders: string[] = [];
      for (const rel of ['lib/campaign-status/stale-check.ts', 'stack-check.ts', 'lib/pr-dependencies.ts', 'lib/campaign-status/run-state.ts', 'lib/doc-index-generate.ts']) {
        const printed = fs.readFileSync(path.join(bundle, 'scripts', rel), 'utf-8')
          .split('\n').filter((l) => /bun (run )?scripts\//.test(l) && !/^\s*(\/\/|\*|\/\*)|Usage:|usage:|^\s*'\s+bun/.test(l));
        offenders.push(...printed.map((l) => `${rel}: ${l.trim().slice(0, 60)}`));
      }
      expect(offenders).toEqual([]);
    });
  });
});
