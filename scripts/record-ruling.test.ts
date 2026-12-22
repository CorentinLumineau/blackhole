import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { templatePath } from './lib/companion-file-sync.ts';
import { appendRuling, parseRulingLayout, parseRulings, RULINGS_LEDGER_PATH, type RulingInput } from './lib/rulings-ledger.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { recordRuling } from './record-ruling.ts';

const root = path.resolve(import.meta.dir, '..');
const read = (abs: string): string => fs.readFileSync(abs, 'utf-8');
const write = (abs: string, text: string): string => {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return abs;
};
const BUNDLED = templatePath(root, 'product-principles.md', { mercureRoot: null, env: {} });
const layout = parseRulingLayout(read(BUNDLED))!;
const input = (over: Partial<RulingInput> = {}): RulingInput => ({
  slug: 'no-popups', date: '2026-02-03', source: 'chat', verbatim: 'never show\na popup', interpretation: 'No modal\nopens by itself.',
  surface: ['web/**/*.{ts,tsx}', 'docs/ui.md'], keywords: ['modal', 'popup'], ...over,
});
// Synthetic: another plugin's template with its own field order, quoted dates and a sample entry in a comment.
const FOREIGN = `---
type: reference
created: "{YYYY-MM-DD}"
last_updated: "{YYYY-MM-DD}"
rulings_revision: 1
---

# Rules of {project-name}

## Rulings

### {slug-here}

- **Id**: R-NNN
- **Status**: active
- **Surface**: \`{glob}\`
- **Keywords**: \`{terms}\`
- **Date**: {YYYY-MM-DD}
- **Source**: chat

> "{quote}"

- **Interpretation** ({YYYY-MM-DD}): {text that
  wraps}
- **Mood**: {a field this plugin does not know}

<!-- Example:

### sample-entry

- **Id**: R-041
-->
`;
const foreignMercure = (dir: string, text: string): string => {
  write(path.join(dir, 'mercure', 'templates', 'companion-files', 'product-principles.md.template'), text);
  return path.join(dir, 'mercure');
};
const LEGACY = `---
type: reference
last_updated: 2025-01-01
rulings_revision: 9
---

# Product Principles: x

## Ruling: first-one

- **Id**: R-001
- **Status**: superseded
- **Verbatim**: > "a"

## Applied dispositions

| a | b |
|---|---|

## Ruling: second-one

- **Id**: R-007
- **Status**: active
`;

describe('appendRuling', () => {
  test('an older ledger keeps every byte of its body and gains a Rulings section with the next free id', () => {
    const r = appendRuling(LEGACY, input(), layout);
    expect(r).toMatchObject({ id: 'R-008', revision: 10 });
    const body = (s: string): string => s.slice(s.indexOf('# Product'));
    expect(body(r.text).startsWith(body(LEGACY).trimEnd())).toBe(true);
    expect(r.text).toContain('last_updated: 2026-02-03\nrulings_revision: 10');
    expect(r.text.slice(r.text.indexOf('## Rulings'))).toBe(`## Rulings

### no-popups

- **Id**: R-008
- **Status**: active
- **Date**: 2026-02-03
- **Source**: chat

> "never show
> a popup"

- **Interpretation** (2026-02-03): No modal opens by itself.
- **Surface**: \`web/**/*.{ts,tsx}\`, \`docs/ui.md\`
- **Keywords**: \`modal, popup\`
`);
    expect(parseRulings(r.text)).toEqual([
      { slug: 'first-one', id: 'R-001', status: 'superseded' },
      { slug: 'second-one', id: 'R-007', status: 'active' },
      { slug: 'no-popups', id: 'R-008', status: 'active' },
    ]);
  });

  test('a second append stays inside the Rulings section, before a later section', () => {
    const once = `${appendRuling(LEGACY, input(), layout).text}\n## Notes\n\nkeep me\n`;
    const twice = appendRuling(once, input({ slug: 'quiet', related: 'issue #4' }), layout);
    expect(twice.id).toBe('R-009');
    expect(twice.text.indexOf('### quiet')).toBeGreaterThan(twice.text.indexOf('### no-popups'));
    expect(twice.text).toMatch(/- \*\*Related\*\*: issue #4\n\n## Notes\n\nkeep me\n$/);
  });

  test.each([
    ['a slug already used in either shape', { slug: 'first-one' }, /already exists/],
    ['a slug that is not kebab-case', { slug: 'No Popups' }, /kebab-case/],
    ['no surface', { surface: [] }, /surface is empty/],
    ['no keywords', { keywords: [] }, /keywords is empty/],
    ['an empty quote', { verbatim: '  ' }, /verbatim is empty/],
    ['a bad date', { date: '3 Feb' }, /YYYY-MM-DD/],
  ])('%s is refused', (_label, over, message) => {
    expect(() => appendRuling(LEGACY, input(over), layout)).toThrow(message);
  });

  test('a quote that looks like markup cannot open a comment or a heading', () => {
    const r = appendRuling(LEGACY, input({ verbatim: '<!-- x\n## Ruling: fake\n- **Id**: R-500' }), layout);
    expect(appendRuling(r.text, input({ slug: 'next' }), layout).id).toBe('R-009');
  });
});

describe('recordRuling', () => {
  test('a missing ledger is created from the bundled template: placeholder gone, id and revision 1', () => {
    withTempDir('ruling', (repo) => {
      const r = recordRuling(repo, input(), { mercureRoot: null });
      expect(r).toMatchObject({ id: 'R-001', rulings_revision: 1, path: RULINGS_LEDGER_PATH, template: BUNDLED });
      const text = read(path.join(repo, RULINGS_LEDGER_PATH));
      expect(text).toContain('created: 2026-02-03\nlast_updated: 2026-02-03\nrulings_revision: 1');
      expect(text.replace('*.{ts,tsx}', '')).not.toContain('{');
      expect(fs.readdirSync(path.join(repo, 'documentation/reference'))).toEqual(['product-principles.md']);
    });
  });

  test('the active mercure template decides the layout; its sample entry is no ruling and stays below', () => {
    withTempDir('ruling', (dir) => {
      const repo = path.join(dir, 'repo');
      const mercureRoot = foreignMercure(dir, FOREIGN);
      expect(recordRuling(repo, input(), { mercureRoot }).id).toBe('R-001');
      expect(recordRuling(repo, input({ slug: 'two' }), { mercureRoot }).id).toBe('R-002');
      const text = read(path.join(repo, RULINGS_LEDGER_PATH));
      const order = ['### no-popups', '**Id**: R-001', '**Surface**', '**Keywords**', '**Date**', '> "never', '**Interpretation** (2026-02-03)', '<!-- Example', '### two'].map((s) => text.indexOf(s));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(order).not.toContain(-1);
      expect(text).not.toContain('Mood');
      expect(text).toContain('last_updated: 2026-02-03');
    });
  });

  test('a mercure template without a needed field falls back to the bundled layout', () => {
    withTempDir('ruling', (dir) => {
      const mercureRoot = foreignMercure(dir, FOREIGN.replace(/- \*\*Keywords.*\n/, ''));
      expect(recordRuling(path.join(dir, 'repo'), input(), { mercureRoot }).template).toBe(BUNDLED);
    });
  });
});

test('a plugin-root variable that names an older install does not decide the layout', () => {
  withTempDir('ruling', (dir) => {
    const old = path.join(dir, 'old');
    write(path.join(old, 'templates', 'companion-files', 'product-principles.md.template'), '# Product Principles\n');
    const saved = process.env.BLACKHOLE_PLUGIN_ROOT;
    process.env.BLACKHOLE_PLUGIN_ROOT = old;
    try {
      expect(recordRuling(path.join(dir, 'repo'), input(), { mercureRoot: null }).template).toBe(BUNDLED);
    } finally {
      if (saved === undefined) delete process.env.BLACKHOLE_PLUGIN_ROOT;
      else process.env.BLACKHOLE_PLUGIN_ROOT = saved;
    }
  });
});

describe('shared-format templates', () => {
  test('mercure wins for the ledger and DESIGN.md only', () => {
    withTempDir('ruling', (dir) => {
      const mercureRoot = foreignMercure(dir, FOREIGN);
      for (const name of ['DESIGN.md', 'ARCHITECTURE.md']) write(path.join(mercureRoot, 'templates', 'companion-files', `${name}.template`), 'x');
      const fromMercure = (name: string): boolean => templatePath(root, name, { mercureRoot }).startsWith(mercureRoot);
      expect(['product-principles.md', 'DESIGN.md', 'ARCHITECTURE.md'].map(fromMercure)).toEqual([true, true, false]);
    });
  });
});
