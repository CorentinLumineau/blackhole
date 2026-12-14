import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import { REWRITABLE_EXTENSIONS, isRewritableFile, missingBundledTemplateErrors, rewriteBundledTemplatePaths, unrewrittenTemplatePathErrors } from './bundled-templates.ts';
import { root, srcDir } from './paths.ts';
import { copySensitiveFilePatterns, copyTemplatesDir } from './trees.ts';

export { REWRITABLE_EXTENSIONS, isRewritableFile };

// Shared runtime script-closure, invocation-rewriting, and parity-check helpers used by all
// harness plugin targets (Claude, Antigravity, Cursor, Codex, and agent-plugins).

export const DEFAULT_PLUGIN_ROOT_SHELL_EXPR = '"${BLACKHOLE_PLUGIN_ROOT:-.}"';
export const CURSOR_PLUGIN_ROOT_SHELL_EXPR = '"${BLACKHOLE_PLUGIN_ROOT:-.cursor}"';
export const CODEX_PLUGIN_ROOT_SHELL_EXPR = '"${BLACKHOLE_PLUGIN_ROOT:-codex-skills}"';

/** Cursor SubagentStop hook scripts bundled into `.cursor/scripts/` even if prose references change. */
export const CURSOR_HOOK_SCRIPT_ENTRYPOINTS = [
  'scripts/validate-worker-json.ts',
  'scripts/campaign-resume-signal.ts',
] as const;

export const CURSOR_PLUGIN_ROOT_NOTE =
  '\nScript invocations default to `.cursor/scripts/...` via `"${BLACKHOLE_PLUGIN_ROOT:-.cursor}"`. ' +
  'Set `BLACKHOLE_PLUGIN_ROOT` if this plugin is installed outside `.cursor/`.\n';

export const CODEX_PLUGIN_ROOT_NOTE =
  '\nIn consumer repos, set `BLACKHOLE_PLUGIN_ROOT` to this plugin\'s `codex-skills/` install directory ' +
  '(the directory two levels above this `SKILL.md`, i.e. `dirname "$(dirname <path-to-SKILL.md>)"`). ' +
  'Every `bun run "${BLACKHOLE_PLUGIN_ROOT:-codex-skills}"/scripts/...` command resolves to the bundled scripts there.\n';

export const AGENT_PLUGINS_ROOT_NOTE =
  '\nPaths that start with `${BLACKHOLE_PLUGIN_ROOT}` mean this plugin\'s install directory ' +
  '(the directory three levels above this `SKILL.md`, i.e. `dirname "$(dirname "$(dirname <path-to-SKILL.md>)")"`). ' +
  'In consumer repos, set `BLACKHOLE_PLUGIN_ROOT` to that directory so every `bun run "${BLACKHOLE_PLUGIN_ROOT:-.}"/scripts/...` ' +
  'command resolves to the bundled scripts there.\n';

export const MINIMAL_ROOT_NOTE =
  '\nPaths that start with `${BLACKHOLE_PLUGIN_ROOT}` mean this install directory (the directory that holds this `SKILL.md`). ' +
  'Set `BLACKHOLE_PLUGIN_ROOT` to it so every `bun run "${BLACKHOLE_PLUGIN_ROOT:-.}"/scripts/...` ' +
  'command resolves to the bundled scripts. This tree ships no hooks: run each script by hand.\n';

// `bun scripts/x.ts`, `bun run scripts/x.ts`, or `bun run --cwd <dir> scripts/x.ts`. The `--cwd`
// pin names the tree the script operates on (cwd-pin-guard.check.ts) and is kept as written; only
// the script path moves to the plugin root. `<dir>` takes the same shapes cwd-pin-guard.check.ts accepts.
export const INVOCATION_RE =
  /\bbun(\s+run(?:\s+--cwd\s+(?:<[^>]*>|`[^`]*`|"[^"]*"|\S+))?)?\s+scripts\/([\w./-]+\.ts)/g;

// `bash scripts/x.sh`: the shell-script form of the same invocation. Only this exact form counts, so
// a bare citation of a script and a consumer-owned `./scripts/setup.sh` are never shipped or rewritten.
export const SHELL_INVOCATION_RE = /\bbash(\s+)scripts\/([\w./-]+\.sh)\b/g;

const RELATIVE_IMPORT_RE = /(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

/** Repo-relative script paths that compiled prose tells an agent to run with bun or bash. */
export const listRuntimeScriptEntrypoints = (sourceRoot: string = srcDir): string[] => {
  const found = new Set<string>();
  for (const file of walkFilesAbs(sourceRoot)) {
    if (!file.endsWith('.md')) continue;
    const text = fs.readFileSync(file, 'utf-8');
    for (const match of [...text.matchAll(INVOCATION_RE), ...text.matchAll(SHELL_INVOCATION_RE)]) {
      found.add(`scripts/${match[2]}`);
    }
  }
  return [...found].sort();
};

const resolveImport = (fromFile: string, spec: string): string | null => {
  const base = path.join(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
};

/** Entry points plus every file they reach through relative imports, repo-relative and sorted.
 * Throws on an entry point that does not exist, so a typo'd invocation fails the build. */
export const runtimeScriptClosure = (entrypoints: string[], repoRoot: string = root): string[] => {
  const seen = new Set<string>();
  const queue = entrypoints.map((rel) => {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) throw new Error(`runtime script ${rel} is invoked in src/ but does not exist`);
    return abs;
  });
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.ts')) continue;
    for (const match of fs.readFileSync(file, 'utf-8').matchAll(RELATIVE_IMPORT_RE)) {
      const target = resolveImport(file, match[1]);
      if (target) queue.push(target);
    }
  }
  return [...seen].map((abs) => path.relative(repoRoot, abs).split(path.sep).join('/')).sort();
};

/** Points every `bun [run [--cwd <dir>]] scripts/…` and `bash scripts/….sh` invocation at `shellExpr`. */
export const rewriteScriptInvocationsWithExpr = (content: string, shellExpr: string): string =>
  content
    .replace(INVOCATION_RE, (_m, run: string | undefined, rel: string) =>
      `bun${run ?? ''} ${shellExpr}/scripts/${rel}`)
    .replace(SHELL_INVOCATION_RE, (_m, _ws: string, rel: string) =>
      `bash ${shellExpr}/scripts/${rel}`);

/** Copies all runtime entrypoints (plus any extra entrypoints) and their relative-import closure into `destRoot`. */
export const copyRuntimeScripts = (
  destRoot: string,
  repoRoot: string = root,
  extraEntrypoints: readonly string[] = [],
): void => {
  const entrypoints = [...new Set([...listRuntimeScriptEntrypoints(path.join(repoRoot, 'src')), ...extraEntrypoints])];
  for (const rel of runtimeScriptClosure(entrypoints, repoRoot)) {
    const dest = path.join(destRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, rel), dest);
  }
};

/** Rewrites script invocations (and bundled template paths when `templateRootPrefix` is set) in every `.md`, `.mdc`, and `.yaml` file under `dir`. */
export const rewriteDirScriptInvocations = (dir: string, shellExpr: string, templateRootPrefix?: string): void => {
  if (!fs.existsSync(dir)) return;
  for (const file of walkFilesAbs(dir)) {
    if (!isRewritableFile(file)) continue;
    const before = fs.readFileSync(file, 'utf-8');
    const rewritten = rewriteScriptInvocationsWithExpr(before, shellExpr);
    const after = templateRootPrefix ? rewriteBundledTemplatePaths(rewritten, templateRootPrefix) : rewritten;
    if (after !== before) fs.writeFileSync(file, after, 'utf-8');
  }
};

/** Inserts a plugin-root resolution note after the opening runbook line in `skillPath` (idempotent). */
export const injectSkillRootNote = (skillPath: string, note: string): void => {
  if (!fs.existsSync(skillPath)) return;
  const skill = fs.readFileSync(skillPath, 'utf-8');
  if (skill.includes(note)) return;
  const updated = skill.replace(/(runbook: `[^`]+`\.\n)/, `$1${note}`);
  if (updated !== skill) fs.writeFileSync(skillPath, updated, 'utf-8');
};

export interface FinalizePluginRuntimeOptions {
  /** Destination root receiving `scripts/` (and optionally `hooks/patterns/file-patterns.json`). */
  destRoot: string;
  /** Directories whose `.md`, `.mdc`, and `.yaml` files have script invocations rewritten. Defaults to `[destRoot]`. */
  rewriteDirs?: readonly string[];
  /** Shell expression substituting the plugin root (e.g. `"${BLACKHOLE_PLUGIN_ROOT:-.}"`). */
  shellExpr: string;
  /** Source repo root. Defaults to blackhole's repo root. */
  repoRoot?: string;
  /** Additional repo-relative script entrypoints to include in the closure. */
  extraEntrypoints?: readonly string[];
  /** When set, bare bundled `templates/…` paths in `.md` files are rewritten to this root prefix (e.g. `${CLAUDE_PLUGIN_ROOT}`). */
  templateRootPrefix?: string;
  /** When true, copies `hooks/patterns/file-patterns.json` into `destRoot`. */
  copyPatterns?: boolean;
  /** Optional `SKILL.md` path and note to inject after the opening runbook line. */
  skillPath?: string;
  skillNote?: string;
}

/** Shared runtime finalizer for any harness bundle: ships runtime scripts, optionally ships
 * sensitive-filename patterns, rewrites `.md`/`.mdc`/`.yaml` invocations, and injects a root note. */
export const finalizePluginRuntimeBundle = (opts: FinalizePluginRuntimeOptions): void => {
  const repoRoot = opts.repoRoot ?? root;
  copyRuntimeScripts(opts.destRoot, repoRoot, opts.extraEntrypoints);
  if (opts.copyPatterns) copySensitiveFilePatterns(opts.destRoot);
  if (opts.templateRootPrefix) copyTemplatesDir(opts.destRoot, repoRoot);
  for (const dir of opts.rewriteDirs ?? [opts.destRoot]) {
    rewriteDirScriptInvocations(dir, opts.shellExpr, opts.templateRootPrefix);
  }
  if (opts.skillPath && opts.skillNote) {
    injectSkillRootNote(opts.skillPath, opts.skillNote);
  }
};

/** Compiled `.md`/`.mdc`/`.yaml` lines under `dir` that still run a repo-relative `scripts/…` path. */
export const unrewrittenInvocationErrorsForDir = (
  dir: string,
  label: string,
  relBase: string = dir,
): string[] => {
  if (!fs.existsSync(dir)) return [];
  const errors: string[] = [];
  for (const file of walkFilesAbs(dir)) {
    if (!isRewritableFile(file)) continue;
    fs.readFileSync(file, 'utf-8').split('\n').forEach((line, i) => {
      for (const match of [...line.matchAll(INVOCATION_RE), ...line.matchAll(SHELL_INVOCATION_RE)]) {
        const rel = path.relative(relBase, file).split(path.sep).join('/');
        errors.push(`${label}: ${rel}:${i + 1} runs repo-relative scripts/${match[2]}`);
      }
    });
  }
  return errors;
};

export interface PluginRuntimeCheckOptions {
  label: string;
  /** Bundle root where `scripts/` and `hooks/patterns/file-patterns.json` live. */
  destRoot: string;
  /** Directories scanned for unrewritten invocations and forbidden citations. Defaults to `[destRoot]`. */
  scanDirs?: readonly string[];
  /** Base directory for error relative paths. Defaults to `destRoot`. */
  relBase?: string;
  /** Source repo root. Defaults to blackhole's repo root. */
  repoRoot?: string;
  /** Additional script entrypoints required in `destRoot/scripts/`. */
  extraEntrypoints?: readonly string[];
  /** When true, a compiled `.md` file under `destRoot` that cites a bare bundled `templates/…` path is an error. */
  checkBundledTemplates?: boolean;
  /** Optional repo-relative prefix that must not be cited in compiled files. */
  forbiddenCitationPrefix?: string;
  /** When false, a bundle without `hooks/patterns/file-patterns.json` is valid (hookless targets). Default true. */
  requirePatterns?: boolean;
}

/** Shared runtime parity validator: checks bundled scripts, `hooks/patterns/file-patterns.json`,
 * zero unrewritten invocations across `.md`/`.mdc`/`.yaml`, and optional forbidden repo-relative citations. */
export const pluginRuntimeErrors = (opts: PluginRuntimeCheckOptions): string[] => {
  const repoRoot = opts.repoRoot ?? root;
  const relBase = opts.relBase ?? opts.destRoot;
  const scanDirs = opts.scanDirs ?? [opts.destRoot];
  const errors: string[] = [];

  const required = [...new Set([...listRuntimeScriptEntrypoints(path.join(repoRoot, 'src')), ...(opts.extraEntrypoints ?? [])])];
  for (const rel of required) {
    if (!fs.existsSync(path.join(opts.destRoot, rel))) {
      errors.push(`${opts.label}: missing runtime script ${rel}`);
    }
  }
  if (opts.requirePatterns !== false && !fs.existsSync(path.join(opts.destRoot, 'hooks', 'patterns', 'file-patterns.json'))) {
    errors.push(`${opts.label}: missing hooks/patterns/file-patterns.json`);
  }
  const citationRe = opts.forbiddenCitationPrefix
    ? new RegExp(`${opts.forbiddenCitationPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:agents|rules|skills)/`)
    : null;
  for (const dir of scanDirs) {
    errors.push(...unrewrittenInvocationErrorsForDir(dir, opts.label, relBase));
    if (citationRe && fs.existsSync(dir)) {
      for (const file of walkFilesAbs(dir)) {
        if (!isRewritableFile(file)) continue;
        if (citationRe.test(fs.readFileSync(file, 'utf-8'))) {
          const rel = path.relative(relBase, file).split(path.sep).join('/');
          errors.push(`${opts.label}: ${rel} cites repo-relative ${opts.forbiddenCitationPrefix}`);
        }
      }
    }
  }
  if (opts.checkBundledTemplates) {
    errors.push(...missingBundledTemplateErrors(opts.destRoot, opts.label, repoRoot));
    for (const dir of scanDirs) errors.push(...unrewrittenTemplatePathErrors(dir, opts.label, relBase));
  }
  return errors;
};

/** Finalizes `.cursor/`: bundles runtime scripts + Cursor hook scripts, copies file-patterns.json and templates, rewrites `.md`/`.mdc`, and adds SKILL.md note. */
export const finalizeCursorBundle = (cursorRoot: string, repoRoot: string = root): void =>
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

/** Finalizes Codex (`codex-skills/` + `codex-agents/`): bundles scripts and templates in `codex-skills/`, rewrites `.md`/`.yaml`, and adds SKILL.md note. */
export const finalizeCodexBundle = (rootDir: string, repoRoot: string = root): void => {
  const codexSkillsRoot = path.join(rootDir, 'codex-skills');
  finalizePluginRuntimeBundle({
    destRoot: codexSkillsRoot,
    rewriteDirs: [codexSkillsRoot, path.join(rootDir, 'codex-agents')],
    shellExpr: CODEX_PLUGIN_ROOT_SHELL_EXPR,
    repoRoot,
    templateRootPrefix: '${BLACKHOLE_PLUGIN_ROOT:-codex-skills}',
    skillPath: path.join(codexSkillsRoot, 'blackhole', 'SKILL.md'),
    skillNote: CODEX_PLUGIN_ROOT_NOTE,
  });
};

/** Finalizes `plugins/blackhole-agent-plugins/`: bundles scripts and templates, copies file-patterns.json, rewrites `.md`, and adds SKILL.md note. */
export const finalizeAgentPluginsBundle = (destRoot: string, repoRoot: string = root): void =>
  finalizePluginRuntimeBundle({
    destRoot,
    shellExpr: DEFAULT_PLUGIN_ROOT_SHELL_EXPR,
    repoRoot,
    templateRootPrefix: '${BLACKHOLE_PLUGIN_ROOT:-.}',
    copyPatterns: true,
    skillPath: path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'),
    skillNote: AGENT_PLUGINS_ROOT_NOTE,
  });

const TEMPLATE_LINK_TARGET_RE = /\]\(\$\{BLACKHOLE_PLUGIN_ROOT:-\.\}\/(templates\/[^)\s]+)\)/g;

/** In the flat minimal tree a markdown link target `${BLACKHOLE_PLUGIN_ROOT:-.}/templates/x` (what the
 * bundled-template rewrite makes of a bare `templates/x` link) is a dead link; point it at the file relatively. */
const relativizeBundledTemplateLinks = (destRoot: string): void => {
  for (const file of walkFilesAbs(destRoot)) {
    if (!file.endsWith('.md')) continue;
    const before = fs.readFileSync(file, 'utf-8');
    const after = before.replace(TEMPLATE_LINK_TARGET_RE, (_m, rel: string) => {
      const target = path.relative(path.dirname(file), path.join(destRoot, rel)).split(path.sep).join('/');
      return `](${target.startsWith('.') ? target : `./${target}`})`;
    });
    if (after !== before) fs.writeFileSync(file, after, 'utf-8');
  }
};

/** Finalizes `plugins/blackhole-minimal/`: bundles scripts and templates, rewrites invocations. Ships no hooks, so no file-patterns.json. */
export const finalizeMinimalBundle = (destRoot: string, repoRoot: string = root): void => {
  finalizePluginRuntimeBundle({
    destRoot,
    shellExpr: DEFAULT_PLUGIN_ROOT_SHELL_EXPR,
    repoRoot,
    templateRootPrefix: '${BLACKHOLE_PLUGIN_ROOT:-.}',
    skillPath: path.join(destRoot, 'SKILL.md'),
    skillNote: MINIMAL_ROOT_NOTE,
  });
  relativizeBundledTemplateLinks(destRoot);
};
