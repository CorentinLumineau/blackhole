import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { AMBIGUITY_LIMIT_THRESHOLD, sweepDocLifecycle } from './doc-lifecycle-sweep.ts';
import { makeTempDir } from './fs.ts';

const withRepo = (fn: (repoRoot: string) => void): void => {
  const dir = makeTempDir('doc-lifecycle-sweep');
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const write = (root: string, relPath: string, content: string): void => {
  const abs = path.join(root, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
};

const doc = (fm: Record<string, string>, body = '# Heading\n'): string => {
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n\n${body}`;
};

describe('sweepDocLifecycle', () => {
  test('leaves out the archive folder the doc contract names, and only that one', () => {
    withRepo((repo) => {
      write(repo, 'documentation/schema/doc-contract.json', JSON.stringify({ schema_version: 1, archive: { segment: '_old', legacy_prefixes: [] } }));
      for (const folder of ['_old', 'plans/_old', '_archive', 'plans']) {
        write(repo, `documentation/${folder}/note.md`, doc({ type: 'plan', status: 'shipped-ish' }));
      }
      expect(sweepDocLifecycle(repo).non_enum.map((e) => e.path)).toEqual(['_archive/note.md', 'plans/note.md']);
    });
  });

  test('returns a clean zero-debt report when documentation/ is absent or not a directory', () => {
    withRepo((repo) => {
      expect(sweepDocLifecycle(repo)).toEqual({
        non_enum: [],
        stale_current: [],
        archived_open: [],
        ambiguous: [],
        candidates: 0,
        ambiguity_ratio: 0,
        apply_limit: 'all',
        lifecycle_debt: 0,
      });

      write(repo, 'documentation', 'not a directory');
      expect(sweepDocLifecycle(repo).lifecycle_debt).toBe(0);
    });
  });

  test('excludes INDEX.md, decisions/** ADRs, _archive/**, and milestones/_archived/**, while walking in-place archived plans', () => {
    withRepo((repo) => {
      write(repo, 'documentation/INDEX.md', '# Index\n');
      write(repo, 'documentation/plans/INDEX.md', '# Plans Index\n');
      write(repo, 'documentation/decisions/ADR-001-x.md', doc({ type: 'adr', status: 'accepted' }));
      write(repo, 'documentation/_archive/plans/old.md', doc({ type: 'plan', status: 'draft', issue: '10' }));
      write(repo, 'documentation/plans/_archive/old2.md', doc({ type: 'plan', status: 'draft', issue: '10' }));
      write(repo, 'documentation/milestones/_archived/m.md', doc({ type: 'plan', status: 'draft', issue: '10' }));
      write(repo, 'documentation/reference/journeys.md', doc({ type: 'reference', status: 'template' }));
      write(repo, 'documentation/plans/in-place.md', doc({ type: 'plan', status: 'archived', issue: '11' }));
      write(
        repo,
        '.blackhole/queue.json',
        JSON.stringify({
          issues: {
            '10': { status: 'merged' },
            '11': { status: 'ready' },
          },
        }),
      );

      const report = sweepDocLifecycle(repo);
      expect(report.non_enum).toEqual([]);
      expect(report.stale_current).toEqual([]);
      expect(report.archived_open).toEqual([
        { path: 'plans/in-place.md', issue: 11, source: 'frontmatter', queue_status: 'ready' },
      ]);
      expect(report.candidates).toBe(1);
      expect(report.lifecycle_debt).toBe(1);
    });
  });

  test('flags non-enum status values on non-ADR, non-template docs and deduplicates lifecycle_debt across categories', () => {
    withRepo((repo) => {
      write(repo, 'documentation/audits/a.md', doc({ type: 'audit', status: 'final' }));
      write(repo, 'documentation/audits/b.md', doc({ type: 'audit', status: 'current' }));
      write(repo, 'documentation/plans/draft-merged.md', doc({ type: 'plan', status: 'draft', issue: '20' }));
      write(repo, '.blackhole/queue.json', JSON.stringify({ issues: { '20': { status: 'merged' } } }));

      const report = sweepDocLifecycle(repo);
      expect(report.non_enum).toEqual([
        { path: 'audits/a.md', status: 'final' },
        { path: 'plans/draft-merged.md', status: 'draft' },
      ]);
      expect(report.stale_current).toEqual([
        { path: 'plans/draft-merged.md', status: 'draft', issue: 20, source: 'frontmatter', queue_status: 'merged' },
      ]);
      expect(report.lifecycle_debt).toBe(2);
    });
  });

  test('resolves issue number precedence across frontmatter, strict trigger, and H1 heading', () => {
    withRepo((repo) => {
      write(repo, 'documentation/plans/from-fm.md', doc({ type: 'plan', status: 'current', issue: '"#101"' }));
      write(
        repo,
        'documentation/plans/from-trigger.md',
        doc({ type: 'plan', status: 'current', review_trigger: '"on issue-close #102"' }),
      );
      write(
        repo,
        'documentation/designs/from-h1-plan.md',
        doc({ type: 'design', status: 'current', review_trigger: '"when #999 closes"' }, '# Plan - Issue #103: Title\n'),
      );
      write(
        repo,
        'documentation/plans/from-h1-design.md',
        doc({ type: 'plan', status: 'current' }, '# Design Note - Issue #104\n'),
      );
      write(
        repo,
        'documentation/plans/agreed.md',
        doc(
          { type: 'plan', status: 'current', issue: '105', review_trigger: '"on issue-close #105"' },
          '# Plan - Issue #105 — details\n',
        ),
      );
      write(
        repo,
        'documentation/plans/with-pr-paren.md',
        doc({ type: 'plan', status: 'current' }, '# Plan - Issue #106 (re-plan 2, after review iteration 2 of PR #999)\n'),
      );
      write(
        repo,
        'documentation/plans/no-match.md',
        doc({ type: 'plan', status: 'current', review_trigger: '"when #888 closes"' }, '# Plan: plain title (#888)\n'),
      );
      write(
        repo,
        '.blackhole/queue.json',
        JSON.stringify({
          issues: {
            '101': { status: 'merged' },
            '102': { status: 'closed' },
            '103': { status: 'merged' },
            '104': { status: 'closed' },
            '105': { status: 'merged' },
            '106': { status: 'merged' },
          },
        }),
      );

      const report = sweepDocLifecycle(repo);
      expect(report.ambiguous).toEqual([]);
      expect(report.candidates).toBe(6);
      expect(report.stale_current).toEqual([
        { path: 'designs/from-h1-plan.md', status: 'current', issue: 103, source: 'h1', queue_status: 'merged' },
        { path: 'plans/agreed.md', status: 'current', issue: 105, source: 'frontmatter', queue_status: 'merged' },
        { path: 'plans/from-fm.md', status: 'current', issue: 101, source: 'frontmatter', queue_status: 'merged' },
        { path: 'plans/from-h1-design.md', status: 'current', issue: 104, source: 'h1', queue_status: 'closed' },
        { path: 'plans/from-trigger.md', status: 'current', issue: 102, source: 'trigger', queue_status: 'closed' },
        { path: 'plans/with-pr-paren.md', status: 'current', issue: 106, source: 'h1', queue_status: 'merged' },
      ]);
    });
  });

  test('classifies multi-issue highest tier and cross-tier conflicts as ambiguous and computes apply_limit', () => {
    withRepo((repo) => {
      write(repo, 'documentation/plans/multi-fm.md', doc({ type: 'plan', status: 'current', issue: '[10, 20]' }));
      write(
        repo,
        'documentation/plans/multi-trigger.md',
        doc({ type: 'plan', status: 'current', review_trigger: '"on issue-close #30, on issue-close #31"' }),
      );
      write(
        repo,
        'documentation/plans/multi-h1.md',
        doc({ type: 'plan', status: 'current' }, '# Plan - Issue #40 / #41: Split\n'),
      );
      write(
        repo,
        'documentation/plans/conflict-tiers.md',
        doc({ type: 'plan', status: 'current', issue: '50', review_trigger: '"on issue-close #51"' }),
      );
      write(
        repo,
        'documentation/plans/clean.md',
        doc({ type: 'plan', status: 'current', issue: '60' }),
      );

      const report = sweepDocLifecycle(repo);
      expect(report.candidates).toBe(5);
      expect(report.ambiguous.map((a) => ({ path: a.path, issues: a.issues }))).toEqual([
        { path: 'plans/conflict-tiers.md', issues: [50, 51] },
        { path: 'plans/multi-fm.md', issues: [10, 20] },
        { path: 'plans/multi-h1.md', issues: [40, 41] },
        { path: 'plans/multi-trigger.md', issues: [30, 31] },
      ]);
      expect(report.ambiguity_ratio).toBeCloseTo(4 / 5);
      expect(report.apply_limit).toBe('issue_key_and_strict_trigger');
    });
  });

  test('sets apply_limit to all when ambiguity_ratio equals AMBIGUITY_LIMIT_THRESHOLD (0.1) and strict when above', () => {
    expect(AMBIGUITY_LIMIT_THRESHOLD).toBe(0.1);
    withRepo((repo) => {
      for (let i = 1; i <= 9; i++) {
        write(repo, `documentation/plans/p${i}.md`, doc({ type: 'plan', status: 'current', issue: String(i) }));
      }
      write(repo, 'documentation/plans/amb.md', doc({ type: 'plan', status: 'current', issue: '100, 101' }));

      const atThreshold = sweepDocLifecycle(repo);
      expect(atThreshold.candidates).toBe(10);
      expect(atThreshold.ambiguity_ratio).toBeCloseTo(0.1);
      expect(atThreshold.apply_limit).toBe('all');

      write(repo, 'documentation/plans/amb2.md', doc({ type: 'plan', status: 'current', issue: '102, 103' }));
      const overThreshold = sweepDocLifecycle(repo);
      expect(overThreshold.candidates).toBe(11);
      expect(overThreshold.ambiguity_ratio).toBeGreaterThan(0.1);
      expect(overThreshold.apply_limit).toBe('issue_key_and_strict_trigger');
    });
  });

  test('supports opts.queuePath override and handles missing queue.json or non-terminal archived plans', () => {
    withRepo((repo) => {
      write(repo, 'documentation/plans/p1.md', doc({ type: 'plan', status: 'current', issue: '1' }));
      write(repo, 'documentation/plans/p2.md', doc({ type: 'plan', status: 'archived', issue: '2' }));
      write(repo, 'documentation/plans/p3.md', doc({ type: 'plan', status: 'archived', issue: '3' }));
      write(repo, 'documentation/plans/p4.md', doc({ type: 'plan', status: 'deprecated', issue: '4' }));
      write(repo, 'documentation/plans/p5.md', doc({ type: 'plan', status: 'current', issue: '999' }));

      const noQueue = sweepDocLifecycle(repo);
      expect(noQueue.stale_current).toEqual([]);
      expect(noQueue.archived_open).toEqual([]);
      expect(noQueue.candidates).toBe(5);
      expect(noQueue.lifecycle_debt).toBe(0);

      const customQueue = path.join(repo, 'custom-queue.json');
      fs.writeFileSync(
        customQueue,
        JSON.stringify({
          issues: {
            '1': { status: 'merged' },
            '2': { status: 'in_progress' },
            '3': { status: 'closed' },
            '4': { status: 'merged' },
          },
        }),
      );

      const withCustomQueue = sweepDocLifecycle(repo, { queuePath: customQueue });
      expect(withCustomQueue.stale_current).toEqual([
        { path: 'plans/p1.md', status: 'current', issue: 1, source: 'frontmatter', queue_status: 'merged' },
      ]);
      expect(withCustomQueue.archived_open).toEqual([
        { path: 'plans/p2.md', issue: 2, source: 'frontmatter', queue_status: 'in_progress' },
      ]);
      expect(withCustomQueue.lifecycle_debt).toBe(2);
    });
  });

  test('a repo-qualified issue reference never resolves to the bare local issue number', () => {
    withRepo((repo) => {
      write(repo, 'documentation/plans/other-repo.md', doc({ type: 'plan', status: 'current', issue: 'monorepo#7' }));
      write(repo, '.blackhole/queue.json', JSON.stringify({ issues: { '7': { status: 'merged' } } }));
      const report = sweepDocLifecycle(repo);
      expect(report.stale_current).toEqual([]);
      expect(report.candidates).toBe(0);
    });
  });
});
