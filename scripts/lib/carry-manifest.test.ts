import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './test-fixtures.ts';
import { loadManifest, validateEntries } from './carry-manifest.ts';
import * as carryStagedArtifacts from './carry-staged-artifacts.ts';

describe('carry-manifest re-export identity from carry-staged-artifacts', () => {
  test('loadManifest and validateEntries are re-exported with identical reference identity', () => {
    expect(carryStagedArtifacts.loadManifest).toBe(loadManifest);
    expect(carryStagedArtifacts.validateEntries).toBe(validateEntries);
  });
});

describe('loadManifest (direct import)', () => {
  test('returns null when manifest does not exist and parses a valid object manifest', () => {
    withTempDir('carry-manifest-load', (dir) => {
      const missing = path.join(dir, 'missing.json');
      expect(loadManifest(missing)).toBeNull();

      const validPath = path.join(dir, 'manifest.json');
      const expected = { issue: 42, updated_at: '2026-12-25T00:00:00.000Z', entries: [] };
      fs.writeFileSync(validPath, JSON.stringify(expected));
      expect(loadManifest(validPath)).toEqual(expected);
    });
  });

  test('throws on zero-byte, malformed JSON, bare arrays, and objects without entries array', () => {
    withTempDir('carry-manifest-errors', (dir) => {
      const zero = path.join(dir, 'zero.json');
      fs.writeFileSync(zero, '');
      expect(() => loadManifest(zero)).toThrow(/staging write failed/);

      const broken = path.join(dir, 'broken.json');
      fs.writeFileSync(broken, '{ broken');
      expect(() => loadManifest(broken)).toThrow(/staging write failed/);

      const bareArray = path.join(dir, 'array.json');
      fs.writeFileSync(bareArray, '[]');
      expect(() => loadManifest(bareArray)).toThrow(/got a bare array/);

      const noEntries = path.join(dir, 'no-entries.json');
      fs.writeFileSync(noEntries, JSON.stringify({ issue: 1, updated_at: 'x' }));
      expect(() => loadManifest(noEntries)).toThrow(/got an object with no entries array/);
    });
  });
});

describe('validateEntries (direct import)', () => {
  const baseEntry = {
    route: 'plan',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-12-25T00:00:00.000Z',
    staged_path: '.blackhole/staged/1/plan.md',
    target_path: 'documentation/plans/plan.md',
    target_kind: 'new_file',
  };

  test('accepts valid new_file and append_row entries including null sub_mode', () => {
    const appendEntry = { ...baseEntry, sub_mode: 'analyze', target_kind: 'append_row' };
    const { valid, skipped } = validateEntries([baseEntry, appendEntry]);
    expect(valid).toEqual([baseEntry, appendEntry]);
    expect(skipped).toEqual([]);
  });

  test('skips entries missing required fields or with an out-of-enum target_kind while keeping valid siblings', () => {
    const missingSubMode = { ...baseEntry };
    delete (missingSubMode as Record<string, unknown>).sub_mode;
    const badKind = { ...baseEntry, target_kind: 'overwrite' };
    const emptyTarget = { ...baseEntry, target_path: '' };

    const { valid, skipped } = validateEntries([missingSubMode, baseEntry, badKind, emptyTarget, null]);
    expect(valid).toEqual([baseEntry]);
    expect(skipped).toEqual([
      { index: 0, reason: 'missing required field(s): sub_mode' },
      { index: 2, reason: 'target_kind must be "new_file" or "append_row", got "overwrite"' },
      { index: 3, reason: 'missing required field(s): target_path' },
      {
        index: 4,
        reason: 'missing required field(s): route, sub_mode, produced_by, declared_at, staged_path, target_path, target_kind',
      },
    ]);
  });
});
