import { describe, expect, test } from 'bun:test';
import {
  activeConstraintsBullets,
  appendConstraintBulletIfAbsent,
  appendPipeTableRowIfAbsent,
  citationSuffix,
  rewriteInvestigatorFrontmatter,
} from './carry-markdown.ts';
import * as carryStagedArtifacts from './carry-staged-artifacts.ts';
import { IndexFragmentShapeError } from './check-common.ts';

describe('carry-markdown re-export identity from carry-staged-artifacts', () => {
  test('every extracted helper is re-exported with identical reference identity', () => {
    expect(carryStagedArtifacts.rewriteInvestigatorFrontmatter).toBe(rewriteInvestigatorFrontmatter);
    expect(carryStagedArtifacts.citationSuffix).toBe(citationSuffix);
    expect(carryStagedArtifacts.activeConstraintsBullets).toBe(activeConstraintsBullets);
    expect(carryStagedArtifacts.appendConstraintBulletIfAbsent).toBe(appendConstraintBulletIfAbsent);
    expect(carryStagedArtifacts.appendPipeTableRowIfAbsent).toBe(appendPipeTableRowIfAbsent);
  });
});

describe('rewriteInvestigatorFrontmatter (direct import)', () => {
  const staged = [
    '---',
    'issue: 3317',
    'sub_mode: analyze',
    'confidence: 90',
    'computed_at_revision: 2',
    '---',
    '# Heading',
    '',
    'Body paragraph.',
    '',
  ].join('\n');

  test('rewrites working-note frontmatter into doc-governance schema with optional summary and supersedes', () => {
    const out = rewriteInvestigatorFrontmatter(
      staged,
      { sub_mode: 'research', declared_at: '2026-12-20T08:30:00.000Z', summary: 'Summary: with "quotes"' },
      '2026-12-25',
      'documentation/audits/old.md',
    );
    expect(out).toBe(
      [
        '---',
        'type: research',
        'summary: "Summary: with \\"quotes\\""',
        'status: current',
        'created: 2026-12-20',
        'last_updated: 2026-12-25',
        'review_trigger: "on file change"',
        'issue: 3317',
        'confidence: 90',
        'computed_at_revision: 2',
        'supersedes: documentation/audits/old.md',
        '---',
        '# Heading',
        '',
        'Body paragraph.',
        '',
      ].join('\n'),
    );
  });

  test('an unknown sub_mode is written as analysis', () => {
    const out = rewriteInvestigatorFrontmatter('Body\n', { sub_mode: 'other', declared_at: '2026-12-20T00:00:00.000Z' }, '2026-12-25');
    expect(out).toStartWith('---\ntype: analysis\n');
  });

  test('defaults a null sub_mode to analysis and omits absent optional keys', () => {
    const out = rewriteInvestigatorFrontmatter(
      '---\nsub_mode: other\n---\nBody only\n',
      { sub_mode: null, declared_at: '2026-12-20T00:00:00.000Z' },
      '2026-12-25',
    );
    expect(out).toBe(
      [
        '---',
        'type: analysis',
        'status: current',
        'created: 2026-12-20',
        'last_updated: 2026-12-25',
        'review_trigger: "on file change"',
        '---',
        'Body only',
        '',
      ].join('\n'),
    );
  });
});

describe('citationSuffix & activeConstraintsBullets (direct import)', () => {
  test('extracts trailing parenthetical citation or returns null when absent', () => {
    expect(citationSuffix('- Must remain acyclic (ADR-010)')).toBe('(ADR-010)');
    expect(citationSuffix('- Tracked finding (analyze: issue #3317)  ')).toBe('(analyze: issue #3317)');
    expect(citationSuffix('- Plain bullet without citation')).toBeNull();
  });

  test('collects only unfenced bullets inside ## Active Constraints and stops at the next h2', () => {
    const doc = [
      '# Architecture',
      '',
      '## Active Constraints',
      '- Keep imports acyclic (ADR-001)',
      '```md',
      '- Not a real bullet (ADR-999)',
      '```',
      '  - Indented bullet (ADR-002)',
      '',
      '## Other Section',
      '- Outside constraint (ADR-003)',
    ].join('\n');
    expect(activeConstraintsBullets(doc)).toEqual([
      '- Keep imports acyclic (ADR-001)',
      '- Indented bullet (ADR-002)',
    ]);
    expect(activeConstraintsBullets('# No constraints section\n- Item (ADR-001)\n')).toEqual([]);
  });
});

describe('appendConstraintBulletIfAbsent (direct import)', () => {
  test('inserts under existing ## Active Constraints and deduplicates by citation suffix', () => {
    const doc = '# Architecture\n\n## Active Constraints\n- First rule (ADR-001)\n';
    const added = appendConstraintBulletIfAbsent(doc, '- Second rule (ADR-002)');
    expect(added.appended).toBe(true);
    expect(added.content).toBe('# Architecture\n\n## Active Constraints\n- Second rule (ADR-002)\n- First rule (ADR-001)\n');

    const dup = appendConstraintBulletIfAbsent(added.content, '- Reworded second rule (ADR-002)');
    expect(dup.appended).toBe(false);
    expect(dup.content).toBe(added.content);
  });

  test('appends distinct uncited bullets and deduplicates identical uncited bullets by trimmed text', () => {
    const doc = '# Architecture\n\n## Active Constraints\n- First uncited rule\n';

    const distinct = appendConstraintBulletIfAbsent(doc, '- Second uncited rule');
    expect(distinct.appended).toBe(true);
    expect(distinct.content).toBe(
      '# Architecture\n\n## Active Constraints\n- Second uncited rule\n- First uncited rule\n',
    );

    const exactDup = appendConstraintBulletIfAbsent(distinct.content, '- First uncited rule');
    expect(exactDup.appended).toBe(false);
    expect(exactDup.content).toBe(distinct.content);

    const whitespaceDup = appendConstraintBulletIfAbsent(distinct.content, '  - Second uncited rule  ');
    expect(whitespaceDup.appended).toBe(false);
    expect(whitespaceDup.content).toBe(distinct.content);
  });

  test('preserves CRLF line endings when inserting into an existing section', () => {
    const doc = '# Architecture\r\n\r\n## Active Constraints\r\n- First rule (ADR-001)\r\n';
    const added = appendConstraintBulletIfAbsent(doc, '- Second rule (ADR-002)');
    expect(added.appended).toBe(true);
    expect(added.content).toBe('# Architecture\r\n\r\n## Active Constraints\r\n- Second rule (ADR-002)\r\n- First rule (ADR-001)\r\n');
  });

  test('creates ## Active Constraints at EOF and closes an unclosed fence first', () => {
    const unclosed = '# Architecture\n\n```ts\nconst x = 1;';
    const added = appendConstraintBulletIfAbsent(unclosed, '- New constraint (ADR-007)');
    expect(added.appended).toBe(true);
    expect(added.content).toBe('# Architecture\n\n```ts\nconst x = 1;\n```\n\n## Active Constraints\n- New constraint (ADR-007)\n');
    expect(activeConstraintsBullets(added.content)).toEqual(['- New constraint (ADR-007)']);
  });
});

describe('appendPipeTableRowIfAbsent (direct import)', () => {
  const bhHeader = '| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n';
  const row = '| ADR-010-example.md | Example | adr | accepted | on protocol change |';

  test('appends once to a blackhole pipe table and stays idempotent on repeat', () => {
    const first = appendPipeTableRowIfAbsent(bhHeader, row);
    expect(first.appended).toBe(true);
    expect(first.content).toBe(`${bhHeader}${row}\n`);

    const second = appendPipeTableRowIfAbsent(first.content, row);
    expect(second.appended).toBe(false);
    expect(second.content).toBe(first.content);
  });

  test('dispatches ADR-schema headers using today and rejects mismatched blackhole fragments', () => {
    const adrHeader = '| ADR | Title | Status | Date |\n|-----|-------|--------|------|\n';
    const res = appendPipeTableRowIfAbsent(adrHeader, row, { today: '2026-12-25' });
    expect(res.appended).toBe(true);
    expect(res.content).toContain('| [ADR-010](./ADR-010-example.md) | Example | Accepted | 2026-12-25 |');

    expect(() => appendPipeTableRowIfAbsent(bhHeader, '| ADR-010 | Example | Accepted | 2026-12-25 |')).toThrow(
      IndexFragmentShapeError,
    );
  });
});
