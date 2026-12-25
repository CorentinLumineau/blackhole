import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  evaluateCursorHookTemplates,
  evaluateCursorRuntime,
  runChecks,
} from './checks/cursor-runtime.check.ts';
import { runChecks as runCursorBuildChecks } from './checks/cursor-build.check.ts';
import { root } from './lib/build/paths.ts';
import { finalizeCursorBundle } from './lib/build/cursor-plugin-runtime.ts';
import { withTempDir } from './lib/test-fixtures.ts';

describe('evaluateCursorHookTemplates', () => {
  test('passes on the real repo hook templates', () => {
    expect(evaluateCursorHookTemplates(root)).toEqual([]);
  });

  test('fails when a hook template reverts to repo-relative scripts/', () => {
    withTempDir('cursor-hook-tpl', (dir) => {
      const hooksDir = path.join(dir, 'templates', 'hooks');
      fs.mkdirSync(hooksDir, { recursive: true });
      fs.writeFileSync(
        path.join(hooksDir, 'subagent-stop-validate.json'),
        JSON.stringify({ hooks: { subagentStop: [{ command: 'bun run scripts/validate-worker-json.ts --hook' }] } }),
      );
      fs.writeFileSync(
        path.join(hooksDir, 'subagent-stop-resume.json'),
        JSON.stringify({ hooks: { subagentStop: [{ command: 'bun run "${BLACKHOLE_PLUGIN_ROOT:-.cursor}"/scripts/campaign-resume-signal.ts --hook' }] } }),
      );
      const errors = evaluateCursorHookTemplates(dir);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('subagent-stop-validate.json');
    });
  });
});

describe('evaluateCursorRuntime', () => {
  test('passes on a finalized .cursor/ fixture tree', () => {
    withTempDir('cursor-runtime-ok', (dir) => {
      const cursorRoot = path.join(dir, '.cursor');
      fs.mkdirSync(path.join(cursorRoot, 'rules'), { recursive: true });
      fs.writeFileSync(path.join(cursorRoot, 'rules', 'test.mdc'), 'Run `bun run scripts/usage.ts`.\n');
      finalizeCursorBundle(cursorRoot, root);
      expect(evaluateCursorRuntime(cursorRoot, root)).toEqual([]);
    });
  });

  test('reports missing hook script, missing file-patterns.json, missing templates, and unrewritten .mdc calls', () => {
    withTempDir('cursor-runtime-bad', (dir) => {
      const cursorRoot = path.join(dir, '.cursor');
      fs.mkdirSync(path.join(cursorRoot, 'rules'), { recursive: true });
      fs.writeFileSync(
        path.join(cursorRoot, 'rules', 'bad.mdc'),
        'Run `bun run scripts/usage.ts` and read `templates/companion-files/journeys.md.template`.\n',
      );
      const errors = evaluateCursorRuntime(cursorRoot, root);
      expect(errors.some((e) => e.includes('missing runtime script scripts/validate-worker-json.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('missing runtime script scripts/campaign-resume-signal.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('missing hooks/patterns/file-patterns.json'))).toBe(true);
      expect(errors.some((e) => e.includes('missing bundled template templates/companion-files/README.md'))).toBe(true);
      expect(errors.some((e) => e.includes('missing bundled template templates/status-dashboard/index.html'))).toBe(true);
      expect(errors.some((e) => e.includes('rules/bad.mdc:1 runs repo-relative scripts/usage.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('rules/bad.mdc:1 cites bare templates/companion-files/journeys.md.template'))).toBe(true);
    });
  });

  test('executes both Cursor hook template commands from .cursor/scripts/ in an isolated consumer repo', () => {
    withTempDir('cursor-consumer-hooks', (consumerDir) => {
      const cursorRoot = path.join(consumerDir, '.cursor');
      finalizeCursorBundle(cursorRoot, root);

      const validateTpl = JSON.parse(
        fs.readFileSync(path.join(root, 'templates', 'hooks', 'subagent-stop-validate.json'), 'utf-8'),
      ) as { hooks: { subagentStop: Array<{ command: string }> } };
      const resumeTpl = JSON.parse(
        fs.readFileSync(path.join(root, 'templates', 'hooks', 'subagent-stop-resume.json'), 'utf-8'),
      ) as { hooks: { subagentStop: Array<{ command: string }> } };

      const env: Record<string, string | undefined> = { ...process.env };
      delete env.BLACKHOLE_PLUGIN_ROOT;

      // Non-campaign subagent stop payload passes through with exit 0 on both hooks
      const payload = JSON.stringify({ subagent_type: 'other', status: 'completed', response: '{}' });
      for (const cmd of [validateTpl.hooks.subagentStop[0].command, resumeTpl.hooks.subagentStop[0].command]) {
        const res = Bun.spawnSync(['sh', '-c', cmd], {
          cwd: consumerDir,
          env,
          stdin: new TextEncoder().encode(payload),
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(res.exitCode, `hook command failed: ${cmd}\nstderr: ${res.stderr.toString()}`).toBe(0);
      }
    });
  });
});

describe('runChecks live tree', () => {
  test('reports a check id distinct from the Cursor build check and passes', () => {
    const prev = process.env.VERIFY_SKIP_BUILD;
    process.env.VERIFY_SKIP_BUILD = '1';
    try {
      const results = runChecks();
      expect(results).toEqual([{ id: 'V-CURSOR-02', ok: true }]);
      expect(results[0].id).not.toBe(runCursorBuildChecks()[0].id);
    } finally {
      if (prev === undefined) delete process.env.VERIFY_SKIP_BUILD;
      else process.env.VERIFY_SKIP_BUILD = prev;
    }
  });
});
