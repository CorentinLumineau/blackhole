import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import {
  CURSOR_HOOK_FRAGMENTS,
  CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
  CURSOR_PLUGIN_ROOT_NOTE,
  CURSOR_PLUGIN_ROOT_SHELL_EXPR,
  finalizeCursorBundle,
} from './cursor-plugin-runtime.ts';
import { root } from './paths.ts';
import { pluginRuntimeErrors } from './plugin-runtime-checks.ts';

describe('cursor-plugin-runtime constants', () => {
  test('declares expected Cursor root shell expr, hook entrypoints, and hook fragments', () => {
    expect(CURSOR_PLUGIN_ROOT_SHELL_EXPR).toBe('"${BLACKHOLE_PLUGIN_ROOT:-.cursor}"');
    expect(CURSOR_HOOK_SCRIPT_ENTRYPOINTS).toEqual([
      'scripts/validate-worker-json.ts',
      'scripts/campaign-resume-signal.ts',
    ]);
    expect(CURSOR_HOOK_FRAGMENTS.length).toBeGreaterThanOrEqual(3);
    expect(CURSOR_PLUGIN_ROOT_NOTE).toContain(CURSOR_PLUGIN_ROOT_SHELL_EXPR);
  });
});

describe('finalizeCursorBundle', () => {
  test('bundles scripts, hook scripts, hook fragments, patterns, templates, rewrites files, and injects SKILL.md note idempotently', () => {
    withTempDir('cursor-plugin-runtime', (dir) => {
      const cursorRoot = path.join(dir, '.cursor');
      const skillPath = path.join(cursorRoot, 'skills', 'blackhole', 'SKILL.md');
      fs.mkdirSync(path.dirname(skillPath), { recursive: true });
      fs.mkdirSync(path.join(cursorRoot, 'rules'), { recursive: true });
      fs.writeFileSync(
        skillPath,
        '---\nname: blackhole\n---\n\nBinding runbook: `.cursor/skills/blackhole/references/blackhole-protocol.md`.\n\nRun `bun run scripts/usage.ts`.\n',
      );
      fs.writeFileSync(
        path.join(cursorRoot, 'rules', 'sample.mdc'),
        'Run `bash scripts/detect-frontend.sh` and read `templates/companion-files/README.md`.\n',
      );

      finalizeCursorBundle(cursorRoot, root);

      expect(
        pluginRuntimeErrors({
          label: 'Cursor bundle',
          destRoot: cursorRoot,
          repoRoot: root,
          extraEntrypoints: CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
          checkBundledTemplates: true,
        }),
      ).toEqual([]);

      for (const rel of CURSOR_HOOK_SCRIPT_ENTRYPOINTS) {
        expect(fs.existsSync(path.join(cursorRoot, rel))).toBe(true);
      }
      for (const rel of CURSOR_HOOK_FRAGMENTS) {
        expect(fs.existsSync(path.join(cursorRoot, rel))).toBe(true);
      }
      expect(fs.existsSync(path.join(cursorRoot, 'hooks', 'patterns', 'file-patterns.json'))).toBe(true);

      const ruleText = fs.readFileSync(path.join(cursorRoot, 'rules', 'sample.mdc'), 'utf-8');
      expect(ruleText).toContain(`bash ${CURSOR_PLUGIN_ROOT_SHELL_EXPR}/scripts/detect-frontend.sh`);
      expect(ruleText).toContain('${BLACKHOLE_PLUGIN_ROOT:-.cursor}/templates/companion-files/README.md');

      const skillAfterFirst = fs.readFileSync(skillPath, 'utf-8');
      expect(skillAfterFirst).toContain(CURSOR_PLUGIN_ROOT_NOTE.trim());

      // Second pass must keep SKILL.md note idempotent (not duplicated)
      finalizeCursorBundle(cursorRoot, root);
      const skillAfterSecond = fs.readFileSync(skillPath, 'utf-8');
      expect(skillAfterSecond.split(CURSOR_PLUGIN_ROOT_NOTE.trim()).length - 1).toBe(1);
    });
  });
});
