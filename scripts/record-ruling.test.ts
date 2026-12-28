import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { templatePath } from './lib/companion-file-sync.ts';
import { appendRuling, parseRulingLayout, parseRulings, RULINGS_LEDGER_PATH, type RulingInput } from './lib/rulings-ledger.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { parseCliArgs, recordRuling } from './record-ruling.ts';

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
    ['a surface that opens a heading', { surface: ['a\n## Ruling: z'] }, /surface holds/],
    ['a keyword that closes the code span', { keywords: ['a`b'] }, /keywords holds/],
  ])('%s is refused', (_label, over, message) => {
    expect(() => appendRuling(LEGACY, input(over), layout)).toThrow(message);
  });

  test.each([
    ['braces in a real slug', '## Ruling: api-{version}-paths\n\n- **Id**: R-009\n', 'R-010'],
    ['a note after the id', '## Ruling: x\n\n- **Id**: R-012 (supersedes R-003)\n', 'R-013'],
    ['a comment above the id', '## Ruling: x\n\n<!-- n -->\n- **Id**: R-010\n', 'R-011'],
    ['prose under a leftover sample', '## Ruling: {short-slug}\n\nour own words\n', 'R-001'],
    ['a sample inside each kind of fence', '```\n## Rulings\n### a\n- **Id**: R-050\n```\n\n~~~\n## Rulings\n### b\n- **Id**: R-060\n~~~\n', 'R-001'],
  ])('%s: the text is kept and the id counted', (_label, entry, id) => {
    const text = `---\nrulings_revision: "9"\n---\n\n${entry}`;
    const r = appendRuling(text, input(), layout);
    expect(r).toMatchObject({ id, revision: 10 });
    expect(r.text).toContain(entry.trimEnd());
    expect(r.text).toContain('\n\n## Rulings\n\n### no-popups\n');
  });

  test('a CRLF ledger stays CRLF, a mixed one and an unreadable revision are refused', () => {
    const crlf = LEGACY.replaceAll('\n', '\r\n');
    expect(appendRuling(crlf, input(), layout).text).toBe(appendRuling(LEGACY, input(), layout).text.replaceAll('\n', '\r\n'));
    expect(() => appendRuling(`${crlf}x\n`, input(), layout)).toThrow(/mixes/);
    expect(() => appendRuling(LEGACY.replace('rulings_revision: 9', 'rulings_revision: nine'), input(), layout)).toThrow(/not a number/);
  });

  test('a quote with bare carriage returns stays one quote', () => {
    const r = appendRuling(LEGACY, input({ verbatim: 'x\r## Ruling: fake\r- **Id**: R-500' }), layout);
    expect(parseRulings(r.text).map((x) => x.slug)).toEqual(['first-one', 'second-one', 'no-popups']);
    expect(r.text).toContain('> "x\n> ## Ruling: fake\n');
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

describe('parseCliArgs', () => {
  const parseOrThrow = (argv: string[]) =>
    parseCliArgs(argv, {
      today: '2026-02-03',
      onError: (message) => {
        throw new Error(message ?? 'USAGE');
      },
    });

  const baseArgs = (repoRoot = 'repo'): string[] => [
    '--repo-root', repoRoot,
    '--slug', 'my-rule',
    '--source', 'chat',
    '--verbatim', 'exact words',
    '--interpretation', 'durable constraint',
    '--surface', 'src/**',
    '--keywords', 'alpha, beta',
  ];

  test('defaults date to today and related to undefined when omitted, and parses repeated --surface', () => {
    const parsed = parseOrThrow([...baseArgs('repo'), '--surface', 'docs/guide.md']);
    expect(parsed).toEqual({
      repoRoot: path.resolve('repo'),
      input: {
        slug: 'my-rule',
        source: 'chat',
        verbatim: 'exact words',
        interpretation: 'durable constraint',
        surface: ['src/**', 'docs/guide.md'],
        keywords: ['alpha', 'beta'],
        related: undefined,
        date: '2026-02-03',
      },
    });
  });

  test('preserves explicit --related and --date when provided', () => {
    const parsed = parseOrThrow([...baseArgs('repo'), '--related', 'issue #12', '--date', '2026-01-15']);
    expect(parsed.input.related).toBe('issue #12');
    expect(parsed.input.date).toBe('2026-01-15');
  });

  test.each([
    ['valueless --date and --related (#3706 repro)', [...baseArgs(), '--date', '--related'], '--date requires a non-empty value'],
    ['trailing valueless --date', [...baseArgs(), '--date'], '--date requires a non-empty value'],
    ['trailing valueless --related', [...baseArgs(), '--related'], '--related requires a non-empty value'],
    ['valueless --related before --date', [...baseArgs(), '--related', '--date', '2026-02-03'], '--related requires a non-empty value'],
    ['empty --date', [...baseArgs(), '--date', ''], '--date requires a non-empty value'],
    ['whitespace --date', [...baseArgs(), '--date', '   '], '--date requires a non-empty value'],
    ['empty --related', [...baseArgs(), '--related', ''], '--related requires a non-empty value'],
    ['whitespace --related', [...baseArgs(), '--related', '  '], '--related requires a non-empty value'],
    ['trailing valueless repeated --surface', [...baseArgs(), '--surface'], '--surface requires a non-empty value'],
    ['leading valueless repeated --surface', ['--surface', ...baseArgs()], '--surface requires a non-empty value'],
    ['empty repeated --surface', [...baseArgs(), '--surface', ''], '--surface requires a non-empty value'],
    ['whitespace repeated --surface', [...baseArgs(), '--surface', '   '], '--surface requires a non-empty value'],
    ['comma-only --keywords', [...baseArgs().slice(0, -2), '--keywords', ' , , '], '--keywords requires at least one non-empty keyword'],
    ['unknown flag', [...baseArgs(), '--bogus', 'x'], 'unknown flag: bogus'],
    ['stray positional token', ['stray', ...baseArgs()], 'unexpected argument: stray'],
    ['POSIX end-of-options --', [...baseArgs(), '--', '--bogus'], 'unexpected argument: --'],
  ])('rejects %s', (_label, argv, expected) => {
    expect(() => parseOrThrow(argv)).toThrow(expected);
  });

  test.each(['repo-root', 'slug', 'source', 'verbatim', 'interpretation', 'surface', 'keywords'] as const)(
    'rejects missing or valueless/empty required flag --%s',
    (flag) => {
      const args = baseArgs();
      const idx = args.indexOf(`--${flag}`);
      const withoutFlag = [...args.slice(0, idx), ...args.slice(idx + 2)];
      expect(() => parseOrThrow(withoutFlag)).toThrow('USAGE');

      const valueless = [...args.slice(0, idx + 1), ...args.slice(idx + 2)];
      expect(() => parseOrThrow(valueless)).toThrow(`--${flag} requires a non-empty value`);

      const emptyVal = [...args.slice(0, idx + 1), '   ', ...args.slice(idx + 2)];
      expect(() => parseOrThrow(emptyVal)).toThrow(`--${flag} requires a non-empty value`);
    },
  );
});

describe('command line', () => {
  const run = (script: string, args: string[], env: Record<string, string>) => {
    const r = Bun.spawnSync(['bun', 'run', path.join(root, 'scripts', script), ...args], { env: { ...process.env, ...env } });
    return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString() };
  };

  test('with mercure installed and enabled, both commands find its template without being told where', () => {
    withTempDir('ruling', (dir) => {
      const mercureRoot = foreignMercure(dir, FOREIGN);
      const config = path.join(dir, 'config');
      write(path.join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'mercure@mercure': [{ scope: 'user', installPath: mercureRoot, version: '1.2.3' }] } }));
      write(path.join(config, 'settings.json'), JSON.stringify({ enabledPlugins: { 'mercure@mercure': true } }));
      const repo = path.join(dir, 'repo');
      fs.mkdirSync(repo);
      const args = ['--repo-root', repo, '--slug', 'cli', '--source', 'chat', '--verbatim', 'v', '--interpretation', 'i', '--surface', 'a/**', '--surface', 'b.md', '--keywords', 'k, l'];
      const r = run('record-ruling.ts', args, { CLAUDE_CONFIG_DIR: config });
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out)).toEqual({ id: 'R-001', slug: 'cli', path: RULINGS_LEDGER_PATH, rulings_revision: 1 });
      expect(read(path.join(repo, RULINGS_LEDGER_PATH))).toContain('# Rules of repo\n');
      expect(read(path.join(repo, RULINGS_LEDGER_PATH))).toContain('- **Surface**: `a/**`, `b.md`\n- **Keywords**: `k, l`');
      expect(run('record-ruling.ts', args, { CLAUDE_CONFIG_DIR: config }).code).toBe(1);
      expect(run('record-ruling.ts', ['--slug', 'x'], {}).code).toBe(2);
    });
  });

  test('rejects valueless/empty optional and repeated flags and missing required flags with exit 2 without writing ledger', () => {
    withTempDir('ruling', (dir) => {
      const repo = path.join(dir, 'repo');
      fs.mkdirSync(repo);
      const valid = ['--repo-root', repo, '--slug', 'my-rule', '--source', 'chat', '--verbatim', 'x', '--interpretation', 'y', '--surface', 'src/**', '--keywords', 'k'];
      const badCases: [string, string[], string][] = [
        ['valueless --date --related', [...valid, '--date', '--related'], '--date requires a non-empty value'],
        ['valueless --related', [...valid, '--related'], '--related requires a non-empty value'],
        ['empty --date', [...valid, '--date', ''], '--date requires a non-empty value'],
        ['whitespace --related', [...valid, '--related', '   '], '--related requires a non-empty value'],
        ['valueless repeated --surface', [...valid, '--surface'], '--surface requires a non-empty value'],
        ['whitespace repeated --surface', [...valid, '--surface', '  '], '--surface requires a non-empty value'],
        ['missing --slug', valid.filter((_, i) => i !== 2 && i !== 3), 'Usage:'],
        ['missing --surface', valid.filter((_, i) => i !== 10 && i !== 11), 'Usage:'],
        ['missing --keywords', valid.filter((_, i) => i !== 12 && i !== 13), 'Usage:'],
        ['unknown flag', [...valid, '--unknown', 'v'], 'unknown flag: unknown'],
        ['stray positional', [...valid, 'stray'], 'unexpected argument: stray'],
        ['POSIX --', [...valid, '--'], 'unexpected argument: --'],
      ];

      for (const [_label, args, expectedErr] of badCases) {
        const res = run('record-ruling.ts', args, {});
        expect(res.code).toBe(2);
        expect(res.out).toBe('');
        expect(res.err).toContain(expectedErr);
        expect(res.err).toContain('Usage:');
      }
      expect(fs.existsSync(path.join(repo, RULINGS_LEDGER_PATH))).toBe(false);

      const okDefault = run('record-ruling.ts', valid, {});
      expect(okDefault.code).toBe(0);
      const ledgerAfterDefault = read(path.join(repo, RULINGS_LEDGER_PATH));
      const myRuleEntry = ledgerAfterDefault.slice(ledgerAfterDefault.indexOf('### my-rule'), ledgerAfterDefault.indexOf('<!-- Example'));
      expect(myRuleEntry).toContain(`- **Date**: ${new Date().toISOString().slice(0, 10)}`);
      expect(myRuleEntry).not.toContain('- **Related**');

      const okExplicit = run('record-ruling.ts', ['--repo-root', repo, '--slug', 'with-meta', '--source', 'chat', '--verbatim', 'x2', '--interpretation', 'y2', '--surface', 'src/**', '--keywords', 'k2', '--date', '2026-02-03', '--related', 'issue #9'], {});
      expect(okExplicit.code).toBe(0);
      const ledgerAfterExplicit = read(path.join(repo, RULINGS_LEDGER_PATH));
      expect(ledgerAfterExplicit).toContain('- **Date**: 2026-02-03');
      expect(ledgerAfterExplicit).toContain('- **Related**: issue #9');
    });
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
