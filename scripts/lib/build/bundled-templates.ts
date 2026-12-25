import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import { BUNDLED_TEMPLATE_SUBDIRS } from './links.ts';
import { STATUS_DASHBOARD_SRC_SUBDIR } from './status-dashboard.ts';

const STATUS_DASHBOARD_SRC_PREFIX = `templates/status-dashboard/${STATUS_DASHBOARD_SRC_SUBDIR}/`;

/** File extensions rewritten and scanned for repo-relative script invocations and bare template paths. */
export const REWRITABLE_EXTENSIONS = ['.md', '.mdc', '.yaml'] as const;

export const isRewritableFile = (filePath: string): boolean =>
  REWRITABLE_EXTENSIONS.some((ext) => filePath.endsWith(ext));

// Bare bundled template paths (`templates/companion-files/...` or `templates/status-dashboard/...`)
// not already preceded by a path/variable prefix (`../`, `${CLAUDE_PLUGIN_ROOT}/`, etc.) and not a
// markdown link target, which resolves against the file that holds it.
export const BUNDLED_TEMPLATE_PATH_RE = new RegExp(
  `(?<![\\w./$-])(?<!\\]\\()templates\\/((?:${BUNDLED_TEMPLATE_SUBDIRS.join('|')})\\/[^\\s\`'"()\\[\\]<>]*)`,
  'g',
);

/** Rewrites bare bundled `templates/{companion-files,status-dashboard}/…` paths to `pluginRootPrefix`. */
export const rewriteBundledTemplatePaths = (content: string, pluginRootPrefix: string): string =>
  content.replace(BUNDLED_TEMPLATE_PATH_RE, (_m, rel: string) => `${pluginRootPrefix}/templates/${rel}`);

/** The rewritable files at `target`, a directory tree or a single file; none when absent. */
export const rewritableFiles = (target: string): string[] => {
  if (!fs.existsSync(target)) return [];
  return (fs.statSync(target).isDirectory() ? walkFilesAbs(target) : [target]).filter(isRewritableFile);
};

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Reports any file under `repoRoot/templates/{companion-files,status-dashboard}/` or `repoRoot/schemas/` missing from `destRoot`.
 * Authoring source parts under `templates/status-dashboard/src/` are build inputs only and never ship in bundles. */
export const missingBundledTemplateErrors = (
  destRoot: string,
  bundleLabel: string,
  repoRoot: string,
): string[] => {
  const errors: string[] = [];
  for (const sub of [...BUNDLED_TEMPLATE_SUBDIRS.map((s) => `templates/${s}`), 'schemas']) {
    const srcSub = path.join(repoRoot, sub);
    if (!fs.existsSync(srcSub)) continue;
    const relFiles = walkFilesAbs(srcSub)
      .map((srcFile) => path.relative(repoRoot, srcFile).split(path.sep).join('/'))
      .filter((rel) => !rel.startsWith(STATUS_DASHBOARD_SRC_PREFIX))
      .sort(compareStrings);
    for (const rel of relFiles) {
      if (!fs.existsSync(path.join(destRoot, rel))) {
        errors.push(`${bundleLabel}: missing bundled ${sub === 'schemas' ? 'schema' : 'template'} ${rel}`);
      }
    }
  }
  return errors;
};

/** Compiled `.md`/`.mdc`/`.yaml` lines under `dir` that still cite a bare bundled `templates/…` path after the rewrite. */
export const unrewrittenTemplatePathErrors = (
  dir: string,
  bundleLabel = 'Claude bundle',
  relBase: string = dir,
): string[] => {
  const errors: string[] = [];
  const entries = rewritableFiles(dir)
    .map((file) => ({ file, rel: path.relative(relBase, file).split(path.sep).join('/') }))
    .sort((a, b) => compareStrings(a.rel, b.rel));
  for (const { file, rel } of entries) {
    fs.readFileSync(file, 'utf-8').split('\n').forEach((line, i) => {
      for (const match of line.matchAll(BUNDLED_TEMPLATE_PATH_RE)) {
        errors.push(`${bundleLabel}: ${rel}:${i + 1} cites bare templates/${match[1]}`);
      }
    });
  }
  return errors;
};
