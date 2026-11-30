import { describe, expect, test } from 'bun:test';
import { DEFAULT_VERSION_BUMP, readVersionBump } from './version-bump-model.ts';

describe('readVersionBump', () => {
  test('a config with no release block resolves to the at-cut default, undeclared', () => {
    expect(readVersionBump({})).toEqual({ model: 'at-cut', declared: false });
    expect(DEFAULT_VERSION_BUMP).toBe('at-cut');
  });

  test('release: null and a release block without version_bump are undeclared', () => {
    expect(readVersionBump({ release: null })).toEqual({ model: 'at-cut', declared: false });
    expect(readVersionBump({ release: {} })).toEqual({ model: 'at-cut', declared: false });
  });

  test('per-pr and at-cut are read as declared', () => {
    expect(readVersionBump({ release: { version_bump: 'per-pr' } })).toEqual({ model: 'per-pr', declared: true });
    expect(readVersionBump({ release: { version_bump: 'at-cut' } })).toEqual({ model: 'at-cut', declared: true });
  });

  test('a non-object config or release block is refused with the key path', () => {
    expect(() => readVersionBump(null)).toThrow('config: expected an object');
    expect(() => readVersionBump({ release: 'per-pr' })).toThrow('release: expected an object');
    expect(() => readVersionBump({ release: ['per-pr'] })).toThrow('release: expected an object');
  });

  test('an unknown or wrongly typed value is refused with release.version_bump', () => {
    expect(() => readVersionBump({ release: { version_bump: 'weekly' } })).toThrow('release.version_bump');
    expect(() => readVersionBump({ release: { version_bump: true } })).toThrow('release.version_bump');
    expect(() => readVersionBump({ release: { version_bump: null } })).toThrow('release.version_bump');
  });
});
