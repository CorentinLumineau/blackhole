import { describe, expect, test } from 'bun:test';
import { findMatchingClose, scanTopLevelPunct, stripTsCommentsAndStrings, tokenizeTsSource, tokenizeTsSpans } from './ts-tokens.ts';

describe('tokenizeTsSource', () => {
  test('strips line and block comments while keeping surrounding code tokens', () => {
    const tokens = tokenizeTsSource(`const a = 1; // execSync('gh api')\n/* spawnSync('gh', []) */\nconst b = 2;`);
    expect(tokens.map((t) => `${t.kind}:${t.value}`)).toEqual([
      'ident:const',
      'ident:a',
      'punct:=',
      'number:1',
      'punct:;',
      'ident:const',
      'ident:b',
      'punct:=',
      'number:2',
      'punct:;',
    ]);
  });

  test('distinguishes regex literals from division operators', () => {
    const divTokens = tokenizeTsSource('const q = (a + b) / 2;');
    expect(divTokens.some((t) => t.kind === 'regex')).toBe(false);
    expect(divTokens.some((t) => t.kind === 'punct' && t.value === '/')).toBe(true);

    const rxTokens = tokenizeTsSource(`return /['"]/g.test(x);`);
    expect(rxTokens[1]).toEqual({ kind: 'regex', value: `/['"]/g` });
  });

  describe('what a slash means after `)`, `!` and a keyword', () => {
    const regexes = (src: string): string[] =>
      tokenizeTsSource(src)
        .filter((t) => t.kind === 'regex')
        .map((t) => t.value);

    test.each([
      "size! / 2; 'a/b'",
      "f()! / 2; 'a/b'",
      "list[0]!! / 2; 'a/b'",
      "`${size! / 2}/`; 'a/b'",
      "f(a) / 2; 'a/b'",
      "rule.if(a) / 2; 'a/b'",
      "rule.return / 2; 'a/b'",
      "this.#for(a) / 2; 'a/b'",
      "this.#default / 2; 'a/b'",
      "#if in a; this.#if / 2; 'a/b'",
      "préfor(a) / 2; 'a/b'",
      "forêt / 2; 'a/b'",
      "if ((a) / 2 > '/'.length) b();",
    ])('a division: %s', (src) => {
      expect(regexes(src)).toEqual([]);
    });

    test.each([
      "if (a) /'/.test(b);",
      "while (f(a)) /'/.test(b);",
      "for (const a of b) /'/.test(a);",
      "for await (const a of b) /'/.test(a);",
      "with (a) /'/.test(b);",
      "if (a) !/'/.test(b);",
      "return !/'/.test(b);",
      "a\n!/'/.test(b);",
      "export default !/'/.test(b);",
      "[...typeof /'/];",
    ])('a regex: %s', (src) => {
      expect(regexes(src)).toEqual(["/'/"]);
    });
  });

  test('reads a name with letters outside ASCII as one identifier', () => {
    expect(tokenizeTsSource('préfor + 名前 + 𝒳y;').filter((t) => t.kind === 'ident').map((t) => t.value)).toEqual(['préfor', '名前', '𝒳y']);
  });

  test('ends a string at a raw newline and accepts a line continuation', () => {
    const open = tokenizeTsSource("const a = 'it\nBun.sleep(1);\nconst b = 'c';");
    expect(open.some((t) => t.kind === 'ident' && t.value === 'sleep')).toBe(true);
    expect(open.filter((t) => t.kind === 'string')).toEqual([{ kind: 'string', value: 'c' }]);

    for (const eol of ['\n', '\r\n']) {
      const continued = tokenizeTsSpans(`'a\\${eol}b'; c`);
      expect(continued.map((t) => t.kind)).toEqual(['string', 'punct', 'ident']);
    }
  });

  test('recognizes regex literals immediately inside template_head and template_middle ${...}', () => {
    const headSrc = 'const s = `prefix ${/\'/.test(x)}`;\nexecSync(\'gh api user\');';
    const headTokens = tokenizeTsSource(headSrc);
    expect(headTokens.find((t) => t.kind === 'template_head')).toEqual({ kind: 'template_head', value: 'prefix ' });
    expect(headTokens.find((t) => t.kind === 'regex')).toEqual({ kind: 'regex', value: `/'/` });
    expect(headTokens.some((t) => t.kind === 'ident' && t.value === 'execSync')).toBe(true);

    const midSrc = 'const s = `${a} mid ${/\'/.test(x)}`;\nexecSync(\'gh api user\');';
    const midTokens = tokenizeTsSource(midSrc);
    expect(midTokens.find((t) => t.kind === 'template_middle')).toEqual({ kind: 'template_middle', value: ' mid ' });
    expect(midTokens.find((t) => t.kind === 'regex')).toEqual({ kind: 'regex', value: `/'/` });
    expect(midTokens.some((t) => t.kind === 'ident' && t.value === 'execSync')).toBe(true);
  });

  test('tracks nested braces inside template interpolations', () => {
    const tokens = tokenizeTsSource('const s = `v=${(() => ({ a: 1 }))().a} end`;');
    expect(tokens.find((t) => t.kind === 'template_head')).toEqual({ kind: 'template_head', value: 'v=' });
    expect(tokens.find((t) => t.kind === 'template_tail')).toEqual({ kind: 'template_tail', value: ' end' });
    expect(tokens.some((t) => t.kind === 'ident' && t.value === 'a')).toBe(true);
  });

  test('decodes escaped quotes, backslashes, and whitespace (\\t, \\n, \\r) in strings and templates', () => {
    const strTokens = tokenizeTsSource(`'gh\\tapi\\nline\\r\\'q\\"'`);
    expect(strTokens).toEqual([{ kind: 'string', value: `gh\tapi\nline\r'q"` }]);

    const tplTokens = tokenizeTsSource('`gh\\tapi\\n${x}\\r`');
    expect(tplTokens[0]).toEqual({ kind: 'template_head', value: 'gh\tapi\n' });
    expect(tplTokens[2]).toEqual({ kind: 'template_tail', value: '\r' });
  });
});

describe('findMatchingClose', () => {
  test('matches nested parens, brackets, and braces, and returns -1 on invalid or unbalanced openers', () => {
    const tokens = tokenizeTsSource('fn({ a: [1, (2 + 3)] })');
    const openParen = tokens.findIndex((t) => t.value === '(');
    expect(findMatchingClose(tokens, openParen)).toBe(tokens.length - 1);

    const openBrace = tokens.findIndex((t) => t.value === '{');
    expect(findMatchingClose(tokens, openBrace)).toBe(tokens.length - 2);

    expect(findMatchingClose(tokens, 0)).toBe(-1);
    expect(findMatchingClose(tokenizeTsSource('fn(1, 2'), 1)).toBe(-1);
  });
});

describe('scanTopLevelPunct', () => {
  test('skips angle-bracket generics when includeAngles is true (default)', () => {
    const tokens = tokenizeTsSource('const fn = (x: Map<string, number>): Array<string> => x;');
    const closeParen = findMatchingClose(tokens, tokens.findIndex((t) => t.value === '('));
    const arrowIdx = scanTopLevelPunct(tokens, closeParen + 1, '=>');
    expect(tokens[arrowIdx]).toEqual({ kind: 'punct', value: '=>' });
  });

  test('does not treat < or > comparisons as brackets when includeAngles is false', () => {
    const gtTokens = tokenizeTsSource('const ok = (s: string) => s.length > 0; const next = 1;');
    const gtStart = gtTokens.findIndex((t) => t.value === '=>') + 1;
    expect(scanTopLevelPunct(gtTokens, gtStart, ';', true)).toBe(-1);
    const gtSemi = scanTopLevelPunct(gtTokens, gtStart, ';', false);
    expect(gtTokens[gtSemi]).toEqual({ kind: 'punct', value: ';' });

    const ltTokens = tokenizeTsSource('const ok = (s: string) => s.length < 10; const next = 1;');
    const ltStart = ltTokens.findIndex((t) => t.value === '=>') + 1;
    expect(scanTopLevelPunct(ltTokens, ltStart, ';', true)).toBe(-1);
    const ltSemi = scanTopLevelPunct(ltTokens, ltStart, ';', false);
    expect(ltTokens[ltSemi]).toEqual({ kind: 'punct', value: ';' });
  });
});

describe('stripTsCommentsAndStrings', () => {
  test('strips line, single-line, multiline, and unterminated block comments while preserving 1-to-1 line count', () => {
    const src = [
      'const a = 1; // trailing comment',
      '/* multiline',
      '   fs.writeFileSync(tmp, JSON.stringify(x));',
      '*/',
      'const b = /* inline */ 2;',
      'const c = 3; /* unterminated',
    ].join('\n');
    const lines = stripTsCommentsAndStrings(src).split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain('const a = 1;');
    expect(lines[0]).not.toContain('trailing');
    expect(lines[2].trim()).toBe('');
    expect(lines[4]).toContain('const b =');
    expect(lines[4]).toContain('2;');
    expect(lines[4]).not.toContain('inline');
    expect(lines[5]).toContain('const c = 3;');
    expect(lines[5]).not.toContain('unterminated');
  });

  test('keeps the line after a division by a non-null operand and after a regex statement', () => {
    for (const first of ["const n = size! / 2; const s = 'a/b';", 'if (x) /`/.test(y);']) {
      expect(stripTsCommentsAndStrings(`${first}\nBun.sleep(1);`).split('\n')[1]).toBe('Bun.sleep(1);');
    }
  });

  test('strips regex literals containing quotes or // so subsequent code on the same line stays intact', () => {
    const src = 'const r = /"\\\'\\/\\//g; const x = JSON.stringify(data);';
    const stripped = stripTsCommentsAndStrings(src);
    expect(stripped).not.toContain('\\"');
    expect(stripped).toContain('const x = JSON.stringify(data);');
  });

  test('preserves ${...} template expressions (including nested braces) across multiline templates', () => {
    const src = [
      'const out = `header with "quotes" // not comment',
      '${(() => ({ v: JSON.stringify(data) }))().v}',
      'footer`;',
    ].join('\n');
    const lines = stripTsCommentsAndStrings(src).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).not.toContain('header');
    expect(lines[1]).toContain('JSON.stringify(data)');
    expect(lines[2]).not.toContain('footer');
  });
});

describe('tokenizeTsSpans', () => {
  test('attaches exact half-open source offsets while skipping comments', () => {
    const src = "const x = /* block */ spawnSync('git', ['push']);";
    const spans = tokenizeTsSpans(src);
    const call = spans.find((t) => t.kind === 'ident' && t.value === 'spawnSync');
    expect(call).toBeDefined();
    expect(src.slice(call!.start, call!.end)).toBe('spawnSync');
    const str = spans.find((t) => t.kind === 'string' && t.value === 'push');
    expect(str).toBeDefined();
    expect(src.slice(str!.start, str!.end)).toBe("'push'");
  });
});
