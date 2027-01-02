import * as fs from 'fs';
import * as path from 'path';
import { findStaleDeprecatedDocs } from './doc-health-tree.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { byPathByteOrder, walkMdFilesAbs } from './check-common.ts';
import { resolveDocContract, type ArchiveRule } from './doc-contract.ts';
import {
  ROOT_DOC_INDEX_PATH,
  isArchivedDocPath,
  isRegenerableRootIndex,
  renderRootIndexFile,
  renderSubfolderIndexFile,
  subfolderIndexForRelPath,
  subfolderIndexSpecByRepoPath,
} from './doc-index-generate.ts';

export type ArchivableDoc = {
  path: string;
  from: string;
  to: string;
};

export type SkippedDoc = {
  path: string;
  reason: string;
};

export type ArchivePlan = {
  archivable: ArchivableDoc[];
  skipped: SkippedDoc[];
};

export type IndexDelta = {
  action: 'remove';
  path: string;
  from: string;
  to: string;
};

export type ArchiveOutcome = ArchivePlan & {
  moved: string[];
  index_regenerated: boolean;
  index_deltas: IndexDelta[];
};

/** How the `skipped` reason of a doc starts when the citation scan was incomplete. */
const SCAN_UNREAD_REASON = 'citation scan could not read';

/** The stderr line for docs that stay only because the scan was incomplete, which `--check` alone reports as nothing to do; null when there are none. */
export const unreadNotice = (plan: ArchivePlan): string | null => {
  const unread = plan.skipped.filter((doc) => doc.reason.startsWith(SCAN_UNREAD_REASON));
  return unread.length > 0 ? `doc-curate: ${unread.length} doc(s) past the window not archived: ${unread[0].reason}` : null;
};

const MAX_SCAN_FILE_BYTES = 1_048_576;
const FRONTMATTER_RE = /^(---\r?\n)([\s\S]*?)(\r?\n---)/;

const toPosix = (relPath: string): string => relPath.split(path.sep).join('/');

const isExcludedDocPath = (relPath: string, rule: ArchiveRule): boolean =>
  path.basename(relPath) === 'INDEX.md' || relPath.startsWith('decisions/') || isArchivedDocPath(relPath, rule);

/**
 * Bounded walk of `repoRoot` outside `documentation/`, skipping dot-directories, `node_modules`,
 * files larger than 1 MB, and binary files. Returns the first citing repo-relative path per
 * candidate needle (`documentation/<relPath>`), and the paths that could not be read: any of them may
 * hold a citation, so a candidate without one is not known to be uncited.
 */
const findOutsideCitations = (repoRoot: string, candidates: string[]): { citations: Map<string, string>; readErrors: string[] } => {
  const citations = new Map<string, string>();
  const readErrors: string[] = [];
  if (candidates.length === 0) return { citations, readErrors };
  const relOf = (abs: string): string => toPosix(path.relative(repoRoot, abs));
  const failed = (abs: string, error: unknown): string => `${relOf(abs)} (${(error as NodeJS.ErrnoException).code ?? String(error)})`;

  const remaining = new Set(candidates);
  const stack = [repoRoot];

  while (stack.length > 0 && remaining.size > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch (error) {
      readErrors.push(failed(dir, error));
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (dir === repoRoot && entry.name === 'documentation') continue;

      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;

      let buf: Buffer;
      try {
        if (fs.statSync(abs).size > MAX_SCAN_FILE_BYTES) continue;
        buf = fs.readFileSync(abs);
      } catch (error) {
        readErrors.push(failed(abs, error));
        continue;
      }
      if (buf.includes(0)) continue;
      const text = buf.toString('utf-8');
      const rel = relOf(abs);

      for (const candidate of [...remaining]) {
        if (text.includes(`documentation/${candidate}`)) {
          citations.set(candidate, rel);
          remaining.delete(candidate);
        }
      }
    }
  }

  return { citations, readErrors };
};

/**
 * Plans which deprecated docs past the contract's `thresholds.deprecation_window_days` can be moved to
 * `documentation/_archive/`. Read-only — leaves the filesystem untouched.
 */
export const planArchive = (repoRoot: string, now: Date = new Date()): ArchivePlan => {
  const docsDir = path.join(repoRoot, 'documentation');
  const { archive: rule, thresholds } = resolveDocContract(repoRoot).contract;
  if (!fs.existsSync(docsDir) || !fs.statSync(docsDir).isDirectory()) {
    return { archivable: [], skipped: [] };
  }

  const docs = walkMdFilesAbs(docsDir)
    .map((abs) => {
      const relPath = toPosix(path.relative(docsDir, abs));
      const fm = parseFrontmatterFields(parseMdFrontmatter(fs.readFileSync(abs, 'utf-8')).frontmatter);
      return { relPath, status: fm.status ?? '', lastUpdated: fm.last_updated ?? '' };
    })
    .sort((a, b) => byPathByteOrder({ path: a.relPath }, { path: b.relPath }));

  const stale = findStaleDeprecatedDocs(docs, thresholds.deprecation_window_days, now, rule);
  const needsCitationScan: string[] = [];
  const archivable: ArchivableDoc[] = [];
  const skipped: SkippedDoc[] = [];

  for (const relPath of stale) {
    const destAbs = path.join(docsDir, rule.segment, relPath);
    if (fs.existsSync(destAbs)) {
      skipped.push({ path: relPath, reason: `destination already exists: documentation/${rule.segment}/${relPath}` });
    } else {
      needsCitationScan.push(relPath);
    }
  }

  const { citations, readErrors } = findOutsideCitations(repoRoot, needsCitationScan);
  for (const relPath of needsCitationScan) {
    const citingFile = citations.get(relPath);
    if (citingFile !== undefined) {
      skipped.push({ path: relPath, reason: `cited outside documentation/ by ${citingFile}` });
    } else if (readErrors.length > 0) {
      const more = readErrors.length > 1 ? ` and ${readErrors.length - 1} more` : '';
      skipped.push({ path: relPath, reason: `${SCAN_UNREAD_REASON} ${readErrors[0]}${more}` });
    } else {
      archivable.push({
        path: relPath,
        from: `documentation/${relPath}`,
        to: `documentation/${rule.segment}/${relPath}`,
      });
    }
  }

  return { archivable, skipped };
};

const rewriteToken = (raw: string, rewrites: Map<string, string>): string => {
  const match = raw.match(/^(\s*)(['"]?)(.*?)\2(\s*)$/);
  if (!match) return raw;
  const [, lead, quote, inner, trail] = match;
  const replacement = rewrites.get(inner);
  return replacement === undefined ? raw : `${lead}${quote}${replacement}${quote}${trail}`;
};

const rewriteArchivedMetadata = (content: string, today: string): string => {
  const match = FRONTMATTER_RE.exec(content);
  if (!match) return content;
  const eol = match[1].endsWith('\r\n') ? '\r\n' : '\n';
  let block = match[2].replace(/^status:[ \t]*.*$/m, 'status: archived');
  if (/^last_updated:/m.test(block)) {
    block = block.replace(/^last_updated:[ \t]*.*$/m, `last_updated: ${today}`);
  } else {
    block = `${block}${eol}last_updated: ${today}`;
  }
  return match[1] + block + content.slice(match[0].length - match[3].length);
};

// A target with a scheme (`https:`, `mailto:`), a leading `/` or only a `#fragment` does not depend on
// the doc's directory; every other link target does.
const isDirRelativeTarget = (target: string): boolean =>
  target !== '' && !target.startsWith('#') && !target.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(target);

/** Re-expresses `target`, relative to `fromDir`, relative to `toDir` (repo-relative POSIX dirs), keeping any `#`/`?` suffix. */
const rebaseLinkTarget = (target: string, fromDir: string, toDir: string): string => {
  if (!isDirRelativeTarget(target)) return target;
  const cut = target.search(/[#?]/);
  const file = cut === -1 ? target : target.slice(0, cut);
  const suffix = cut === -1 ? '' : target.slice(cut);
  if (file === '') return target;
  return path.posix.relative(toDir, path.posix.join(fromDir, file)) + suffix;
};

// `<target>` may hold spaces; a bare target ends at whitespace (or `)` inline).
const rebaseMaybeAngled = (raw: string, fromDir: string, toDir: string): string =>
  raw.startsWith('<') && raw.endsWith('>') ? `<${rebaseLinkTarget(raw.slice(1, -1), fromDir, toDir)}>` : rebaseLinkTarget(raw, fromDir, toDir);

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const LINK_DEF_RE = /^( {0,3}\[(?!\^)[^\]]+\]:[ \t]*)(<[^>]*>|\S+)(.*)$/;
const INLINE_TARGET_RE = /(\]\([ \t]*)(<[^>]*>|[^\s)]+)/g;

/**
 * The archive move puts a doc one directory deeper, so its body's directory-relative links
 * (inline `](t)`, images, and `[id]: t` definitions) are rebased to resolve to the same files.
 * Frontmatter paths are repo-rooted, and fenced code, inline code spans and `[^n]:` footnotes are
 * literal, so none is touched. Raw HTML `src`/`href` attributes are not rebased.
 */
const rebaseBodyLinks = (content: string, fromRel: string, toRel: string): string => {
  const fromDir = path.posix.dirname(fromRel);
  const toDir = path.posix.dirname(toRel);
  const match = FRONTMATTER_RE.exec(content);
  const head = match ? match[0] : '';
  let fence: string | null = null;
  const rebaseLine = (line: string): string => {
    const opener = line.match(FENCE_RE)?.[1];
    if (fence !== null) {
      if (opener && opener[0] === fence[0] && opener.length >= fence.length && line.trim() === opener) fence = null;
      return line;
    }
    if (opener) {
      fence = opener;
      return line;
    }
    const def = line.match(LINK_DEF_RE);
    if (def) return `${def[1]}${rebaseMaybeAngled(def[2], fromDir, toDir)}${def[3]}`;
    // Odd segments of the split are inline code spans, left literal.
    return line
      .split(/(`+[^`]*`+)/)
      .map((part, i) => (i % 2 === 1 ? part : part.replace(INLINE_TARGET_RE, (_, open: string, target: string) => `${open}${rebaseMaybeAngled(target, fromDir, toDir)}`)))
      .join('');
  };
  const body = content
    .slice(head.length)
    .split('\n')
    .map((line) => (line.endsWith('\r') ? `${rebaseLine(line.slice(0, -1))}\r` : rebaseLine(line)))
    .join('\n');
  return head + body;
};

const rewriteSupersedesAndRelated = (content: string, rewrites: Map<string, string>): string => {
  if (rewrites.size === 0) return content;
  const match = FRONTMATTER_RE.exec(content);
  if (!match) return content;
  const eol = match[1].endsWith('\r\n') ? '\r\n' : '\n';
  const lines = match[2].split(/\r?\n/);
  let inRelatedList = false;

  const updated = lines.map((line) => {
    const supMatch = line.match(/^(supersedes:[ \t]*)(.+)$/);
    if (supMatch) {
      inRelatedList = false;
      return `${supMatch[1]}${rewriteToken(supMatch[2], rewrites)}`;
    }
    const relInline = line.match(/^(related:[ \t]*\[)(.*)(\][ \t]*)$/);
    if (relInline) {
      inRelatedList = false;
      const items = relInline[2].split(',').map((item) => rewriteToken(item, rewrites));
      return `${relInline[1]}${items.join(',')}${relInline[3]}`;
    }
    if (/^related:[ \t]*$/.test(line)) {
      inRelatedList = true;
      return line;
    }
    const relScalar = line.match(/^(related:[ \t]*)(.+)$/);
    if (relScalar) {
      inRelatedList = false;
      return `${relScalar[1]}${rewriteToken(relScalar[2], rewrites)}`;
    }
    if (inRelatedList) {
      const listItem = line.match(/^([ \t]+-[ \t]*)(.+)$/);
      if (listItem) return `${listItem[1]}${rewriteToken(listItem[2], rewrites)}`;
      inRelatedList = false;
    }
    return line;
  });

  const newBlock = updated.join(eol);
  if (newBlock === match[2]) return content;
  return match[1] + newBlock + content.slice(match[0].length - match[3].length);
};

/**
 * Applies a previously computed `ArchivePlan`: moves archivable docs to `documentation/_archive/`,
 * sets `status: archived` and `last_updated`, rebases each moved doc's relative body links
 * (`rebaseBodyLinks`), rewrites `supersedes:`/`related:` references outside `decisions/**`, and updates `documentation/INDEX.md` when regenerable (else emits `index_deltas`).
 */
export const applyArchive = (
  repoRoot: string,
  plan: ArchivePlan,
  now: Date = new Date(),
): ArchiveOutcome => {
  const docsDir = path.join(repoRoot, 'documentation');
  const rule = resolveDocContract(repoRoot).contract.archive;
  const today = now.toISOString().slice(0, 10);
  const movedItems: ArchivableDoc[] = [];
  const skipped = [...plan.skipped];

  for (const item of plan.archivable) {
    if (isExcludedDocPath(item.path, rule)) {
      skipped.push({ path: item.path, reason: 'excluded path cannot be archived' });
      continue;
    }
    const fromAbs = path.join(repoRoot, item.from);
    const toAbs = path.join(repoRoot, item.to);
    if (!fs.existsSync(fromAbs)) {
      skipped.push({ path: item.path, reason: `source missing: ${item.from}` });
      continue;
    }
    if (fs.existsSync(toAbs)) {
      skipped.push({ path: item.path, reason: `destination already exists: ${item.to}` });
      continue;
    }

    const updated = rebaseBodyLinks(rewriteArchivedMetadata(fs.readFileSync(fromAbs, 'utf-8'), today), item.from, item.to);
    fs.mkdirSync(path.dirname(toAbs), { recursive: true });
    fs.writeFileSync(toAbs, updated, 'utf-8');
    fs.unlinkSync(fromAbs);
    movedItems.push(item);
  }

  if (movedItems.length === 0) {
    return {
      archivable: plan.archivable,
      skipped,
      moved: [],
      index_regenerated: false,
      index_deltas: [],
    };
  }

  const rewrites = new Map<string, string>();
  for (const item of movedItems) {
    rewrites.set(item.from, item.to);
    rewrites.set(item.path, `${rule.segment}/${item.path}`);
  }

  for (const abs of walkMdFilesAbs(docsDir)) {
    const relPath = toPosix(path.relative(docsDir, abs));
    if (relPath.startsWith('decisions/')) continue;
    const raw = fs.readFileSync(abs, 'utf-8');
    const rewritten = rewriteSupersedesAndRelated(raw, rewrites);
    if (rewritten !== raw) fs.writeFileSync(abs, rewritten, 'utf-8');
  }

  const itemsByIndex = new Map<string, ArchivableDoc[]>();
  for (const item of movedItems) {
    const sub = subfolderIndexForRelPath(docsDir, item.path);
    const key = sub ? sub.repoPath : ROOT_DOC_INDEX_PATH;
    itemsByIndex.set(key, [...(itemsByIndex.get(key) ?? []), item]);
  }

  let indexRegenerated = false;
  const indexDeltas: IndexDelta[] = [];

  for (const [indexRepoPath, group] of itemsByIndex) {
    const indexAbs = path.join(repoRoot, indexRepoPath);
    if (!fs.existsSync(indexAbs)) continue;
    const existingIndex = fs.readFileSync(indexAbs, 'utf-8');
    if (isRegenerableRootIndex(existingIndex)) {
      const sub = subfolderIndexSpecByRepoPath(indexRepoPath);
      const rendered = sub
        ? renderSubfolderIndexFile(existingIndex, docsDir, sub, rule)
        : renderRootIndexFile(existingIndex, docsDir, rule);
      fs.writeFileSync(indexAbs, rendered, 'utf-8');
      indexRegenerated = true;
    } else {
      indexDeltas.push(
        ...group.map((item): IndexDelta => ({
          action: 'remove',
          path: item.path,
          from: item.from,
          to: item.to,
        })),
      );
    }
  }

  return {
    archivable: plan.archivable,
    skipped,
    moved: movedItems.map((item) => item.path),
    index_regenerated: indexRegenerated,
    index_deltas: indexDeltas,
  };
};
