import * as fs from 'fs';
import * as path from 'path';
import { deriveConcernSlug, planTargetPath } from './concern-slug.ts';
import { walkMdFilesAbs } from './check-common.ts';
import { resolveDocContract } from './doc-contract.ts';
import { docIndexRow, isArchivedDocPath } from './doc-index-generate.ts';

// Deterministic, read-only lookup of documentation related to an issue title. Advisory by
// contract: the planner decides what to cite, nothing here blocks or applies anything, and the
// result carries paths and scores only (no corpus prose reaches the caller).

export const RELATED_MIN_SCORE = 0.3;
export const DUPLICATE_MIN_JACCARD = 0.6;
export const DEFAULT_RELATED_LIMIT = 5;

/** Folders under `documentation/` searched; a new corpus folder is a one-line addition. */
export const CORPUS_FOLDERS = ['decisions', 'plans', 'audits', 'brainstorms', 'investigations'];

const SKIPPED_STATUSES = new Set(['deprecated', 'superseded']);
const STOPWORDS = new Set(['the', 'and', 'for', 'not', 'but', 'with', 'from', 'into', 'its', 'are', 'was', 'that', 'this', 'does']);

const normalizeToken = (raw: string): string => {
  const t = raw.toLowerCase();
  return t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t;
};

const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t))
    .map(normalizeToken);

const unique = (tokens: string[]): string[] => [...new Set(tokens)];

/** Normalized, deduplicated search tokens derived from an issue title via its concern slug. */
export const queryTokens = (title: string, issue: number): string[] =>
  unique(tokenize(deriveConcernSlug(title, issue)));

const stemTokens = (relPath: string): string[] => {
  const stem = path.posix
    .basename(relPath, '.md')
    .replace(/^ADR-\d+-/i, '')
    .replace(/^plan-/, '');
  return unique(tokenize(stem));
};

export type RelatedDoc = { path: string; type: string; status: string; score: number; matched: string[] };
export type RelatedResult = {
  advisory: true;
  corpus_size: number;
  query_tokens: string[];
  related: RelatedDoc[];
  duplicate_plan: { path: string; jaccard: number } | null;
};

export type FindRelatedInput = { repoRoot: string; title: string; issue: number; limit?: number };

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Advisory lookup: ranked related docs plus an optional duplicate-plan signal; read-only, paths and scores only. */
export const findRelatedDocs = ({ repoRoot, title, issue, limit = DEFAULT_RELATED_LIMIT }: FindRelatedInput): RelatedResult => {
  const query = queryTokens(title, issue);
  const docsDir = path.join(repoRoot, 'documentation');
  const ownPlanPath = planTargetPath(title, issue);
  const archiveRule = resolveDocContract(repoRoot).contract.archive;

  const related: RelatedDoc[] = [];
  let duplicate: { path: string; jaccard: number } | null = null;
  let corpusSize = 0;

  for (const abs of walkMdFilesAbs(docsDir)) {
    const rel = path.relative(docsDir, abs).split(path.sep).join('/');
    const folder = rel.split('/')[0];
    if (!CORPUS_FOLDERS.includes(folder) || rel === 'INDEX.md' || rel.endsWith('/INDEX.md') || isArchivedDocPath(rel, archiveRule)) continue;
    const row = docIndexRow(rel, fs.readFileSync(abs, 'utf-8'));
    if (SKIPPED_STATUSES.has(row.status)) continue;
    corpusSize++;

    const docPath = `documentation/${rel}`;
    const stem = new Set(stemTokens(rel));
    const summary = new Set(tokenize(row.summary));
    const matched = query.filter((t) => stem.has(t) || summary.has(t));
    const weight = query.reduce((sum, t) => sum + (stem.has(t) ? 2 : summary.has(t) ? 1 : 0), 0);
    const score = query.length ? round(weight / (2 * query.length)) : 0;
    if (docPath !== ownPlanPath && score >= RELATED_MIN_SCORE) related.push({ path: docPath, type: row.type, status: row.status, score, matched });

    if (folder === 'plans' && docPath !== ownPlanPath && query.length) {
      const shared = query.filter((t) => stem.has(t)).length;
      const jaccard = round(shared / (query.length + stem.size - shared));
      const better = !duplicate || jaccard > duplicate.jaccard || (jaccard === duplicate.jaccard && docPath < duplicate.path);
      if (jaccard >= DUPLICATE_MIN_JACCARD && better) duplicate = { path: docPath, jaccard };
    }
  }

  related.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { advisory: true, corpus_size: corpusSize, query_tokens: query, related: related.slice(0, limit), duplicate_plan: duplicate };
};
