import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './test-fixtures.ts';
import { appendManifestEntry, waiveManifestEntries } from './stage-manifest.ts';
import { evaluatePreMergeStagedGate, sweepStaged } from './staged-promotion-sweep.ts';

const entry = (over: Record<string, unknown> = {}) => ({
  route: 'plan',
  sub_mode: null,
  produced_by: 'planner',
  declared_at: '2026-11-26T10:00:00.000Z',
  staged_path: '.blackhole/staged/7/plan-x.md',
  target_path: 'documentation/plans/plan-x.md',
  target_kind: 'new_file',
  ...over,
});

const read = (p: string) => JSON.parse(fs.readFileSync(p, 'utf-8'));

describe('appendManifestEntry', () => {
  test('absent manifest: creates {issue, updated_at, entries:[entry]}', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'staged', '7', 'manifest.json');
      appendManifestEntry(p, 7, entry());
      const m = read(p);
      expect(m.issue).toBe(7);
      expect(typeof m.updated_at).toBe('string');
      expect(m.entries).toEqual([entry()]);
      expect(fs.existsSync(`${p}.tmp`)).toBe(false);
    });
  });

  test('existing manifest: appends, bumps updated_at, keeps prior entries byte-for-byte', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      const first = entry({ route: 'design', staged_path: 'a', target_path: 'documentation/a.md' });
      fs.writeFileSync(p, JSON.stringify({ issue: 7, updated_at: '2000-01-01T00:00:00.000Z', entries: [first] }));
      appendManifestEntry(p, 7, entry());
      const m = read(p);
      expect(m.entries).toEqual([first, entry()]);
      expect(m.updated_at).not.toBe('2000-01-01T00:00:00.000Z');
      expect(m.issue).toBe(7);
    });
  });

  test('refused entry leaves the live manifest bytes unchanged and no .tmp behind', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      const live = JSON.stringify({ issue: 7, updated_at: 'x', entries: [entry()] });
      fs.writeFileSync(p, live);
      expect(() => appendManifestEntry(p, 7, entry({ target_kind: 'bogus' }))).toThrow(/target_kind/);
      expect(fs.readFileSync(p, 'utf-8')).toBe(live);
      expect(fs.existsSync(`${p}.tmp`)).toBe(false);
    });
  });

  test('refused entries stay in the file at their index, so the pre-merge gate still blocks on them', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      const wrapped = [entry({ target_path: 'documentation/plans/q.md' })];
      fs.writeFileSync(p, JSON.stringify({ issue: 7, updated_at: 'x', entries: [null, entry(), wrapped, 'text'] }));
      const err = spyOn(console, 'error').mockImplementation(() => {});
      try {
        const added = entry({ target_path: 'documentation/plans/r.md' });
        expect(appendManifestEntry(p, 7, added).entries).toEqual([entry(), added]);
        expect(read(p).entries).toEqual([null, entry(), wrapped, 'text', added]);

        const waiver_reason = 'superseded';
        expect(waiveManifestEntries(p, 7, waiver_reason)).toEqual({ waived: 2, entries: 2 });
        const { entries } = read(p);
        expect(entries).toEqual([null, entry({ waiver_reason }), wrapped, 'text', { ...added, waiver_reason }]);
        const rows = sweepStaged({
          manifests: [{ issue: 7, manifest: read(p) }],
          queue: {},
          targetExists: () => true,
          stagedPathExists: () => true,
        });
        expect(evaluatePreMergeStagedGate(rows).blocking.map((r) => r.entry_index)).toEqual([0, 2, 3]);
      } finally {
        err.mockRestore();
      }
    });
  });

  test('entry missing a required field is refused and nothing is created', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      const bad = entry();
      delete (bad as Record<string, unknown>).target_path;
      expect(() => appendManifestEntry(p, 7, bad)).toThrow(/target_path/);
      expect(fs.existsSync(p)).toBe(false);
      expect(fs.existsSync(`${p}.tmp`)).toBe(false);
    });
  });

  test('existing zero-byte manifest is refused naming the path, never overwritten', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      fs.writeFileSync(p, '');
      expect(() => appendManifestEntry(p, 7, entry())).toThrow(p);
      expect(fs.statSync(p).size).toBe(0);
    });
  });

  test('existing unparseable manifest is refused naming the path, never overwritten', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      fs.writeFileSync(p, '{ not json');
      expect(() => appendManifestEntry(p, 7, entry())).toThrow(p);
      expect(fs.readFileSync(p, 'utf-8')).toBe('{ not json');
    });
  });

  test('manifest issue mismatch is refused', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      fs.writeFileSync(p, JSON.stringify({ issue: 8, updated_at: 'x', entries: [] }));
      expect(() => appendManifestEntry(p, 7, entry())).toThrow(/issue/);
    });
  });

  test('write failure after validation leaves live manifest bytes unchanged and no .tmp behind', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      const live = JSON.stringify({ issue: 7, updated_at: 'x', entries: [entry()] });
      fs.writeFileSync(p, live);
      // The rename step fails after the candidate was validated and written to .tmp; a direct
      // writeFileSync onto the manifest would have already replaced the live bytes.
      const rename = spyOn(fs, 'renameSync').mockImplementation(() => {
        throw new Error('rename failed');
      });
      try {
        expect(() => appendManifestEntry(p, 7, entry({ staged_path: 'b', target_path: 'documentation/b.md' }))).toThrow('rename failed');
      } finally {
        rename.mockRestore();
      }
      expect(fs.readFileSync(p, 'utf-8')).toBe(live);
      expect(fs.existsSync(`${p}.tmp`)).toBe(false);
    });
  });
});

describe('waiveManifestEntries', () => {
  test('records the trimmed reason on every unwaived entry and keeps earlier reasons', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      appendManifestEntry(p, 7, entry());
      expect(waiveManifestEntries(p, 7, ' superseded ')).toEqual({ waived: 1, entries: 1 });
      appendManifestEntry(p, 7, entry());
      expect(waiveManifestEntries(p, 7, 'later')).toEqual({ waived: 1, entries: 2 });
      expect(read(p).entries.map((e: { waiver_reason?: string }) => e.waiver_reason)).toEqual(['superseded', 'later']);
      const before = fs.readFileSync(p, 'utf-8');
      expect(waiveManifestEntries(p, 7, 'again')).toEqual({ waived: 0, entries: 2 });
      expect(fs.readFileSync(p, 'utf-8')).toBe(before);
    });
  });

  test('refuses a blank reason, a missing manifest and another issue', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      expect(() => waiveManifestEntries(p, 7, '  ')).toThrow('a waiver needs a reason');
      expect(() => waiveManifestEntries(p, 7, 'x')).toThrow('nothing is staged to waive');
      appendManifestEntry(p, 7, entry());
      expect(() => waiveManifestEntries(p, 8, 'x')).toThrow('manifest is for issue 7, not 8');
    });
  });

  test('names a non-object entry by index, waives the valid entry, and leaves the refused value in the file', () => {
    withTempDir('stage-manifest', (dir) => {
      const p = path.join(dir, 'manifest.json');
      const valid = entry();
      fs.writeFileSync(p, JSON.stringify({ issue: 7, updated_at: '2026-11-26T10:00:00.000Z', entries: [null, valid] }));
      const messages: string[] = [];
      const err = spyOn(console, 'error').mockImplementation((msg: unknown) => {
        messages.push(String(msg));
      });
      try {
        expect(waiveManifestEntries(p, 7, 'superseded')).toEqual({ waived: 1, entries: 1 });
        expect(read(p).entries).toEqual([null, { ...valid, waiver_reason: 'superseded' }]);
        expect(messages.some((m) => m.includes('entries[0]') && m.includes('null'))).toBe(true);

        messages.length = 0;
        fs.writeFileSync(p, JSON.stringify({ issue: 7, updated_at: '2026-11-26T10:00:00.000Z', entries: [null] }));
        expect(waiveManifestEntries(p, 7, 'superseded')).toEqual({ waived: 0, entries: 0 });
        expect(messages.some((m) => m.includes('entries[0]') && m.includes('null'))).toBe(true);
      } finally {
        err.mockRestore();
      }
    });
  });
});
