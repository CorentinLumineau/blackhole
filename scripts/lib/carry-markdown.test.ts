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

describe('constraint bullets that wrap onto more lines', () => {
  const HEAD = '# Architecture\n\n## Active Constraints\n';

  test('joins the continuation lines and ends a bullet at a blank line, another block or a fence', () => {
    const doc = [
      `${HEAD}- One rule that`,
      '  wraps twice',
      '  and ends here (ADR-001)',
      '- Two (ADR-002)',
      '',
      'A paragraph.',
      '- Three',
      '  - Nested',
      '- Four',
      '* Other list',
      '- Five',
      '```',
      'code',
      '```',
      '- Six',
      '### Sub-heading',
      '- Seven',
      '',
      '## Next',
    ].join('\n');
    expect(activeConstraintsBullets(doc)).toEqual([
      '- One rule that wraps twice and ends here (ADR-001)',
      '- Two (ADR-002)',
      '- Three',
      '- Nested',
      '- Four',
      '- Five',
      '- Six',
      '- Seven',
    ]);
  });

  test.each(['Prose.', '---', '</details>', 'See also (ADR-002)'])('an unindented %j below a bullet stays out of it', (below) => {
    const doc = `${HEAD}- Rule (ADR-001)\n${below}\n`;
    expect(appendConstraintBulletIfAbsent(doc, '- Rule (ADR-001)').appended).toBe(false);
    expect(appendConstraintBulletIfAbsent(doc, '- Other rule (ADR-002)').appended).toBe(true);
  });

  test.each(['2027. Then drop it', '> 10 items', '| pipe'])('a wrapped line that starts with %j stays in its bullet', (start) => {
    const staged = `- Valid until\n  ${start} (ADR-009)`;
    const once = appendConstraintBulletIfAbsent(HEAD, staged);
    expect(appendConstraintBulletIfAbsent(once.content, staged).appended).toBe(false);
  });

  test('a citation on the second line counts as carried', () => {
    const doc = `${HEAD}- A rule whose citation\n  stands below (ADR-026)\n`;
    expect(appendConstraintBulletIfAbsent(doc, '- Reworded rule (ADR-026)').appended).toBe(false);
    expect(appendConstraintBulletIfAbsent(doc, '- Another rule\n  that wraps (ADR-027)').appended).toBe(true);
  });

  test.each(['\n', '\r\n'])('an uncited two-line bullet carried twice is added once (%j)', (eol) => {
    const staged = `- New rule that wraps${eol}  onto a second line`;
    const once = appendConstraintBulletIfAbsent(HEAD.replaceAll('\n', eol), staged);
    expect(once.appended).toBe(true);
    expect(once.content).toContain(staged);
    expect(appendConstraintBulletIfAbsent(once.content, staged)).toEqual({ content: once.content, appended: false });
  });
});

describe('a staged fragment with more than one bullet', () => {
  const HEAD = '# Architecture\n\n## Active Constraints\n';
  const carried = (section: string, staged: string) => !appendConstraintBulletIfAbsent(`${HEAD}${section}\n`, staged).appended;

  test.each([
    ['nested', '- Rule:\n  - sub'],
    ['nested, after a blank line', '- Rule:\n\n  - sub'],
    ['top-level', '- One rule\n- Another rule'],
    ['wrapped and nested', '- Rule that\n  wraps:\n  - sub that\n    wraps too'],
    ['cited above an uncited one', '- Rule (ADR-001)\n  - detail'],
    ['CRLF', '- Rule:\r\n  - sub'],
  ])('is added once when it is carried twice (%s)', (_name, staged) => {
    const once = appendConstraintBulletIfAbsent(HEAD, staged);
    expect(once.appended).toBe(true);
    expect(once.content).toContain(staged);
    expect(appendConstraintBulletIfAbsent(once.content, staged)).toEqual({ content: once.content, appended: false });
  });

  test('is added when one of its bullets is missing, whether the missing one is cited or not', () => {
    expect(carried('- Rule:', '- Rule:\n  - sub')).toBe(false);
    expect(carried('- sub', '- Rule:\n  - sub')).toBe(false);
    expect(carried('- Second (ADR-002)', '- First (ADR-001)\n- Second (ADR-002)')).toBe(false);
    expect(carried('- First (ADR-001)', '- First (ADR-001)\n- Second')).toBe(false);
    expect(carried('- Rule', '- First (one\n- two)')).toBe(false);
  });

  test('that ends in a citation stays carried when its uncited bullet was reworded', () => {
    expect(carried('- Rule, reworded:\n  - sub (ADR-001)', '- Rule:\n  - sub (ADR-001)')).toBe(true);
  });

  test.each([
    ['the same bullet under another parent', '- Hooks must not:\n  - write\n- Workers must not:\n  - push', '- Workers must not:\n  - write'],
    ['top-level rules that are nested there', '- Hooks must not:\n  - write\n  - push', '- write\n- push'],
    ['a last word in parentheses that is no citation', '- Run lint (always)\n- Second', '- Never log secrets (always)\n- Second'],
    ['the same bullets with another one between them', '- First\n- Other\n- Second', '- First\n- Second'],
    ['a parent with another list sign between them', '- Hooks must not:\n* Workers must not:\n  - write', '- Hooks must not:\n  - write'],
    ['a heading between them', '- Hooks must not:\n\n### Workers\n\n  - write', '- Hooks must not:\n  - write'],
    ['a line of text between them', '- Hooks must not:\nWorkers must not:\n  - write', '- Hooks must not:\n  - write'],
    ['a fence between them', '- First\n```\ncode\n```\n- Second', '- First\n- Second'],
  ])('is added when the section only looks like it (%s)', (_name, section, staged) => {
    expect(carried(section, staged)).toBe(false);
  });

  test.each(['- Rule\nand its exception', '- Rule\n```\ncode\n```', '- Rule\n* Other rule', '* Rule', 'Rule'])('is added when its bullets leave text out (%j)', (staged) => {
    expect(carried('- Rule', staged)).toBe(false);
  });

  test.each(['', ' \n'])('an empty one never counts as carried (%j)', (staged) => {
    expect(carried('- Rule', staged)).toBe(false);
    expect(appendConstraintBulletIfAbsent(HEAD, staged).appended).toBe(true);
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
