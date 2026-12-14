import * as path from 'path';
import { fencedLineMask } from '../markdown-headings.ts';
import {
  AGENT_PLUGINS_DISTRIBUTION_ROOT,
  CLAUDE_DISTRIBUTION_ROOT,
  DISTRIBUTION_ROOT,
  PI_DISTRIBUTION_ROOT,
  root,
  srcDir,
} from './paths.ts';

/** Template subdirs copied into isolated plugin bundles by `copyTemplatesDir` (V-DRY-01). */
export const BUNDLED_TEMPLATE_SUBDIRS = ['companion-files', 'status-dashboard'] as const;

export type RewriteRelativeLinksOptions = {
  repoRoot?: string;
  srcRoot?: string;
  isolatedBundleRoot?: string;
};

const MARKDOWN_LINK_RE = /\[([^\]]*)\]\(([^)]+)\)/g;

const ISOLATED_BUNDLE_ROOTS = [
  CLAUDE_DISTRIBUTION_ROOT,
  DISTRIBUTION_ROOT,
  '.cursor',
  'codex-skills',
  AGENT_PLUGINS_DISTRIBUTION_ROOT,
  PI_DISTRIBUTION_ROOT,
] as const;

const isInsideDir = (dirAbs: string, targetAbs: string): boolean => {
  const rel = path.relative(dirAbs, targetAbs);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const detectIsolatedBundleRoot = (destPath: string, repoRoot: string): string | undefined => {
  for (const relBundle of ISOLATED_BUNDLE_ROOTS) {
    const bundleAbs = path.join(repoRoot, relBundle);
    if (isInsideDir(bundleAbs, destPath)) return bundleAbs;
  }
  return undefined;
};

const renderAsInlineCode = (label: string): string =>
  label.startsWith('`') && label.endsWith('`') && label.length >= 2 ? label : `\`${label}\``;

/**
 * Rewrites relative markdown links that escape `srcRoot` so they resolve from `destPath`.
 * Links staying inside `srcRoot`, external URLs (`http(s):`/`mailto:`), pure `#fragment` anchors,
 * and links inside fenced code blocks are left untouched. In isolated plugin bundles, bundled
 * `templates/` links point at bundle-root `templates/`, and unbundled repo-only links render as
 * inline code.
 */
export const rewriteRelativeMarkdownLinks = (
  content: string,
  srcPath: string,
  destPath: string,
  options: RewriteRelativeLinksOptions = {},
): string => {
  const repoRoot = options.repoRoot ?? root;
  const srcRoot = options.srcRoot ?? srcDir;
  const bundleRoot = options.isolatedBundleRoot ?? detectIsolatedBundleRoot(destPath, repoRoot);
  const lines = content.split('\n');
  const fenced = fencedLineMask(lines);

  return lines
    .map((line, i) => {
      if (fenced[i]) return line;
      return line.replace(MARKDOWN_LINK_RE, (full, label: string, rawTarget: string) => {
        const trimmed = rawTarget.trim();
        if (/^https?:\/\//.test(trimmed) || /^mailto:/.test(trimmed) || trimmed.startsWith('#')) {
          return full;
        }
        const hashIdx = trimmed.indexOf('#');
        const targetPath = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
        const fragment = hashIdx === -1 ? '' : trimmed.slice(hashIdx);
        if (!targetPath) return full;

        const resolvedAbs = path.resolve(path.dirname(srcPath), targetPath);
        if (isInsideDir(srcRoot, resolvedAbs) || resolvedAbs === srcRoot) return full;

        const trailingSlash = targetPath.endsWith('/') ? '/' : '';
        if (bundleRoot) {
          const repoRel = path.relative(repoRoot, resolvedAbs).split(path.sep).join('/');
          const isBundled = BUNDLED_TEMPLATE_SUBDIRS.some(
            (sub) => repoRel === `templates/${sub}` || repoRel.startsWith(`templates/${sub}/`),
          );
          if (!isBundled) return renderAsInlineCode(label);
          let rel = path.relative(path.dirname(destPath), path.join(bundleRoot, repoRel)).split(path.sep).join('/');
          if (trailingSlash && !rel.endsWith('/')) rel += '/';
          return `[${label}](${rel}${fragment})`;
        }

        let rel = path.relative(path.dirname(destPath), resolvedAbs).split(path.sep).join('/');
        if (trailingSlash && !rel.endsWith('/')) rel += '/';
        return `[${label}](${rel}${fragment})`;
      });
    })
    .join('\n');
};
