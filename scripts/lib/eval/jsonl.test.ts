import { describe, expect, it } from 'bun:test';
import { iterJsonlObjects, parseJsonlObject } from './jsonl.ts';

describe('parseJsonlObject', () => {
  it('parses valid JSON object lines including surrounding whitespace and CRLF', () => {
    expect(parseJsonlObject('{"type":"result","ok":true}')).toEqual({ type: 'result', ok: true });
    expect(parseJsonlObject('  \t{"nested":{"a":[1,2]}}\r  ')).toEqual({ nested: { a: [1, 2] } });
    expect(parseJsonlObject('{}')).toEqual({});
  });

  it.each([
    ['blank line', ''],
    ['whitespace only', '   \t\r'],
    ['literal null', 'null'],
    ['array', '[1, 2, 3]'],
    ['string primitive', '"hello"'],
    ['number primitive', '42'],
    ['boolean primitive', 'true'],
    ['malformed object', '{"type":"result"'],
    ['plain text', 'not json at all'],
  ])('returns null for %s', (_label, line) => {
    expect(parseJsonlObject(line)).toBeNull();
  });
});

describe('iterJsonlObjects', () => {
  it('yields only plain JSON objects in order, skipping blank, malformed, and non-object lines', () => {
    const text = [
      '',
      'null',
      '[1,2]',
      '42',
      '"text"',
      '{broken',
      '{"id":1}',
      '   ',
      '  {"id":2,"nested":{"ok":true}}\r',
      'plain text',
    ].join('\n');

    expect([...iterJsonlObjects(text)]).toEqual([
      { id: 1 },
      { id: 2, nested: { ok: true } },
    ]);
  });

  it('yields nothing for empty input', () => {
    expect([...iterJsonlObjects('')]).toEqual([]);
  });
});
