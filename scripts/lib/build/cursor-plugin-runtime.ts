import * as path from 'path';
import { CURSOR_HOOK_FRAGMENTS, copyCursorHookFragments } from './cursor-hook-fragments.ts';
import { root } from './paths.ts';
import { finalizePluginRuntimeBundle } from './plugin-runtime.ts';

// Cursor plugin bundle (`.cursor/`) constants and finalizer (mirroring `claude-plugin-runtime.ts`
// and `antigravity-plugin-runtime.ts`).

export { CURSOR_HOOK_FRAGMENTS };

export const CURSOR_PLUGIN_ROOT_SHELL_EXPR = '"${BLACKHOLE_PLUGIN_ROOT:-.cursor}"';

/** Cursor SubagentStop hook scripts bundled into `.cursor/scripts/` even if prose references change. */
export const CURSOR_HOOK_SCRIPT_ENTRYPOINTS = [
  'scripts/validate-worker-json.ts',
  'scripts/campaign-resume-signal.ts',
] as const;

export const CURSOR_PLUGIN_ROOT_NOTE =
  '\nScript invocations default to `.cursor/scripts/...` via `"${BLACKHOLE_PLUGIN_ROOT:-.cursor}"`. ' +
  'Set `BLACKHOLE_PLUGIN_ROOT` if this plugin is installed outside `.cursor/`.\n';

/** Finalizes `.cursor/`: bundles runtime scripts + Cursor hook scripts, copies file-patterns.json
 * and templates, rewrites `.md`/`.mdc`, and adds the SKILL.md root note. */
export const finalizeCursorBundle = (cursorRoot: string, repoRoot: string = root): void => {
  copyCursorHookFragments(cursorRoot, repoRoot);
  finalizePluginRuntimeBundle({
    destRoot: cursorRoot,
    shellExpr: CURSOR_PLUGIN_ROOT_SHELL_EXPR,
    repoRoot,
    extraEntrypoints: CURSOR_HOOK_SCRIPT_ENTRYPOINTS,
    templateRootPrefix: '${BLACKHOLE_PLUGIN_ROOT:-.cursor}',
    copyPatterns: true,
    skillPath: path.join(cursorRoot, 'skills', 'blackhole', 'SKILL.md'),
    skillNote: CURSOR_PLUGIN_ROOT_NOTE,
  });
};
