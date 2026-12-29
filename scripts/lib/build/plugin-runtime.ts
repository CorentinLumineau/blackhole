import * as fs from 'fs';
import * as path from 'path';
import { INVOCATION_RE, SHELL_INVOCATION_RE, listInvokedScripts } from '../script-invocations.ts';
import { rewritableFiles, rewriteBundledTemplatePaths } from './bundled-templates.ts';
import { root, srcDir } from './paths.ts';
import { copySensitiveFilePatterns, copyTemplatesDir } from './trees.ts';

// Shared runtime script-closure, invocation-rewriting, and bundle-finalization primitives used by
// all harness plugin targets (Claude, Antigravity, Cursor, and skills.sh root).
// Parity validators live in `plugin-runtime-checks.ts`; target-specific constants and finalizers
// live in `{claude,antigravity,cursor,skills}-plugin-runtime.ts`.

export const DEFAULT_PLUGIN_ROOT_SHELL_EXPR = '"${BLACKHOLE_PLUGIN_ROOT:-.}"';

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

/** Applies `rewrite` to every `.md`, `.mdc`, and `.yaml` file under `dir`. */
export const rewriteDir = (dir: string, rewrite: (content: string) => string): void => {
  for (const file of rewritableFiles(dir)) {
    const before = fs.readFileSync(file, 'utf-8');
    const after = rewrite(before);
    if (after !== before) fs.writeFileSync(file, after, 'utf-8');
  }
};

/** Rewrites script invocations (and bundled template paths when `templateRootPrefix` is set) in every `.md`, `.mdc`, and `.yaml` file under `dir`. */
export const rewriteDirScriptInvocations = (dir: string, shellExpr: string, templateRootPrefix?: string): void =>
  rewriteDir(dir, (content) => {
    const rewritten = rewriteScriptInvocationsWithExpr(content, shellExpr);
    return templateRootPrefix ? rewriteBundledTemplatePaths(rewritten, templateRootPrefix) : rewritten;
  });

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
