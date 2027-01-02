import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import {
  activeSubfolderIndexes,
  buildDocIndexRows,
  buildSubfolderIndexRows,
  docIndexRow,
  diffDocIndex,
  diffDocIndexRows,
  GENERATED_DOC_INDEX_PATHS,
  hasRootIndexTitleBlock,
  isArchivedDocPath,
  isRegenerableRootIndex,
  PLANS_DOC_INDEX_PATH,
  renderDocIndexTable,
  renderFullIndexFile,
  renderRootIndexFile,
  renderSubfolderIndexFile,
  REVIEWS_DOC_INDEX_PATH,
  setIndexStatusCell,
  SUBFOLDER_DOC_INDEXES,
  rootIndexRowFor,
  ROOT_DOC_INDEX_PATH,
} from './doc-index-generate.ts';
import { byPathByteOrder, parseIndexTableRows, renderIndexRowLine } from './check-common.ts';
import { makeTempDir } from './fs.ts';

// Issue #811 (ADR-031 Phase 1, Task 3/4) — the generator half of the "generated-artifact +
// drift-check" pattern (Codebase Conventions table). Pure function over a fixture directory:
// tree walk + frontmatter read + sorted row build, reusing check-common.ts primitives rather
// than a second tree-walk/sort/render implementation (V-INT-02).

const withFixtureDir = (fn: (dir: string) => void): void => {
  const dir = makeTempDir('doc-index-generate');
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const write = (dir: string, relPath: string, content: string): void => {
  const abs = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

const doc = (fields: Record<string, string>): string =>
  `---\n${Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n\n# Fixture\n`;

describe('buildDocIndexRows', () => {
  test('sources path/summary/type/status/reviewTrigger from each fixture doc frontmatter', () => {
    withFixtureDir((dir) => {
      write(
        dir,
        'audits/foo.md',
        doc({
          type: 'audit',
          summary: JSON.stringify('An audit doc'),
          status: 'current',
          review_trigger: JSON.stringify('on release'),
          created: '2026-01-01',
          last_updated: '2026-01-01',
        })
      );
      const rows = buildDocIndexRows(dir);
      expect(rows).toEqual([
        { path: 'audits/foo.md', summary: 'An audit doc', type: 'audit', status: 'current', reviewTrigger: 'on release' },
      ]);
    });
  });

  test('excludes decisions/** from the walk', () => {
    withFixtureDir((dir) => {
      write(dir, 'decisions/ADR-001-x.md', doc({ status: 'accepted' }));
      write(
        dir,
        'audits/foo.md',
        doc({ type: 'audit', summary: JSON.stringify('s'), status: 'current', review_trigger: JSON.stringify('on release') })
      );
      const rows = buildDocIndexRows(dir);
      expect(rows.map((r) => r.path)).toEqual(['audits/foo.md']);
    });
  });

  test('excludes milestones/_archived/** from the walk', () => {
    withFixtureDir((dir) => {
      write(dir, 'milestones/_archived/old.md', doc({ type: 'plan', status: 'archived' }));
      write(
        dir,
        'audits/foo.md',
        doc({ type: 'audit', summary: JSON.stringify('s'), status: 'current', review_trigger: JSON.stringify('on release') })
      );
      const rows = buildDocIndexRows(dir);
      expect(rows.map((r) => r.path)).toEqual(['audits/foo.md']);
    });
  });

  test('excludes _archive/** at any depth from the walk', () => {
    withFixtureDir((dir) => {
      write(dir, '_archive/old.md', doc({ type: 'plan', status: 'deprecated' }));
      write(dir, 'reference/_archive/x.md', doc({ type: 'reference', status: 'deprecated' }));
      write(
        dir,
        'audits/foo.md',
        doc({ type: 'audit', summary: JSON.stringify('s'), status: 'current', review_trigger: JSON.stringify('on release') })
      );
      const rows = buildDocIndexRows(dir);
      expect(rows.map((r) => r.path)).toEqual(['audits/foo.md']);
    });
  });

  test('isArchivedDocPath matches an _archive segment, not a substring, plus legacy milestones/_archived/', () => {
    expect(isArchivedDocPath('_archive/old.md')).toBe(true);
    expect(isArchivedDocPath('reference/_archive/x.md')).toBe(true);
    expect(isArchivedDocPath('milestones/_archived/old.md')).toBe(true);
    expect(isArchivedDocPath('audits/not_archive/x.md')).toBe(false);
    expect(isArchivedDocPath('audits/_archive.md')).toBe(false);
    expect(isArchivedDocPath('audits/foo.md')).toBe(false);
  });

  test('excludes INDEX.md itself from the walk', () => {
    withFixtureDir((dir) => {
      write(dir, 'INDEX.md', '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n');
      write(
        dir,
        'audits/foo.md',
        doc({ type: 'audit', summary: JSON.stringify('s'), status: 'current', review_trigger: JSON.stringify('on release') })
      );
      const rows = buildDocIndexRows(dir);
      expect(rows.map((r) => r.path)).toEqual(['audits/foo.md']);
    });
  });

  test('output is sorted via the imported byPathByteOrder comparator, not a re-implemented one', () => {
    withFixtureDir((dir) => {
      for (const p of ['audits/z.md', 'audits/a.md', 'audits/m.md']) {
        write(
          dir,
          p,
          doc({ type: 'audit', summary: JSON.stringify(p), status: 'current', review_trigger: JSON.stringify('on release') })
        );
      }
      const rows = buildDocIndexRows(dir);
      const expected = [...rows].sort(byPathByteOrder);
      expect(rows).toEqual(expected);
      expect(rows.map((r) => r.path)).toEqual(['audits/a.md', 'audits/m.md', 'audits/z.md']);
    });
  });

  test('a doc missing a summary field falls back to its first H1 (#1403)', () => {
    withFixtureDir((dir) => {
      write(dir, 'audits/bare.md', doc({ type: 'audit', status: 'current', review_trigger: JSON.stringify('on release') }));
      const rows = buildDocIndexRows(dir);
      expect(rows).toEqual([
        { path: 'audits/bare.md', summary: 'Fixture', type: 'audit', status: 'current', reviewTrigger: 'on release' },
      ]);
    });
  });

  test('an empty summary value falls back to the first H1 (#1403)', () => {
    withFixtureDir((dir) => {
      write(dir, 'a/quoted.md', doc({ type: 'audit', summary: '""', status: 'current', review_trigger: JSON.stringify('on release') }));
      write(dir, 'a/bare.md', doc({ type: 'audit', summary: '', status: 'current', review_trigger: JSON.stringify('on release') }));
      expect(buildDocIndexRows(dir).map((r) => r.summary)).toEqual(['Fixture', 'Fixture']);
    });
  });

  test('a non-empty summary beats the H1 (#1403)', () => {
    withFixtureDir((dir) => {
      write(dir, 'a/x.md', doc({ type: 'audit', summary: JSON.stringify('Authored line'), status: 'current', review_trigger: JSON.stringify('on release') }));
      expect(buildDocIndexRows(dir)[0]!.summary).toBe('Authored line');
    });
  });

  test('no summary and no H1 yields an empty summary (#1403)', () => {
    withFixtureDir((dir) => {
      write(dir, 'a/x.md', '---\ntype: audit\nstatus: current\nreview_trigger: "on release"\n---\n\nNo heading here.\n');
      expect(buildDocIndexRows(dir)[0]!.summary).toBe('');
    });
  });

  test('an H1 with a pipe and extra spaces is sanitised for the table cell (#1403)', () => {
    withFixtureDir((dir) => {
      write(dir, 'a/x.md', '---\ntype: audit\nstatus: current\nreview_trigger: "on release"\n---\n\n# A | B   title\n');
      expect(buildDocIndexRows(dir)[0]!.summary).toBe('A / B title');
    });
  });

  test('an H1 keeps a literal trailing # but drops a closing # sequence', () => {
    withFixtureDir((dir) => {
      const fm = '---\ntype: audit\nstatus: current\nreview_trigger: "on release"\n---\n\n';
      write(dir, 'a/csharp.md', `${fm}# C#\n`);
      write(dir, 'a/closed.md', `${fm}# Title ##\n`);
      expect(buildDocIndexRows(dir).map((r) => r.summary)).toEqual(['Title', 'C#']);
    });
  });

  test('a regenerated table with an H1-fallback row round-trips with no stale bucket (#1403)', () => {
    withFixtureDir((dir) => {
      write(dir, 'a/x.md', '---\ntype: audit\nstatus: current\nreview_trigger: "on release"\n---\n\n# A | B title\n');
      const generated = buildDocIndexRows(dir);
      const committed = parseIndexTableRows(renderFullIndexFile(dir));
      expect(diffDocIndexRows(committed, generated).stale).toEqual([]);
      expect(committed[0]!.summary).toBe('A / B title');
    });
  });

  test('decodes a JSON-quoted summary containing a colon, a double quote, and a backtick', () => {
    withFixtureDir((dir) => {
      const tricky = 'Uses `git status`: prints "clean" when empty';
      write(
        dir,
        'audits/tricky.md',
        doc({ type: 'audit', summary: JSON.stringify(tricky), status: 'current', review_trigger: JSON.stringify('on release') })
      );
      const rows = buildDocIndexRows(dir);
      expect(rows[0]!.summary).toBe(tricky);
    });
  });
});

describe('renderDocIndexTable', () => {
  test('renders rows via the shared renderIndexRowLine, one per line', () => {
    const rows = [
      { path: 'audits/a.md', summary: 'A', type: 'audit', status: 'current', reviewTrigger: 'on release' },
      { path: 'audits/b.md', summary: 'B', type: 'audit', status: 'current', reviewTrigger: 'on release' },
    ];
    expect(renderDocIndexTable(rows)).toBe(rows.map(renderIndexRowLine).join('\n'));
  });

  test('renders an empty string for zero rows', () => {
    expect(renderDocIndexTable([])).toBe('');
  });
});

describe('diffDocIndex', () => {
  const at = (path: string) => ({ path, summary: path, type: 'audit', status: 'current', reviewTrigger: 'on release' });
  const table = (paths: string[], header = 'path | summary | type | status | review_trigger'): string =>
    `# Documentation Index\n\n| ${header} |\n|---|---|---|---|---|\n${paths.map((p) => `| ${p} | ${p} | audit | current | on release |`).join('\n')}\n`;
  const generated = [at('a.md'), at('b.md')];

  test.each([
    ['swapped rows', ['b.md', 'a.md'], true],
    ['a repeated row', ['a.md', 'a.md', 'b.md'], true],
    ['a repeated last row', ['a.md', 'b.md', 'b.md'], true],
    ['the generated order', ['a.md', 'b.md'], undefined],
    ['a missing row, which is an orphan and not an order problem', ['b.md'], undefined],
  ])('%s: misordered is %p', (_name, paths, misordered) => {
    expect(diffDocIndex(table(paths as string[]), generated).misordered).toBe(misordered as true | undefined);
  });

  test('a foreign index is not judged for order', () => {
    expect(diffDocIndex(`${table(['b.md', 'a.md'])}\nKept by hand.\n`, generated).misordered).toBeUndefined();
  });
});

describe('diffDocIndexRows (issue #832, ADR-031 Phase 2)', () => {
  const row = (path: string, summary: string): { path: string; summary: string; type: string; status: string; reviewTrigger: string } => ({
    path,
    summary,
    type: 'audit',
    status: 'current',
    reviewTrigger: 'on release',
  });

  test('a committed-only path is dangling', () => {
    const diff = diffDocIndexRows([row('audits/gone.md', 's')], []);
    expect(diff).toEqual({ dangling: ['audits/gone.md'], orphan: [], stale: [] });
  });

  test('a generated-only path is orphan', () => {
    const diff = diffDocIndexRows([], [row('audits/new.md', 's')]);
    expect(diff).toEqual({ dangling: [], orphan: ['audits/new.md'], stale: [] });
  });

  test('a path on both sides with identical content is neither dangling, orphan, nor stale', () => {
    const diff = diffDocIndexRows([row('audits/foo.md', 's')], [row('audits/foo.md', 's')]);
    expect(diff).toEqual({ dangling: [], orphan: [], stale: [] });
  });

  test('a path on both sides with a differing summary is stale', () => {
    const diff = diffDocIndexRows([row('audits/foo.md', 'old')], [row('audits/foo.md', 'new')]);
    expect(diff).toEqual({ dangling: [], orphan: [], stale: ['audits/foo.md'] });
  });

  test('a path on both sides with a differing type/status/reviewTrigger is also stale', () => {
    const committed = row('audits/foo.md', 's');
    const generated = { ...row('audits/foo.md', 's'), status: 'deprecated' };
    const diff = diffDocIndexRows([committed], [generated]);
    expect(diff.stale).toEqual(['audits/foo.md']);
  });

  test('mixed: one dangling, one orphan, one stale, one clean — all classified independently', () => {
    const diff = diffDocIndexRows(
      [row('audits/gone.md', 's'), row('audits/stale.md', 'old'), row('audits/clean.md', 's')],
      [row('audits/new.md', 's'), row('audits/stale.md', 'new'), row('audits/clean.md', 's')]
    );
    expect(diff).toEqual({
      dangling: ['audits/gone.md'],
      orphan: ['audits/new.md'],
      stale: ['audits/stale.md'],
    });
  });
});

describe('renderFullIndexFile (issue #832, Task 5 — hoisted from generate-doc-index.ts)', () => {
  test('renders the table header + separator + generated rows, matching renderDocIndexTable output', () => {
    withFixtureDir((dir) => {
      write(
        dir,
        'audits/foo.md',
        doc({ type: 'audit', summary: JSON.stringify('An audit doc'), status: 'current', review_trigger: JSON.stringify('on release') })
      );
      const expected =
        '| path | summary | type | status | review_trigger |\n' +
        '|------|---------|------|--------|----------------|\n' +
        `${renderDocIndexTable(buildDocIndexRows(dir))}\n`;
      expect(renderFullIndexFile(dir)).toBe(expected);
    });
  });

  test('output matches the CLI\'s own (no-flag) stdout for the same docsDir', () => {
    const cliPath = path.join(import.meta.dir, '..', 'generate-doc-index.ts');
    const docsDir = path.join(import.meta.dir, '..', '..', 'documentation');
    const cliOutput = execFileSync('bun', ['run', cliPath], { encoding: 'utf-8' });
    expect(cliOutput).toBe(renderFullIndexFile(docsDir));
  });
});

describe('isRegenerableRootIndex (issue #1388)', () => {
  const BLACKHOLE_TABLE =
    '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';

  test('an absent file is regenerable', () => {
    expect(isRegenerableRootIndex(null)).toBe(true);
  });

  test('a title-only file (headings and blank lines) is regenerable', () => {
    expect(isRegenerableRootIndex('# Documentation Index\n\n')).toBe(true);
  });

  test('a file carrying blackhole\'s exact header is regenerable', () => {
    expect(isRegenerableRootIndex(`# Documentation Index\n\n${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n`)).toBe(true);
  });

  test('a foreign header with capitalised column names is not regenerable', () => {
    const invest = '# Docs\n\n| Path | Summary | Type | Status | Review trigger |\n|---|---|---|---|---|\n| [a.md](a.md) | s | t | current | x |\n';
    expect(isRegenerableRootIndex(invest)).toBe(false);
  });

  test('a 4-column header is not regenerable', () => {
    expect(isRegenerableRootIndex('# Docs\n\n| path | summary | type | status |\n|---|---|---|---|\n')).toBe(false);
  });

  test('a table-less file with prose beyond the title block is not regenerable', () => {
    expect(isRegenerableRootIndex('# Docs\n\nSee the wiki for the doc list.\n')).toBe(false);
  });

  test('blackhole\'s header with a link-style path cell is not regenerable (issue #1422)', () => {
    expect(isRegenerableRootIndex(`# Documentation Index\n\n${BLACKHOLE_TABLE}| [a.md](a.md) | s | t | current | x |\n`)).toBe(false);
  });

  test('blackhole\'s header with prose between the title block and the table is not regenerable (issue #1422)', () => {
    expect(isRegenerableRootIndex(`# Documentation Index\n\nHand-written intro.\n\n${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n`)).toBe(false);
  });

  test('blackhole\'s header followed by a second table is not regenerable (issue #1422)', () => {
    const second = '\n## Archived\n\n| path | note |\n|---|---|\n| old.md | gone |\n';
    expect(isRegenerableRootIndex(`# Documentation Index\n\n${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n${second}`)).toBe(false);
  });

  test('blackhole\'s own committed documentation/INDEX.md stays regenerable (issue #1422)', () => {
    const own = fs.readFileSync(path.join(import.meta.dir, '..', '..', 'documentation', 'INDEX.md'), 'utf-8');
    expect(isRegenerableRootIndex(own)).toBe(true);
  });

  test('a blackhole table without a title line stays regenerable so regeneration restores the title (#3240)', () => {
    expect(isRegenerableRootIndex(`${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n`)).toBe(true);
  });

  test('non-heading prose in line 0 before blackhole\'s table is foreign and not regenerable (#3240)', () => {
    expect(isRegenerableRootIndex(`Hand-written intro.\n\n${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n`)).toBe(false);
    expect(isRegenerableRootIndex(`#tag intro\n\n${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n`)).toBe(false);
    expect(isRegenerableRootIndex(`#\n\n${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n`)).toBe(false);
  });

  test('a two-heading preamble, leading blank before heading, or headerless separator is not regenerable (#3240)', () => {
    expect(isRegenerableRootIndex(`# Docs\n## Subtitle\n\n${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n`)).toBe(false);
    expect(isRegenerableRootIndex(`\n# Custom Index\n\n${BLACKHOLE_TABLE}| a.md | s | t | current | x |\n`)).toBe(false);
    expect(isRegenerableRootIndex(`|------|---------|------|--------|----------------|\n| a.md | s | t | current | x |\n`)).toBe(false);
  });
});

describe('hasRootIndexTitleBlock (#3240)', () => {
  test('accepts a Markdown heading followed by a blank line', () => {
    expect(hasRootIndexTitleBlock('# Documentation Index\n\n| path |\n')).toBe(true);
    expect(hasRootIndexTitleBlock('## Custom Index\n\n')).toBe(true);
    expect(hasRootIndexTitleBlock('# Documentation Index\r\n\r\n| path |\r\n')).toBe(true);
  });

  test('rejects a table header, missing blank line, non-heading prose, or single line', () => {
    expect(hasRootIndexTitleBlock('| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n')).toBe(false);
    expect(hasRootIndexTitleBlock('# Documentation Index\n| path | summary |\n')).toBe(false);
    expect(hasRootIndexTitleBlock('Intro line\n\n| path |\n')).toBe(false);
    expect(hasRootIndexTitleBlock('#\n\n| path |\n')).toBe(false);
    expect(hasRootIndexTitleBlock('# Documentation Index')).toBe(false);
    expect(hasRootIndexTitleBlock('')).toBe(false);
  });
});

describe('renderRootIndexFile (#1303)', () => {
  const fixture = (dir: string): void =>
    write(
      dir,
      'audits/foo.md',
      doc({ type: 'audit', summary: JSON.stringify('An audit doc'), status: 'current', review_trigger: JSON.stringify('on release') })
    );

  test('keeps the existing two-line title block and replaces everything below it with the generated table', () => {
    withFixtureDir((dir) => {
      fixture(dir);
      const existing = '# My Index\n\n| path | stale |\n| x | y |\n';
      const out = renderRootIndexFile(existing, dir);
      expect(out.split('\n').slice(0, 2)).toEqual(['# My Index', '']);
      expect(out).toBe(`# My Index\n\n${renderFullIndexFile(dir)}`);
      expect(out).toContain(renderDocIndexTable(buildDocIndexRows(dir)));
      expect(out).not.toContain('| x | y |');
    });
  });

  test('a missing file gets the default title block', () => {
    withFixtureDir((dir) => {
      fixture(dir);
      expect(renderRootIndexFile(null, dir)).toBe(`# Documentation Index\n\n${renderFullIndexFile(dir)}`);
    });
  });

  test('regenerating an index without a title writes one default title, one header, and the generated rows (#3240)', () => {
    withFixtureDir((dir) => {
      fixture(dir);
      const tableOnly = renderFullIndexFile(dir);
      const out = renderRootIndexFile(tableOnly, dir);
      expect(out).toBe(`# Documentation Index\n\n${tableOnly}`);
      expect(out.match(/\| path \| summary \| type \| status \| review_trigger \|/g)?.length).toBe(1);
    });
  });

  test('regenerating an index with a custom heading directly above the table preserves the heading and inserts the blank line (#3240)', () => {
    withFixtureDir((dir) => {
      fixture(dir);
      const tableOnly = renderFullIndexFile(dir);
      const out = renderRootIndexFile(`# My Custom Index\n${tableOnly}`, dir);
      expect(out).toBe(`# My Custom Index\n\n${tableOnly}`);
      expect(out.match(/\| path \| summary \| type \| status \| review_trigger \|/g)?.length).toBe(1);
    });
  });

  test('regenerating a corrupted double-header index without a title heals it to one title and one header (#3240)', () => {
    withFixtureDir((dir) => {
      fixture(dir);
      const tableOnly = renderFullIndexFile(dir);
      const header = '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
      const out = renderRootIndexFile(`${header}${tableOnly}`, dir);
      expect(out).toBe(`# Documentation Index\n\n${tableOnly}`);
      expect(out.match(/\| path \| summary \| type \| status \| review_trigger \|/g)?.length).toBe(1);
    });
  });

  test('regenerating a CRLF title block emits consistent LF endings (#3240)', () => {
    withFixtureDir((dir) => {
      fixture(dir);
      const out = renderRootIndexFile('# My Index\r\n\r\n| path | stale |\r\n', dir);
      expect(out).toBe(`# My Index\n\n${renderFullIndexFile(dir)}`);
      expect(out).not.toContain('\r');
    });
  });

  test('ROOT_DOC_INDEX_PATH names the root index the generator writes', () => {
    expect(ROOT_DOC_INDEX_PATH).toBe('documentation/INDEX.md');
  });
});

describe('a pipe in a frontmatter summary (issue #1414)', () => {
  test('renders an escaped cell that parses back with no stale row', () => {
    withFixtureDir((dir) => {
      write(dir, 'audits/pipe.md', doc({ type: 'audit', summary: '"`string | null` return"', status: 'current', review_trigger: '"on a | b"' }));
      const generated = buildDocIndexRows(dir);
      const file = renderFullIndexFile(dir);
      expect(file).toContain('| audits/pipe.md | `string \\| null` return | audit | current | on a \\| b |');
      const committed = parseIndexTableRows(file);
      expect(committed).toEqual(generated);
      expect(diffDocIndexRows(committed, generated)).toEqual({ dangling: [], orphan: [], stale: [] });
    });
  });
});

describe('custom archive rule (contract seam)', () => {
  const rule = { segment: '_old', legacy_prefixes: [] };
  const fm = doc({ type: 'audit', summary: JSON.stringify('s'), status: 'current', review_trigger: JSON.stringify('on release') });

  test('buildDocIndexRows excludes the rule segment and indexes _archive docs it no longer treats as archived', () => {
    withFixtureDir((dir) => {
      write(dir, '_old/gone.md', fm);
      write(dir, 'a/_old/gone.md', fm);
      write(dir, '_archive/kept.md', fm);
      write(dir, 'milestones/_archived/kept2.md', fm);
      expect(buildDocIndexRows(dir, rule).map((r) => r.path)).toEqual(['_archive/kept.md', 'milestones/_archived/kept2.md']);
      expect(buildDocIndexRows(dir).map((r) => r.path)).toEqual(['_old/gone.md', 'a/_old/gone.md']);
    });
  });

  test('rootIndexRowFor honours the rule', () => {
    expect(rootIndexRowFor('x/_old/a.md', fm, rule)).toBeNull();
    expect(rootIndexRowFor('x/_archive/a.md', fm, rule)?.path).toBe('x/_archive/a.md');
    expect(rootIndexRowFor('x/_archive/a.md', fm)).toBeNull();
  });

  test('renderFullIndexFile threads the rule', () => {
    withFixtureDir((dir) => {
      write(dir, '_old/gone.md', fm);
      write(dir, 'live.md', fm);
      expect(renderFullIndexFile(dir, rule)).not.toContain('_old/gone.md');
      expect(renderFullIndexFile(dir, rule)).toContain('live.md');
    });
  });
});

describe('setIndexStatusCell', () => {
  const foreign = [
    '# Docs',
    '',
    '| Title | Status | Path | Owner |',
    '|-------|--------|------|-------|',
    '| A | current | [plans/a.md](plans/a.md) | me |',
    '| B | current | ./documentation/plans/b.md | you |',
    '| C | current | plans/c.md | you |',
    '',
  ].join('\n');

  const changedLines = (a: string, b: string): number[] =>
    a.split('\n').flatMap((l, i) => (l === b.split('\n')[i] ? [] : [i]));

  test('changes exactly one cell on one line of a foreign table (extra, reordered, link-style cells)', () => {
    const r = setIndexStatusCell(foreign, 'plans/a.md', 'archived');
    expect(r.changed).toBe(true);
    expect(changedLines(foreign, r.content)).toEqual([4]);
    expect(r.content.split('\n')[4]).toBe('| A | archived | [plans/a.md](plans/a.md) | me |');
    expect(r.content.split('\n').length).toBe(foreign.split('\n').length);
  });

  test('matches a ./documentation/-prefixed path cell', () => {
    const r = setIndexStatusCell(foreign, 'plans/b.md', 'archived');
    expect(r.content.split('\n')[5]).toBe('| B | archived | ./documentation/plans/b.md | you |');
  });

  test('a path not in the table returns changed false and identical content', () => {
    expect(setIndexStatusCell(foreign, 'plans/zzz.md', 'archived')).toEqual({ content: foreign, changed: false });
  });

  test('a header without a status column returns changed false and identical content', () => {
    const noStatus = '| path | summary |\n|---|---|\n| plans/a.md | x |\n';
    expect(setIndexStatusCell(noStatus, 'plans/a.md', 'archived')).toEqual({ content: noStatus, changed: false });
  });

  test('an already-archived cell returns changed false', () => {
    const done = foreign.replace('| A | current', '| A | archived');
    expect(setIndexStatusCell(done, 'plans/a.md', 'archived')).toEqual({ content: done, changed: false });
  });

  test('a header named path in column 0 is found by name', () => {
    const own = '# Documentation Index\n\n| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n| plans/a.md | s | plan | current | on release |\n';
    const r = setIndexStatusCell(own, 'plans/a.md', 'archived');
    expect(r.content).toBe(own.replace('| plan | current |', '| plan | archived |'));
  });
});

describe('non-string frontmatter scalars (#3527)', () => {
  const rowFor = (key: 'summary' | 'review_trigger', value: string) =>
    docIndexRow('a.md', `---\n${key}: ${value}\n---\n# Heading\n`);

  for (const [kind, raw] of [
    ['null', 'null'],
    ['boolean', 'true'],
    ['boolean false', 'false'],
    ['number', '2026'],
    ['array', '["a"]'],
    ['object', '{}'],
  ] as const) {
    test(`an unquoted ${kind} summary and review_trigger stay raw text and render`, () => {
      const summary = rowFor('summary', raw);
      const trigger = rowFor('review_trigger', raw);
      expect(summary.summary).toBe(raw);
      expect(trigger.reviewTrigger).toBe(raw);
      expect(renderDocIndexTable([summary, trigger])).toContain(`| ${raw} |`);
    });
  }

  test('a quoted scalar that looks like a non-string still decodes to its string', () => {
    expect(rowFor('summary', '"null"').summary).toBe('null');
    expect(rowFor('review_trigger', '"say \\"hi\\": now"').reviewTrigger).toBe('say "hi": now');
  });
});

describe('per-folder generated indexes (#4047)', () => {
  const fm = (type: string, summary: string) =>
    doc({ type, summary: JSON.stringify(summary), status: 'current', review_trigger: JSON.stringify('on release') });

  test('exports canonical paths for root, plans, and reviews indexes', () => {
    expect(PLANS_DOC_INDEX_PATH).toBe('documentation/plans/INDEX.md');
    expect(REVIEWS_DOC_INDEX_PATH).toBe('documentation/reviews/INDEX.md');
    expect(GENERATED_DOC_INDEX_PATHS).toEqual([
      'documentation/INDEX.md',
      'documentation/plans/INDEX.md',
      'documentation/reviews/INDEX.md',
    ]);
    expect(SUBFOLDER_DOC_INDEXES.map((s) => s.folder)).toEqual(['plans', 'reviews']);
  });

  test('without subfolder INDEX.md files, buildDocIndexRows keeps plans/ and reviews/ in root (generic consumer repo)', () => {
    withFixtureDir((dir) => {
      write(dir, 'audits/a.md', fm('audit', 'Audit A'));
      write(dir, 'plans/plan-a.md', fm('plan', 'Plan A'));
      write(dir, 'reviews/review-a.md', fm('review', 'Review A'));
      expect(activeSubfolderIndexes(dir)).toEqual([]);
      expect(buildDocIndexRows(dir).map((r) => r.path)).toEqual(['audits/a.md', 'plans/plan-a.md', 'reviews/review-a.md']);
    });
  });

  test('when plans/INDEX.md and reviews/INDEX.md exist, root lists pointer rows and subfolder rows use folder-relative paths', () => {
    withFixtureDir((dir) => {
      write(dir, 'audits/a.md', fm('audit', 'Audit A'));
      write(dir, 'plans/plan-z.md', fm('plan', 'Plan Z'));
      write(dir, 'plans/plan-a.md', fm('plan', 'Plan A'));
      write(dir, 'plans/_archive/old.md', fm('plan', 'Archived Plan'));
      write(dir, 'reviews/review-a.md', fm('review', 'Review A'));
      const [plansSpec, reviewsSpec] = SUBFOLDER_DOC_INDEXES;
      write(dir, plansSpec!.relPath, renderSubfolderIndexFile(null, dir, plansSpec!));
      write(dir, reviewsSpec!.relPath, renderSubfolderIndexFile(null, dir, reviewsSpec!));

      expect(activeSubfolderIndexes(dir).map((s) => s.folder)).toEqual(['plans', 'reviews']);
      expect(buildDocIndexRows(dir).map((r) => r.path)).toEqual(['audits/a.md', 'plans/INDEX.md', 'reviews/INDEX.md']);
      expect(buildSubfolderIndexRows(dir, 'plans').map((r) => r.path)).toEqual(['plan-a.md', 'plan-z.md']);
      expect(buildSubfolderIndexRows(dir, 'reviews').map((r) => r.path)).toEqual(['review-a.md']);

      const plansFile = renderSubfolderIndexFile(null, dir, plansSpec!);
      expect(plansFile.startsWith('# Plans Index\n\n| path | summary | type | status | review_trigger |\n')).toBe(true);
      expect(plansFile).toContain('| plan-a.md | Plan A | plan | current | on release |');
      expect(plansFile).not.toContain('old.md');
      expect(isRegenerableRootIndex(plansFile)).toBe(true);
    });
  });
});
