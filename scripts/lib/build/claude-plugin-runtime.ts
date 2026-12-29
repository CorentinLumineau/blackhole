import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import { root, srcDir, CLAUDE_DISTRIBUTION_AGENT_DIR, CLAUDE_PLUGIN_ROOT_TOKEN } from './paths.ts';
import { copyWorkflows } from './trees.ts';
import { CWD_FLAG, INVOCATION_RE, SHELL_INVOCATION_RE } from '../script-invocations.ts';
import {
  finalizePluginRuntimeBundle,
  listRuntimeScriptEntrypoints,
  rewriteScriptInvocationsWithExpr,
  runtimeScriptClosure,
} from './plugin-runtime.ts';
import { pluginRuntimeErrors, unrewrittenInvocationErrorsForDir } from './plugin-runtime-checks.ts';
import { rewriteBundledTemplatePaths, unrewrittenTemplatePathErrors } from './bundled-templates.ts';

export {
  INVOCATION_RE,
  SHELL_INVOCATION_RE,
  listRuntimeScriptEntrypoints,
  rewriteBundledTemplatePaths,
  runtimeScriptClosure,
  unrewrittenTemplatePathErrors,
};

// The Claude Code marketplace bundle must work from wherever Claude Code installs it (the
// version-keyed plugin cache), not only from a blackhole checkout. Three things make that true:
// the scripts agents invoke ship inside the bundle, every invocation names the plugin root, and a
// SessionStart hook exports that root to Bash. `finalizeClaudePluginBundle` applies all three.

/** Shell expression a compiled invocation uses for the bundle root, resolved in order: the
 * `BLACKHOLE_PLUGIN_ROOT` the SessionStart hook exports, then `CLAUDE_PLUGIN_ROOT`, then a loud
 * `:?` failure. It never falls back to the working directory: in a consumer repo that runs a
 * same-named consumer script or fails with module-not-found, and in a blackhole worktree it runs
 * that worktree's unreleased scripts. An empty value counts as unset. Strict POSIX, so sh, dash and
 * bash agree. */
export const PLUGIN_ROOT_UNSET_MESSAGE = 'blackhole plugin root unset, see blackhole#1269';
export const PLUGIN_ROOT_SHELL_EXPR = `"\${BLACKHOLE_PLUGIN_ROOT:-\${CLAUDE_PLUGIN_ROOT:?${PLUGIN_ROOT_UNSET_MESSAGE}}}"`;

/** SessionStart command that exports the plugin root for every later Bash call and, when this
 * clone already has a peer-campaign record for the starting/resumed session, refreshes its
 * `host_pid` to the current host process before any other work (#3377). Claude Code runs
 * shell-form hooks through `sh -c`, which is dash on many Linux hosts, so this must stay strict
 * POSIX: the bash-only quoting directive of printf aborts after the prefix, leaving an empty export
 * that `exit 0` hides. The value is single-quoted with the `'\''` escape so spaces, quotes, `$` and
 * backticks stay inert when bash sources the env file, and the leading newline terminates any
 * newline-less prefix an older version left behind. A root the user pinned before the start is written
 * too: every Bash call sources the env file first, so an export left by an earlier start of the same
 * session would win over the pin. Silent when it exports; also prepends `${BUN_INSTALL:-~/.bun}/bin` to PATH when bun lives there but is not on PATH (unattended shells); warns on stderr when it cannot export; says on stdout, which Claude Code adds to the session context, that bun is missing; always exits 0 so it never blocks a session. */
export const SESSION_START_EXPORT_COMMAND =
  'command -v bun >/dev/null 2>&1 || [ -x "${BUN_INSTALL:-$HOME/.bun}/bin/bun" ] || echo "blackhole: bun not found, so no blackhole script can run; install it from https://bun.sh"; ' +
  'if [ -n "$CLAUDE_ENV_FILE" ] && [ -x "${BUN_INSTALL:-$HOME/.bun}/bin/bun" ] && ! command -v bun >/dev/null 2>&1; then ' +
  'printf "\\nexport PATH=\\"\\${BUN_INSTALL:-\\$HOME/.bun}/bin:\\$PATH\\"\\n" >> "$CLAUDE_ENV_FILE"; fi; ' +
  'pr="${BLACKHOLE_PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}"; ' +
  'r=; if [ -n "$CLAUDE_ENV_FILE" ] && [ -n "$pr" ]; then ' +
  'r=$(printf %s "$pr" | sed "s/\'/\'\\\\\\\\\'\'/g"); fi; ' +
  'if [ -n "$r" ]; then printf "\\nexport BLACKHOLE_PLUGIN_ROOT=\'%s\'\\n" "$r" >> "$CLAUDE_ENV_FILE"; ' +
  'elif [ -z "$BLACKHOLE_PLUGIN_ROOT" ]; then echo "blackhole: cannot export BLACKHOLE_PLUGIN_ROOT (CLAUDE_ENV_FILE or CLAUDE_PLUGIN_ROOT unset); scripts will not resolve" >&2; fi; ' +
  'if [ -n "$pr" ] && [ -f "$pr/scripts/peer-campaigns.ts" ]; then ' +
  'b=$(command -v bun 2>/dev/null || printf %s "${BUN_INSTALL:-$HOME/.bun}/bin/bun"); ' +
  'c=$(git rev-parse --git-common-dir 2>/dev/null || true); ' +
  'if [ -x "$b" ] && [ -n "$c" ] && [ -d "$c/blackhole/campaigns" ]; then ' +
  '"$b" run "$pr/scripts/peer-campaigns.ts" refresh --hook --pid "${CLAUDE_PID:-$PPID}" >/dev/null 2>&1 || true; ' +
  'fi; fi; ' +
  'exit 0';

/** Added to the bundle's SKILL.md: Claude Code expands the placeholder in skill and agent bodies,
 * but not inside reference files an agent opens with Read, so the agent has to resolve it. */
export const PLUGIN_ROOT_NOTE =
  '\nPaths that start with `${CLAUDE_PLUGIN_ROOT}` mean this plugin\'s install directory, the one ' +
  'the runbook path above resolves to. Shell commands reach it as `$BLACKHOLE_PLUGIN_ROOT`, which ' +
  'the plugin\'s SessionStart hook exports.\n';

/** Points every `bun [run [--cwd <dir>]] scripts/…` and `bash scripts/….sh` invocation at the plugin root. */
export const rewriteScriptInvocations = (content: string): string =>
  rewriteScriptInvocationsWithExpr(content, PLUGIN_ROOT_SHELL_EXPR);

const ROOT_PINNED_RE = new RegExp(String.raw`(\bbun\s+run\s+${CWD_FLAG}"\$BLACKHOLE_PLUGIN_ROOT"\s+)(scripts\/[\w./-]+\.ts)`, 'g');

/** Writes the plugin root into the script path of the calls that run in it, in the checkout's own `.claude` playbooks: Bun
 * names the path as written, so a root that lacks the script shows up in the error. A bare `bun run scripts/…` call keeps
 * running the working directory's script. `--cwd` stays, because without it Bun runs a `bunfig.toml` preload of the working directory. */
export const rewriteRootPinnedInvocations = (content: string): string =>
  content.replace(ROOT_PINNED_RE, (_m, call: string, script: string) => `${call}${PLUGIN_ROOT_SHELL_EXPR}/${script}`);

/** Compiled markdown lines that still run a repo-relative `scripts/…` path after the rewrite,
 * which a plugin-only install cannot resolve. */
export const unrewrittenInvocationErrors = (destRoot: string): string[] =>
  unrewrittenInvocationErrorsForDir(destRoot, 'Claude bundle');

const HARDCODED_CLAUDE_ROOT_RE = /\$\{CLAUDE_PLUGIN_ROOT\b/;

/** Source markdown lines that hardcode a `${CLAUDE_PLUGIN_ROOT` shell expansion instead of a
 * bare `scripts/...` invocation; hardcoded expansions bypass `INVOCATION_RE` bundling and leak
 * Claude-specific syntax into non-Claude targets. */
export const hardcodedClaudeRootErrors = (sourceRoot: string = srcDir): string[] => {
  if (!fs.existsSync(sourceRoot)) return [];
  const errors: string[] = [];
  for (const file of walkFilesAbs(sourceRoot)) {
    if (!file.endsWith('.md')) continue;
    fs.readFileSync(file, 'utf-8').split('\n').forEach((line, i) => {
      if (HARDCODED_CLAUDE_ROOT_RE.test(line)) {
        const rel = path.relative(sourceRoot, file).split(path.sep).join('/');
        errors.push(`Claude bundle: src/${rel}:${i + 1} hardcodes \${CLAUDE_PLUGIN_ROOT}; use a bare scripts/... invocation`);
      }
    });
  }
  return errors;
};

/** Adds the SessionStart export hook to a parsed hooks.json, once. */
export const withSessionStartExport = (hooksJson: { hooks?: Record<string, unknown[]> }) => {
  const hooks = { ...(hooksJson.hooks ?? {}) };
  const entry = { hooks: [{ type: 'command', command: SESSION_START_EXPORT_COMMAND, timeout: 5 }] };
  const existing = (hooks.SessionStart ?? []) as unknown[];
  const already = JSON.stringify(existing).includes('BLACKHOLE_PLUGIN_ROOT');
  hooks.SessionStart = already ? existing : [...existing, entry];
  return { ...hooksJson, hooks };
};

/** Ships the runtime scripts, rewrites invocations in every compiled markdown file, and wires
 * the SessionStart export into the bundle's hooks.json — the only hook the bundle registers (ADR-065). */
export const finalizeClaudePluginBundle = (destRoot: string, repoRoot: string = root): void => {
  finalizePluginRuntimeBundle({
    destRoot,
    shellExpr: PLUGIN_ROOT_SHELL_EXPR,
    repoRoot,
    templateRootPrefix: CLAUDE_PLUGIN_ROOT_TOKEN,
    skillPath: path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'),
    skillNote: PLUGIN_ROOT_NOTE,
  });
  copyWorkflows(destRoot, repoRoot);
  const hooksPath = path.join(destRoot, 'hooks', 'hooks.json');
  fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
  fs.writeFileSync(hooksPath, `${JSON.stringify(withSessionStartExport({}), null, 2)}\n`, 'utf-8');
};

/** Shape errors for a finalized bundle: missing runtime scripts or workflows, a compiled markdown file that
 * still cites the repo-relative bundle path or runs a repo-relative script, or no SessionStart
 * export. */
export const claudePluginRuntimeErrors = (destRoot: string, repoRoot: string = root): string[] => {
  const errors = [
    ...hardcodedClaudeRootErrors(path.join(repoRoot, 'src')),
    ...pluginRuntimeErrors({
      label: 'Claude bundle',
      destRoot,
      repoRoot,
      checkBundledTemplates: true,
      forbiddenCitationPrefix: `${CLAUDE_DISTRIBUTION_AGENT_DIR}/`,
    }),
  ];
  const workflowsDir = path.join(repoRoot, 'workflows');
  for (const name of fs.existsSync(workflowsDir) ? fs.readdirSync(workflowsDir).filter((n) => n.endsWith('.js')).sort() : []) {
    if (!fs.existsSync(path.join(destRoot, 'workflows', name))) errors.push(`Claude bundle: missing workflow workflows/${name}`);
  }
  const hooksPath = path.join(destRoot, 'hooks', 'hooks.json');
  if (!fs.existsSync(hooksPath) || !fs.readFileSync(hooksPath, 'utf-8').includes('BLACKHOLE_PLUGIN_ROOT')) {
    errors.push('Claude bundle: hooks/hooks.json has no SessionStart BLACKHOLE_PLUGIN_ROOT export');
  }
  return errors;
};
