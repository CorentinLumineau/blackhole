import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  DUPLICATE_MIN_JACCARD,
  RELATED_MIN_SCORE,
  findRelatedDocs,
  queryTokens,
} from './doc-related.ts';
import { withTempDir } from './test-fixtures.ts';

const writeDoc = (root: string, rel: string, summary: string, status = 'current'): void => {
  const abs = path.join(root, 'documentation', rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(
    abs,
    `---\ntype: plan\nsummary: ${JSON.stringify(summary)}\nstatus: ${status}\nreview_trigger: "on release"\n---\n\n# H\n`,
  );
};

describe('queryTokens', () => {
  test('strips label prefixes, stopwords, short tokens, trims plurals, dedupes', () => {
    expect(queryTokens('[size:s] Planner reads the documentation docs and plans', 1)).toEqual([
      'planner',
      'read',
      'documentation',
      'docs',
      'plan',
    ]);
  });
});

describe('findRelatedDocs', () => {
  test('filename match weighs 2, summary-only match weighs 1, exact scores', () => {
    withTempDir('doc-related-', (root) => {
      writeDoc(root, 'audits/analysis-widget-cache.md', 'unrelated prose');
      writeDoc(root, 'audits/other.md', 'widget cache details');
      const r = findRelatedDocs({ repoRoot: root, title: 'widget cache', issue: 5, limit: 5 });
      const byPath = Object.fromEntries(r.related.map((d) => [d.path, d.score]));
      expect(byPath['documentation/audits/analysis-widget-cache.md']).toBe(1);
      expect(byPath['documentation/audits/other.md']).toBe(0.5);
      expect(r.corpus_size).toBe(2);
      expect(r.advisory).toBe(true);
    });
  });

  test('score below RELATED_MIN_SCORE is dropped, at the boundary is kept', () => {
    expect(RELATED_MIN_SCORE).toBe(0.3);
    withTempDir('doc-related-', (root) => {
      // 5 query tokens: 3 summary-only hits => 3/10 = 0.3 (kept, boundary); 2 hits => 0.2 (dropped)
      writeDoc(root, 'audits/a.md', 'alpha bravo');
      writeDoc(root, 'audits/b.md', 'alpha bravo charlie');
      const r = findRelatedDocs({ repoRoot: root, title: 'alpha bravo charlie delta echo', issue: 1, limit: 5 });
      expect(r.related.map((d) => d.path)).toEqual(['documentation/audits/b.md']);
      expect(r.related[0].score).toBe(0.3);
    });
  });

  test('ties break by path byte order and limit caps the list', () => {
    withTempDir('doc-related-', (root) => {
      writeDoc(root, 'audits/zeta.md', 'widget');
      writeDoc(root, 'audits/alpha.md', 'widget');
      writeDoc(root, 'audits/mid.md', 'widget');
      const r = findRelatedDocs({ repoRoot: root, title: 'widget', issue: 1, limit: 2 });
      expect(r.related.map((d) => d.path)).toEqual([
        'documentation/audits/alpha.md',
        'documentation/audits/mid.md',
      ]);
    });
  });

  test('deprecated and superseded docs are skipped', () => {
    withTempDir('doc-related-', (root) => {
      writeDoc(root, 'audits/old.md', 'widget', 'deprecated');
      writeDoc(root, 'decisions/ADR-001-widget.md', 'widget', 'superseded');
      writeDoc(root, 'audits/live.md', 'widget');
      const r = findRelatedDocs({ repoRoot: root, title: 'widget', issue: 1, limit: 5 });
      expect(r.related.map((d) => d.path)).toEqual(['documentation/audits/live.md']);
      expect(r.corpus_size).toBe(1);
    });
  });

  test('ADR filename prefix is stripped before matching', () => {
    withTempDir('doc-related-', (root) => {
      writeDoc(root, 'decisions/ADR-012-shared-artifact-substrate.md', 'x');
      const r = findRelatedDocs({ repoRoot: root, title: 'shared artifact substrate', issue: 1, limit: 5 });
      expect(r.related[0].score).toBe(1);
      expect(r.related[0].matched).toEqual(['shared', 'artifact', 'substrate']);
    });
  });

  test('duplicate plan: Jaccard at the boundary flags, below it does not', () => {
    expect(DUPLICATE_MIN_JACCARD).toBe(0.6);
    withTempDir('doc-related-', (root) => {
      // query {alpha,bravo,charlie}; stem {alpha,bravo,charlie,delta,echo} => 3/5 = 0.6 flags
      writeDoc(root, 'plans/plan-alpha-bravo-charlie-delta-echo.md', 'x');
      const hit = findRelatedDocs({ repoRoot: root, title: 'alpha bravo charlie', issue: 1, limit: 5 });
      expect(hit.duplicate_plan).toEqual({
        path: 'documentation/plans/plan-alpha-bravo-charlie-delta-echo.md',
        jaccard: 0.6,
      });
    });
    withTempDir('doc-related-', (root) => {
      writeDoc(root, 'plans/plan-alpha-bravo-charlie-delta-echo-foxtrot.md', 'x');
      const miss = findRelatedDocs({ repoRoot: root, title: 'alpha bravo charlie', issue: 1, limit: 5 });
      expect(miss.duplicate_plan).toBeNull();
    });
  });

  test('duplicate signal ignores non-plan docs and the issue own plan path', () => {
    withTempDir('doc-related-', (root) => {
      writeDoc(root, 'audits/plan-alpha-bravo.md', 'x');
      writeDoc(root, 'plans/plan-alpha-bravo.md', 'x');
      const r = findRelatedDocs({ repoRoot: root, title: 'alpha bravo', issue: 1, limit: 5 });
      expect(r.duplicate_plan).toBeNull();
      expect(r.related.map((d) => d.path)).not.toContain('documentation/plans/plan-alpha-bravo.md');
      expect(r.related.map((d) => d.path)).toContain('documentation/audits/plan-alpha-bravo.md');
    });
  });

  test('truncated-slug plan still matches', () => {
    withTempDir('doc-related-', (root) => {
      writeDoc(root, 'plans/plan-planner-reads-documentation-corpus-planning-as-.md', 'x');
      const r = findRelatedDocs({
        repoRoot: root,
        title: 'planner reads documentation corpus planning as',
        issue: 1,
        limit: 5,
      });
      expect(r.duplicate_plan?.path).toBe('documentation/plans/plan-planner-reads-documentation-corpus-planning-as-.md');
    });
  });

  test('missing documentation dir gives the empty result', () => {
    withTempDir('doc-related-', (root) => {
      expect(findRelatedDocs({ repoRoot: root, title: 'anything', issue: 1, limit: 5 })).toEqual({
        advisory: true,
        corpus_size: 0,
        query_tokens: ['anything'],
        related: [],
        duplicate_plan: null,
      });
    });
  });
});

describe('findRelatedDocs archive rule from the repo contract', () => {
  test('a consumer contract segment drops that segment from the corpus and keeps _archive', () => {
    withTempDir('doc-related-contract', (repo) => {
      writeDoc(repo, 'plans/_old/gone-planner-widget.md', 'planner widget docs');
      writeDoc(repo, 'plans/_archive/kept-planner-widget.md', 'planner widget docs');
      const contract = path.join(repo, 'documentation', 'schema', 'doc-contract.json');
      fs.mkdirSync(path.dirname(contract), { recursive: true });
      fs.writeFileSync(contract, JSON.stringify({ schema_version: 1, archive: { segment: '_old', legacy_prefixes: [] } }));
      const paths = findRelatedDocs({ repoRoot: repo, title: 'planner widget docs', issue: 1 }).related.map((r) => r.path);
      expect(paths).toEqual(['documentation/plans/_archive/kept-planner-widget.md']);
    });
  });
});
