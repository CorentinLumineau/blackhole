import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs } from '../fs.ts';
import { BUNDLED_TEMPLATE_SUBDIRS } from './links.ts';

// Bare bundled template paths (`templates/companion-files/...` or `templates/status-dashboard/...`)
// not already preceded by a path/variable prefix (`../`, `${CLAUDE_PLUGIN_ROOT}/`, etc.).
export const BUNDLED_TEMPLATE_PATH_RE = new RegExp(
  `(?<![\\w./$-])templates\\/((?:${BUNDLED_TEMPLATE_SUBDIRS.join('|')})\\/[^\\s\`'"()\\[\\]<>]*)`,
  'g',
);

/** Rewrites bare bundled `templates/{companion-files,status-dashboard}/…` paths to `pluginRootPrefix`. */
export const rewriteBundledTemplatePaths = (content: string, pluginRootPrefix: string): string =>
  content.replace(BUNDLED_TEMPLATE_PATH_RE, (_m, rel: string) => `${pluginRootPrefix}/templates/${rel}`);

/** Compiled markdown lines under `destRoot` that still cite a bare bundled `templates/…` path after the rewrite. */
export const unrewrittenTemplatePathErrors = (destRoot: string, bundleLabel = 'Claude bundle'): string[] => {
  const errors: string[] = [];
  for (const file of walkFilesAbs(destRoot)) {
    if (!file.endsWith('.md')) continue;
    fs.readFileSync(file, 'utf-8').split('\n').forEach((line, i) => {
      for (const match of line.matchAll(BUNDLED_TEMPLATE_PATH_RE)) {
        errors.push(`${bundleLabel}: ${path.relative(destRoot, file)}:${i + 1} cites bare templates/${match[1]}`);
      }
    });
  }
  return errors;
};
