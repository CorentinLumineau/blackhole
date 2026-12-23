import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import { REWRITABLE_EXTENSIONS, isRewritableFile, missingBundledTemplateErrors, rewritableFiles, rewriteBundledTemplatePaths, unrewrittenTemplatePathErrors } from './bundled-templates.ts';
import { root, SKILLS_PLUGIN_ROOT_TOKEN, srcDir } from './paths.ts';
import { INVOCATION_RE, SHELL_INVOCATION_RE, listInvokedScripts } from '../script-invocations.ts';
import { copySensitiveFilePatterns, copyTemplatesDir } from './trees.ts';

export { REWRITABLE_EXTENSIONS, isRewritableFile };

// Shared runtime script-closure, invocation-rewriting, and parity-check helpers used by all
// harness plugin targets (Claude, Antigravity and Cursor).

export const DEFAULT_PLUGIN_ROOT_SHELL_EXPR = '"${BLACKHOLE_PLUGIN_ROOT:-.}"';
export const CURSOR_PLUGIN_ROOT_SHELL_EXPR = '"${BLACKHOLE_PLUGIN_ROOT:-.cursor}"';
export const SKILLS_PLUGIN_ROOT_SHELL_EXPR = `"${SKILLS_PLUGIN_ROOT_TOKEN}"`;

/** Repo-root outputs a skills.sh (or Unharnessed) install loads. */
export const SKILLS_ROOT_TREES = ['SKILL.md', 'references', 'agents', 'rules', 'skills/blackhole'] as const;

export const SKILLS_PLUGIN_ROOT_NOTE =
  '\nScript invocations default to the project install, `.agents/skills/blackhole`. For any other install ' +
  '(`-g`, Unharnessed), export `BLACKHOLE_PLUGIN_ROOT` as the directory that holds this `SKILL.md`.\n';

/** Cursor SubagentStop hook scripts bundled into `.cursor/scripts/` even if prose references change. */
export const CURSOR_HOOK_SCRIPT_ENTRYPOINTS = [
  'scripts/validate-worker-json.ts',
  'scripts/campaign-resume-signal.ts',
] as const;

export const CURSOR_PLUGIN_ROOT_NOTE =
  '\nScript invocations default to `.cursor/scripts/...` via `"${BLACKHOLE_PLUGIN_ROOT:-.cursor}"`. ' +
  'Set `BLACKHOLE_PLUGIN_ROOT` if this plugin is installed outside `.cursor/`.\n';

export { INVOCATION_RE, SHELL_INVOCATION_RE };

const RELATIVE_IMPORT_RE = /(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

/** Repo-relative script paths that compiled prose tells an agent to run with bun or bash. */
export const listRuntimeScriptEntrypoints = (sourceRoot: string = srcDir): string[] => listInvokedScripts(sourceRoot);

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
  for (const file of rewritableFiles(dir)) {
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
  rewriteDirScriptInvocations(opts.destRoot, opts.shellExpr, opts.templateRootPrefix);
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
  const errors: string[] = [];
  for (const file of rewritableFiles(dir)) {
    fs.readFileSync(file, 'utf-8').split('\n').forEach((line, i) => {
      for (const match of [...line.matchAll(INVOCATION_RE), ...line.matchAll(SHELL_INVOCATION_RE)]) {
        const rel = path.relative(relBase, file).split(path.sep).join('/');
        errors.push(`${label}: ${rel}:${i + 1} runs repo-relative scripts/${match[2]}`);
      }
    });
  }
  return errors;
};

const IMPORT_META_PATH_RE = /path\.(?:join|resolve)\(\s*import\.meta\.dir(?:name)?\s*((?:,\s*['"][^'"]*['"]\s*)+),?\s*\)/g;

/** Files a shipped script reads by an `import.meta`-relative literal path that the source repo has and
 * the bundle lacks. */
const importMetaReadErrors = (destRoot: string, label: string, repoRoot: string, scripts: string[]): string[] =>
  scripts.flatMap((script) =>
    [...fs.readFileSync(path.join(repoRoot, script), 'utf-8').matchAll(IMPORT_META_PATH_RE)].flatMap((match) => {
      const segments = [...match[1].matchAll(/['"]([^'"]*)['"]/g)].map((m) => m[1]);
      const source = path.resolve(repoRoot, path.dirname(script), ...segments);
      const rel = path.relative(repoRoot, source).split(path.sep).join('/');
      if (!fs.existsSync(source) || !fs.statSync(source).isFile() || fs.existsSync(path.join(destRoot, rel))) return [];
      return [`${label}: ${script} reads ${rel}, which the bundle lacks`];
    }),
  );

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
  const shipped = runtimeScriptClosure(required.filter((rel) => fs.existsSync(path.join(repoRoot, rel))), repoRoot);
  errors.push(...importMetaReadErrors(opts.destRoot, opts.label, repoRoot, shipped.filter((rel) => rel.endsWith('.ts'))));
  if (!fs.existsSync(path.join(opts.destRoot, 'hooks', 'patterns', 'file-patterns.json'))) {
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

/** The SubagentStop hook fragments and their install guide, which a Cursor user merges by hand. */
export const CURSOR_HOOK_FRAGMENTS = [
  'templates/hooks/subagent-stop-validate.json',
  'templates/hooks/subagent-stop-resume.json',
  'templates/hooks/README.md',
] as const;

const copyCursorHookFragments = (cursorRoot: string, repoRoot: string): void => {
  fs.mkdirSync(path.join(cursorRoot, 'templates', 'hooks'), { recursive: true });
  for (const rel of CURSOR_HOOK_FRAGMENTS) {
    const text = fs.readFileSync(path.join(repoRoot, rel), 'utf-8');
    // The guide links to the source doc; the bundle holds its compiled copy.
    fs.writeFileSync(path.join(cursorRoot, rel), text.replaceAll('../../src/references/', '../../skills/blackhole/references/'));
  }
  for (const file of rewritableFiles(cursorRoot)) {
    const before = fs.readFileSync(file, 'utf-8');
    const after = CURSOR_HOOK_FRAGMENTS.reduce(
      // A path already under a prefix, and a markdown link target, are left as written.
      (text, rel) => text.replace(new RegExp(`(?<![\\w./}-])(?<!\\]\\()${rel.replaceAll('.', '\\.')}`, 'g'), `.cursor/${rel}`),
      before,
    );
    if (after !== before) fs.writeFileSync(file, after, 'utf-8');
  }
};

/** Finalizes `.cursor/`: bundles runtime scripts + Cursor hook scripts, copies file-patterns.json and templates, rewrites `.md`/`.mdc`, and adds SKILL.md note. */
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

/** Points the root trees' script commands at the skills.sh install directory and notes the override in SKILL.md. */
export const finalizeSkillsRootTrees = (repoRoot: string = root): void => {
  for (const tree of SKILLS_ROOT_TREES) {
    rewriteDirScriptInvocations(path.join(repoRoot, tree), SKILLS_PLUGIN_ROOT_SHELL_EXPR, SKILLS_PLUGIN_ROOT_TOKEN);
  }
  injectSkillRootNote(path.join(repoRoot, 'SKILL.md'), SKILLS_PLUGIN_ROOT_NOTE);
};

/** A `/hooks/…` path at the start of a word: a plugin-root placeholder that compiled to nothing. */
const FILESYSTEM_ROOT_HOOKS_RE = /(?<![^\s`(])\/hooks\//;

export const skillsRootInvocationErrors = (repoRoot: string = root): string[] => {
  const label = 'skills.sh root';
  return SKILLS_ROOT_TREES.flatMap((tree) => {
    const target = path.join(repoRoot, tree);
    const rootPaths = rewritableFiles(target).flatMap((file) =>
      fs.readFileSync(file, 'utf-8').split('\n').flatMap((line, i) =>
        FILESYSTEM_ROOT_HOOKS_RE.test(line)
          ? [`${label}: ${path.relative(repoRoot, file).split(path.sep).join('/')}:${i + 1} cites /hooks/ at the filesystem root`]
          : [],
      ),
    );
    return [
      ...unrewrittenInvocationErrorsForDir(target, label, repoRoot),
      ...unrewrittenTemplatePathErrors(target, label, repoRoot),
      ...rootPaths,
    ];
  });
};
