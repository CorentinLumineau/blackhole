import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import {
  AGENT_PLUGINS_ROOT_NOTE,
  CODEX_PLUGIN_ROOT_SHELL_EXPR,
  CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
  CURSOR_PLUGIN_ROOT_SHELL_EXPR,
  DEFAULT_PLUGIN_ROOT_SHELL_EXPR,
  finalizePluginRuntimeBundle,
  isRewritableFile,
  pluginRuntimeErrors,
  rewriteDirScriptInvocations,
  rewriteScriptInvocationsWithExpr,
  unrewrittenInvocationErrorsForDir,
} from './plugin-runtime.ts';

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
      'bash scripts/detect-frontend.sh',
    ].join('\n');
    const out = rewriteScriptInvocationsWithExpr(input, CURSOR_PLUGIN_ROOT_SHELL_EXPR);
    expect(out).toBe([
      `bun ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/usage.ts`,
      `bun run ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/run-context.ts --tools agent`,
      `bun run --cwd <repo> ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/lib/companion-file-sync.ts`,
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

      rewriteDirScriptInvocations(dir, CODEX_PLUGIN_ROOT_SHELL_EXPR);
      expect(unrewrittenInvocationErrorsForDir(dir, 'Test')).toEqual([]);
      expect(fs.readFileSync(path.join(dir, 'rule.mdc'), 'utf-8')).toContain(
        `bash ${CODEX_PLUGIN_ROOT_SHELL_EXPR}/scripts/detect-frontend.sh`,
      );
      expect(fs.readFileSync(path.join(dir, 'agent.yaml'), 'utf-8')).toContain(
        `bun ${CODEX_PLUGIN_ROOT_SHELL_EXPR}/scripts/forge-scope.ts`,
      );
    });
  });

  test('rewrites bare bundled template paths across .md, .mdc, and .yaml files when templateRootPrefix is set', () => {
    withTempDir('plugin-runtime-tpl-exts', (dir) => {
      fs.writeFileSync(path.join(dir, 'doc.md'), 'See `templates/companion-files/README.md`.\n');
      fs.writeFileSync(path.join(dir, 'doc-governance.mdc'), 'See `templates/companion-files/journeys.md.template`.\n');
      fs.writeFileSync(path.join(dir, 'coordinator.yaml'), 'instructions: |\n  Open `templates/status-dashboard/index.html`.\n');

      rewriteDirScriptInvocations(dir, CURSOR_PLUGIN_ROOT_SHELL_EXPR, '${BLACKHOLE_PLUGIN_ROOT:-.cursor}');

      expect(fs.readFileSync(path.join(dir, 'doc.md'), 'utf-8')).toContain(
        '${BLACKHOLE_PLUGIN_ROOT:-.cursor}/templates/companion-files/README.md',
      );
      expect(fs.readFileSync(path.join(dir, 'doc-governance.mdc'), 'utf-8')).toContain(
        '${BLACKHOLE_PLUGIN_ROOT:-.cursor}/templates/companion-files/journeys.md.template',
      );
      expect(fs.readFileSync(path.join(dir, 'coordinator.yaml'), 'utf-8')).toContain(
        '${BLACKHOLE_PLUGIN_ROOT:-.cursor}/templates/status-dashboard/index.html',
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
        skillNote: AGENT_PLUGINS_ROOT_NOTE,
      });

      expect(
        pluginRuntimeErrors({
          label: 'Test bundle',
          destRoot: dir,
          extraEntrypoints: CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
          forbiddenCitationPrefix: 'plugins/blackhole-agent-plugins/',
        }),
      ).toEqual([]);

      expect(fs.existsSync(path.join(dir, 'scripts', 'validate-worker-json.ts'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'scripts', 'campaign-resume-signal.ts'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'hooks', 'patterns', 'file-patterns.json'))).toBe(true);
      expect(fs.readFileSync(skillPath, 'utf-8')).toContain(AGENT_PLUGINS_ROOT_NOTE.trim());
    });
  });

  test('reports missing patterns, missing scripts, unrewritten calls, and forbidden citations', () => {
    withTempDir('plugin-runtime-errors', (dir) => {
      fs.writeFileSync(path.join(dir, 'bad.yaml'), 'cmd: bun run scripts/usage.ts\nref: plugins/blackhole-agent-plugins/skills/x.md\n');
      const errors = pluginRuntimeErrors({
        label: 'Broken bundle',
        destRoot: dir,
        forbiddenCitationPrefix: 'plugins/blackhole-agent-plugins/',
      });
      expect(errors.some((e) => e.includes('missing hooks/patterns/file-patterns.json'))).toBe(true);
      expect(errors.some((e) => e.includes('missing runtime script scripts/usage.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('bad.yaml:1 runs repo-relative scripts/usage.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('bad.yaml cites repo-relative plugins/blackhole-agent-plugins/'))).toBe(true);
    });
  });
});
