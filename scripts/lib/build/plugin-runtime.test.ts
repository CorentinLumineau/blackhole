import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runGit, withTempDir } from '../test-fixtures.ts';
import { isRewritableFile } from './bundled-templates.ts';
import {
  CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
  CURSOR_PLUGIN_ROOT_NOTE,
  CURSOR_PLUGIN_ROOT_SHELL_EXPR,
} from './cursor-plugin-runtime.ts';
import {
  DEFAULT_PLUGIN_ROOT_SHELL_EXPR,
  finalizePluginRuntimeBundle,
  rewriteDirScriptInvocations,
  rewriteScriptInvocationsWithExpr,
} from './plugin-runtime.ts';
import { pluginRuntimeErrors, unrewrittenInvocationErrorsForDir } from './plugin-runtime-checks.ts';
import { skillsRootInvocationErrors } from './skills-plugin-runtime.ts';

describe('isRewritableFile', () => {
  test('matches .md, .mdc, and .yaml files and ignores others', () => {
    expect(isRewritableFile('a.md')).toBe(true);
    expect(isRewritableFile('rule.mdc')).toBe(true);
    expect(isRewritableFile('implementer.yaml')).toBe(true);
    expect(isRewritableFile('script.ts')).toBe(false);
    expect(isRewritableFile('plugin.json')).toBe(false);
  });
});

describe('rewriteScriptInvocationsWithExpr', () => {
  test('rewrites bun, bun run, bun run --cwd, and bash calls using the given shell expression', () => {
    const input = [
      'bun scripts/usage.ts',
      'bun run scripts/run-context.ts --tools agent',
      'bun run --cwd <repo> scripts/lib/companion-file-sync.ts',
      'bun run --cwd=/repo scripts/a.ts',
      'bun run --cwd="<dir>" scripts/b.ts',
      'bun run --cwd=<abs> scripts/c.ts',
      'bun run --cwd=`pwd` scripts/d.ts',
      'bash scripts/detect-frontend.sh',
    ].join('\n');
    const out = rewriteScriptInvocationsWithExpr(input, CURSOR_PLUGIN_ROOT_SHELL_EXPR);
    expect(out).toBe([
      `bun ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/usage.ts`,
      `bun run ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/run-context.ts --tools agent`,
      `bun run --cwd <repo> ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/lib/companion-file-sync.ts`,
      `bun run --cwd=/repo ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/a.ts`,
      `bun run --cwd="<dir>" ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/b.ts`,
      `bun run --cwd=<abs> ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/c.ts`,
      `bun run --cwd=\`pwd\` ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/d.ts`,
      `bash ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/detect-frontend.sh`,
    ].join('\n'));
    // Idempotent on second pass
    expect(rewriteScriptInvocationsWithExpr(out, CURSOR_PLUGIN_ROOT_SHELL_EXPR)).toBe(out);
  });
});

describe('rewriteDirScriptInvocations & unrewrittenInvocationErrorsForDir', () => {
  test('rewrites and scans .md, .mdc, and .yaml files', () => {
    withTempDir('plugin-runtime-exts', (dir) => {
      fs.writeFileSync(path.join(dir, 'doc.md'), 'Run `bun run scripts/usage.ts`.\n');
      fs.writeFileSync(path.join(dir, 'rule.mdc'), 'Run `bash scripts/detect-frontend.sh`.\n');
      fs.writeFileSync(path.join(dir, 'agent.yaml'), 'instructions: |\n  bun scripts/forge-scope.ts\n');

      const beforeErrors = unrewrittenInvocationErrorsForDir(dir, 'Test');
      expect(beforeErrors).toHaveLength(3);
      expect(beforeErrors.some((e) => e.includes('doc.md:1'))).toBe(true);
      expect(beforeErrors.some((e) => e.includes('rule.mdc:1'))).toBe(true);
      expect(beforeErrors.some((e) => e.includes('agent.yaml:2'))).toBe(true);

      rewriteDirScriptInvocations(dir, CURSOR_PLUGIN_ROOT_SHELL_EXPR);
      expect(unrewrittenInvocationErrorsForDir(dir, 'Test')).toEqual([]);
      expect(fs.readFileSync(path.join(dir, 'rule.mdc'), 'utf-8')).toContain(
        `bash ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/detect-frontend.sh`,
      );
      expect(fs.readFileSync(path.join(dir, 'agent.yaml'), 'utf-8')).toContain(
        `bun ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/forge-scope.ts`,
      );
    });
  });

  test('rewrites bare bundled template paths across .md, .mdc, and .yaml files when templateRootPrefix is set', () => {
    withTempDir('plugin-runtime-tpl-exts', (dir) => {
      fs.writeFileSync(path.join(dir, 'doc.md'), 'See `templates/companion-files/README.md`.\n');
      fs.writeFileSync(path.join(dir, 'doc-governance.mdc'), 'See `templates/companion-files/journeys.md.template`.\n');
      fs.writeFileSync(path.join(dir, 'coordinator.yaml'), 'instructions: |\n  Open `templates/companion-files/ARCHITECTURE.md.template`.\n');

      rewriteDirScriptInvocations(dir, CURSOR_PLUGIN_ROOT_SHELL_EXPR, '${BLACKHOLE_PLUGIN_ROOT:-.cursor}');

      expect(fs.readFileSync(path.join(dir, 'doc.md'), 'utf-8')).toContain(
        '${BLACKHOLE_PLUGIN_ROOT:-.cursor}/templates/companion-files/README.md',
      );
      expect(fs.readFileSync(path.join(dir, 'doc-governance.mdc'), 'utf-8')).toContain(
        '${BLACKHOLE_PLUGIN_ROOT:-.cursor}/templates/companion-files/journeys.md.template',
      );
      expect(fs.readFileSync(path.join(dir, 'coordinator.yaml'), 'utf-8')).toContain(
        '${BLACKHOLE_PLUGIN_ROOT:-.cursor}/templates/companion-files/ARCHITECTURE.md.template',
      );
    });
  });
});

describe('finalizePluginRuntimeBundle & pluginRuntimeErrors', () => {
  test('bundles scripts, extra entrypoints, file-patterns.json, rewrites files, and injects SKILL.md note', () => {
    withTempDir('plugin-runtime-finalize', (dir) => {
      const skillPath = path.join(dir, 'skills', 'blackhole', 'SKILL.md');
      fs.mkdirSync(path.dirname(skillPath), { recursive: true });
      fs.writeFileSync(
        skillPath,
        '---\nname: blackhole\n---\n\nBinding runbook: `${BLACKHOLE_PLUGIN_ROOT}/skills/blackhole/references/blackhole-protocol.md`.\n\nRun `bun run scripts/usage.ts`.\n',
      );
      fs.writeFileSync(path.join(dir, 'rule.mdc'), 'Check `bash scripts/detect-frontend.sh`.\n');

      finalizePluginRuntimeBundle({
        destRoot: dir,
        shellExpr: DEFAULT_PLUGIN_ROOT_SHELL_EXPR,
        extraEntrypoints: CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
        copyPatterns: true,
        skillPath,
        skillNote: CURSOR_PLUGIN_ROOT_NOTE,
      });

      expect(
        pluginRuntimeErrors({
          label: 'Test bundle',
          destRoot: dir,
          extraEntrypoints: CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
          forbiddenCitationPrefix: 'plugins/blackhole-claude/',
        }),
      ).toEqual([]);

      expect(fs.existsSync(path.join(dir, 'scripts', 'validate-worker-json.ts'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'scripts', 'campaign-resume-signal.ts'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'hooks', 'patterns', 'file-patterns.json'))).toBe(true);
      expect(fs.readFileSync(skillPath, 'utf-8')).toContain(CURSOR_PLUGIN_ROOT_NOTE.trim());
    });
  });

  test('reports missing patterns, missing scripts, unrewritten calls, and forbidden citations', () => {
    withTempDir('plugin-runtime-errors', (dir) => {
      fs.writeFileSync(path.join(dir, 'bad.yaml'), 'cmd: bun run scripts/usage.ts\nref: plugins/blackhole-claude/skills/x.md\n');
      const errors = pluginRuntimeErrors({
        label: 'Broken bundle',
        destRoot: dir,
        forbiddenCitationPrefix: 'plugins/blackhole-claude/',
      });
      expect(errors.some((e) => e.includes('missing hooks/patterns/file-patterns.json'))).toBe(true);
      expect(errors.some((e) => e.includes('missing runtime script scripts/usage.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('bad.yaml:1 runs repo-relative scripts/usage.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('bad.yaml cites repo-relative plugins/blackhole-claude/'))).toBe(true);
    });
  });
});

describe('an install in an empty repo runs its commands (#2955)', () => {
  const repo = path.resolve(import.meta.dir, '../../..');
  const command = (skillMd: string) =>
    `${fs.readFileSync(skillMd, 'utf-8').match(/bun run [^\n`]*?scripts\/campaign-status\.ts/)![0]} target`;
  const inEmptyRepo = (name: string, fn: (consumer: string) => void) =>
    withTempDir(name, (consumer) => {
      spawnSync('git', ['init', '--quiet', consumer]);
      fn(consumer);
    });
  const bash = (cwd: string, script: string) =>
    spawnSync('bash', ['-ec', script], { cwd, encoding: 'utf-8', env: { PATH: process.env.PATH, HOME: cwd } });

  /** A local upstream holding what the README copies, and a runner of the README block against it. */
  const withUpstream = (name: string, fn: (consumer: string, install: () => void, publish: (rel: string, content: string) => void) => void) =>
    inEmptyRepo(name, (consumer) =>
      withTempDir(`${name}-upstream`, (upstream) => {
        const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf-8');
        const block = readme.slice(readme.indexOf('### Cursor')).split('```bash\n')[1].split('```')[0];
        expect(block).toContain('git clone');
        const script = block
          .replace('git clone ', 'git clone --quiet ')
          .replace('https://github.com/CorentinLumineau/blackhole', `file://${upstream}`);
        const commit = () => {
          runGit(upstream, ['add', '-A']);
          runGit(upstream, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', 'x']);
        };
        for (const entry of ['.cursor', 'package.json']) {
          fs.cpSync(path.join(repo, entry), path.join(upstream, entry), { recursive: true });
        }
        runGit(upstream, ['init', '--quiet']);
        commit();
        const install = () => {
          const out = bash(consumer, script);
          expect({ status: out.status, stderr: out.stderr }).toEqual({ status: 0, stderr: '' });
        };
        const publish = (rel: string, content: string) => {
          fs.writeFileSync(path.join(upstream, rel), content);
          commit();
        };
        fn(consumer, install, publish);
      }),
    );

  test('the README Cursor commands install a .cursor/ whose skill commands resolve', () => {
    withUpstream('cursor-install', (consumer, install) => {
      install();
      expect(fs.existsSync(path.join(consumer, '.cursor', 'environment.json'))).toBe(false);
      const out = bash(consumer, command(path.join(consumer, '.cursor/agents/coordinator.md')));
      expect({ status: out.status, stderr: out.stderr }).toEqual({ status: 0, stderr: '' });
    });
  });

  test('running the README Cursor commands again brings new upstream files and versions (#2955)', () => {
    withUpstream('cursor-update', (consumer, install, publish) => {
      install();
      publish('.cursor/agents/new-agent.md', 'new\n');
      publish('package.json', '{\n  "name": "blackhole",\n  "version": "99.0.0"\n}\n');
      install();
      expect(fs.readFileSync(path.join(consumer, '.cursor/agents/new-agent.md'), 'utf-8')).toBe('new\n');
      expect(fs.readFileSync(path.join(consumer, '.cursor/package.json'), 'utf-8')).toContain('99.0.0');
    });
  });

  test("the README Cursor commands keep the consumer's own package.json and release rule (#2955)", () => {
    withUpstream('cursor-keep', (consumer, install) => {
      const own = ['.cursor/package.json', '.cursor/rules/release-milestone-governance.mdc'];
      fs.mkdirSync(path.join(consumer, '.cursor/rules'), { recursive: true });
      for (const rel of own) fs.writeFileSync(path.join(consumer, rel), '{"name":"mine"}\n');
      install();
      for (const rel of own) expect(fs.readFileSync(path.join(consumer, rel), 'utf-8')).toBe('{"name":"mine"}\n');
    });
  });

  test('a skills.sh copy of the repo runs its skill commands from the consumer root', () => {
    inEmptyRepo('skills-install', (consumer) => {
      const skill = path.join(consumer, '.agents', 'skills', 'blackhole');
      for (const entry of ['agents', 'scripts']) fs.cpSync(path.join(repo, entry), path.join(skill, entry), { recursive: true });
      const out = bash(consumer, command(path.join(skill, 'agents/coordinator.md')));
      expect({ status: out.status, stderr: out.stderr }).toEqual({ status: 0, stderr: '' });
    });
  });

  test('no root tree a skills.sh install loads keeps a bare scripts/ command', () => {
    expect(skillsRootInvocationErrors(repo)).toEqual([]);
  });
});
