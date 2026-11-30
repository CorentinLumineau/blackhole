import { describe, expect, test } from 'bun:test';
import { archivePlanInContent, nonEnumStatusDetail, normalizeStatusInContent } from './doc-status-vocabulary.ts';

const doc = (status: string, extra = ''): string => `---\ntype: plan\nstatus: ${status}\n${extra}created: 2026-01-01\n---\n\n# Body\n`;

describe('normalizeStatusInContent', () => {
  test('draft collapses to current with no outcome', () => {
    expect(normalizeStatusInContent(doc('draft'))).toBe(doc('current'));
  });

  test.each(['final', 'actioned', 'done', 'decided'])('%s collapses to current plus outcome', (word) => {
    expect(normalizeStatusInContent(doc(word))).toBe(doc('current', `outcome: ${word}\n`));
  });

  test('an existing outcome is never duplicated or overwritten', () => {
    const input = doc('final', 'outcome: implemented\n');
    expect(normalizeStatusInContent(input)).toBe(doc('current', 'outcome: implemented\n'));
  });

  test.each(['current', 'deprecated', 'archived', 'template', 'wip', 'accepted'])('%s is returned byte-identical', (status) => {
    expect(normalizeStatusInContent(doc(status))).toBe(doc(status));
  });

  test('content without frontmatter is byte-identical', () => {
    expect(normalizeStatusInContent('# Title\nstatus: final\n')).toBe('# Title\nstatus: final\n');
  });
});

describe('archivePlanInContent', () => {
  test('sets archived plus outcome implemented, in place', () => {
    expect(archivePlanInContent(doc('current'))).toBe(doc('archived', 'outcome: implemented\n'));
  });

  test('keeps an existing outcome', () => {
    expect(archivePlanInContent(doc('current', 'outcome: final\n'))).toBe(doc('archived', 'outcome: final\n'));
  });

  test('leaves a template or no-frontmatter doc untouched', () => {
    expect(archivePlanInContent(doc('template'))).toBe(doc('template'));
    expect(archivePlanInContent('# x\n')).toBe('# x\n');
  });
});

describe('nonEnumStatusDetail', () => {
  test('names a final doc and not an accepted ADR, template or enum value', () => {
    const docs = [
      { relPath: 'plans/a.md', fm: { status: 'final' } },
      { relPath: 'decisions/ADR-001-x.md', fm: { status: 'accepted' } },
      { relPath: 'reference/t.md', fm: { status: 'template' } },
      { relPath: 'reference/c.md', fm: { status: 'current' } },
    ];
    const detail = nonEnumStatusDetail(docs);
    expect(detail).toContain('plans/a.md');
    expect(detail).not.toContain('ADR-001');
    expect(detail).not.toContain('reference/');
  });

  test('undefined when every status is in the enum', () => {
    expect(nonEnumStatusDetail([{ relPath: 'a.md', fm: { status: 'archived' } }])).toBeUndefined();
  });
});
