import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './test-fixtures.ts';
import { parseManifestFile, refusedManifestEntries, sourceEntryIndex, validateEntries } from './carry-manifest.ts';
import * as carryStagedArtifacts from './carry-staged-artifacts.ts';

describe('carry-manifest re-export & delegation parity from carry-staged-artifacts', () => {
  test('validateEntries is re-exported identically and loadManifest delegates to parseManifestFile', () => {
    expect(carryStagedArtifacts.validateEntries).toBe(validateEntries);
    withTempDir('carry-manifest-parity', (dir) => {
      const missing = path.join(dir, 'missing.json');
      expect(carryStagedArtifacts.loadManifest(missing)).toBeNull();
      const validPath = path.join(dir, 'manifest.json');
      const expected = { issue: 7, updated_at: '2026-12-25T00:00:00.000Z', entries: [] };
      fs.writeFileSync(validPath, JSON.stringify(expected));
      expect(carryStagedArtifacts.loadManifest(validPath)).toEqual(parseManifestFile(validPath));
    });
  });
});

describe('parseManifestFile (direct import)', () => {
  test('returns null when manifest does not exist and parses a valid object manifest', () => {
    withTempDir('carry-manifest-load', (dir) => {
      const missing = path.join(dir, 'missing.json');
      expect(parseManifestFile(missing)).toBeNull();

      const validPath = path.join(dir, 'manifest.json');
      const expected = { issue: 42, updated_at: '2026-12-25T00:00:00.000Z', entries: [] };
      fs.writeFileSync(validPath, JSON.stringify(expected));
      expect(parseManifestFile(validPath)).toEqual(expected);
    });
  });

  test('throws on zero-byte, malformed JSON, bare arrays, and objects without entries array', () => {
    withTempDir('carry-manifest-errors', (dir) => {
      const zero = path.join(dir, 'zero.json');
      fs.writeFileSync(zero, '');
      expect(() => parseManifestFile(zero)).toThrow(/staging write failed/);

      const broken = path.join(dir, 'broken.json');
      fs.writeFileSync(broken, '{ broken');
      expect(() => parseManifestFile(broken)).toThrow(/staging write failed/);

      const bareArray = path.join(dir, 'array.json');
      fs.writeFileSync(bareArray, '[]');
      expect(() => parseManifestFile(bareArray)).toThrow(/got a bare array/);

      const noEntries = path.join(dir, 'no-entries.json');
      fs.writeFileSync(noEntries, JSON.stringify({ issue: 1, updated_at: 'x' }));
      expect(() => parseManifestFile(noEntries)).toThrow(/got an object with no entries array/);
    });
  });

  test('drops non-plain-object entries naming each refused index while keeping valid entries', () => {
    withTempDir('carry-manifest-non-object-entries', (dir) => {
      const validEntry = {
        route: 'plan',
        sub_mode: null,
        produced_by: 'planner',
        declared_at: '2026-12-25T00:00:00.000Z',
        staged_path: '.blackhole/staged/1/plan.md',
        target_path: 'documentation/plans/plan.md',
        target_kind: 'new_file',
      };
      const manifestPath = path.join(dir, 'manifest.json');
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          issue: 1,
          updated_at: '2026-12-25T00:00:00.000Z',
          entries: [null, 'bad', 42, true, [], validEntry],
        }),
      );
      const messages: string[] = [];
      const err = spyOn(console, 'error').mockImplementation((msg: unknown) => {
        messages.push(String(msg));
      });
      try {
        const loaded = carryStagedArtifacts.loadManifest(manifestPath)!;
        expect(loaded).toEqual({ issue: 1, updated_at: '2026-12-25T00:00:00.000Z', entries: [validEntry] });
        expect(messages).toEqual([
          `${manifestPath}: refused entries[0]: expected a plain object, got null`,
          `${manifestPath}: refused entries[1]: expected a plain object, got string`,
          `${manifestPath}: refused entries[2]: expected a plain object, got number`,
          `${manifestPath}: refused entries[3]: expected a plain object, got boolean`,
          `${manifestPath}: refused entries[4]: expected a plain object, got an array`,
        ]);
        expect(refusedManifestEntries(loaded)).toEqual([
          { index: 0, reason: 'expected a plain object, got null' },
          { index: 1, reason: 'expected a plain object, got string' },
          { index: 2, reason: 'expected a plain object, got number' },
          { index: 3, reason: 'expected a plain object, got boolean' },
          { index: 4, reason: 'expected a plain object, got an array' },
        ]);
        expect(sourceEntryIndex(loaded, 0)).toBe(5);
      } finally {
        err.mockRestore();
      }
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

  test('skips primitive and array entries without throwing while keeping valid siblings', () => {
    const allMissing =
      'missing required field(s): route, sub_mode, produced_by, declared_at, staged_path, target_path, target_kind';
    const { valid, skipped } = validateEntries(['bad-entry', 42, true, [], baseEntry]);
    expect(valid).toEqual([baseEntry]);
    expect(skipped).toEqual([
      { index: 0, reason: allMissing },
      { index: 1, reason: allMissing },
      { index: 2, reason: allMissing },
      { index: 3, reason: allMissing },
    ]);
  });
});
