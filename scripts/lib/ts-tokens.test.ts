import { describe, expect, test } from 'bun:test';
import { findMatchingClose, scanTopLevelPunct, tokenizeTsSource } from './ts-tokens.ts';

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
