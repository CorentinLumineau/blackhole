import * as fs from 'fs';
import * as path from 'path';
import { expandIncludes, parseFrontmatterFields, parseMdFrontmatter } from '../build/content.ts';
import { expandVcodeTableKey, readComposedAgentDoc } from '../check-common.ts';
import { markdownHeadings, sectionEnd } from '../markdown-headings.ts';
import { VCODES_PATH } from './enforcement-inventory.ts';
import { fileSha256, sha256Text } from './fixture-spec.ts';
import { FixtureError } from './types.ts';

export const INLINED_AUDITS_DIR = 'src/references/audits';
export const ONDEMAND_AUDITS_DIR = 'src/references/audit-modules';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

export interface AuditModuleMeta {
  relPath: string;
  vcodes: string[];
  section?: string;
}

/**
 * Per-run cache shared across `buildEntry` calls within a single `buildLock` or `checkLock`
 * invocation for one `repoRoot`.
 */
export interface LockBuildCache {
  vcodeLines?: Map<string, string>;
  auditModules?: AuditModuleMeta[];
  composedAgents: Map<string, string>;
  fileHashes: Map<string, string>;
  resolvedGlobs?: Map<string, string[]>;
}

export function createLockBuildCache(): LockBuildCache {
  return {
    composedAgents: new Map(),
    fileHashes: new Map(),
    resolvedGlobs: new Map(),
  };
}

export function hashFile(absPath: string, cache?: LockBuildCache): string {
  if (!cache) return fileSha256(absPath);
  const key = path.resolve(absPath);
  const hit = cache.fileHashes.get(key);
  if (hit !== undefined) return hit;
  const digest = fileSha256(absPath);
  cache.fileHashes.set(key, digest);
  return digest;
}

export function composeAgentDoc(repoRoot: string, rel: string, cache?: LockBuildCache): string {
  const hit = cache?.composedAgents.get(rel);
  if (hit !== undefined) return hit;
  let composed: string;
  if (path.resolve(repoRoot) === REPO_ROOT) {
    composed = readComposedAgentDoc(rel);
  } else {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      throw new FixtureError(`agent doc "${rel}" does not exist under ${repoRoot}`);
    }
    composed = expandIncludes(fs.readFileSync(abs, 'utf-8'), abs);
  }
  cache?.composedAgents.set(rel, composed);
  return composed;
}

export function readVcodeRowLines(repoRoot: string, cache?: LockBuildCache): Map<string, string> {
  if (cache?.vcodeLines) return cache.vcodeLines;
  const abs = path.join(repoRoot, VCODES_PATH);
  if (!fs.existsSync(abs)) {
    throw new FixtureError(`V-code table "${VCODES_PATH}" is missing`);
  }
  const raw = fs.readFileSync(abs);
  if (cache) {
    cache.fileHashes.set(path.resolve(abs), sha256Text(raw));
  }
  const map = new Map<string, string>();
  for (const line of raw.toString('utf-8').split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 6) continue;
    const code = cells[1];
    if (code.startsWith('V-')) map.set(code, line.trim());
  }
  if (cache) cache.vcodeLines = map;
  return map;
}

export function scanAuditModules(repoRoot: string, cache?: LockBuildCache): AuditModuleMeta[] {
  if (cache?.auditModules) return cache.auditModules;
  const modules: AuditModuleMeta[] = [];
  for (const dirRel of [INLINED_AUDITS_DIR, ONDEMAND_AUDITS_DIR]) {
    const absDir = path.join(repoRoot, dirRel);
    if (!fs.existsSync(absDir)) continue;
    for (const file of fs.readdirSync(absDir).filter((f) => f.endsWith('.md')).sort()) {
      const relPath = `${dirRel}/${file}`;
      const absFile = path.join(absDir, file);
      const raw = fs.readFileSync(absFile);
      if (cache) {
        cache.fileHashes.set(path.resolve(absFile), sha256Text(raw));
      }
      const content = raw.toString('utf-8');
      const fields = parseFrontmatterFields(parseMdFrontmatter(content).frontmatter);
      const rawVcodes = fields.vcodes ?? '';
      const vcodes = rawVcodes
        .replace(/^\[/, '')
        .replace(/\]$/, '')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      modules.push({ relPath, vcodes, section: fields.section });
    }
  }
  if (cache) cache.auditModules = modules;
  return modules;
}

export function owningModulesForRow(rowId: string, modules: AuditModuleMeta[]): AuditModuleMeta[] {
  const expanded = new Set(expandVcodeTableKey(rowId));
  expanded.add(rowId);
  return modules.filter((m) => m.vcodes.some((c) => expanded.has(c)));
}

/**
 * Extracts only the `###` sections from composed `reviewer.md` that correspond to the fixture's
 * declared V-codes or owning audit modules. Editing an unrelated audit module or unrelated
 * `###` section leaves this scoped hash unchanged, while editing the rule's own section or
 * stub invalidates this fixture.
 */
export function extractScopedComposedSections(
  composedReviewer: string,
  rowIds: string[],
  owningModules: AuditModuleMeta[],
): string {
  const lines = composedReviewer.split('\n');
  const headings = markdownHeadings(lines);
  const tokens = new Set<string>();
  for (const id of rowIds) {
    tokens.add(id);
    for (const code of expandVcodeTableKey(id)) tokens.add(code);
  }
  const sectionTitles = new Set(owningModules.map((m) => m.section).filter((s): s is string => Boolean(s)));

  const matched: string[] = [];
  for (const h of headings) {
    if (h.level !== 3) continue;
    const end = sectionEnd(headings, h, lines.length);
    const body = lines.slice(h.line, end).join('\n');
    const cleanHeading = h.text.replace(/`/g, '').trim();
    const hitsTitle = [...sectionTitles].some((t) => cleanHeading === t || cleanHeading.startsWith(t));
    const hitsCode = [...tokens].some((code) => body.includes(code));
    if (hitsTitle || hitsCode) {
      matched.push(body);
    }
  }
  return matched.join('\n---\n');
}

export function resolveGlob(repoRoot: string, glob: string, cache?: LockBuildCache): string[] {
  const hit = cache?.resolvedGlobs?.get(glob);
  if (hit !== undefined) return hit;
  let resolved: string[];
  if (!glob.includes('*')) {
    resolved = fs.existsSync(path.join(repoRoot, glob)) ? [glob] : [];
  } else {
    const slash = glob.lastIndexOf('/');
    const dir = glob.slice(0, slash);
    const base = glob.slice(slash + 1);
    const re = new RegExp(
      `^${base
        .split('*')
        .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*')}$`,
    );
    const abs = path.join(repoRoot, dir);
    if (!fs.existsSync(abs)) {
      resolved = [];
    } else {
      resolved = fs
        .readdirSync(abs)
        .filter((n) => re.test(n) && fs.statSync(path.join(abs, n)).isFile())
        .sort()
        .map((n) => `${dir}/${n}`);
    }
  }
  if (cache) {
    (cache.resolvedGlobs ??= new Map()).set(glob, resolved);
  }
  return resolved;
}
