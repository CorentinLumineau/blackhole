import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  DUPLICATE_MIN_JACCARD,
  RELATED_MIN_SCORE,
  findRelatedDocs,
  tokenizeQuery,
} from './doc-related.ts';
import { planTargetPath } from './concern-slug.ts';
import { makeTempDir } from './fs.ts';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const makeRepo = (): string => {
  const dir = makeTempDir('doc-related-');
  tempDirs.push(dir);
  return dir;
};

const writeDoc = (
  repoRoot: string,
  relToDocs: string,
  fields: Record<string, string>,
  body = '# Fixture\n',
): void => {
  const abs = path.join(repoRoot, 'documentation', relToDocs);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const fm = Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  fs.writeFileSync(abs, `---\n${fm}\n---\n\n${body}`);
};

describe('tokenizeQuery', () => {
  test('strips size/priority prefixes, drops short/stopword tokens, and trims plural-s only above length 4', () => {
    expect(tokenizeQuery('[size:m] [priority:p1] Add checks for docs and plans in the router', 42)).toEqual([
      'add',
      'check',
      'docs',
      'plan',
      'router',
    ]);
  });

  test('preserves tokens ending in ss or us such as status and corpus', () => {
    expect(tokenizeQuery('doc corpus status lifecycle', 7)).toEqual([
      'doc',
      'corpus',
      'status',
      'lifecycle',
    ]);
  });

  test('deduplicates repeated normalized tokens while keeping order', () => {
    expect(tokenizeQuery('plan planning plans plan', 9)).toEqual(['plan', 'planning']);
  });
});

describe('findRelatedDocs', () => {
  test('missing documentation/ dir returns empty advisory result', () => {
    const repoRoot = makeRepo();
    const result = findRelatedDocs({ title: 'Add cache guard', issue: 10, repoRoot });
    expect(result).toEqual({
      advisory: true,
      corpus_size: 0,
      query_tokens: ['add', 'cache', 'guard'],
      related: [],
      duplicate_plan: null,
    });
  });

  test('weights filename stem hits at 2 and summary-only hits at 1', () => {
    const repoRoot = makeRepo();
    // Query tokens: ['alpha', 'beta'] -> max denominator = 2 * 2 = 4.
    // Stem-only match on 'alpha': weight 2 => 2 / 4 = 0.5.
    writeDoc(repoRoot, 'audits/alpha-guide.md', {
      type: 'audit',
      status: 'current',
      summary: JSON.stringify('Unrelated prose'),
    });
    // Summary-only match on both 'alpha' and 'beta': weight 1 + 1 = 2 => 2 / 4 = 0.5.
    writeDoc(repoRoot, 'decisions/ADR-005-unrelated.md', {
      type: 'adr',
      status: 'accepted',
      summary: JSON.stringify('Covers alpha and beta behavior'),
    });
    // Stem hit on 'alpha' (2) + summary hit on 'beta' (1): 3 / 4 = 0.75.
    writeDoc(repoRoot, 'plans/plan-alpha-notes.md', {
      type: 'plan',
      status: 'current',
      summary: JSON.stringify('Includes beta detail'),
    });

    const result = findRelatedDocs({ title: 'alpha beta', repoRoot });
    expect(result.advisory).toBe(true);
    expect(result.corpus_size).toBe(3);
    expect(result.related).toEqual([
      {
        path: 'documentation/plans/plan-alpha-notes.md',
        type: 'plan',
        status: 'current',
        score: 0.75,
        matched: ['alpha', 'beta'],
      },
      {
        path: 'documentation/audits/alpha-guide.md',
        type: 'audit',
        status: 'current',
        score: 0.5,
        matched: ['alpha'],
      },
      {
        path: 'documentation/decisions/ADR-005-unrelated.md',
        type: 'adr',
        status: 'accepted',
        score: 0.5,
        matched: ['alpha', 'beta'],
      },
    ]);
  });

  test('applies RELATED_MIN_SCORE boundary inclusively and excludes docs below threshold', () => {
    expect(RELATED_MIN_SCORE).toBe(0.3);
    const repoRoot = makeRepo();
    // 5 query tokens -> denominator = 10.
    // 1 stem (2) + 1 summary (1) = 3/10 = 0.3 -> included.
    writeDoc(repoRoot, 'audits/one-only.md', {
      type: 'audit',
      status: 'current',
      summary: JSON.stringify('Mentions two here'),
    });
    // 1 stem (2) = 2/10 = 0.2 -> excluded.
    writeDoc(repoRoot, 'audits/one-miss.md', {
      type: 'audit',
      status: 'current',
      summary: JSON.stringify('Nothing else'),
    });

    const result = findRelatedDocs({ title: 'one two three four five', repoRoot });
    expect(result.related.map((r) => r.path)).toEqual(['documentation/audits/one-only.md']);
    expect(result.related[0]?.score).toBe(0.3);
  });

  test('breaks score ties by path byte order and respects limit', () => {
    const repoRoot = makeRepo();
    for (const rel of [
      'plans/plan-zeta-cache.md',
      'audits/alpha-cache.md',
      'decisions/ADR-001-cache.md',
      'investigations/beta-cache.md',
    ]) {
      writeDoc(repoRoot, rel, {
        type: 'audit',
        status: 'current',
        summary: JSON.stringify('Cache details'),
      });
    }

    const result = findRelatedDocs({ title: 'cache', repoRoot, limit: 2 });
    expect(result.related.map((r) => r.path)).toEqual([
      'documentation/audits/alpha-cache.md',
      'documentation/decisions/ADR-001-cache.md',
    ]);
  });

  test('excludes INDEX.md and skips deprecated or superseded docs', () => {
    const repoRoot = makeRepo();
    writeDoc(repoRoot, 'INDEX.md', {
      type: 'reference',
      status: 'current',
      summary: JSON.stringify('cache index'),
    });
    writeDoc(repoRoot, 'decisions/INDEX.md', {
      type: 'reference',
      status: 'current',
      summary: JSON.stringify('cache decisions index'),
    });
    writeDoc(repoRoot, 'audits/cache-old.md', {
      type: 'audit',
      status: 'deprecated',
      summary: JSON.stringify('old cache'),
    });
    writeDoc(repoRoot, 'decisions/ADR-002-cache-old.md', {
      type: 'adr',
      status: 'superseded',
      summary: JSON.stringify('superseded cache'),
    });
    writeDoc(repoRoot, 'decisions/ADR-003-cache-live.md', {
      type: 'adr',
      status: 'accepted',
      summary: JSON.stringify('live cache'),
    });

    const result = findRelatedDocs({ title: 'cache', repoRoot });
    expect(result.corpus_size).toBe(1);
    expect(result.related.map((r) => r.path)).toEqual(['documentation/decisions/ADR-003-cache-live.md']);
  });

  test('detects plan-only duplicate at DUPLICATE_MIN_JACCARD boundary and ignores non-plan docs', () => {
    expect(DUPLICATE_MIN_JACCARD).toBe(0.6);
    const repoRoot = makeRepo();
    // Query: ['cache', 'guard', 'retry'] (size 3).
    // Non-plan exact stem match should NOT trigger duplicate_plan.
    writeDoc(repoRoot, 'audits/cache-guard-retry.md', {
      type: 'audit',
      status: 'current',
      summary: JSON.stringify('Audit'),
    });
    // Plan with stem ['cache', 'guard', 'retry', 'extra', 'other']: intersection 3, union 5 => 3/5 = 0.6.
    writeDoc(repoRoot, 'plans/plan-cache-guard-retry-extra-other.md', {
      type: 'plan',
      status: 'current',
      summary: JSON.stringify('Plan'),
    });
    // Plan below boundary: ['cache', 'guard', 'extra', 'other'] -> intersection 2, union 5 => 0.4.
    writeDoc(repoRoot, 'plans/plan-cache-guard-extra-other.md', {
      type: 'plan',
      status: 'current',
      summary: JSON.stringify('Smaller overlap'),
    });

    const result = findRelatedDocs({ title: 'cache guard retry', repoRoot });
    expect(result.duplicate_plan).toEqual({
      path: 'documentation/plans/plan-cache-guard-retry-extra-other.md',
      jaccard: 0.6,
    });
  });

  test('excludes own planTargetPath when issue is provided', () => {
    const repoRoot = makeRepo();
    const title = 'Add cache guard';
    const issue = 512;
    const ownRel = path.relative('documentation', planTargetPath(title, issue));
    writeDoc(repoRoot, ownRel, {
      type: 'plan',
      status: 'current',
      summary: JSON.stringify('Own plan'),
    });

    const result = findRelatedDocs({ title, issue, repoRoot });
    expect(result.duplicate_plan).toBeNull();
  });

  test('matches truncated-slug plan names via Jaccard and summary scoring', () => {
    const repoRoot = makeRepo();
    const title = 'docs-lifecycle: Blackhole writes the doc corpus but does not read it back as planning input';
    writeDoc(
      repoRoot,
      'plans/plan-docs-lifecycle-blackhole-writes-the-doc-corpus-but-does-not-read-it-back-as-plan.md',
      {
        type: 'plan',
        status: 'current',
        summary: JSON.stringify('Advisory documentation read-back for planner'),
      },
    );

    const result = findRelatedDocs({ title, repoRoot });
    expect(result.duplicate_plan).not.toBeNull();
    expect(result.duplicate_plan!.jaccard).toBeGreaterThanOrEqual(DUPLICATE_MIN_JACCARD);
    expect(result.related[0]?.path).toBe(
      'documentation/plans/plan-docs-lifecycle-blackhole-writes-the-doc-corpus-but-does-not-read-it-back-as-plan.md',
    );
  });
});
