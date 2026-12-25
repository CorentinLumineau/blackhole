import * as path from 'path';
import { buildInputModuleDirs, escapeRegExp, listFiles } from '../lib/check-common.ts';
import { listInvokedScripts } from '../lib/script-invocations.ts';
import { read, root, type CheckResult } from './check-utils.ts';

// V-INVOKE-01 (ADR-056): playbook prose runs bundled scripts by source path
// (`bun run scripts/<file>.ts`), which the Claude bundle build rewrites to the plugin root. A
// `package.json` alias (`bun run status`) only resolves inside a blackhole checkout, so an agent
// running an installed plugin from a consumer repo cannot run it.

// Maintainer-only aliases: they act on a blackhole checkout itself (build, verify, release, test),
// so a playbook naming them is addressed to a maintainer, never to an installed plugin. Every
// other `package.json` script key is flagged, so a new alias is caught without editing this file.
const MAINTAINER_ALIASES = new Set([
  'build',
  'verify',
  'release',
  'install:verify',
  'sync:shadcn',
  'test',
  'test:workflows',
]);

export const flaggedAliases = (scripts: Record<string, string>): string[] =>
  Object.keys(scripts)
    .filter((name) => !MAINTAINER_ALIASES.has(name))
    .sort();

// Runner forms an agent could type: `bun run [--cwd <x>] <alias>`, `bun <alias>`, `npm run <alias>`.
// The trailing lookahead keeps `status-page` or `verify:x` from matching a shorter alias.
const aliasRegex = (aliases: string[]): RegExp =>
  new RegExp(
    String.raw`\b(?:bun(?:\s+run(?:\s+--cwd\s+(?:<[^>]*>|\`[^\`]*\`|"[^"]*"|\S+))?)?|npm\s+run)\s+(?:${aliases
      .map(escapeRegExp)
      .join('|')})(?![\w:./-])`,
  );

export const findAliasInvocations = (content: string, label: string, aliases: string[]): string[] => {
  const regex = aliasRegex(aliases);
  return content.split('\n').flatMap((line, idx) => (regex.test(line) ? [`${label}:${idx + 1}`] : []));
};

// A bundled-script call, optionally after `VAR=value` words or a `cd <dir> &&`.
const SCRIPT_CALL_RE =
  /^\s*(?:(?:[A-Za-z_]\w*=\S*|cd\s+\S+\s*&&)\s+)*bun(?:\s+run(?:\s+--cwd\s+(?:<[^>]*>|`[^`]*`|"[^"]*"|\S+))?)?\s+scripts\/[\w./-]+\.ts\b/;

// Index of the `)` closing the `$(` at `open`, or -1 when the line ends first.
const closingParen = (line: string, open: number): number => {
  let depth = 0;
  for (let i = open + 1; i < line.length; i++) {
    if (line[i] === '(') depth++;
    else if (line[i] === ')' && --depth === 0) return i;
  }
  return -1;
};

// `export`/`local`/`readonly`/`declare`/`typeset` return their own status, not the substitution's.
const STATUS_MASKING_BUILTINS = new Set(['export', 'local', 'readonly', 'declare', 'typeset']);
// Only a guard that leaves the script stops it: `|| exit|return`, or a `|| { … exit|return … }` group.
const STOPPING_GUARD_RE = /^\s*\|\|\s*(?:(?:exit|return)\b|\{[^}]*\b(?:exit|return)\b)/;

const isPlainAssignment = (prefix: string): boolean => {
  const m = /(?:^|[\s;`(])([A-Za-z_]\w*=)$/.exec(prefix);
  if (!m) return false;
  const previous = prefix.slice(0, prefix.length - m[1].length).trimEnd().split(/[\s;`(]/).pop() ?? '';
  return !STATUS_MASKING_BUILTINS.has(previous) && !previous.startsWith('-');
};

const isGuardedAssignment = (line: string, open: number, body: string, close: number): boolean =>
  isPlainAssignment(line.slice(0, open)) &&
  !body.includes('|') &&
  !body.includes('$(') &&
  close !== -1 &&
  STOPPING_GUARD_RE.test(line.slice(close + 1));

// A bundled-script call inside `$(…)` that feeds another command's arguments hides its failure:
// a non-zero exit (e.g. an unresolved plugin root) only ends the subshell, and the outer command
// still runs with those arguments missing. The one safe shape is a plain hoisted assignment whose
// status stops the script: `name=$(bun scripts/x.ts …) || exit 1`, its value then used as `$name`.
export const findUnguardedSubstitutions = (content: string, label: string): string[] =>
  content.split('\n').flatMap((line, idx) => {
    for (let open = line.indexOf('$('); open !== -1; open = line.indexOf('$(', open + 2)) {
      const close = closingParen(line, open);
      const body = line.slice(open + 2, close === -1 ? undefined : close);
      if (SCRIPT_CALL_RE.test(body) && !isGuardedAssignment(line, open, body, close)) return [`${label}:${idx + 1}`];
    }
    return [];
  });

const SCOPE_ARGS_SUBSTITUTION_RE = /\$\([^)]*\bforge-scope\.ts\s+(?:list|create)-args\b/;

/**
 * `<label>:<line>` sites that expand `forge-scope.ts` flags into a command line. The shell splits a
 * milestone or label on its spaces (bash) or not at all (zsh); `forge-scope.ts list|create` runs
 * the forge CLI itself instead.
 */
export const findExpandedScopeArgs = (content: string, label: string): string[] =>
  content.split('\n').flatMap((line, idx) => (SCOPE_ARGS_SUBSTITUTION_RE.test(line) ? [`${label}:${idx + 1}`] : []));

// A bundled-script call, over wrapped lines, up to the end of its backticked span or shell block line.
const SCRIPT_SPAN_RE = /\bbun(?:\s+run(?:\s+--cwd\s+(?:<[^>]*>|"[^"]*"|\S+))?)?\s+scripts\/[\w./-]+\.ts\b(?:[^`\n]|\n(?=[ \t]*\S)(?!\s*(?:bun|```)))*/g;
// Text a person wrote on the forge, as a template placeholder.
const FORGE_TEXT_PLACEHOLDER_RE = /<(?:(?:issue|pr|comment)[ _-])?(?:title|body|summary)>/i;

/**
 * `<label>:<line>` sites where a bundled-script call takes forge text as an argument. The shell reads
 * backticks, `$` and quotes in it, so a script reads that text itself (from `queue.json` or a file).
 */
export const findForgeTextArguments = (content: string, label: string): string[] =>
  [...content.matchAll(SCRIPT_SPAN_RE)].flatMap((match) =>
    FORGE_TEXT_PLACEHOLDER_RE.test(match[0]) ? [`${label}:${content.slice(0, match.index).split('\n').length}`] : [],
  );

// Maintainer-only scripts: prose cites them as a command for a maintainer in a blackhole checkout
// (V-EVAL-02's fixture-lock refresh), so the build must never ship them into a consumer bundle.
const MAINTAINER_SCRIPTS = new Set(['scripts/eval-lock.ts']);

// A backticked span that opens on a script path and carries arguments, wrapped over lines or not.
const BARE_CALL_RE = /`(scripts\/[\w./-]+\.ts)\s+[^`]+`/g;

/**
 * `<label>:<line>` sites of a bare backticked call to a script outside `bundled`. The build ships a
 * script only when prose runs it as `bun [run] scripts/<x>.ts` (INVOCATION_RE in
 * script-invocations.ts), so a bare call to a script nothing else runs names a file absent from
 * every bundle. A bare call of a bundled script is a citation and resolves, so it stays allowed.
 */
export const findUnbundledBareCalls = (content: string, label: string, bundled: ReadonlySet<string>): string[] =>
  [...content.matchAll(BARE_CALL_RE)].flatMap((match) => {
    const script = match[1];
    if (bundled.has(script) || MAINTAINER_SCRIPTS.has(script)) return [];
    const line = content.slice(0, match.index).split('\n').length;
    return [`${label}:${line} (bare \`${script}\` call ships no script: prefix it with \`bun run \`)`];
  });

// A `bun` or `bash` invocation that hardcodes `$BLACKHOLE_PLUGIN_ROOT` (with or without braces,
// defaults, or quotes) directly before `/scripts/...`. That prefix bypasses `INVOCATION_RE` /
// `SHELL_INVOCATION_RE`, so the build never bundles the script and never rewrites the root expression
// for each target harness (`--cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/...` keeps bare `scripts/...`
// and is unaffected).
const HARDCODED_PLUGIN_ROOT_INVOCATION_RE =
  /\b(?:bun(?:\s+run(?:\s+--cwd\s+(?:<[^>]*>|`[^`]*`|"[^"]*"|\S+))?)?|bash)\s+["']?\$(?:\{BLACKHOLE_PLUGIN_ROOT(?:[:+\-?=#%](?:[^{}]|\{[^}]*\})*)?\}|BLACKHOLE_PLUGIN_ROOT)["']?\/scripts\/[\w./-]+\.(?:ts|sh)\b/;

/**
 * `<label>:<line>` sites where source markdown runs a script through a hardcoded
 * `$BLACKHOLE_PLUGIN_ROOT/scripts/...` path instead of bare `scripts/...`.
 */
export const findHardcodedPluginRootInvocations = (content: string, label: string): string[] =>
  content.split('\n').flatMap((line, idx) =>
    HARDCODED_PLUGIN_ROOT_INVOCATION_RE.test(line)
      ? [`${label}:${idx + 1} (hardcoded $BLACKHOLE_PLUGIN_ROOT/scripts/... bypasses bundling and target rewrite: use bare scripts/...)`]
      : [],
  );

// Same sweep scope as cwd-pin-guard.check.ts: the agent and reference prose an installed plugin
// ships, plus every build-input module directory (ADR-034) and the root skill file. `hunt/` is
// added because its modules ship and are fetched at runtime (ADR-034), so they run scripts too.
const SWEEP_DIRS = [
  'src/agents',
  'src/references',
  'src/references/hunt',
  'src/references/audit-modules',
  'src/references/gate-modules',
  'src/references/planner-tracks',
  'src/skills/pareto',
];
const SWEEP_FILES = ['src/SKILL.md'];

const packageScripts = (): Record<string, string> =>
  (JSON.parse(read('package.json')) as { scripts?: Record<string, string> }).scripts ?? {};

export const checkPlaybookInvocation = (
  scripts: Record<string, string> = packageScripts(),
  sweepDirs: string[] = [...SWEEP_DIRS, ...buildInputModuleDirs()],
  bundled: ReadonlySet<string> = new Set(listInvokedScripts(path.join(root, 'src'))),
): CheckResult => {
  const aliases = flaggedAliases(scripts);
  if (!aliases.length) {
    return { id: 'V-INVOKE-01', ok: false, detail: 'no package.json script alias left to guard (scripts missing or all exempt)' };
  }
  // A renamed or emptied sweep dir would otherwise pass while sweeping nothing.
  const emptyDir = sweepDirs.find((dir) => listFiles(dir).length === 0);
  if (emptyDir) return { id: 'V-INVOKE-01', ok: false, detail: `sweep dir ${emptyDir} is missing or has no .md files` };
  const targets = [...sweepDirs.flatMap((dir) => listFiles(dir).map((file) => `${dir}/${file}`)), ...SWEEP_FILES];
  const violations = targets.flatMap((target) => {
    const content = read(target);
    return [
      ...findAliasInvocations(content, target, aliases),
      ...findUnguardedSubstitutions(content, target).map((site) => `${site} (unguarded $(bun scripts/…))`),
      ...findUnbundledBareCalls(content, target, bundled),
      ...findHardcodedPluginRootInvocations(content, target),
      ...findForgeTextArguments(content, target).map((site) => `${site} (forge text as a shell argument)`),
      ...findExpandedScopeArgs(content, target).map((site) => `${site} (scope flags expanded by the shell)`),
    ];
  });
  if (violations.length) return { id: 'V-INVOKE-01', ok: false, detail: violations.join('; ') };
  return { id: 'V-INVOKE-01', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — see agents.check.ts's runChecks doc comment for the shared
// contract (pure, no side effects, glob-discovered by scripts/verify.ts).
export const runChecks = (): CheckResult[] => [checkPlaybookInvocation()];
