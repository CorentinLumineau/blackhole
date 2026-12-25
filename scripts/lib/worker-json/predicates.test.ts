import { describe, expect, test } from 'bun:test';
import { optionalEnumField, requireEnumField } from './predicates.ts';

const ALLOWED = ['alpha', 'beta'] as const;

describe('requireEnumField', () => {
  test('reports required and returns false when the field is absent', () => {
    const errors: string[] = [];
    expect(requireEnumField(errors, {}, 'kind', ALLOWED)).toBe(false);
    expect(errors).toEqual(['kind: required']);
  });

  test('reports expected string and returns false when the value is not a string', () => {
    for (const value of [null, undefined, 42, true, [], {}]) {
      const errors: string[] = [];
      expect(requireEnumField(errors, { kind: value }, 'kind', ALLOWED)).toBe(false);
      expect(errors).toEqual(['kind: expected string']);
    }
  });

  test('reports invalid enum value in enum-source.ts format and returns true when the value is an unknown string', () => {
    const errors: string[] = [];
    expect(requireEnumField(errors, { kind: 'gamma' }, 'kind', ALLOWED)).toBe(true);
    expect(errors).toEqual(['kind: invalid enum value "gamma" (expected alpha|beta)']);
  });

  test('records no errors and returns true when the value is allowed', () => {
    const errors: string[] = [];
    expect(requireEnumField(errors, { kind: 'alpha' }, 'kind', ALLOWED)).toBe(true);
    expect(errors).toEqual([]);
  });
});

describe('optionalEnumField', () => {
  test('records no errors and returns false when the field is absent', () => {
    const errors: string[] = [];
    expect(optionalEnumField(errors, {}, 'mode', ALLOWED)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('reports expected string and returns false when present with a non-string value', () => {
    for (const value of [null, undefined, 1, false, {}]) {
      const errors: string[] = [];
      expect(optionalEnumField(errors, { mode: value }, 'mode', ALLOWED)).toBe(false);
      expect(errors).toEqual(['mode: expected string']);
    }
  });

  test('reports invalid enum value and returns true when present with an unknown string', () => {
    const errors: string[] = [];
    expect(optionalEnumField(errors, { mode: 'gamma' }, 'mode', ALLOWED)).toBe(true);
    expect(errors).toEqual(['mode: invalid enum value "gamma" (expected alpha|beta)']);
  });

  test('records no errors and returns true when present with an allowed value', () => {
    const errors: string[] = [];
    expect(optionalEnumField(errors, { mode: 'beta' }, 'mode', ALLOWED)).toBe(true);
    expect(errors).toEqual([]);
  });
});
