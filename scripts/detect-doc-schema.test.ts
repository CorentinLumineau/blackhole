import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { BUNDLED_DOC_CONTRACT } from './lib/doc-contract.ts';
import { IS_WINDOWS } from './lib/test-fixtures.ts';

const SCRIPT_PATH = path.join(import.meta.dir, 'detect-doc-schema.sh');

const makeFixtureDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'detect-doc-schema-test-'));

const writeFixture = (fixtureDir: string, name: string, content: string): string => {
  const filePath = path.join(fixtureDir, name);
  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
};

const run = (mode: 'index' | 'frontmatter', filePath: string) =>
  spawnSync('bash', [SCRIPT_PATH, mode, filePath], { encoding: 'utf-8' });

// POSIX-only: spawns bash to execute scripts/detect-doc-schema.sh.
describe.skipIf(IS_WINDOWS)('detect-doc-schema.sh — index mode', () => {
  test('mercure header (ADR | Title | Status | Date) -> schema=mercure', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'INDEX.md',
        '# Decision Index\n\n| ADR | Title | Status | Date |\n|-----|-------|--------|------|\n| ADR-001 | Foo | Accepted | 2026-01-01 |\n'
      );
      const result = run('index', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=mercure\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('blackhole header (path | summary | type | status | review_trigger) -> schema=blackhole', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'INDEX.md',
        '# Decision Index\n\n| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n| ADR-001-foo.md | Foo | adr | Accepted | on protocol change |\n'
      );
      const result = run('index', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=blackhole\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('short/missing-column header -> schema=ambiguous', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'INDEX.md',
        '| ADR | Title | Status |\n|-----|-------|--------|\n| ADR-001 | Foo | Accepted |\n'
      );
      const result = run('index', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=ambiguous\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test.each([
    ['extra Traceability column', '| ADR | Title | Status | Date | Traceability |\n|---|---|---|---|---|\n', 'foreign'],
    ['reordered columns', '| Title | ADR | Status | Date |\n|---|---|---|---|\n', 'foreign'],
    ['spaced Review trigger', '| Path | Summary | Type | Status | Review trigger |\n|---|---|---|---|---|\n', 'blackhole'],
    ['blackhole plus extra', '| path | summary | type | status | review_trigger | owner |\n|---|---|---|---|---|---|\n', 'foreign'],
  ])('%s -> schema=%s', (_n, content, expected) => {
    const fixtureDir = makeFixtureDir();
    try {
      const result = run('index', writeFixture(fixtureDir, 'INDEX.md', content));
      expect(result.stdout).toBe(`schema=${expected}\n`);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('header with extra whitespace/case variance normalizes to schema=mercure', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'INDEX.md',
        '|  ADR  |  Title  |  STATUS  |  Date  |\n|-------|---------|----------|--------|\n|  ADR-001  |  Foo  |  Accepted  |  2026-01-01  |\n'
      );
      const result = run('index', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=mercure\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('reordered columns -> schema=foreign', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'INDEX.md',
        '| Title | ADR | Status | Date |\n|-------|-----|--------|------|\n| Foo | ADR-001 | Accepted | 2026-01-01 |\n'
      );
      const result = run('index', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=foreign\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('no header row in file -> schema=ambiguous', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(fixtureDir, 'INDEX.md', '# Just some prose\n\nNo table here at all.\n');
      const result = run('index', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=ambiguous\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});

// POSIX-only: spawns bash to execute scripts/detect-doc-schema.sh.
describe.skipIf(IS_WINDOWS)('detect-doc-schema.sh — frontmatter mode', () => {
  test('mercure-shaped frontmatter (number, source, scope, ...) -> schema=mercure', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-013-foo.md',
        '---\ntype: adr\nnumber: 13\ntitle: Some Decision\nstatus: Accepted\ncreated: 2026-07-20\nsource: brainstorm\nscope: initiative\n---\n\n# ADR-013 Some Decision\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=mercure\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('blackhole-shaped frontmatter (last_updated, review_trigger) -> schema=blackhole', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-013-foo.md',
        '---\ntype: adr\nstatus: current\ncreated: 2026-07-20\nlast_updated: 2026-07-20\nreview_trigger: "on protocol change"\n---\n\n# ADR-013 Some Decision\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=blackhole\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('mixed discriminator keys from both schemas -> schema=ambiguous', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-013-foo.md',
        '---\ntype: adr\nstatus: Accepted\ncreated: 2026-07-20\nnumber: 13\nlast_updated: 2026-07-20\n---\n\n# ADR-013 Some Decision\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=ambiguous\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('mercure ADR with shared-name last_updated (6 mercure keys vs 1) -> schema=mercure', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-123-foo.md',
        '---\ntype: adr\nnumber: 123\ntitle: Some Decision\nstatus: Accepted\ncreated: 2026-07-20\nlast_updated: 2026-07-21\nsource: brainstorm\nscope: initiative\ndecision_signals: [a, b]\ntracking_initiative: foo\n---\n\n# ADR-123 Some Decision\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=mercure\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('blackhole ADR with a stray title (1 mercure key vs 2) -> schema=blackhole', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-013-foo.md',
        '---\ntype: adr\ntitle: Stray\nstatus: current\ncreated: 2026-07-20\nlast_updated: 2026-07-20\nreview_trigger: "on protocol change"\n---\n\n# ADR-013 Some Decision\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=blackhole\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('evenly split discriminators (2 mercure keys vs 2) -> schema=ambiguous', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-013-foo.md',
        '---\ntype: adr\nnumber: 13\ntitle: Some Decision\nstatus: current\nlast_updated: 2026-07-20\nreview_trigger: "on protocol change"\n---\n\n# ADR-013 Some Decision\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=ambiguous\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('only-shared-keys frontmatter (no discriminator from either set) -> schema=ambiguous', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-013-foo.md',
        '---\ntype: adr\nstatus: current\ncreated: 2026-07-20\nrelated: []\nsupersedes: null\n---\n\n# ADR-013 Some Decision\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=ambiguous\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('unparsable/missing frontmatter block -> schema=ambiguous', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(fixtureDir, 'ADR-013-foo.md', '# ADR-013 Some Decision\n\nNo frontmatter here.\n');
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=ambiguous\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('horizontal rules in a body without frontmatter -> schema=ambiguous', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-001.md',
        '# ADR-001: Auth\n\n---\n\nscope: api\ntitle: OAuth2\n\n---\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=ambiguous\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('frontmatter on line 1 with horizontal rules in the body keeps its schema', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const filePath = writeFixture(
        fixtureDir,
        'ADR-013-foo.md',
        '---\nlast_updated: 2026-07-20\nreview_trigger: "on protocol change"\n---\n\nnumber: 13\ntitle: Body line\nscope: api\n\n---\n'
      );
      const result = run('frontmatter', filePath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=blackhole\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});

// POSIX-only: spawns bash to execute scripts/detect-doc-schema.sh.
describe.skipIf(IS_WINDOWS)('detect-doc-schema.sh — stdout contract', () => {
  test('stdout is exactly one line matching schema=(mercure|blackhole|foreign|ambiguous) in every case', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const indexPath = writeFixture(
        fixtureDir,
        'INDEX.md',
        '| ADR | Title | Status | Date |\n|-----|-------|--------|------|\n'
      );
      const frontmatterPath = writeFixture(
        fixtureDir,
        'ADR-013-foo.md',
        '---\ntype: adr\nlast_updated: 2026-07-20\nreview_trigger: "on protocol change"\n---\n'
      );
      const ambiguousPath = writeFixture(fixtureDir, 'plain.md', 'no table, no frontmatter\n');
      const foreignPath = writeFixture(
        fixtureDir,
        'FOREIGN-INDEX.md',
        '| Title | ADR | Status | Date |\n|---|---|---|---|\n'
      );

      const results = [
        run('index', indexPath),
        run('frontmatter', frontmatterPath),
        run('index', ambiguousPath),
        run('index', foreignPath),
      ];
      expect(results.map((r) => r.stdout.trim())).toContain('schema=foreign');
      for (const result of results) {
        expect(result.status).toBe(0);
        const lines = result.stdout.split('\n').filter((l) => l.length > 0);
        expect(lines.length).toBe(1);
        expect(lines[0]).toMatch(/^schema=(mercure|blackhole|foreign|ambiguous)$/);
      }
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});

// POSIX-only: spawns bash to execute scripts/detect-doc-schema.sh.
describe.skipIf(IS_WINDOWS)('detect-doc-schema.sh — kebab-case header folding', () => {
  test('kebab Review-Trigger header folds to review_trigger -> schema=blackhole', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const indexPath = writeFixture(
        fixtureDir,
        'INDEX.md',
        '| path | summary | type | status | Review-Trigger |\n|---|---|---|---|---|\n'
      );
      const result = run('index', indexPath);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('schema=blackhole\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});

// POSIX-only: spawns bash to execute scripts/detect-doc-schema.sh.
describe.skipIf(IS_WINDOWS)('detect-doc-schema.sh — bundled doc contract index columns', () => {
  const headerOf = (cells: string[]): string => `| ${cells.join(' | ')} |\n|${cells.map(() => '---').join('|')}|\n`;
  const detect = (columns: string[]): string => {
    const dir = makeFixtureDir();
    try {
      const file = writeFixture(dir, 'INDEX.md', `# Index\n\n${headerOf(columns)}`);
      return run('index', file).stdout.trim();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('index.root_columns is the blackhole header and index.adr_columns the mercure header', () => {
    expect(detect(BUNDLED_DOC_CONTRACT.index.root_columns)).toBe('schema=blackhole');
    expect(detect(BUNDLED_DOC_CONTRACT.index.adr_columns.map((c) => c === 'adr' ? 'ADR' : c[0].toUpperCase() + c.slice(1)))).toBe('schema=mercure');
  });
});
