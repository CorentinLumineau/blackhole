import * as fs from 'fs';
import * as path from 'path';
import { byPathByteOrder, walkMdFilesAbs, type RootIndexRow } from './check-common.ts';
import { deriveConcernSlug, planTargetPath } from './concern-slug.ts';
import { docIndexRow } from './doc-index-generate.ts';

/** Minimum normalized relevance score required for a doc to appear in `related`. */
export const RELATED_MIN_SCORE = 0.3;

/** Minimum stem Jaccard similarity required to flag a plan under `duplicate_plan`. */
export const DUPLICATE_MIN_JACCARD = 0.6;

/** Documentation subfolders scanned for related prior art. */
export const CORPUS_FOLDERS = ['decisions', 'plans', 'audits', 'brainstorms', 'investigations'] as const;

const DEFAULT_LIMIT = 5;
const SKIPPED_STATUSES = new Set(['deprecated', 'superseded']);
const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'that',
  'this',
  'not',
  'but',
  'are',
  'was',
  'were',
  'has',
  'have',
  'had',
  'does',
  'did',
  'can',
  'will',
  'use',
  'using',
  'via',
  'per',
  'all',
  'any',
  'its',
  'our',
  'out',
  'when',
  'where',
  'why',
  'how',
  'already',
]);

/** Single related-documentation hit returned by `findRelatedDocs`. */
export type RelatedDocHit = {
  path: string;
  type: string;
  status: string;
  score: number;
  matched: string[];
};

/** Candidate duplicate plan hit returned by `findRelatedDocs`. */
export type DuplicatePlanHit = {
  path: string;
  jaccard: number;
};

/** Advisory output emitted by `findRelatedDocs` and `scripts/doc-related.ts`. */
export type DocRelatedResult = {
  advisory: true;
  corpus_size: number;
  query_tokens: string[];
  related: RelatedDocHit[];
  duplicate_plan: DuplicatePlanHit | null;
};

/** Options accepted by `findRelatedDocs`. */
export type FindRelatedDocsOptions = {
  title: string;
  issue?: number;
  repoRoot: string;
  limit?: number;
};

const normalizeTokens = (rawTokens: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawTokens) {
    const lower = raw.toLowerCase();
    if (lower.length < 3 || STOPWORDS.has(lower)) continue;
    const trimmed =
      lower.length > 4 && lower.endsWith('s') && !lower.endsWith('ss') && !lower.endsWith('us')
        ? lower.slice(0, -1)
        : lower;
    if (trimmed.length < 3 || STOPWORDS.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
};

/** Derives normalized, deduplicated query tokens from an issue title and optional number. */
export const tokenizeQuery = (title: string, issue = 0): string[] =>
  normalizeTokens(deriveConcernSlug(title, issue).split('-'));

const tokenizeStem = (relToDocs: string): Set<string> => {
  const stem = path.posix
    .basename(relToDocs, '.md')
    .replace(/^plan-/i, '')
    .replace(/^ADR-\d+-/i, '');
  return new Set(normalizeTokens(stem.split(/[^a-z0-9]+/)));
};

const tokenizeSummary = (summary: string): Set<string> =>
  new Set(normalizeTokens(summary.toLowerCase().split(/[^a-z0-9]+/)));

const roundScore = (value: number): number => Math.round(value * 10000) / 10000;

type CorpusEntry = {
  repoRelPath: string;
  row: RootIndexRow;
  stemTokens: Set<string>;
  summaryTokens: Set<string>;
};

const loadCorpus = (docsDir: string): CorpusEntry[] => {
  if (!fs.existsSync(docsDir)) return [];
  const entries: CorpusEntry[] = [];
  for (const folder of CORPUS_FOLDERS) {
    const folderAbs = path.join(docsDir, folder);
    if (!fs.existsSync(folderAbs)) continue;
    for (const abs of walkMdFilesAbs(folderAbs)) {
      const relToDocs = path.relative(docsDir, abs).split(path.sep).join('/');
      if (path.posix.basename(relToDocs) === 'INDEX.md') continue;
      const row = docIndexRow(relToDocs, fs.readFileSync(abs, 'utf-8'));
      if (SKIPPED_STATUSES.has(row.status.toLowerCase())) continue;
      entries.push({
        repoRelPath: `documentation/${relToDocs}`,
        row,
        stemTokens: tokenizeStem(relToDocs),
        summaryTokens: tokenizeSummary(row.summary),
      });
    }
  }
  return entries;
};

const computeJaccard = (queryTokens: string[], stemTokens: Set<string>): number => {
  let intersection = 0;
  for (const token of queryTokens) {
    if (stemTokens.has(token)) intersection++;
  }
  const union = queryTokens.length + stemTokens.size - intersection;
  return union === 0 ? 0 : intersection / union;
};

/** Scores eligible documentation files under `repoRoot` against an issue title, advisorily. */
export const findRelatedDocs = (opts: FindRelatedDocsOptions): DocRelatedResult => {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const queryTokens = tokenizeQuery(opts.title, opts.issue ?? 0);
  const docsDir = path.join(opts.repoRoot, 'documentation');
  const corpus = loadCorpus(docsDir);

  if (corpus.length === 0 || queryTokens.length === 0 || limit <= 0) {
    return {
      advisory: true,
      corpus_size: corpus.length,
      query_tokens: queryTokens,
      related: [],
      duplicate_plan: null,
    };
  }

  const scored: { hit: RelatedDocHit; row: RootIndexRow }[] = [];
  const duplicates: { hit: DuplicatePlanHit; row: RootIndexRow }[] = [];
  const ownPlanPath = opts.issue !== undefined ? planTargetPath(opts.title, opts.issue) : null;

  for (const entry of corpus) {
    let weightedSum = 0;
    const matched: string[] = [];
    for (const token of queryTokens) {
      if (entry.stemTokens.has(token)) {
        weightedSum += 2;
        matched.push(token);
      } else if (entry.summaryTokens.has(token)) {
        weightedSum += 1;
        matched.push(token);
      }
    }
    const rawScore = weightedSum / (2 * queryTokens.length);
    if (rawScore >= RELATED_MIN_SCORE) {
      scored.push({
        row: entry.row,
        hit: {
          path: entry.repoRelPath,
          type: entry.row.type,
          status: entry.row.status,
          score: roundScore(rawScore),
          matched,
        },
      });
    }

    if (entry.repoRelPath.startsWith('documentation/plans/') && entry.repoRelPath !== ownPlanPath) {
      const jaccard = computeJaccard(queryTokens, entry.stemTokens);
      if (jaccard >= DUPLICATE_MIN_JACCARD) {
        duplicates.push({
          row: entry.row,
          hit: { path: entry.repoRelPath, jaccard: roundScore(jaccard) },
        });
      }
    }
  }

  scored.sort((a, b) => b.hit.score - a.hit.score || byPathByteOrder(a.row, b.row));
  duplicates.sort((a, b) => b.hit.jaccard - a.hit.jaccard || byPathByteOrder(a.row, b.row));

  return {
    advisory: true,
    corpus_size: corpus.length,
    query_tokens: queryTokens,
    related: scored.slice(0, limit).map((item) => item.hit),
    duplicate_plan: duplicates[0]?.hit ?? null,
  };
};
