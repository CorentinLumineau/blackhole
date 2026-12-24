import { describe, expect, test } from 'bun:test';
import { deletePath, getPath, setPath } from './dotted-path.ts';

describe('dotted paths', () => {
  test('set creates the parents, get reads the value back', () => {
    const o: Record<string, unknown> = {};
    expect(setPath(o, 'a.b.c', 1)).toBe(true);
    expect(o).toEqual({ a: { b: { c: 1 } } });
    expect(getPath(o, 'a.b.c')).toBe(1);
    expect(getPath(o, 'a.x.c')).toBeUndefined();
  });

  test('set writes nothing under a parent that is not an object', () => {
    const o: Record<string, unknown> = { a: 'text' };
    expect(setPath(o, 'a.b', 1)).toBe(false);
    expect(o).toEqual({ a: 'text' });
  });

  test('delete drops the parents it emptied and keeps the others', () => {
    const o: Record<string, unknown> = { a: { b: { c: 1 } }, d: { e: 1, f: 2 } };
    deletePath(o, 'a.b.c');
    deletePath(o, 'd.e');
    deletePath(o, 'x.y');
    expect(o).toEqual({ d: { f: 2 } });
  });

  test('an inherited property is no value', () => {
    expect(getPath({}, 'constructor.name')).toBeUndefined();
  });
});
