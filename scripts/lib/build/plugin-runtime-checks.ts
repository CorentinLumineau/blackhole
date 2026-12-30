import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import { INVOCATION_RE, SHELL_INVOCATION_RE } from '../script-invocations.ts';
import {
  isRewritableFile,
  missingBundledTemplateErrors,
  rewritableFiles,
  unrewrittenTemplatePathErrors,
} from './bundled-templates.ts';
import { importMetaReadErrors } from './import-meta-reads.ts';
import { root } from './paths.ts';
import { listRuntimeScriptEntrypoints, runtimeScriptClosure } from './plugin-runtime.ts';

// Shared runtime parity validators used across all harness plugin targets (Claude, Antigravity,
// Cursor, and skills.sh root).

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

/** Checks that every required runtime script, its transitive relative-import closure, and every `import.meta`-relative asset that closure reads ship in `destRoot`. */
export const missingScriptErrors = (
  destRoot: string,
  label: string,
  repoRoot: string = root,
  extraEntrypoints: readonly string[] = [],
): string[] => {
  const required = [
    ...new Set([...listRuntimeScriptEntrypoints(path.join(repoRoot, 'src')), ...extraEntrypoints]),
  ];
  const shipped = runtimeScriptClosure(
    required.filter((rel) => fs.existsSync(path.join(repoRoot, rel))),
    repoRoot,
  );
  const missing = [...new Set([...required, ...shipped])]
    .filter((rel) => !fs.existsSync(path.join(destRoot, rel)))
    .map((rel) => `${label}: missing runtime script ${rel}`);
  return [
    ...missing,
    ...importMetaReadErrors(destRoot, label, repoRoot, shipped.filter((rel) => rel.endsWith('.ts'))),
  ];
};

const missingPatternsErrors = (destRoot: string, label: string): string[] =>
  fs.existsSync(path.join(destRoot, 'hooks', 'patterns', 'file-patterns.json'))
    ? []
    : [`${label}: missing hooks/patterns/file-patterns.json`];

/** Rewritable files under `dir` that cite a forbidden repo-relative `<prefix>(agents|rules|skills)/` path. */
export const forbiddenCitationErrors = (
  dir: string,
  label: string,
  relBase: string,
  prefix: string,
): string[] => {
  if (!fs.existsSync(dir)) return [];
  const citationRe = new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:agents|rules|skills)/`);
  const errors: string[] = [];
  for (const file of walkFilesAbs(dir)) {
    if (!isRewritableFile(file)) continue;
    if (citationRe.test(fs.readFileSync(file, 'utf-8'))) {
      const rel = path.relative(relBase, file).split(path.sep).join('/');
      errors.push(`${label}: ${rel} cites repo-relative ${prefix}`);
    }
  }
  return errors;
};

/** Checks that bundled templates/schemas ship in `destRoot` and no bare `templates/…` path remains in `scanDirs`. */
export const bundledTemplateErrors = (
  destRoot: string,
  scanDirs: readonly string[],
  label: string,
  repoRoot: string = root,
  relBase: string = destRoot,
): string[] => [
  ...missingBundledTemplateErrors(destRoot, label, repoRoot),
  ...scanDirs.flatMap((dir) => unrewrittenTemplatePathErrors(dir, label, relBase)),
];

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
 * zero unrewritten invocations across `.md`/`.mdc`/`.yaml`, optional forbidden repo-relative citations,
 * and optional bundled templates. */
export const pluginRuntimeErrors = (opts: PluginRuntimeCheckOptions): string[] => {
  const repoRoot = opts.repoRoot ?? root;
  const relBase = opts.relBase ?? opts.destRoot;
  const scanDirs = opts.scanDirs ?? [opts.destRoot];
  return [
    ...missingScriptErrors(opts.destRoot, opts.label, repoRoot, opts.extraEntrypoints),
    ...missingPatternsErrors(opts.destRoot, opts.label),
    ...scanDirs.flatMap((dir) => [
      ...unrewrittenInvocationErrorsForDir(dir, opts.label, relBase),
      ...(opts.forbiddenCitationPrefix
        ? forbiddenCitationErrors(dir, opts.label, relBase, opts.forbiddenCitationPrefix)
        : []),
    ]),
    ...(opts.checkBundledTemplates
      ? bundledTemplateErrors(opts.destRoot, scanDirs, opts.label, repoRoot, relBase)
      : []),
  ];
};
