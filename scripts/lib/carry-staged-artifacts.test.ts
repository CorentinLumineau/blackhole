import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { read } from '../checks/check-utils.ts';
import { extractManifestExampleJson } from '../checks/staging-schema.check.ts';
import { supportsSymlinks, withTempDir } from './test-fixtures.ts';
import {
  activeConstraintsBullets,
  appendConstraintBulletIfAbsent,
  appendPipeTableRowIfAbsent,
  carryManifest,
  decideCopyMode,
  loadManifest,
  resolveDocsGovernanceActive,
  rewriteInvestigatorFrontmatter,
  validateEntries,
  type Manifest,
} from './carry-staged-artifacts.ts';
import { isCarryTargetAllowed } from './carry-target-allowlist.ts';
import { IndexFragmentShapeError, UnclassifiableAdrFragmentError, parseIndexTableRows } from './check-common.ts';

// Issue #715 (R-10) — mechanizes implementer.md § Carry Staged Artifacts' manifest shape guard,
// target_kind dispatch, 9-row frontmatter rewrite, and append_row dedup for both discriminator
// shapes. Every case here ports the prose's own documented behavior (`.blackhole/plans/issue-715.md`
// § Task Breakdown item 1) — no new behavior invented.

describe('loadManifest — shape guard (absent vs. zero-byte/unparseable, blackhole-state.md § Write protocol)', () => {
  test('absent manifest is a no-op — returns null, not an error', () => {
    withTempDir('carry-shape', (dir) => {
      expect(loadManifest(path.join(dir, 'manifest.json'))).toBeNull();
    });
  });

  test('zero-byte manifest throws — distinct from absent (never treated as "nothing staged")', () => {
    withTempDir('carry-shape', (dir) => {
      const manifestPath = path.join(dir, 'manifest.json');
      fs.writeFileSync(manifestPath, '');
      expect(() => loadManifest(manifestPath)).toThrow();
    });
  });

  test('unparseable manifest throws', () => {
    withTempDir('carry-shape', (dir) => {
      const manifestPath = path.join(dir, 'manifest.json');
      fs.writeFileSync(manifestPath, '{ not json');
      expect(() => loadManifest(manifestPath)).toThrow();
    });
  });

  test('a bare-array manifest throws a shape error naming the documented object, not a TypeError', () => {
    withTempDir('carry-shape', (dir) => {
      const manifestPath = path.join(dir, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify([{ route: 'plan', target_kind: 'new_file' }]));
      expect(() => loadManifest(manifestPath)).toThrow(/object \{issue, updated_at, entries: \[\.\.\.\]\}.*got a bare array/);
    });
  });

  test('an object manifest without an entries array throws a shape error', () => {
    withTempDir('carry-shape', (dir) => {
      const manifestPath = path.join(dir, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify({ issue: 1, updated_at: 'x', entries: {} }));
      expect(() => loadManifest(manifestPath)).toThrow(/got an object with no entries array/);
    });
  });

  test.each([['null', 'null'], ['42', 'number'], ['"s"', 'string']])(
    'a %s manifest throws a shape error naming its type',
    (contents, label) => {
      withTempDir('carry-shape', (dir) => {
        const manifestPath = path.join(dir, 'manifest.json');
        fs.writeFileSync(manifestPath, contents);
        expect(() => loadManifest(manifestPath)).toThrow(new RegExp(`got ${label}$`));
      });
    },
  );

  test('a valid manifest loads', () => {
    withTempDir('carry-shape', (dir) => {
      const manifestPath = path.join(dir, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify({ issue: 1, updated_at: 'x', entries: [] }));
      expect(loadManifest(manifestPath)).toEqual({ issue: 1, updated_at: 'x', entries: [] });
    });
  });
});

describe('validateEntries — per-entry field validation (malformed entries skipped, not fatal)', () => {
  const baseEntry = {
    route: 'plan',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-08-06T17:58:00.000Z',
    staged_path: '.blackhole/staged/1/plan.md',
    target_path: 'documentation/plans/plan-x.md',
    target_kind: 'new_file',
  };

  test('a well-formed entry validates', () => {
    const { valid, skipped } = validateEntries([baseEntry]);
    expect(valid).toHaveLength(1);
    expect(skipped).toHaveLength(0);
  });

  test('a missing required field is skipped with a reason; remaining entries still process', () => {
    const malformed = { ...baseEntry, target_path: undefined };
    const { valid, skipped } = validateEntries([malformed, baseEntry]);
    expect(valid).toHaveLength(1);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.index).toBe(0);
    expect(skipped[0]!.reason).toContain('target_path');
  });

  test('an invalid target_kind is skipped with a reason', () => {
    const malformed = { ...baseEntry, target_kind: 'delete_row' };
    const { valid, skipped } = validateEntries([malformed]);
    expect(valid).toHaveLength(0);
    expect(skipped[0]!.reason).toContain('target_kind');
  });

  test('sub_mode: null is a present field, not a missing one', () => {
    const { valid, skipped } = validateEntries([baseEntry]);
    expect(skipped).toHaveLength(0);
    expect(valid[0]!.sub_mode).toBeNull();
  });
});

describe('decideCopyMode — new_file per produced_by/sub_mode combination', () => {
  test('planner + plan route (sub_mode: null) → verbatim', () => {
    expect(decideCopyMode({ produced_by: 'planner', sub_mode: null })).toBe('verbatim');
  });

  test('planner + design route (sub_mode: null) → verbatim', () => {
    expect(decideCopyMode({ produced_by: 'planner', sub_mode: null })).toBe('verbatim');
  });

  test('investigator + analyze sub_mode → rewrite', () => {
    expect(decideCopyMode({ produced_by: 'investigator', sub_mode: 'analyze' })).toBe('rewrite');
  });

  test('investigator + investigate sub_mode → rewrite', () => {
    expect(decideCopyMode({ produced_by: 'investigator', sub_mode: 'investigate' })).toBe('rewrite');
  });

  test('implementer + review route → verbatim (already rendered at staging time, same default as the planner routes — issue #715 out-of-scope note: #737/#738)', () => {
    expect(decideCopyMode({ produced_by: 'implementer', sub_mode: null })).toBe('verbatim');
  });

  test('investigator + research sub_mode → rewrite (ADR-033)', () => {
    expect(decideCopyMode({ produced_by: 'investigator', sub_mode: 'research' })).toBe('rewrite');
  });
});

describe('rewriteInvestigatorFrontmatter — the 9-row mapping table (working-note schema → doc-governance.md lifecycle schema)', () => {
  const staged = [
    '---',
    'issue: 465',
    'sub_mode: analyze',
    'confidence: 75',
    'computed_at_revision: 1',
    '---',
    '# Analysis note',
    '',
    'body content',
    '',
  ].join('\n');

  test('maps sub_mode -> type, computes status/last_updated/review_trigger, preserves declared_at date as created, passes through provenance keys, omits related/supersedes', () => {
    const out = rewriteInvestigatorFrontmatter(
      staged,
      { sub_mode: 'analyze', declared_at: '2026-08-06T17:40:00.000Z' },
      '2026-08-12',
    );
    expect(out).toContain('type: analysis');
    expect(out).toContain('status: current');
    expect(out).toContain('created: 2026-08-06');
    expect(out).toContain('last_updated: 2026-08-12');
    expect(out).toContain('review_trigger: "on file change"');
    expect(out).toContain('issue: 465');
    expect(out).toContain('confidence: 75');
    expect(out).toContain('computed_at_revision: 1');
    expect(out).not.toContain('related:');
    expect(out).not.toContain('supersedes:');
    expect(out).toContain('# Analysis note');
    expect(out).toContain('body content');
  });

  test('investigate sub_mode also maps to type: analysis (no dedicated investigation enum value)', () => {
    const out = rewriteInvestigatorFrontmatter(
      staged.replace('sub_mode: analyze', 'sub_mode: investigate'),
      { sub_mode: 'investigate', declared_at: '2026-08-06T17:40:00.000Z' },
      '2026-08-12',
    );
    expect(out).toContain('type: analysis');
  });

  test('supersedes is included only when a search-before-write target is supplied', () => {
    const out = rewriteInvestigatorFrontmatter(
      staged,
      { sub_mode: 'analyze', declared_at: '2026-08-06T17:40:00.000Z' },
      '2026-08-12',
      'documentation/audits/prior-note.md',
    );
    expect(out).toContain('supersedes: documentation/audits/prior-note.md');
  });

  test('research sub_mode maps to type: research (ADR-033 — durable research notes, distinct from analysis)', () => {
    const out = rewriteInvestigatorFrontmatter(
      staged.replace('sub_mode: analyze', 'sub_mode: research'),
      { sub_mode: 'research', declared_at: '2026-08-06T17:40:00.000Z' },
      '2026-08-12',
    );
    expect(out).toContain('type: research');
  });

  test('issue #832 (ADR-031 Phase 2, Task 7c): a summary on the entry is written as a JSON-quoted scalar', () => {
    const out = rewriteInvestigatorFrontmatter(
      staged,
      { sub_mode: 'analyze', declared_at: '2026-08-06T17:40:00.000Z', summary: 'The evidence pass summary' },
      '2026-08-12',
    );
    expect(out).toContain('summary: "The evidence pass summary"');
  });

  test('no summary line is written when the entry carries no summary field', () => {
    const out = rewriteInvestigatorFrontmatter(
      staged,
      { sub_mode: 'analyze', declared_at: '2026-08-06T17:40:00.000Z' },
      '2026-08-12',
    );
    expect(out).not.toContain('summary:');
  });
});

describe('append_row dedup — pipe-table discriminator (row path column value)', () => {
  const fragment =
    '| documentation/audits/analysis-issue-465.md | Evidence note | analysis | current | on file change |';
  const emptyIndex = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n';

  test('absent -> appended', () => {
    const result = appendPipeTableRowIfAbsent(emptyIndex, fragment);
    expect(result.appended).toBe(true);
    expect(result.content).toContain('documentation/audits/analysis-issue-465.md');
  });

  test('present -> not appended (idempotent: running the carry twice adds nothing)', () => {
    const first = appendPipeTableRowIfAbsent(emptyIndex, fragment);
    const second = appendPipeTableRowIfAbsent(first.content, fragment);
    expect(second.appended).toBe(false);
    expect(second.content).toBe(first.content);
  });
});

describe('append_row — ADR-schema decisions index (issue #1390)', () => {
  const mercure = '| ADR | Title | Status | Date |\n|-----|-------|--------|------|\n| ADR-001 | One | Accepted | 2026-01-01 |\n';
  const fragment = '| ADR-002-two.md | Two | adr | accepted | on protocol change |';

  test('mercure header receives a 4-column row dated today, idempotent on re-carry', () => {
    const first = appendPipeTableRowIfAbsent(mercure, fragment, { today: '2026-11-23' });
    expect(first.appended).toBe(true);
    expect(first.content).toContain('| [ADR-002](./ADR-002-two.md) | Two | Accepted | 2026-11-23 |\n');
    const second = appendPipeTableRowIfAbsent(first.content, fragment, { today: '2026-11-24' });
    expect(second.appended).toBe(false);
    expect(second.content).toBe(first.content);
  });

  test('blackhole header keeps an escaped pipe in a carried fragment escaped', () => {
    const bh = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n';
    const piped = '| ADR-003-x.md | A \\| B | adr | accepted | on protocol change |';
    const out = appendPipeTableRowIfAbsent(bh, piped).content;
    expect(out).toBe(`${bh}${piped}\n`);
    expect(out).not.toContain('A \\ | B');
  });

  test('blackhole header keeps the 5-column render when today is supplied', () => {
    const bh = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n';
    expect(appendPipeTableRowIfAbsent(bh, fragment, { today: '2026-11-23' }).content).toBe(`${bh}${fragment}\n`);
  });
});

describe('append_row — fragment shape must match a blackhole header (issue #1412)', () => {
  const bh = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n| ADR-001-one.md | One | adr | accepted | on protocol change |\n';

  test('a 4-cell mercure-shaped fragment is refused with a named error, never appended misaligned', () => {
    const foreign = '| [ADR-002](./ADR-002-two.md) | Two | Accepted | 2026-11-23 |';
    expect(() => appendPipeTableRowIfAbsent(bh, foreign, { today: '2026-11-23' })).toThrow(IndexFragmentShapeError);
    expect(() => appendPipeTableRowIfAbsent(bh, foreign)).toThrow(/4 cells.*5 columns/);
  });

  test('a fragment with more cells than the header is refused too', () => {
    const wide = '| ADR-002-two.md | Two | adr | accepted | on protocol change | extra |';
    expect(() => appendPipeTableRowIfAbsent(bh, wide)).toThrow(IndexFragmentShapeError);
  });

  test('a 5-cell fragment whose `adr` type value sits outside the type column is refused as shifted', () => {
    const shifted = '| ADR-002-two.md | adr | Two | accepted | on protocol change |';
    expect(() => appendPipeTableRowIfAbsent(bh, shifted)).toThrow(/type column/);
  });

  test('a headerless target still requires the 5-cell blackhole shape', () => {
    expect(() => appendPipeTableRowIfAbsent('', '| ADR-002 | Two | Accepted | 2026-11-23 |')).toThrow(IndexFragmentShapeError);
  });

  test('carryManifest refuses the 4-cell fragment and leaves the index untouched', () => {
    withTempDir('carry-misaligned-fragment', (repoRoot) => {
      const indexAbs = path.join(repoRoot, 'documentation/decisions/INDEX.md');
      fs.mkdirSync(path.dirname(indexAbs), { recursive: true });
      fs.writeFileSync(indexAbs, bh);
      const stagedRel = '.blackhole/staged/1412/decisions-index-row.md';
      fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, stagedRel), '| ADR-002 | Two | Accepted | 2026-11-23 |\n');
      const manifest = {
        issue: 1412,
        updated_at: '2026-11-23T00:00:00.000Z',
        entries: [
          {
            route: 'design',
            sub_mode: null,
            produced_by: 'planner',
            declared_at: '2026-11-23T00:00:00.000Z',
            staged_path: stagedRel,
            target_path: 'documentation/decisions/INDEX.md',
            target_kind: 'append_row',
          },
        ],
      } as Manifest;
      expect(() => carryManifest(manifest, repoRoot)).toThrow(IndexFragmentShapeError);
      expect(fs.readFileSync(indexAbs, 'utf-8')).toBe(bh);
    });
  });
});

describe('carryManifest — a refused append_row writes nothing (all-or-nothing, issue #1478)', () => {
  const adrBody = '---\nstatus: accepted\n---\n# ADR-002 Two\n';
  const designEntry = (staged_path: string, target_path: string, target_kind: 'new_file' | 'append_row') => ({
    route: 'design',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-11-23T00:00:00.000Z',
    staged_path,
    target_path,
    target_kind,
  });

  const carryBodyThenRow = (indexContent: string, rowFragment: string, expected: new (...args: never[]) => Error) => {
    withTempDir('carry-atomic', (repoRoot) => {
      const indexAbs = path.join(repoRoot, 'documentation/decisions/INDEX.md');
      fs.mkdirSync(path.dirname(indexAbs), { recursive: true });
      fs.writeFileSync(indexAbs, indexContent);
      const stagedDir = '.blackhole/staged/1478';
      fs.mkdirSync(path.join(repoRoot, stagedDir), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, stagedDir, 'ADR-002-two.md'), adrBody);
      fs.writeFileSync(path.join(repoRoot, stagedDir, 'decisions-index-row.md'), `${rowFragment}\n`);
      const manifest = {
        issue: 1478,
        updated_at: '2026-11-23T00:00:00.000Z',
        entries: [
          designEntry(`${stagedDir}/ADR-002-two.md`, 'documentation/decisions/ADR-002-two.md', 'new_file'),
          designEntry(`${stagedDir}/decisions-index-row.md`, 'documentation/decisions/INDEX.md', 'append_row'),
        ],
      } as Manifest;
      expect(() => carryManifest(manifest, repoRoot)).toThrow(expected);
      expect(fs.existsSync(path.join(repoRoot, 'documentation/decisions/ADR-002-two.md'))).toBe(false);
      expect(fs.readFileSync(indexAbs, 'utf-8')).toBe(indexContent);
    });
  };

  test('a fragment refused by the blackhole-header shape check leaves the earlier new_file unwritten', () => {
    const bh = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n';
    carryBodyThenRow(bh, '| ADR-002 | Two | Accepted | 2026-11-23 |', IndexFragmentShapeError);
  });

  test('a fragment refused as unclassifiable by an ADR-header index leaves the earlier new_file unwritten', () => {
    const adrIndex = '| ADR | Title | Status | Date |\n|---|---|---|---|\n';
    carryBodyThenRow(adrIndex, '| ADR-002 | Two | accepted |', UnclassifiableAdrFragmentError);
  });

  test('a new_file whose summary would break the regenerated root index refuses before writing it', () => {
    withTempDir('carry-atomic-index', (repoRoot) => {
      const stagedDir = '.blackhole/staged/1478';
      fs.mkdirSync(path.join(repoRoot, stagedDir), { recursive: true });
      const doc = '---\ntype: reference\nsummary: "a\\nb"\nstatus: current\nreview_trigger: "on file change"\n---\n# Doc\n';
      fs.writeFileSync(path.join(repoRoot, stagedDir, 'doc.md'), doc);
      const manifest = {
        issue: 1478,
        updated_at: '2026-11-23T00:00:00.000Z',
        entries: [designEntry(`${stagedDir}/doc.md`, 'documentation/reference/doc.md', 'new_file')],
      } as Manifest;
      expect(() => carryManifest(manifest, repoRoot)).toThrow(/summary.*embedded newline/);
      expect(fs.existsSync(path.join(repoRoot, 'documentation/reference/doc.md'))).toBe(false);
      expect(fs.existsSync(path.join(repoRoot, 'documentation/INDEX.md'))).toBe(false);
    });
  });

  test('a new_file followed by an entry whose staged_path is absent writes nothing', () => {
    withTempDir('carry-atomic-missing', (repoRoot) => {
      const stagedDir = '.blackhole/staged/1478';
      fs.mkdirSync(path.join(repoRoot, stagedDir), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, stagedDir, 'ADR-002-two.md'), adrBody);
      const manifest = {
        issue: 1478,
        updated_at: '2026-11-23T00:00:00.000Z',
        entries: [
          designEntry(`${stagedDir}/ADR-002-two.md`, 'documentation/decisions/ADR-002-two.md', 'new_file'),
          designEntry(`${stagedDir}/missing.md`, 'documentation/decisions/INDEX.md', 'append_row'),
        ],
      } as Manifest;
      expect(() => carryManifest(manifest, repoRoot)).toThrow(/not found under stagingRoot/);
      expect(fs.existsSync(path.join(repoRoot, 'documentation/decisions/ADR-002-two.md'))).toBe(false);
    });
  });

  test('two append_row entries into the same index both land, the second applied on top of the first', () => {
    withTempDir('carry-atomic-chain', (repoRoot) => {
      const bh = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n';
      const indexAbs = path.join(repoRoot, 'documentation/decisions/INDEX.md');
      fs.mkdirSync(path.dirname(indexAbs), { recursive: true });
      fs.writeFileSync(indexAbs, bh);
      const stagedDir = '.blackhole/staged/1478';
      fs.mkdirSync(path.join(repoRoot, stagedDir), { recursive: true });
      const rowA = '| ADR-002-two.md | Two | adr | accepted | on protocol change |';
      const rowB = '| ADR-003-three.md | Three | adr | accepted | on protocol change |';
      fs.writeFileSync(path.join(repoRoot, stagedDir, 'a.md'), `${rowA}\n`);
      fs.writeFileSync(path.join(repoRoot, stagedDir, 'b.md'), `${rowB}\n`);
      const manifest = {
        issue: 1478,
        updated_at: '2026-11-23T00:00:00.000Z',
        entries: [
          designEntry(`${stagedDir}/a.md`, 'documentation/decisions/INDEX.md', 'append_row'),
          designEntry(`${stagedDir}/b.md`, 'documentation/decisions/INDEX.md', 'append_row'),
        ],
      } as Manifest;
      carryManifest(manifest, repoRoot);
      expect(fs.readFileSync(indexAbs, 'utf-8')).toBe(`${bh}${rowA}\n${rowB}\n`);
    });
  });
});

describe('append_row dedup — ARCHITECTURE.md bullet-list discriminator (citation suffix, issue #557)', () => {
  const architectureFixture = '# ARCHITECTURE\n\n## Active Constraints\n';
  const bullet = '- Never write directly to queue.json from a worker (ADR-021)';

  test('absent -> appended', () => {
    const result = appendConstraintBulletIfAbsent(architectureFixture, bullet);
    expect(result.appended).toBe(true);
    expect(result.content).toContain(bullet);
  });

  test('present (same citation) -> not appended (idempotent)', () => {
    const first = appendConstraintBulletIfAbsent(architectureFixture, bullet);
    const second = appendConstraintBulletIfAbsent(first.content, bullet);
    expect(second.appended).toBe(false);
    expect(second.content).toBe(first.content);
  });

  test('a differently-cited bullet is not falsely deduped', () => {
    const first = appendConstraintBulletIfAbsent(architectureFixture, bullet);
    const second = appendConstraintBulletIfAbsent(
      first.content,
      '- Seed Active Constraints from analyze notes (analyze: issue #465)',
    );
    expect(second.appended).toBe(true);
  });

  test('the "(analyze: issue #N)" attribution form is also a valid, idempotent discriminator', () => {
    const analyzeBullet = '- Some constraint (analyze: issue #12)';
    const first = appendConstraintBulletIfAbsent(architectureFixture, analyzeBullet);
    expect(first.appended).toBe(true);
    const second = appendConstraintBulletIfAbsent(first.content, analyzeBullet);
    expect(second.appended).toBe(false);
  });

  test('heading absent -> existing bytes untouched, new section appended at end of file', () => {
    const noHeading = '# ARCHITECTURE\n\nSome consumer prose that must stay intact.\n';
    const result = appendConstraintBulletIfAbsent(noHeading, bullet);
    expect(result.appended).toBe(true);
    expect(result.content.startsWith(noHeading)).toBe(true);
    expect(result.content).toBe(`${noHeading}\n## Active Constraints\n${bullet}\n`);
    const second = appendConstraintBulletIfAbsent(result.content, bullet);
    expect(second.appended).toBe(false);
    expect(second.content).toBe(result.content);
  });

  test('heading absent, no trailing newline -> section still starts on its own line', () => {
    const result = appendConstraintBulletIfAbsent('# ARCHITECTURE', bullet);
    expect(result.content).toBe(`# ARCHITECTURE\n\n## Active Constraints\n${bullet}\n`);
  });

  test('empty (absent) file -> heading plus bullet', () => {
    const result = appendConstraintBulletIfAbsent('', bullet);
    expect(result.appended).toBe(true);
    expect(result.content).toBe(`## Active Constraints\n${bullet}\n`);
  });

  test('an h3 "### Active Constraints" is not the heading -> h2 section appended, h3 untouched', () => {
    const h3 = '# ARCHITECTURE\n\n### Active Constraints\n\nprose\n';
    const result = appendConstraintBulletIfAbsent(h3, bullet);
    expect(result.appended).toBe(true);
    expect(result.content).toBe(`${h3}\n## Active Constraints\n${bullet}\n`);
    expect(appendConstraintBulletIfAbsent(result.content, bullet).appended).toBe(false);
  });

  test('a heading inside a fenced code block is not the heading -> bullet never lands in the fence', () => {
    const fenced = '# ARCHITECTURE\n\n```md\n## Active Constraints\n- Example (ADR-021)\n```\n';
    expect(activeConstraintsBullets(fenced)).toEqual([]);
    const result = appendConstraintBulletIfAbsent(fenced, bullet);
    expect(result.appended).toBe(true);
    expect(result.content).toBe(`${fenced}\n## Active Constraints\n${bullet}\n`);
  });

  test('a fenced heading before the real one -> bullet goes under the real heading', () => {
    const md = '# A\n\n~~~\n## Active Constraints\n~~~\n\n## Active Constraints\n- Old (ADR-001)\n\n## Next\n';
    const result = appendConstraintBulletIfAbsent(md, bullet);
    expect(result.content).toBe(
      `# A\n\n~~~\n## Active Constraints\n~~~\n\n## Active Constraints\n${bullet}\n- Old (ADR-001)\n\n## Next\n`,
    );
  });

  test('an inline mention is not the heading -> no mid-line splice, re-carry idempotent', () => {
    const inline = '# ARCHITECTURE\n\nSee `## Active Constraints` later.\n';
    const result = appendConstraintBulletIfAbsent(inline, bullet);
    expect(result.appended).toBe(true);
    expect(result.content).toBe(`${inline}\n## Active Constraints\n${bullet}\n`);
    const second = appendConstraintBulletIfAbsent(result.content, bullet);
    expect(second.appended).toBe(false);
    expect(second.content).toBe(result.content);
  });

  test('section body stops at the next h2 and keeps h3 subsections', () => {
    const md = '## Active Constraints\n- A (ADR-001)\n### Sub\n- B (ADR-002)\n## Other\n- C (ADR-003)\n';
    expect(activeConstraintsBullets(md)).toEqual(['- A (ADR-001)', '- B (ADR-002)']);
  });

  test('CRLF input keeps CRLF line endings (existing heading and appended section)', () => {
    const withHeading = '# A\r\n\r\n## Active Constraints\r\n- Old (ADR-001)\r\n';
    const inserted = appendConstraintBulletIfAbsent(withHeading, bullet);
    expect(inserted.content).toBe(`# A\r\n\r\n## Active Constraints\r\n${bullet}\r\n- Old (ADR-001)\r\n`);
    expect(appendConstraintBulletIfAbsent(inserted.content, bullet).appended).toBe(false);

    const appended = appendConstraintBulletIfAbsent('# A\r\n', bullet);
    expect(appended.content).toBe(`# A\r\n\r\n## Active Constraints\r\n${bullet}\r\n`);
  });

  test('mixed endings: an LF heading line inside a CRLF file -> the bullet reuses the heading line ending', () => {
    const mixed = '# A\r\n\r\n## Active Constraints\n- Old (ADR-001)\r\n';
    const result = appendConstraintBulletIfAbsent(mixed, bullet);
    expect(result.content).toBe(`# A\r\n\r\n## Active Constraints\n${bullet}\n- Old (ADR-001)\r\n`);
    expect(appendConstraintBulletIfAbsent(result.content, bullet).appended).toBe(false);
  });

  test('an unterminated fence is closed before the section is appended -> carry twice is idempotent', () => {
    const open = '# A\n```\ncode\n';
    const first = appendConstraintBulletIfAbsent(open, bullet);
    expect(first.content).toBe(`${open}\`\`\`\n\n## Active Constraints\n${bullet}\n`);
    const second = appendConstraintBulletIfAbsent(first.content, bullet);
    expect(second.appended).toBe(false);
    expect(second.content).toBe(first.content);

    const noNewline = appendConstraintBulletIfAbsent('# A\n~~~~\ncode', bullet);
    expect(noNewline.content).toBe(`# A\n~~~~\ncode\n~~~~\n\n## Active Constraints\n${bullet}\n`);
  });

  test('CommonMark h2 variants count as the heading (indent, closing #s)', () => {
    const indented = '# A\n   ## Active Constraints ##\n- Old (ADR-001)\n';
    const result = appendConstraintBulletIfAbsent(indented, bullet);
    expect(result.content).toBe(`# A\n   ## Active Constraints ##\n${bullet}\n- Old (ADR-001)\n`);
    expect(activeConstraintsBullets(result.content)).toEqual([bullet, '- Old (ADR-001)']);
  });
});

describe('carryManifest — end-to-end against the blackhole-state.md § Staging worked example (reused fixture, not invented)', () => {
  const exampleManifest = extractManifestExampleJson(read('src/references/blackhole-state.md')) as Manifest;

  test('carries every declared entry; append_row entries are idempotent on a second run', () => {
    withTempDir('carry-e2e', (repoRoot) => {
      for (const entry of exampleManifest.entries) {
        const stagedAbs = path.join(repoRoot, entry.staged_path);
        fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
        if (entry.target_kind === 'new_file') {
          const isInvestigator = entry.produced_by === 'investigator';
          fs.writeFileSync(
            stagedAbs,
            isInvestigator
              ? '---\nissue: 465\nsub_mode: analyze\nconfidence: 75\ncomputed_at_revision: 1\n---\n# Note\n\nbody\n'
              : '---\ntype: adr\nstatus: accepted\n---\n# Doc\n\nbody\n',
          );
        } else if (entry.target_path === 'ARCHITECTURE.md') {
          fs.writeFileSync(stagedAbs, `- Constraint from issue ${exampleManifest.issue} (ADR-021)`);
        } else {
          fs.writeFileSync(
            stagedAbs,
            `| ${entry.target_path} | Staged row for issue ${exampleManifest.issue} | analysis | current | on file change |`,
          );
        }
      }
      fs.writeFileSync(path.join(repoRoot, 'ARCHITECTURE.md'), '# ARCHITECTURE\n\n## Active Constraints\n');

      const first = carryManifest(exampleManifest, repoRoot, { today: '2026-08-12' });
      // +1: the auto-regenerated documentation/INDEX.md (issue #832, ADR-031 Phase 2) — carrying
      // the analyze/plan/review new_file entries into documentation/ (excluding decisions/**)
      // triggers one root-index regeneration in addition to the manifest's own declared entries.
      expect(first.carriedPaths).toHaveLength(exampleManifest.entries.length + 1);
      expect(first.carriedPaths).toContain('documentation/INDEX.md');
      expect(first.skippedEntries).toHaveLength(0);

      // append_row entries are the property that actually matters (a wave of implementer
      // re-spawns must never re-append the same row/bullet);
      // new_file entries are excluded here: without an ownershipOf, a re-run preserves every
      // existing target except the review artifact (see the ownership suite below).
      const appendRowTargets = exampleManifest.entries
        .filter((e) => e.target_kind === 'append_row')
        .map((e) => e.target_path);
      const second = carryManifest(exampleManifest, repoRoot, { today: '2026-08-13' });
      for (const target of appendRowTargets) {
        expect(second.carriedPaths).not.toContain(target);
      }
      expect(second.skippedEntries).toHaveLength(0);
    });
  });
});

describe('carryManifest — root documentation/INDEX.md append_row retirement (issue #832, ADR-031 Phase 2, Task 7)', () => {
  test('an append_row entry with target_path "documentation/INDEX.md" is skipped, never written, reason names the retirement', () => {
    withTempDir('carry-index-append-retired', (repoRoot) => {
      const stagedRel = '.blackhole/staged/1/index-row.md';
      const stagedAbs = path.join(repoRoot, stagedRel);
      fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
      fs.writeFileSync(stagedAbs, '| documentation/audits/foo.md | s | analysis | current | on file change |');
      fs.mkdirSync(path.join(repoRoot, 'documentation'), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, 'documentation', 'INDEX.md'), '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n');

      const manifest: Manifest = {
        issue: 1,
        updated_at: 'x',
        entries: [
          {
            route: 'analyze',
            sub_mode: 'analyze',
            produced_by: 'investigator',
            declared_at: '2026-08-06T17:40:00.000Z',
            staged_path: stagedRel,
            target_path: 'documentation/INDEX.md',
            target_kind: 'append_row',
          },
        ],
      };

      const outcome = carryManifest(manifest, repoRoot);

      expect(outcome.carriedPaths).not.toContain('documentation/INDEX.md');
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain('regenerated automatically');
      expect(fs.readFileSync(path.join(repoRoot, 'documentation', 'INDEX.md'), 'utf-8')).not.toContain(
        'documentation/audits/foo.md',
      );
    });
  });

  test('carrying a new_file investigator entry with a summary writes it into the promoted note\'s frontmatter', () => {
    withTempDir('carry-investigator-summary', (repoRoot) => {
      const stagedRel = '.blackhole/staged/1/analysis-issue-1.md';
      const stagedAbs = path.join(repoRoot, stagedRel);
      fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
      fs.writeFileSync(stagedAbs, '---\nissue: 1\nsub_mode: analyze\nconfidence: 80\ncomputed_at_revision: 1\n---\n# Note\n\nbody\n');

      const manifest: Manifest = {
        issue: 1,
        updated_at: 'x',
        entries: [
          {
            route: 'analyze',
            sub_mode: 'analyze',
            produced_by: 'investigator',
            declared_at: '2026-08-06T17:40:00.000Z',
            staged_path: stagedRel,
            target_path: 'documentation/audits/analysis-issue-1.md',
            target_kind: 'new_file',
            summary: 'X',
          },
        ],
      };

      const outcome = carryManifest(manifest, repoRoot, { today: '2026-08-12' });

      expect(outcome.carriedPaths).toContain('documentation/audits/analysis-issue-1.md');
      const promoted = fs.readFileSync(path.join(repoRoot, 'documentation/audits/analysis-issue-1.md'), 'utf-8');
      expect(promoted).toContain('summary: "X"');
    });
  });

  test('the same carry also regenerates documentation/INDEX.md, whose row for that path shows the summary', () => {
    withTempDir('carry-investigator-summary-index', (repoRoot) => {
      const stagedRel = '.blackhole/staged/1/analysis-issue-1.md';
      const stagedAbs = path.join(repoRoot, stagedRel);
      fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
      fs.writeFileSync(stagedAbs, '---\nissue: 1\nsub_mode: analyze\nconfidence: 80\ncomputed_at_revision: 1\n---\n# Note\n\nbody\n');
      fs.mkdirSync(path.join(repoRoot, 'documentation'), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, 'documentation', 'INDEX.md'), '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n');

      const manifest: Manifest = {
        issue: 1,
        updated_at: 'x',
        entries: [
          {
            route: 'analyze',
            sub_mode: 'analyze',
            produced_by: 'investigator',
            declared_at: '2026-08-06T17:40:00.000Z',
            staged_path: stagedRel,
            target_path: 'documentation/audits/analysis-issue-1.md',
            target_kind: 'new_file',
            summary: 'X',
          },
        ],
      };

      const outcome = carryManifest(manifest, repoRoot, { today: '2026-08-12' });

      expect(outcome.carriedPaths).toContain('documentation/INDEX.md');
      const indexContent = fs.readFileSync(path.join(repoRoot, 'documentation', 'INDEX.md'), 'utf-8');
      expect(indexContent.startsWith('# Documentation Index\n\n')).toBe(true);
      const rows = parseIndexTableRows(indexContent);
      // Root INDEX rows are folder-prefixed relative to documentation/ (blackhole-state.md
      // convention), matching what buildDocIndexRows produces for this fixture.
      expect(rows.map((r) => r.path)).toContain('audits/analysis-issue-1.md');
      const matched = rows.find((r) => r.path === 'audits/analysis-issue-1.md');
      expect(matched?.summary).toBe('X');
    });
  });
});

describe('carryManifest — root INDEX regeneration uses the repo\'s resolved archive rule', () => {
  const docFm = (summary: string): string =>
    `---\ntype: reference\nsummary: ${JSON.stringify(summary)}\nstatus: current\nreview_trigger: "on release"\ncreated: 2026-01-01\nlast_updated: 2026-01-01\n---\n\n# Doc\n`;

  test('a consumer doc-contract.json with a custom archive segment excludes that segment and indexes the bundled default one', () => {
    withTempDir('carry-custom-archive-rule', (repoRoot) => {
      const write = (rel: string, content: string): void => {
        const abs = path.join(repoRoot, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      };
      write(
        'documentation/schema/doc-contract.json',
        JSON.stringify({ schema_version: 1, archive: { segment: '_old', legacy_prefixes: [] } }),
      );
      write('documentation/_old/stale.md', docFm('stale'));
      write('documentation/_archive/kept.md', docFm('kept'));
      write('documentation/INDEX.md', '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n');
      const stagedRel = '.blackhole/staged/1/fresh.md';
      write(stagedRel, docFm('fresh'));

      const manifest: Manifest = {
        issue: 1,
        updated_at: 'x',
        entries: [
          {
            route: 'plan',
            sub_mode: null,
            produced_by: 'planner',
            declared_at: '2026-08-06T17:40:00.000Z',
            staged_path: stagedRel,
            target_path: 'documentation/reference/fresh.md',
            target_kind: 'new_file',
          },
        ],
      };

      const outcome = carryManifest(manifest, repoRoot, { today: '2026-08-12' });

      expect(outcome.carriedPaths).toContain('documentation/INDEX.md');
      const paths = parseIndexTableRows(fs.readFileSync(path.join(repoRoot, 'documentation', 'INDEX.md'), 'utf-8')).map((r) => r.path);
      expect(paths).toContain('_archive/kept.md');
      expect(paths).toContain('reference/fresh.md');
      expect(paths).not.toContain('_old/stale.md');
    });
  });

  test('a doc under the consumer archive segment is carried even when its summary cannot render as an index row', () => {
    withTempDir('carry-custom-archive-row-check', (repoRoot) => {
      const write = (rel: string, content: string): void => {
        const abs = path.join(repoRoot, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      };
      write('documentation/schema/doc-contract.json', JSON.stringify({ schema_version: 1, archive: { segment: 'old', legacy_prefixes: [] } }));
      const stagedRel = '.blackhole/staged/1/multiline.md';
      write(stagedRel, docFm('first line\nsecond line'));

      const manifest: Manifest = {
        issue: 1,
        updated_at: 'x',
        entries: [
          {
            route: 'design',
            sub_mode: null,
            produced_by: 'planner',
            declared_at: '2026-08-06T17:40:00.000Z',
            staged_path: stagedRel,
            target_path: 'documentation/old/multiline.md',
            target_kind: 'new_file',
          },
        ],
      };

      const outcome = carryManifest(manifest, repoRoot, { today: '2026-08-12' });

      expect(outcome.skippedEntries).toEqual([]);
      expect(outcome.carriedPaths).toContain('documentation/old/multiline.md');
      const paths = parseIndexTableRows(fs.readFileSync(path.join(repoRoot, 'documentation', 'INDEX.md'), 'utf-8')).map((r) => r.path);
      expect(paths).not.toContain('old/multiline.md');
    });
  });
});

describe('carryManifest — root INDEX regeneration respects a foreign header (issue #1388)', () => {
  const carryOneNote = (repoRoot: string, indexContent: string | null) => {
    const stagedRel = '.blackhole/staged/1388/analysis-issue-1388.md';
    fs.mkdirSync(path.dirname(path.join(repoRoot, stagedRel)), { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, stagedRel),
      '---\nissue: 1388\nsub_mode: analyze\nconfidence: 80\ncomputed_at_revision: 1\n---\n# Note\n\nbody\n',
    );
    fs.mkdirSync(path.join(repoRoot, 'documentation'), { recursive: true });
    if (indexContent !== null) fs.writeFileSync(path.join(repoRoot, 'documentation', 'INDEX.md'), indexContent);
    const manifest: Manifest = {
      issue: 1388,
      updated_at: 'x',
      entries: [
        {
          route: 'analyze',
          sub_mode: 'analyze',
          produced_by: 'investigator',
          declared_at: '2026-08-06T17:40:00.000Z',
          staged_path: stagedRel,
          target_path: 'documentation/audits/analysis-issue-1388.md',
          target_kind: 'new_file',
          summary: 'X',
        },
      ],
    };
    return carryManifest(manifest, repoRoot, { today: '2026-08-12' });
  };
  const indexPath = (repoRoot: string): string => path.join(repoRoot, 'documentation', 'INDEX.md');

  test('a consumer index with a non-blackhole header is left byte-identical and reported as a note', () => {
    withTempDir('carry-foreign-index', (repoRoot) => {
      const foreign =
        '# Docs\n\n| Path | Summary | Type | Status | Review trigger |\n|---|---|---|---|---|\n| [a.md](a.md) | hand-written | doc | current | quarterly |\n';
      const outcome = carryOneNote(repoRoot, foreign);

      expect(fs.readFileSync(indexPath(repoRoot), 'utf-8')).toBe(foreign);
      expect(outcome.carriedPaths).not.toContain('documentation/INDEX.md');
      expect(outcome.carriedPaths).toContain('documentation/audits/analysis-issue-1388.md');
      expect(fs.existsSync(path.join(repoRoot, 'documentation/audits/analysis-issue-1388.md'))).toBe(true);
      expect(outcome.skippedEntries).toEqual([]);
      expect(outcome.notes).toEqual([expect.stringContaining('not a blackhole-generated index')]);
    });
  });

  const OWN_HEADER = '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
  test.each([
    ['link-style path cells', `# Documentation Index\n\n${OWN_HEADER}| [a.md](a.md) | hand-written | doc | current | quarterly |\n`],
    ['prose between the title block and the table', `# Documentation Index\n\nRead this first.\n\n${OWN_HEADER}| a.md | s | doc | current | x |\n`],
    ['a second table', `# Documentation Index\n\n${OWN_HEADER}| a.md | s | doc | current | x |\n\n| term | meaning |\n|---|---|\n| ADR | decision |\n`],
    ['a leftover merge conflict marker', `# Documentation Index\n\n${OWN_HEADER}| a.md | s | doc | current | x |\n<<<<<<< HEAD\n`],
    ['a broken trailing line', `# Documentation Index\n\n${OWN_HEADER}| a.md | s | doc | current | x |\nbroken line\n`],
  ])('blackhole\'s header with %s is left byte-identical and reported as a skipped entry, not a note (issues #1422, #4032)', (_shape, content) => {
    withTempDir('carry-own-header-damaged-body', (repoRoot) => {
      const outcome = carryOneNote(repoRoot, content);
      expect(fs.readFileSync(indexPath(repoRoot), 'utf-8')).toBe(content);
      expect(outcome.carriedPaths).not.toContain('documentation/INDEX.md');
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.index).toBe(-1);
      expect(outcome.notes).toEqual([]);
    });
  });

  test('an absent index is created with blackhole\'s header', () => {
    withTempDir('carry-absent-index', (repoRoot) => {
      const outcome = carryOneNote(repoRoot, null);
      expect(outcome.carriedPaths).toContain('documentation/INDEX.md');
      expect(fs.readFileSync(indexPath(repoRoot), 'utf-8')).toContain('| path | summary | type | status | review_trigger |');
    });
  });

  test('a title-only index is regenerated', () => {
    withTempDir('carry-title-only-index', (repoRoot) => {
      const outcome = carryOneNote(repoRoot, '# Documentation Index\n\n');
      expect(outcome.carriedPaths).toContain('documentation/INDEX.md');
      expect(parseIndexTableRows(fs.readFileSync(indexPath(repoRoot), 'utf-8')).map((r) => r.path)).toContain(
        'audits/analysis-issue-1388.md',
      );
    });
  });

  test('an index with blackhole\'s header is regenerated and gains the new row', () => {
    withTempDir('carry-blackhole-index', (repoRoot) => {
      const own = '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
      const outcome = carryOneNote(repoRoot, own);
      expect(outcome.carriedPaths).toContain('documentation/INDEX.md');
      expect(outcome.skippedEntries).toHaveLength(0);
    });
  });
});

describe('carryManifest — two-root resolution (opts.stagingRoot, issue #760)', () => {
  const baseEntry = {
    route: 'plan',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-08-06T17:58:00.000Z',
    staged_path: '.blackhole/staged/1/plan-x.md',
    target_path: 'documentation/plans/plan-x.md',
    target_kind: 'new_file' as const,
  };

  test('opts.stagingRoot, when given, resolves staged_path — target_path still resolves against repoRoot', () => {
    withTempDir('carry-staging-root', (stagingDir) => {
      withTempDir('carry-repo-root', (repoRoot) => {
        const stagedAbs = path.join(stagingDir, baseEntry.staged_path);
        fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
        fs.writeFileSync(stagedAbs, '---\ntype: plan\nstatus: current\n---\n# Plan\n');

        const manifest: Manifest = { issue: 1, updated_at: 'x', entries: [baseEntry] };
        const outcome = carryManifest(manifest, repoRoot, { stagingRoot: stagingDir });

        expect(outcome.skippedEntries).toHaveLength(0);
        // + documentation/INDEX.md — the entry's target_path is under documentation/ (not
        // decisions/**), so it triggers auto-regeneration (issue #832, ADR-031 Phase 2).
        expect(outcome.carriedPaths).toEqual([baseEntry.target_path, 'documentation/INDEX.md']);
        expect(fs.existsSync(path.join(repoRoot, baseEntry.target_path))).toBe(true);
      });
    });
  });

  test('a declared staged_path absent under stagingRoot throws a named error citing both roots, the staged_path, and the entry index', () => {
    withTempDir('carry-staging-root', (stagingDir) => {
      withTempDir('carry-repo-root', (repoRoot) => {
        // Deliberately never write the staged file under stagingDir.
        const manifest: Manifest = { issue: 1, updated_at: 'x', entries: [baseEntry] };

        let thrown: unknown;
        try {
          carryManifest(manifest, repoRoot, { stagingRoot: stagingDir });
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        expect(message).toContain(repoRoot);
        expect(message).toContain(stagingDir);
        expect(message).toContain(baseEntry.staged_path);
        expect(message).toContain('entries[0]');
      });
    });
  });
});

describe('isCarryTargetAllowed — carry target allowlist (issue #784 AC1)', () => {
  test.each([
    ['documentation/plans/plan-x.md', true],
    ['ARCHITECTURE.md', true],
    ['package.json', false],
    ['.github/workflows/verify.yml', false],
    ['.git/hooks/pre-commit', false],
    ['scripts/foo.ts', false],
    ['src/agents/planner.md', false],
    ['.claude/settings.json', false],
    // Traversal forms `isCarryTargetAllowed` must still reject — see its own doc comment for why.
    ['documentation/../package.json', false],
    ['documentation/../.github/workflows/verify.yml', false],
    ['documentation/./../package.json', false],
    ['documentation/../../etc/passwd', false],
    // Characterization: legitimate `..` segments that stay inside documentation/ (or resolve to
    // it) must keep carrying — normalize, don't reject `..` outright.
    ['documentation/a/../b.md', true],
    ['./documentation/x.md', true],
  ])('isCarryTargetAllowed(%s) === %s', (targetPath, expected) => {
    expect(isCarryTargetAllowed(targetPath)).toBe(expected);
  });
});

describe('isCarryTargetAllowed — package-scoped targets (monorepo sibling of #1394)', () => {
  test.each([
    ['services/clauderr/documentation/plans/p.md', 'services/clauderr', true],
    ['services/clauderr/ARCHITECTURE.md', 'services/clauderr', true],
    ['documentation/plans/p.md', 'services/clauderr', true],
    ['services/clauderr/documentation/plans/p.md', undefined, false],
    ['services/clauderr/documentation/plans/p.md', '', false],
    ['services/other/documentation/p.md', 'services/clauderr', false],
    ['services/clauderr/package.json', 'services/clauderr', false],
    ['services/clauderr/../../package.json', 'services/clauderr', false],
    ['services/clauderr/documentation/../../../package.json', 'services/clauderr', false],
    ['.github/workflows/x.yml', 'services/clauderr', false],
    ['documentation/plans/p.md', '..', true],
    ['../documentation/p.md', '..', false],
    ['etc/documentation/p.md', '/etc', false],
    ['.github/documentation/x.md', '.github', false],
    ['.git/documentation/x.md', '.git', false],
    ['a b/documentation/x.md', 'a b', false],
    ['x/documentation/y.md', 'x\n..', false],
    ['/.git/documentation/x.md', './/.git', false],
    ['/.github/documentation/x.md', './//.github', false],
    ['/etc/documentation/x.md', './/etc', false],
    ['.GIT/documentation/x.md', './.GIT', false],
    ['a//b/documentation/x.md', 'a//b', false],
    ['a/.git/documentation/x.md', 'a/.git', false],
    ['a\\b/documentation/x.md', 'a\\b', false],
  ])('isCarryTargetAllowed(%s, %j) === %s', (targetPath, packageRoot, expected) => {
    expect(isCarryTargetAllowed(targetPath, packageRoot)).toBe(expected);
  });

  test('infers verified workspace package roots from repoRoot when packageRoot is omitted', () => {
    withTempDir('allowlist-ws-', (dir) => {
      withTempDir('allowlist-outside-', (outside) => {
        fs.mkdirSync(path.join(dir, 'apps/voyage'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'services/clauderr'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'packages/core'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'scripts/sub'), { recursive: true });
        fs.symlinkSync(outside, path.join(dir, 'apps/escape'));

        expect(isCarryTargetAllowed('apps/voyage/documentation/decisions/ADR-005.md', undefined, dir)).toBe(true);
        expect(isCarryTargetAllowed('apps/voyage/ARCHITECTURE.md', undefined, dir)).toBe(true);
        expect(isCarryTargetAllowed('services/clauderr/documentation/plans/p.md', '', dir)).toBe(true);
        expect(isCarryTargetAllowed('packages/core/documentation/guide.md', undefined, dir)).toBe(true);

        // Unverified, non-workspace, traversal, non-doc, and symlink-escape targets remain blocked.
        expect(isCarryTargetAllowed('apps/missing/documentation/p.md', undefined, dir)).toBe(false);
        expect(isCarryTargetAllowed('scripts/sub/documentation/p.md', undefined, dir)).toBe(false);
        expect(isCarryTargetAllowed('apps/voyage/package.json', undefined, dir)).toBe(false);
        expect(isCarryTargetAllowed('apps/voyage/documentation/../../../package.json', undefined, dir)).toBe(false);
        expect(isCarryTargetAllowed('.github/workflows/ci.yml', undefined, dir)).toBe(false);
        expect(isCarryTargetAllowed('.git/hooks/pre-commit', undefined, dir)).toBe(false);
        expect(isCarryTargetAllowed('apps/escape/documentation/p.md', undefined, dir)).toBe(false);

        // Explicit packageRoot does not fall back to inferring another workspace package.
        expect(isCarryTargetAllowed('apps/voyage/documentation/p.md', 'services/clauderr', dir)).toBe(false);
      });
    });
  });

  test('carryManifest carries a package-tree target only with the package root', () => {
    withTempDir('carry-pkg', (dir) => {
      const staged = path.join(dir, '.blackhole/staged/5');
      fs.mkdirSync(staged, { recursive: true });
      fs.writeFileSync(path.join(staged, 'p.md'), '---\ntype: plan\n---\n# P\n');
      const manifest: Manifest = {
        issue: 5,
        updated_at: '2026-01-01T00:00:00.000Z',
        entries: [
          {
            route: 'plan',
            sub_mode: null,
            produced_by: 'planner',
            declared_at: '2026-01-01T00:00:00.000Z',
            staged_path: '.blackhole/staged/5/p.md',
            target_path: 'services/clauderr/documentation/plans/p.md',
            target_kind: 'new_file',
          },
        ],
      };
      const without = carryManifest(manifest, dir, { docsGovernanceActive: true });
      expect(without.carriedPaths).toEqual([]);
      expect(without.skippedEntries[0].reason).toContain('outside the carry allowlist');
      const withRoot = carryManifest(manifest, dir, { docsGovernanceActive: true, packageRoot: 'services/clauderr' });
      expect(withRoot.carriedPaths).toEqual(['services/clauderr/documentation/plans/p.md']);
      expect(fs.existsSync(path.join(dir, 'services/clauderr/documentation/plans/p.md'))).toBe(true);
    });
  });
});

describe('carryManifest — path containment (issue #752)', () => {
  const baseEntry = {
    route: 'plan',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-08-06T17:58:00.000Z',
    staged_path: '.blackhole/staged/1/plan-x.md',
    target_path: 'documentation/plans/plan-x.md',
    target_kind: 'new_file' as const,
  };

  const manifestOf = (overrides: Partial<typeof baseEntry>): Manifest => ({
    issue: 1,
    updated_at: 'x',
    entries: [{ ...baseEntry, ...overrides }],
  });

  const writeStaged = (root: string, relPath: string): void => {
    const abs = path.join(root, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, '---\ntype: plan\nstatus: current\n---\n# Plan\n');
  };

  // repoRoot/stagingRoot are nested one level inside the fixture dir so a `..` escape lands
  // somewhere the fixture still owns and cleans up, rather than in the bare OS tmpdir. `.git` is
  // a real directory (clone-shaped), not the worktree's `.git` file — the shape the AC1
  // allowlist test for `.git/hooks/pre-commit` (issue #784) needs to reach a write path that
  // would have been possible pre-fix.
  const withRoots = (fn: (dir: string, repoRoot: string) => void): void =>
    withTempDir('carry-containment', (dir) => {
      const repoRoot = path.join(dir, 'repo');
      fs.mkdirSync(repoRoot);
      fs.mkdirSync(path.join(repoRoot, '.git'));
      fn(dir, repoRoot);
    });

  test('a target_path escaping repoRoot via ".." is skipped with a containment reason, and nothing is written outside repoRoot', () => {
    withRoots((dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);

      const outcome = carryManifest(manifestOf({ target_path: '../escape.md' }), repoRoot);

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.index).toBe(0);
      expect(outcome.skippedEntries[0]!.reason).toContain('target_path');
      expect(outcome.skippedEntries[0]!.reason).toContain(repoRoot);
      expect(fs.existsSync(path.join(dir, 'escape.md'))).toBe(false);
    });
  });

  test('a staged_path escaping stagingRoot via ".." is skipped on containment grounds, not merely because the file is absent', () => {
    withRoots((dir, repoRoot) => {
      const stagingRoot = path.join(dir, 'staging');
      fs.mkdirSync(stagingRoot);
      // A real, readable file outside stagingRoot: the read must be refused for escaping its
      // root, which the existing absent-staged-file throw would never catch.
      fs.writeFileSync(path.join(dir, 'secret.md'), '# secret\n');

      const outcome = carryManifest(manifestOf({ staged_path: '../secret.md' }), repoRoot, { stagingRoot });

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.index).toBe(0);
      expect(outcome.skippedEntries[0]!.reason).toContain('staged_path');
      expect(outcome.skippedEntries[0]!.reason).toContain(stagingRoot);
      expect(fs.existsSync(path.join(repoRoot, baseEntry.target_path))).toBe(false);
    });
  });

  test('a lexically-contained target_path is still rejected when an intermediate directory is a symlink pointing out of repoRoot', () => {
    withRoots((dir, repoRoot) => {
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, path.join(repoRoot, 'documentation'));
      writeStaged(repoRoot, baseEntry.staged_path);

      const outcome = carryManifest(manifestOf({}), repoRoot);

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain('target_path');
      expect(fs.existsSync(path.join(outside, 'plans', 'plan-x.md'))).toBe(false);
    });
  });

  test('an absolute-looking target_path stays contained under repoRoot but is skipped by the allowlist', () => {
    // Was a "keeps carrying" regression guard for the corrected expectation recorded in
    // `.blackhole/plans/issue-752.md` § Design Rulings: `path.join(root, '/etc/passwd')` is
    // `<root>/etc/passwd` — `path.join`, unlike `path.resolve`, does not treat a later absolute
    // segment as an anchor reset — so this input never escapes `repoRoot`, and that containment
    // property still holds unchanged. Issue #784's AC1 allowlist now supersedes it: containment
    // alone was never sufficient to make a target_path *safe to write*, which is the whole
    // premise of #784 — `/etc/passwd` is neither `documentation/**` nor `ARCHITECTURE.md`, so it
    // must be skipped, not carried.
    withRoots((_dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);

      const outcome = carryManifest(manifestOf({ target_path: '/etc/passwd' }), repoRoot);

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain('/etc/passwd');
      expect(outcome.skippedEntries[0]!.reason).toContain('allowlist');
      expect(fs.existsSync(path.join(repoRoot, 'etc', 'passwd'))).toBe(false);
    });
  });

  test('a root-level ARCHITECTURE.md append_row target is inside repoRoot and keeps carrying', () => {
    withRoots((_dir, repoRoot) => {
      const stagedRel = '.blackhole/staged/1/architecture-active-constraint.md';
      const stagedAbs = path.join(repoRoot, stagedRel);
      fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
      fs.writeFileSync(stagedAbs, '- Never write directly to queue.json from a worker (ADR-021)');
      fs.writeFileSync(path.join(repoRoot, 'ARCHITECTURE.md'), '# ARCHITECTURE\n\n## Active Constraints\n');

      const outcome = carryManifest(
        manifestOf({ staged_path: stagedRel, target_path: 'ARCHITECTURE.md', target_kind: 'append_row' }),
        repoRoot,
      );

      expect(outcome.skippedEntries).toEqual([]);
      expect(outcome.carriedPaths).toEqual(['ARCHITECTURE.md']);
      expect(fs.readFileSync(path.join(repoRoot, 'ARCHITECTURE.md'), 'utf-8')).toContain('(ADR-021)');
    });
  });

  test('an escaping entry does not stop the rest of the manifest from carrying', () => {
    withRoots((dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);
      const manifest: Manifest = {
        issue: 1,
        updated_at: 'x',
        entries: [{ ...baseEntry, target_path: '../escape.md' }, { ...baseEntry }],
      };

      const outcome = carryManifest(manifest, repoRoot);

      // + documentation/INDEX.md — auto-regenerated because the surviving entry's target_path
      // is under documentation/ (issue #832, ADR-031 Phase 2).
      expect(outcome.carriedPaths).toEqual([baseEntry.target_path, 'documentation/INDEX.md']);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.index).toBe(0);
      expect(fs.existsSync(path.join(dir, 'escape.md'))).toBe(false);
      expect(fs.existsSync(path.join(repoRoot, baseEntry.target_path))).toBe(true);
    });
  });

  test('a target_path of "package.json" is contained under repoRoot but rejected by the allowlist (issue #784 AC1)', () => {
    withRoots((_dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);

      const outcome = carryManifest(manifestOf({ target_path: 'package.json' }), repoRoot);

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain('package.json');
      expect(outcome.skippedEntries[0]!.reason).toContain('allowlist');
      expect(fs.existsSync(path.join(repoRoot, 'package.json'))).toBe(false);
    });
  });

  test('a target_path of ".github/workflows/verify.yml" is contained under repoRoot but rejected by the allowlist (issue #784 AC1)', () => {
    withRoots((_dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);

      const outcome = carryManifest(
        manifestOf({ target_path: '.github/workflows/verify.yml' }),
        repoRoot,
      );

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain('.github/workflows/verify.yml');
      expect(outcome.skippedEntries[0]!.reason).toContain('allowlist');
      expect(fs.existsSync(path.join(repoRoot, '.github', 'workflows', 'verify.yml'))).toBe(false);
    });
  });

  test('a target_path of ".git/hooks/pre-commit" under a clone-shaped repoRoot (real .git dir) is rejected by the allowlist, not merely by ENOTDIR (issue #784 AC1)', () => {
    // withRoots makes `.git` a real directory (clone shape), so pre-fix this write path was
    // reachable and would have succeeded — unlike the worktree shape (`.git` as a file), which
    // the pre-fix code already accidentally blocked via ENOTDIR. The allowlist must reject this
    // target_path outright, independent of the filesystem shape underneath it.
    withRoots((_dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);

      const outcome = carryManifest(manifestOf({ target_path: '.git/hooks/pre-commit' }), repoRoot);

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain('.git/hooks/pre-commit');
      expect(outcome.skippedEntries[0]!.reason).toContain('allowlist');
      expect(fs.existsSync(path.join(repoRoot, '.git', 'hooks', 'pre-commit'))).toBe(false);
    });
  });

  test('a target_path of "documentation/../package.json" is skipped and a pre-existing package.json is left untouched (F-00380, V-SEC-01)', () => {
    // The traversal-bypass regression: `startsWith('documentation/')` on the raw string admits
    // this input (containment then admits it too, since path.join(repoRoot, 'documentation/../package.json')
    // genuinely resolves inside repoRoot) unless the allowlist predicate itself normalizes first.
    withRoots((_dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);
      const realPackageJson = path.join(repoRoot, 'package.json');
      fs.writeFileSync(realPackageJson, JSON.stringify({ name: 'real' }, null, 2));

      const outcome = carryManifest(manifestOf({ target_path: 'documentation/../package.json' }), repoRoot);

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain('documentation/../package.json');
      expect(outcome.skippedEntries[0]!.reason).toContain('allowlist');
      expect(fs.readFileSync(realPackageJson, 'utf-8')).not.toContain('PWNED');
    });
  });

  test('a target_path of "documentation/../.github/workflows/verify.yml" is skipped and no workflow file is written (F-00380, V-SEC-01)', () => {
    withRoots((_dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);

      const outcome = carryManifest(
        manifestOf({ target_path: 'documentation/../.github/workflows/verify.yml' }),
        repoRoot,
      );

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain(
        'documentation/../.github/workflows/verify.yml',
      );
      expect(outcome.skippedEntries[0]!.reason).toContain('allowlist');
      expect(fs.existsSync(path.join(repoRoot, '.github', 'workflows', 'verify.yml'))).toBe(false);
    });
  });

  test('a target_path of "documentation/a/../b.md" (legitimate .. that stays inside documentation/) still carries — the allowlist normalizes, it does not reject all ".."', () => {
    withRoots((_dir, repoRoot) => {
      writeStaged(repoRoot, baseEntry.staged_path);

      const outcome = carryManifest(manifestOf({ target_path: 'documentation/a/../b.md' }), repoRoot);

      expect(outcome.skippedEntries).toEqual([]);
      // + documentation/INDEX.md — auto-regenerated (issue #832, ADR-031 Phase 2).
      expect(outcome.carriedPaths).toEqual(['documentation/a/../b.md', 'documentation/INDEX.md']);
      expect(fs.existsSync(path.join(repoRoot, 'documentation', 'b.md'))).toBe(true);
    });
  });
});

describe('carryManifest — write-step failures are skipped, never fatal to the rest of the manifest (issue #784 AC2/AC3)', () => {
  const baseEntry = {
    route: 'plan',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-08-06T17:58:00.000Z',
    staged_path: '.blackhole/staged/1/plan-x.md',
    target_path: 'documentation/x.md',
    target_kind: 'new_file' as const,
  };

  test('a documentation/ target that hits ENOTDIR (documentation pre-created as a plain file) is skipped, and an unrelated ARCHITECTURE.md entry still carries', () => {
    withTempDir('carry-write-failure', (repoRoot) => {
      // Force ENOTDIR: `documentation` exists as a plain file, so mkdirSync(recursive) for
      // `documentation/x.md`'s parent directory fails — independent of the now-allowlist-blocked
      // `.git/hooks` vector, this exercises the write-step try/catch directly (AC3).
      fs.writeFileSync(path.join(repoRoot, 'documentation'), 'not a directory');

      const failingStagedAbs = path.join(repoRoot, baseEntry.staged_path);
      fs.mkdirSync(path.dirname(failingStagedAbs), { recursive: true });
      fs.writeFileSync(failingStagedAbs, '---\ntype: plan\nstatus: current\n---\n# Plan\n');

      const architectureStagedRel = '.blackhole/staged/1/architecture-active-constraint.md';
      const architectureStagedAbs = path.join(repoRoot, architectureStagedRel);
      fs.writeFileSync(
        architectureStagedAbs,
        '- Never write directly to queue.json from a worker (ADR-021)',
      );
      fs.writeFileSync(path.join(repoRoot, 'ARCHITECTURE.md'), '# ARCHITECTURE\n\n## Active Constraints\n');

      const manifest: Manifest = {
        issue: 1,
        updated_at: 'x',
        entries: [
          { ...baseEntry },
          {
            ...baseEntry,
            staged_path: architectureStagedRel,
            target_path: 'ARCHITECTURE.md',
            target_kind: 'append_row',
          },
        ],
      };

      const outcome = carryManifest(manifest, repoRoot);

      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.index).toBe(0);
      expect(outcome.skippedEntries[0]!.reason).toContain('documentation/x.md');
      expect(outcome.skippedEntries[0]!.reason).toContain('write failed');
      expect(outcome.carriedPaths).toEqual(['ARCHITECTURE.md']);
      expect(fs.readFileSync(path.join(repoRoot, 'ARCHITECTURE.md'), 'utf-8')).toContain('(ADR-021)');
    });
  });

  test('an append_row target that hits ENOTDIR (documentation pre-created as a plain file) is skipped, never thrown (symmetric to the new_file case above, issue #903 characterization)', () => {
    withTempDir('carry-write-failure-append-row', (repoRoot) => {
      // Same ENOTDIR forcing as the new_file test above, but targeting the append_row branch's
      // own try/catch (carry-staged-artifacts.ts:328-337) — previously unexercised for failure;
      // the existing end-to-end ARCHITECTURE.md case only exercises append_row's success path.
      // Retargeted from `documentation/INDEX.md` to `documentation/decisions/INDEX.md` (issue
      // #832, ADR-031 Phase 2): the former is no longer a live append_row target — it is skipped
      // before the write step is ever reached, so it can no longer exercise this failure path.
      fs.writeFileSync(path.join(repoRoot, 'documentation'), 'not a directory');

      const stagedRel = '.blackhole/staged/1/decisions-index-row.md';
      const stagedAbs = path.join(repoRoot, stagedRel);
      fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
      fs.writeFileSync(
        stagedAbs,
        '| ADR-021-durable-artifact-staging.md | Staged row for issue 1 | adr | accepted | on protocol change |',
      );

      const manifest: Manifest = {
        issue: 1,
        updated_at: 'x',
        entries: [
          {
            ...baseEntry,
            staged_path: stagedRel,
            target_path: 'documentation/decisions/INDEX.md',
            target_kind: 'append_row',
          },
        ],
      };

      const outcome = carryManifest(manifest, repoRoot);

      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.index).toBe(0);
      expect(outcome.skippedEntries[0]!.reason).toContain('documentation/decisions/INDEX.md');
      expect(outcome.skippedEntries[0]!.reason).toContain('write failed');
    });
  });

  test('the "declared staged_path absent" case still throws — write-step try/catch does not swallow it', () => {
    withTempDir('carry-staging-root', (stagingDir) => {
      withTempDir('carry-repo-root', (repoRoot) => {
        const manifest: Manifest = { issue: 1, updated_at: 'x', entries: [baseEntry] };

        expect(() => carryManifest(manifest, repoRoot, { stagingRoot: stagingDir })).toThrow();
      });
    });
  });
});

describe('docs_governance kill switch (issue #1400)', () => {
  const entry = {
    route: 'plan',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-08-06T17:58:00.000Z',
    staged_path: '.blackhole/staged/1/plan-x.md',
    target_path: 'documentation/plans/plan-x.md',
    target_kind: 'new_file' as const,
  };

  test('carryManifest with docsGovernanceActive:false writes no doc and no INDEX', () => {
    withTempDir('carry-kill-switch', (repoRoot) => {
      const stagedAbs = path.join(repoRoot, entry.staged_path);
      fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
      fs.writeFileSync(stagedAbs, '---\ntype: plan\nstatus: current\n---\n# Plan\n');
      const manifest: Manifest = { issue: 1, updated_at: 'x', entries: [entry] };

      const outcome = carryManifest(manifest, repoRoot, { docsGovernanceActive: false });

      expect(outcome).toEqual({ carriedPaths: [], skippedEntries: [], preservedEntries: [], notes: [] });
      expect(fs.existsSync(path.join(repoRoot, entry.target_path))).toBe(false);
      expect(fs.existsSync(path.join(repoRoot, 'documentation/INDEX.md'))).toBe(false);
    });
  });

  const resolveWith = (config: unknown | null): boolean => {
    let result = false;
    withTempDir('carry-config', (dir) => {
      const configPath = path.join(dir, 'config.json');
      if (config !== null) fs.writeFileSync(configPath, JSON.stringify(config));
      result = resolveDocsGovernanceActive(configPath);
    });
    return result;
  };

  test('absent config file, absent block, or enabled unset all resolve active (config-template.md SSOT row)', () => {
    expect(resolveWith(null)).toBe(true);
    expect(resolveWith({})).toBe(true);
    expect(resolveWith({ docs_governance: {} })).toBe(true);
    expect(resolveWith({ docs_governance: { write_governance: false } })).toBe(true);
  });

  test('explicit false on enabled resolves inert', () => {
    expect(resolveWith({ docs_governance: { enabled: false } })).toBe(false);
  });

  test('enabled:true resolves active; a legacy write_governance value, true or false, is ignored', () => {
    expect(resolveWith({ docs_governance: { enabled: true } })).toBe(true);
    expect(resolveWith({ docs_governance: { enabled: true, write_governance: true } })).toBe(true);
    expect(resolveWith({ docs_governance: { enabled: true, write_governance: false } })).toBe(true);
  });
});

describe('carryManifest - symlinked carry targets', () => {
  const entryFor = (target_path: string, target_kind: 'new_file' = 'new_file') => ({
    route: 'plan',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-08-06T17:58:00.000Z',
    staged_path: '.blackhole/staged/1/plan-x.md',
    target_path,
    target_kind,
  });
  const manifestFor = (target_path: string): Manifest => ({ issue: 1, updated_at: 'x', entries: [entryFor(target_path)] });

  // A real temp repo whose protected trees exist, so a write through a link is observable.
  const withRepo = (fn: (repoRoot: string) => void): void =>
    withTempDir('carry-symlink', (dir) => {
      const repoRoot = path.join(dir, 'repo');
      for (const protectedDir of ['.git', '.github', 'hooks', 'pkg']) fs.mkdirSync(path.join(repoRoot, protectedDir), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, 'package.json'), '{"name":"keep"}\n');
      const staged = path.join(repoRoot, '.blackhole/staged/1/plan-x.md');
      fs.mkdirSync(path.dirname(staged), { recursive: true });
      fs.writeFileSync(staged, '---\ntype: plan\nstatus: current\n---\n# Plan\n');
      fn(repoRoot);
    });

  const expectRefused = (outcome: ReturnType<typeof carryManifest>): void => {
    expect(outcome.carriedPaths).toEqual([]);
    expect(outcome.skippedEntries).toHaveLength(1);
    expect(outcome.skippedEntries[0]!.reason).toContain('symlink');
  };

  // The fail-closed leg's own reason: a bare 'symlink' substring also matches the temp dir name
  // and the write-failure message, so only this phrase proves the dangling link was refused up front.
  const expectUnresolvable = (outcome: ReturnType<typeof carryManifest>): void => {
    expect(outcome.carriedPaths).toEqual([]);
    expect(outcome.skippedEntries).toHaveLength(1);
    expect(outcome.skippedEntries[0]!.reason).toContain('cannot be resolved');
  };

  test.skipIf(!supportsSymlinks())('a root documentation dir symlinked to .github is refused and .github stays untouched', () => {
    withRepo((repoRoot) => {
      fs.symlinkSync(path.join(repoRoot, '.github'), path.join(repoRoot, 'documentation'));
      expectRefused(carryManifest(manifestFor('documentation/x.md'), repoRoot));
      expect(fs.existsSync(path.join(repoRoot, '.github/x.md'))).toBe(false);
    });
  });

  test.skipIf(!supportsSymlinks())('a package documentation dir symlinked to hooks is refused under --package-root', () => {
    withRepo((repoRoot) => {
      fs.symlinkSync(path.join(repoRoot, 'hooks'), path.join(repoRoot, 'pkg/documentation'));
      expectRefused(carryManifest(manifestFor('pkg/documentation/x.md'), repoRoot, { packageRoot: 'pkg' }));
      expect(fs.existsSync(path.join(repoRoot, 'hooks/x.md'))).toBe(false);
    });
  });

  test.skipIf(!supportsSymlinks())('a symlink file onto package.json is refused and its bytes are unchanged', () => {
    withRepo((repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation'));
      fs.symlinkSync('../package.json', path.join(repoRoot, 'documentation/y.md'));
      expectRefused(carryManifest(manifestFor('documentation/y.md'), repoRoot));
      expect(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf-8')).toBe('{"name":"keep"}\n');
    });
  });

  test.skipIf(!supportsSymlinks())('a dangling symlink file into .github is refused and its target is not created', () => {
    withRepo((repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation'));
      fs.symlinkSync('../.github/z.md', path.join(repoRoot, 'documentation/z.md'));
      expectRefused(carryManifest(manifestFor('documentation/z.md'), repoRoot));
      expect(fs.existsSync(path.join(repoRoot, '.github/z.md'))).toBe(false);
    });
  });

  test.skipIf(!supportsSymlinks())('a dangling symlink file in a subdirectory into .github/workflows is refused and its target is not created', () => {
    withRepo((repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation/sub'), { recursive: true });
      fs.mkdirSync(path.join(repoRoot, '.github/workflows'), { recursive: true });
      fs.symlinkSync('../../.github/workflows/z.yml', path.join(repoRoot, 'documentation/sub/z.md'));
      expectUnresolvable(carryManifest(manifestFor('documentation/sub/z.md'), repoRoot));
      expect(fs.existsSync(path.join(repoRoot, '.github/workflows/z.yml'))).toBe(false);
    });
  });

  test.skipIf(!supportsSymlinks())('a dangling directory symlink with a deep tail into .github/workflows is refused and nothing is created', () => {
    withRepo((repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation'));
      fs.mkdirSync(path.join(repoRoot, '.github/workflows'), { recursive: true });
      fs.symlinkSync('../.github/workflows/newdir', path.join(repoRoot, 'documentation/d'));
      expectUnresolvable(carryManifest(manifestFor('documentation/d/a/b/x.yml'), repoRoot));
      expect(fs.existsSync(path.join(repoRoot, '.github/workflows/newdir'))).toBe(false);
    });
  });

  test.skipIf(!supportsSymlinks())('a dangling documentation/INDEX.md symlink into .github is not created by index regeneration', () => {
    withRepo((repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation'));
      fs.symlinkSync('../.github/INDEX.md', path.join(repoRoot, 'documentation/INDEX.md'));
      const outcome = carryManifest(manifestFor('documentation/plans/x.md'), repoRoot);
      expect(fs.existsSync(path.join(repoRoot, '.github/INDEX.md'))).toBe(false);
      expect(outcome.carriedPaths).not.toContain('documentation/INDEX.md');
      expect(outcome.skippedEntries.some((s) => s.index === -1 && s.reason.includes('symlink'))).toBe(true);
    });
  });

  test.skipIf(!supportsSymlinks())('an existing documentation/INDEX.md symlink into hooks is not overwritten by index regeneration', () => {
    withRepo((repoRoot) => {
      fs.mkdirSync(path.join(repoRoot, 'documentation'));
      fs.writeFileSync(path.join(repoRoot, 'hooks/INDEX.md'), 'keep\n');
      fs.symlinkSync('../hooks/INDEX.md', path.join(repoRoot, 'documentation/INDEX.md'));
      const outcome = carryManifest(manifestFor('documentation/plans/x.md'), repoRoot);
      expect(fs.readFileSync(path.join(repoRoot, 'hooks/INDEX.md'), 'utf-8')).toBe('keep\n');
      expect(outcome.carriedPaths).not.toContain('documentation/INDEX.md');
      expect(outcome.skippedEntries.some((s) => s.index === -1 && s.reason.includes('symlink'))).toBe(true);
    });
  });

  test('a package root named hooks cannot carry into the protected hooks tree', () => {
    withRepo((repoRoot) => {
      const outcome = carryManifest(manifestFor('hooks/documentation/x.md'), repoRoot, { packageRoot: 'hooks' });
      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries[0]!.reason).toContain('protected');
      expect(fs.existsSync(path.join(repoRoot, 'hooks/documentation/x.md'))).toBe(false);
    });
  });

  test.skipIf(!supportsSymlinks())('plain (non-symlink) targets still carry, including through a symlinked repo parent', () => {
    withRepo((repoRoot) => {
      const link = `${repoRoot}-link`;
      fs.symlinkSync(repoRoot, link);
      for (const [root, target, packageRoot] of [
        [repoRoot, 'documentation/plans/a.md', undefined],
        [repoRoot, 'pkg/documentation/b.md', 'pkg'],
        [link, 'documentation/plans/c.md', undefined],
      ] as const) {
        const outcome = carryManifest(manifestFor(target), root, { packageRoot, stagingRoot: repoRoot });
        expect(outcome.skippedEntries).toEqual([]);
        expect(outcome.carriedPaths).toContain(target);
        expect(fs.existsSync(path.join(repoRoot, target))).toBe(true);
      }
    });
  });
});

describe('carryManifest — status vocabulary normalization and in-PR plan closure', () => {
  const entry = {
    route: 'design',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-08-06T17:58:00.000Z',
    staged_path: '.blackhole/staged/1/doc.md',
    target_path: 'documentation/reference/doc-x.md',
    target_kind: 'new_file' as const,
  };

  const carryOne = (overrides: Partial<typeof entry>, status: string, issueStaysOpen?: boolean): string =>
    withTempDir('carry-status', (repoRoot) => {
      const staged = path.join(repoRoot, entry.staged_path);
      fs.mkdirSync(path.dirname(staged), { recursive: true });
      fs.writeFileSync(staged, `---\ntype: reference\nstatus: ${status}\nreview_trigger: quarterly\ncreated: 2026-01-01\nlast_updated: 2026-01-01\n---\n# Doc\n`);
      const manifest: Manifest = { issue: 1, updated_at: 'x', entries: [{ ...entry, ...overrides }] };
      carryManifest(manifest, repoRoot, { today: '2026-08-06', issueStaysOpen });
      return fs.readFileSync(path.join(repoRoot, overrides.target_path ?? entry.target_path), 'utf-8');
    });

  test('a verbatim non-plan doc with status final lands as current plus outcome final', () => {
    const out = carryOne({}, 'final');
    expect(out).toContain('status: current\noutcome: final\n');
    expect(out).not.toContain('status: final');
  });

  test('a route plan entry lands archived plus outcome implemented, in place', () => {
    const out = carryOne({ route: 'plan', target_path: 'documentation/plans/plan-x.md' }, 'current');
    expect(out).toContain('status: archived\noutcome: implemented\n');
  });

  test.each(['current', 'draft'])('a route plan entry with status %s lands current with no outcome when the issue stays open', (status) => {
    const out = carryOne({ route: 'plan', target_path: 'documentation/plans/plan-x.md' }, status, true);
    expect(out).toContain('status: current\n');
    expect(out).not.toContain('outcome:');
  });

  test('an ADR target keeps its own status enum untouched', () => {
    const out = carryOne({ target_path: 'documentation/decisions/ADR-001-x.md' }, 'accepted');
    expect(out).toContain('status: accepted\n');
    expect(out).not.toContain('outcome:');
  });

  test('an unknown status is left unchanged', () => {
    const out = carryOne({}, 'wip');
    expect(out).toContain('status: wip\n');
    expect(out).not.toContain('outcome:');
  });

  test('a rewrite-branch investigator note keeps the rewrite output status', () => {
    const out = carryOne({ route: 'analyze', sub_mode: 'analyze', produced_by: 'investigator', target_path: 'documentation/audits/analysis-x.md' }, 'final');
    expect(out).toContain('status: current\n');
    expect(out).not.toContain('outcome:');
  });
});

describe('carryManifest — new_file whose target already exists', () => {
  const entryFor = (stagedPath: string, targetPath: string, route = 'plan') => ({
    route,
    sub_mode: null,
    produced_by: route === 'review' ? 'implementer' : 'planner',
    declared_at: '2026-12-03T00:00:00.000Z',
    staged_path: stagedPath,
    target_path: targetPath,
    target_kind: 'new_file',
  });
  const manifestOf = (...entries: Manifest['entries']): Manifest => ({
    issue: 1831,
    updated_at: '2026-12-03T00:00:00.000Z',
    entries,
  });
  const put = (root: string, rel: string, content: string): void => {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };
  const staged = '.blackhole/staged/1831/plan-x.md';
  const target = 'documentation/plans/plan-x.md';
  const stagedDoc = '---\ntype: plan\nstatus: current\n---\n# Plan\n\nstaged revision\n';
  const committed = '---\ntype: plan\nstatus: current\n---\n# Plan\n\n## Scope Amendments\n\nadded\n';
  const read = (root: string, rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

  test('a target this PR added or changed is left byte-identical and reported as preserved', () => {
    withTempDir('carry-preserve-owned', (repoRoot) => {
      put(repoRoot, staged, stagedDoc);
      put(repoRoot, target, committed);

      const outcome = carryManifest(manifestOf(entryFor(staged, target)), repoRoot, {
        today: '2026-12-03',
        ownershipOf: () => 'pr-owned',
      });

      expect(read(repoRoot, target)).toBe(committed);
      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toEqual([]);
      expect(outcome.preservedEntries).toEqual([{ index: 0, target_path: target, reason: 'changed by this PR' }]);
    });
  });

  test('a target inherited unchanged from the base takes the staged update', () => {
    withTempDir('carry-update-inherited', (repoRoot) => {
      put(repoRoot, staged, stagedDoc);
      put(repoRoot, target, committed);
      const asked: string[] = [];

      const outcome = carryManifest(manifestOf(entryFor(staged, target)), repoRoot, {
        today: '2026-12-03',
        ownershipOf: (t) => {
          asked.push(t);
          return 'inherited';
        },
      });

      expect(asked).toEqual([target]);
      expect(read(repoRoot, target)).toContain('staged revision');
      expect(outcome.carriedPaths).toEqual([target, 'documentation/INDEX.md']);
      expect(outcome.preservedEntries).toEqual([]);
    });
  });

  test('unknown ownership, the library default, preserves and names the base ref', () => {
    withTempDir('carry-preserve-unknown', (repoRoot) => {
      put(repoRoot, staged, stagedDoc);
      put(repoRoot, target, committed);

      const outcome = carryManifest(manifestOf(entryFor(staged, target)), repoRoot, {
        today: '2026-12-03',
        baseRef: 'origin/main',
      });

      expect(read(repoRoot, target)).toBe(committed);
      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.preservedEntries).toEqual([
        { index: 0, target_path: target, reason: 'ownership unknown against origin/main' },
      ]);
    });
  });

  test('a review artifact is re-rendered over a copy this PR already committed', () => {
    withTempDir('carry-review-rerender', (repoRoot) => {
      const reviewStaged = '.blackhole/staged/1831/review-x.md';
      const reviewTarget = 'documentation/reviews/review-x.md';
      put(repoRoot, reviewStaged, '---\ntype: review\nstatus: current\n---\n# Review\n\nround 2\n');
      put(repoRoot, reviewTarget, '---\ntype: review\nstatus: current\n---\n# Review\n\nround 1\n');

      const outcome = carryManifest(manifestOf(entryFor(reviewStaged, reviewTarget, 'review')), repoRoot, {
        today: '2026-12-03',
        ownershipOf: () => 'pr-owned',
      });

      expect(read(repoRoot, reviewTarget)).toContain('round 2');
      expect(outcome.carriedPaths).toContain(reviewTarget);
      expect(outcome.preservedEntries).toEqual([]);
    });
  });

  test('two entries on one target in a run chain, the later one winning', () => {
    withTempDir('carry-chain-same-target', (repoRoot) => {
      const later = '.blackhole/staged/1831/plan-x-later.md';
      put(repoRoot, staged, stagedDoc);
      put(repoRoot, later, stagedDoc.replace('staged revision', 'later revision'));

      const outcome = carryManifest(manifestOf(entryFor(staged, target), entryFor(later, target)), repoRoot, {
        today: '2026-12-03',
      });

      expect(read(repoRoot, target)).toContain('later revision');
      expect(outcome.carriedPaths).toEqual([target, target, 'documentation/INDEX.md']);
      expect(outcome.preservedEntries).toEqual([]);
    });
  });

  test('an existing target already planned by a review entry chains instead of being preserved', () => {
    withTempDir('carry-chain-existing-target', (repoRoot) => {
      const reviewStaged = '.blackhole/staged/1831/review-x.md';
      put(repoRoot, reviewStaged, stagedDoc.replace('staged revision', 'review render'));
      put(repoRoot, staged, stagedDoc);
      put(repoRoot, target, committed);

      const outcome = carryManifest(manifestOf(entryFor(reviewStaged, target, 'review'), entryFor(staged, target)), repoRoot, {
        today: '2026-12-03',
        ownershipOf: () => 'pr-owned',
      });

      expect(read(repoRoot, target)).toContain('staged revision');
      expect(outcome.carriedPaths).toEqual([target, target, 'documentation/INDEX.md']);
      expect(outcome.preservedEntries).toEqual([]);
    });
  });

  test('an absent target is still carried', () => {
    withTempDir('carry-absent-target', (repoRoot) => {
      put(repoRoot, staged, stagedDoc);

      const outcome = carryManifest(manifestOf(entryFor(staged, target)), repoRoot, { today: '2026-12-03' });

      expect(outcome.carriedPaths).toContain(target);
      expect(fs.existsSync(path.join(repoRoot, target))).toBe(true);
    });
  });
});

describe('carryManifest — normalized target_path dispatch for append_row and new_file (issue #3530)', () => {
  const appendEntry = (staged_path: string, target_path: string) => ({
    route: 'design',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-12-26T00:00:00.000Z',
    staged_path,
    target_path,
    target_kind: 'append_row' as const,
  });

  test('package-scoped ARCHITECTURE.md dispatches to appendConstraintBulletIfAbsent and is idempotent', () => {
    withTempDir('carry-pkg-arch', (repoRoot) => {
      const stagedRel = '.blackhole/staged/3530/constraint.md';
      const bullet = '- Keep imports acyclic (ADR-005)';
      fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, stagedRel), `${bullet}\n`);

      const archAbs = path.join(repoRoot, 'services/app/ARCHITECTURE.md');
      fs.mkdirSync(path.dirname(archAbs), { recursive: true });
      fs.writeFileSync(archAbs, '# App Architecture\n\n## Active Constraints\n');

      const manifest: Manifest = {
        issue: 3530,
        updated_at: '2026-12-26T00:00:00.000Z',
        entries: [appendEntry(stagedRel, 'services/app/ARCHITECTURE.md')],
      };

      const first = carryManifest(manifest, repoRoot, {
        packageRoot: 'services/app',
        docsGovernanceActive: true,
        today: '2026-12-26',
      });
      expect(first.skippedEntries).toEqual([]);
      expect(first.carriedPaths).toEqual(['services/app/ARCHITECTURE.md']);
      expect(fs.readFileSync(archAbs, 'utf-8')).toBe(`# App Architecture\n\n## Active Constraints\n${bullet}\n`);

      const second = carryManifest(manifest, repoRoot, {
        packageRoot: 'services/app',
        docsGovernanceActive: true,
        today: '2026-12-26',
      });
      expect(second.skippedEntries).toEqual([]);
      expect(second.carriedPaths).toEqual([]);
    });
  });

  test('./-prefixed package-scoped ARCHITECTURE.md and unnormalized packageRoot dispatch to appendConstraintBulletIfAbsent', () => {
    withTempDir('carry-dot-pkg-arch', (repoRoot) => {
      const stagedRel = '.blackhole/staged/3530/constraint.md';
      const bullet = '- Keep imports acyclic (ADR-005)';
      fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, stagedRel), `${bullet}\n`);

      const archAbs = path.join(repoRoot, 'services/app/ARCHITECTURE.md');
      fs.mkdirSync(path.dirname(archAbs), { recursive: true });
      fs.writeFileSync(archAbs, '# App Architecture\n\n## Active Constraints\n');

      const manifest: Manifest = {
        issue: 3530,
        updated_at: '2026-12-26T00:00:00.000Z',
        entries: [appendEntry(stagedRel, './services/app/ARCHITECTURE.md')],
      };

      const outcome = carryManifest(manifest, repoRoot, {
        packageRoot: './services/app/',
        docsGovernanceActive: true,
        today: '2026-12-26',
      });
      expect(outcome.skippedEntries).toEqual([]);
      expect(outcome.carriedPaths).toEqual(['./services/app/ARCHITECTURE.md']);
      expect(fs.readFileSync(archAbs, 'utf-8')).toBe(`# App Architecture\n\n## Active Constraints\n${bullet}\n`);
    });
  });

  test('./ARCHITECTURE.md dispatches to appendConstraintBulletIfAbsent and is idempotent', () => {
    withTempDir('carry-dot-arch', (repoRoot) => {
      const stagedRel = '.blackhole/staged/3530/constraint.md';
      const bullet = '- Keep imports acyclic (ADR-005)';
      fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, stagedRel), `${bullet}\n`);

      const archAbs = path.join(repoRoot, 'ARCHITECTURE.md');
      fs.writeFileSync(archAbs, '# ARCHITECTURE\n\n## Active Constraints\n');

      const manifest: Manifest = {
        issue: 3530,
        updated_at: '2026-12-26T00:00:00.000Z',
        entries: [appendEntry(stagedRel, './ARCHITECTURE.md')],
      };

      const first = carryManifest(manifest, repoRoot, { today: '2026-12-26' });
      expect(first.skippedEntries).toEqual([]);
      expect(first.carriedPaths).toEqual(['./ARCHITECTURE.md']);
      expect(fs.readFileSync(archAbs, 'utf-8')).toBe(`# ARCHITECTURE\n\n## Active Constraints\n${bullet}\n`);

      const second = carryManifest(manifest, repoRoot, { today: '2026-12-26' });
      expect(second.skippedEntries).toEqual([]);
      expect(second.carriedPaths).toEqual([]);
    });
  });

  test('./documentation/INDEX.md append_row is skipped as retired, not piped into appendPipeTableRowIfAbsent', () => {
    withTempDir('carry-dot-root-index', (repoRoot) => {
      const stagedRel = '.blackhole/staged/3530/index-row.md';
      fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, stagedRel), '| documentation/audits/foo.md | s | analysis | current | on file change |');

      const indexAbs = path.join(repoRoot, 'documentation/INDEX.md');
      const initialIndex = '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
      fs.mkdirSync(path.dirname(indexAbs), { recursive: true });
      fs.writeFileSync(indexAbs, initialIndex);

      const manifest: Manifest = {
        issue: 3530,
        updated_at: '2026-12-26T00:00:00.000Z',
        entries: [appendEntry(stagedRel, './documentation/INDEX.md')],
      };

      const outcome = carryManifest(manifest, repoRoot, { today: '2026-12-26' });
      expect(outcome.carriedPaths).toEqual([]);
      expect(outcome.skippedEntries).toHaveLength(1);
      expect(outcome.skippedEntries[0]!.reason).toContain('regenerated automatically');
      expect(fs.readFileSync(indexAbs, 'utf-8')).toBe(initialIndex);
    });
  });

  test.each([
    ['documentation/plans/INDEX.md', 'documentation/plans/INDEX.md'],
    ['./documentation/plans/INDEX.md', 'documentation/plans/INDEX.md'],
    ['documentation/reviews/INDEX.md', 'documentation/reviews/INDEX.md'],
  ])(
    'per-folder generated index append_row (%s) is skipped as retired and leaves the file byte-identical (#4047)',
    (targetPath, canonicalPath) => {
      withTempDir('carry-subfolder-index-retired', (repoRoot) => {
        const stagedRel = '.blackhole/staged/4047/sub-index-row.md';
        fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, stagedRel), '| item.md | s | plan | current | on release |');

        const indexAbs = path.join(repoRoot, canonicalPath);
        const initialIndex =
          '# Subfolder Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
        fs.mkdirSync(path.dirname(indexAbs), { recursive: true });
        fs.writeFileSync(indexAbs, initialIndex);

        const manifest: Manifest = {
          issue: 4047,
          updated_at: '2026-12-26T00:00:00.000Z',
          entries: [appendEntry(stagedRel, targetPath)],
        };

        const outcome = carryManifest(manifest, repoRoot, { today: '2026-12-26' });
        expect(outcome.carriedPaths).toEqual([]);
        expect(outcome.skippedEntries).toHaveLength(1);
        expect(outcome.skippedEntries[0]!.reason).toContain(canonicalPath);
        expect(outcome.skippedEntries[0]!.reason).toContain('regenerated automatically');
        expect(fs.readFileSync(indexAbs, 'utf-8')).toBe(initialIndex);
      });
    },
  );

  test.each(['documentation/plans/INDEX.md', 'documentation/reviews/INDEX.md'])(
    'append_row for a foreign %s is applied',
    (targetPath) => {
      withTempDir('carry-subfolder-index-foreign-row', (repoRoot) => {
        const stagedRel = '.blackhole/staged/7/row.md';
        fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, stagedRel), '| item.md | note | plan | current | never |');

        const indexAbs = path.join(repoRoot, targetPath);
        fs.mkdirSync(path.dirname(indexAbs), { recursive: true });
        fs.writeFileSync(indexAbs, '# Mine\n\n| Path | Summary | Type | Status | Review trigger |\n|---|---|---|---|---|\n| a.md | kept | plan | current | never |\n');

        const manifest: Manifest = { issue: 7, updated_at: '2026-12-26T00:00:00.000Z', entries: [appendEntry(stagedRel, targetPath)] };
        const outcome = carryManifest(manifest, repoRoot, { today: '2026-12-26' });

        expect(outcome.skippedEntries).toEqual([]);
        expect(outcome.carriedPaths).toEqual([targetPath]);
        expect(fs.readFileSync(indexAbs, 'utf-8')).toContain('| item.md | note | plan | current | never |');
      });
    },
  );

  test('./documentation/ new_file still validates index renderability and regenerates root documentation/INDEX.md', () => {
    withTempDir('carry-dot-doc-new-file', (repoRoot) => {
      const stagedRel = '.blackhole/staged/3530/doc.md';
      fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
      fs.writeFileSync(
        path.join(repoRoot, stagedRel),
        '---\ntype: reference\nsummary: "Normalized doc"\nstatus: current\nreview_trigger: "on file change"\n---\n# Doc\n',
      );

      const manifest: Manifest = {
        issue: 3530,
        updated_at: '2026-12-26T00:00:00.000Z',
        entries: [
          {
            route: 'design',
            sub_mode: null,
            produced_by: 'planner',
            declared_at: '2026-12-26T00:00:00.000Z',
            staged_path: stagedRel,
            target_path: './documentation/reference/doc.md',
            target_kind: 'new_file',
          },
        ],
      };

      const outcome = carryManifest(manifest, repoRoot, { today: '2026-12-26' });
      expect(outcome.skippedEntries).toEqual([]);
      expect(outcome.carriedPaths).toContain('documentation/INDEX.md');
      const indexContent = fs.readFileSync(path.join(repoRoot, 'documentation/INDEX.md'), 'utf-8');
      expect(indexContent).toContain('reference/doc.md');
    });
  });

  test('./documentation/ new_file with unrenderable summary refuses before writing to disk', () => {
    withTempDir('carry-dot-doc-invalid-summary', (repoRoot) => {
      const stagedRel = '.blackhole/staged/3530/bad-doc.md';
      fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
      fs.writeFileSync(
        path.join(repoRoot, stagedRel),
        '---\ntype: reference\nsummary: "line1\\nline2"\nstatus: current\nreview_trigger: "on file change"\n---\n# Doc\n',
      );

      const manifest: Manifest = {
        issue: 3530,
        updated_at: '2026-12-26T00:00:00.000Z',
        entries: [
          {
            route: 'design',
            sub_mode: null,
            produced_by: 'planner',
            declared_at: '2026-12-26T00:00:00.000Z',
            staged_path: stagedRel,
            target_path: './documentation/reference/bad-doc.md',
            target_kind: 'new_file',
          },
        ],
      };

      expect(() => carryManifest(manifest, repoRoot, { today: '2026-12-26' })).toThrow(/summary.*embedded newline/);
      expect(fs.existsSync(path.join(repoRoot, 'documentation/reference/bad-doc.md'))).toBe(false);
    });
  });

  test('carryManifest preserves original indices for refused non-object entries and malformed siblings loaded via loadManifest', () => {
    withTempDir('carry-loaded-null-entry', (repoRoot) => {
      const stagedRel = '.blackhole/staged/3902/plan.md';
      fs.mkdirSync(path.join(repoRoot, path.dirname(stagedRel)), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, stagedRel), '# Plan\n');
      const manifestPath = path.join(repoRoot, '.blackhole/staged/3902/manifest.json');
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          issue: 3902,
          updated_at: '2026-12-28T00:00:00.000Z',
          entries: [
            null,
            { route: 'plan', sub_mode: null, produced_by: 'planner', declared_at: '2026-12-28T00:00:00.000Z' },
            {
              route: 'plan',
              sub_mode: null,
              produced_by: 'planner',
              declared_at: '2026-12-28T00:00:00.000Z',
              staged_path: stagedRel,
              target_path: 'documentation/plans/plan-3902.md',
              target_kind: 'new_file',
            },
          ],
        }),
      );

      const loaded = loadManifest(manifestPath, () => {})!;
      const outcome = carryManifest(loaded, repoRoot, { today: '2026-12-28' });
      expect(outcome.carriedPaths).toContain('documentation/plans/plan-3902.md');
      expect(outcome.skippedEntries).toEqual([
        { index: 0, reason: 'expected a plain object, got null' },
        { index: 1, reason: 'missing required field(s): staged_path, target_path, target_kind' },
      ]);
    });
  });
});
