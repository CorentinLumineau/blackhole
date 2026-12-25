import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { runFullBuildOnce } from '../lib/check-common.ts';
import { readJsonFile } from '../lib/fs.ts';
import {
  CURSOR_HOOK_FRAGMENTS,
  CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
} from '../lib/build/cursor-plugin-runtime.ts';
import { pluginRuntimeErrors } from '../lib/build/plugin-runtime-checks.ts';

// V-CURSOR-02: Cursor runtime parity check — verifies `.cursor/` ships bundled runtime scripts (including both
// SubagentStop hook scripts), `hooks/patterns/file-patterns.json`, zero unrewritten script
// invocations across `.md`/`.mdc` files, and portable Cursor hook templates.

const CURSOR_HOOK_TEMPLATES = [
  { file: 'templates/hooks/subagent-stop-validate.json', script: 'validate-worker-json.ts' },
  { file: 'templates/hooks/subagent-stop-resume.json', script: 'campaign-resume-signal.ts' },
] as const;

export const evaluateCursorHookTemplates = (repoRoot: string = root): string[] => {
  const errors: string[] = [];
  for (const { file, script } of CURSOR_HOOK_TEMPLATES) {
    const abs = path.join(repoRoot, file);
    if (!fs.existsSync(abs)) {
      errors.push(`Cursor hooks: missing ${file}`);
      continue;
    }
    try {
      const parsed = readJsonFile(abs, abs) as {
        hooks?: { subagentStop?: Array<{ command?: unknown }> };
      };
      const cmd = parsed.hooks?.subagentStop?.[0]?.command;
      if (typeof cmd !== 'string' || !cmd.includes('${BLACKHOLE_PLUGIN_ROOT:-.cursor}') || !cmd.includes(`/scripts/${script}`)) {
        errors.push(`Cursor hooks: ${file} must invoke \${BLACKHOLE_PLUGIN_ROOT:-.cursor}/scripts/${script}`);
      }
    } catch (err) {
      errors.push(`Cursor hooks: ${file} invalid JSON (${(err as Error).message})`);
    }
  }
  return errors;
};

export const evaluateCursorRuntime = (cursorRoot: string, repoRoot: string = root): string[] => [
  ...pluginRuntimeErrors({
    label: 'Cursor bundle',
    destRoot: cursorRoot,
    repoRoot,
    extraEntrypoints: CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
    checkBundledTemplates: true,
  }),
  ...evaluateCursorHookTemplates(repoRoot),
  ...CURSOR_HOOK_FRAGMENTS.filter((rel) => !fs.existsSync(path.join(cursorRoot, rel))).map(
    (rel) => `Cursor hooks: the bundle lacks ${rel}`,
  ),
];

const checkCursorRuntime = (): CheckResult => {
  if (process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) {
      return { id: 'V-CURSOR-02', ok: false, detail: `build failed: ${build.output}` };
    }
  }
  const errors = evaluateCursorRuntime(path.join(root, '.cursor'), root);
  if (errors.length) return { id: 'V-CURSOR-02', ok: false, detail: errors.join('; ') };
  return { id: 'V-CURSOR-02', ok: true };
};

export const runChecks = (): CheckResult[] => [checkCursorRuntime()];
