import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { BUNDLED_DOC_CONTRACT } from './doc-contract.ts';
import {
  collectDocFiles,
  evaluateCanonicalNaming,
  evaluateFrontmatterPresence,
  findDateStampedFilenames,
  findMissingFrontmatter,
  isIndexFile,
} from './doc-health-governance.ts';
import { withTempDir } from './test-fixtures.ts';

const write = (dir: string, relPath: string, content: string): void => {
  const abs = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

const FM = (fields: Record<string, string>): string =>
  `---\n${Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n\n# Fixture\n`;

const REQUIRED = ['type', 'status', 'review_trigger', 'created', 'last_updated'];
const presence = (relPath: string, ...missing: string[]) => ({
  relPath,
  present: Object.fromEntries(REQUIRED.map((key) => [key, !missing.includes(key)])),
});

describe('isIndexFile & collectDocFiles', () => {
  test('matches INDEX.md at root or nested paths only', () => {
    expect(isIndexFile('INDEX.md')).toBe(true);
    expect(isIndexFile('decisions/INDEX.md')).toBe(true);
    expect(isIndexFile('audits/index.md')).toBe(false);
    expect(isIndexFile('audits/foo.md')).toBe(false);
  });

  test('collects markdown files with posix relative paths and contents', () => {
    withTempDir('doc-health-gov', (dir) => {
      write(dir, 'audits/a.md', '# A\n');
      write(dir, 'plans/b.md', '# B\n');
      write(dir, 'notes.txt', 'ignored');
      const files = collectDocFiles(dir).sort((a, b) => a.relPath.localeCompare(b.relPath));
      expect(files).toEqual([
        { relPath: 'audits/a.md', content: '# A\n' },
        { relPath: 'plans/b.md', content: '# B\n' },
      ]);
    });
  });
});

// ---------------------------------------------------------------------------
// V-DOC-GOV-02 — lifecycle frontmatter presence
// ---------------------------------------------------------------------------
describe('findMissingFrontmatter (V-DOC-GOV-02)', () => {
  test('flags a doc missing any required lifecycle field', () => {
    const files = [presence('foo.md', 'status'), presence('bar.md', 'type'), presence('baz.md', 'review_trigger'), presence('clean.md')];
    expect(findMissingFrontmatter(files)).toEqual([
      { relPath: 'foo.md', keys: ['status'] },
      { relPath: 'bar.md', keys: ['type'] },
      { relPath: 'baz.md', keys: ['review_trigger'] },
    ]);
  });

  test('excludes INDEX.md and milestones/_archived/** even when missing frontmatter', () => {
    const files = [presence('INDEX.md', ...REQUIRED), presence('milestones/_archived/old.md', ...REQUIRED)];
    expect(findMissingFrontmatter(files)).toEqual([]);
  });

  test('excludes _archive/** at any depth even when missing frontmatter', () => {
    const files = [presence('_archive/old.md', ...REQUIRED), presence('reference/_archive/x.md', ...REQUIRED)];
    expect(findMissingFrontmatter(files)).toEqual([]);
  });

  test('does not flag a doc lacking only summary, an optional key (#1403)', () => {
    expect(findMissingFrontmatter([presence('no-summary.md')])).toEqual([]);
  });

  test('a doc missing status still reports exactly status (#1403)', () => {
    expect(findMissingFrontmatter([presence('x.md', 'status')])).toEqual([{ relPath: 'x.md', keys: ['status'] }]);
  });

  test('a consumer-required extra key is reported in the contract key order', () => {
    const files = [{ relPath: 'a.md', present: { type: true, summary: false, status: false } }];
    expect(findMissingFrontmatter(files, ['type', 'summary', 'status'])).toEqual([{ relPath: 'a.md', keys: ['summary', 'status'] }]);
  });

  test('a custom archive rule exempts its own segment only', () => {
    const rule = { segment: '_old', legacy_prefixes: [] };
    const files = [presence('x/_old/a.md', ...REQUIRED), presence('x/_archive/b.md', 'type')];
    expect(findMissingFrontmatter(files, REQUIRED, rule)).toEqual([{ relPath: 'x/_archive/b.md', keys: ['type'] }]);
  });
});

describe('evaluateFrontmatterPresence (V-DOC-GOV-02, advisory)', () => {
  const COMPLETE = {
    type: 'audit',
    summary: JSON.stringify('An audit doc'),
    status: 'current',
    review_trigger: JSON.stringify('on release'),
    created: '2026-01-01',
    last_updated: '2026-01-01',
  };

  test('a doc missing only summary is not reported (#1403)', () => {
    withTempDir('doc-health-gov', (dir) => {
      const { summary: _omitted, ...withoutSummary } = COMPLETE;
      write(dir, 'audits/no-summary.md', FM(withoutSummary));
      write(dir, 'audits/complete.md', FM(COMPLETE));
      expect(evaluateFrontmatterPresence(dir)).toEqual({
        id: 'V-DOC-GOV-02',
        ok: true,
      });
    });
  });

  test('a consumer contract requiring summary reports it under V-DOC-GOV-02 and stays advisory', () => {
    withTempDir('doc-health-gov', (dir) => {
      const { summary: _omitted, ...withoutSummary } = COMPLETE;
      write(dir, 'audits/no-summary.md', FM(withoutSummary));
      const contract = { ...BUNDLED_DOC_CONTRACT, lifecycle: { required_keys: [...REQUIRED, 'summary'] } };
      expect(evaluateFrontmatterPresence(dir, contract)).toEqual({
        id: 'V-DOC-GOV-02',
        ok: true,
        detail: 'missing lifecycle frontmatter: audits/no-summary.md (summary)',
      });
    });
  });

  test('carries no detail when every doc has all five required lifecycle keys', () => {
    withTempDir('doc-health-gov', (dir) => {
      write(dir, 'audits/complete.md', FM(COMPLETE));
      expect(evaluateFrontmatterPresence(dir)).toEqual({ id: 'V-DOC-GOV-02', ok: true });
    });
  });
});

// ---------------------------------------------------------------------------
// V-DOC-GOV-03 — canonical filename (date-stamp suffix; ADR files exempt)
// ---------------------------------------------------------------------------
describe('findDateStampedFilenames & evaluateCanonicalNaming (V-DOC-GOV-03)', () => {
  test('flags a date-stamped filename', () => {
    expect(findDateStampedFilenames(['audits/analysis-foo-2026-05-07.md'])).toEqual([
      'audits/analysis-foo-2026-05-07.md',
    ]);
  });

  test('exempts ADR-*.md and INDEX.md even when the name looks date-stamped', () => {
    expect(
      findDateStampedFilenames(['decisions/ADR-005-something-2026-07-07.md', 'INDEX.md', 'plans/roadmap.md']),
    ).toEqual([]);
  });

  test('evaluateCanonicalNaming reports date-stamped files as advisory detail and stays silent when clean', () => {
    withTempDir('doc-health-gov', (dir) => {
      write(dir, 'plans/clean.md', '# Clean\n');
      expect(evaluateCanonicalNaming(dir)).toEqual({ id: 'V-DOC-GOV-03', ok: true });

      write(dir, 'audits/report-2026-05-07.md', '# Dated\n');
      expect(evaluateCanonicalNaming(dir)).toEqual({
        id: 'V-DOC-GOV-03',
        ok: true,
        detail: 'date-stamped filenames: audits/report-2026-05-07.md',
      });
    });
  });
});
