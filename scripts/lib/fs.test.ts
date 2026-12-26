import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { walkFilesAbs, makeTempDir, cleanupDirEntries, readJsonFile, readJsonl, writeJsonAtomic, writeJsonlCapped } from './fs.ts';
import { supportsSymlinks } from './test-fixtures.ts';

// #216 regression: a subdirectory entry must never reach fs.readFileSync()/be misread as a
// file — the walker must guard isDirectory() before recursing so a nested dir never throws
// EISDIR and every file at every depth is still returned.
describe('walkFilesAbs', () => {
  test('returns [] for a directory that does not exist', () => {
    const dir = makeTempDir('fs-walk-missing');
    try {
      expect(walkFilesAbs(path.join(dir, 'does-not-exist'))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('returns [] for an empty directory', () => {
    const dir = makeTempDir('fs-walk-empty');
    try {
      expect(walkFilesAbs(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('walks nested directories without throwing EISDIR (#216) and returns files at every depth', () => {
    const dir = makeTempDir('fs-walk-nested');
    try {
      fs.writeFileSync(path.join(dir, 'top.md'), 'top');
      fs.mkdirSync(path.join(dir, 'nested'));
      fs.writeFileSync(path.join(dir, 'nested', 'child.md'), 'child');
      fs.mkdirSync(path.join(dir, 'nested', 'deeper'));
      fs.writeFileSync(path.join(dir, 'nested', 'deeper', 'grandchild.md'), 'grandchild');

      expect(() => walkFilesAbs(dir)).not.toThrow();
      const files = walkFilesAbs(dir);
      expect(files.sort()).toEqual(
        [
          path.join(dir, 'top.md'),
          path.join(dir, 'nested', 'child.md'),
          path.join(dir, 'nested', 'deeper', 'grandchild.md'),
        ].sort()
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('includes hidden dotfiles and dotdirectories', () => {
    const dir = makeTempDir('fs-walk-hidden');
    try {
      fs.writeFileSync(path.join(dir, '.hidden-file'), 'secret');
      fs.mkdirSync(path.join(dir, '.hidden-dir'));
      fs.writeFileSync(path.join(dir, '.hidden-dir', 'inner.md'), 'inner');

      const files = walkFilesAbs(dir);
      expect(files.sort()).toEqual(
        [path.join(dir, '.hidden-file'), path.join(dir, '.hidden-dir', 'inner.md')].sort()
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(!supportsSymlinks())('follows a symlinked file and returns its path', () => {
    const dir = makeTempDir('fs-walk-symlink-file');
    try {
      const targetPath = path.join(dir, 'real.md');
      fs.writeFileSync(targetPath, 'real content');
      fs.symlinkSync(targetPath, path.join(dir, 'link.md'));

      const files = walkFilesAbs(dir);
      expect(files.sort()).toEqual([targetPath, path.join(dir, 'link.md')].sort());
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(!supportsSymlinks())('follows a symlinked directory and recurses into it', () => {
    const dir = makeTempDir('fs-walk-symlink-dir');
    try {
      const realDir = path.join(dir, 'real-dir');
      fs.mkdirSync(realDir);
      fs.writeFileSync(path.join(realDir, 'inner.md'), 'inner');
      fs.symlinkSync(realDir, path.join(dir, 'link-dir'), 'dir');

      const files = walkFilesAbs(dir);
      expect(files.sort()).toEqual(
        [path.join(realDir, 'inner.md'), path.join(dir, 'link-dir', 'inner.md')].sort()
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // #274 regression: a dangling symlink (target does not exist) must be skipped, not crash the
  // walk. fs.statSync() on a broken symlink throws ENOENT synchronously — the walker must guard
  // with an existence check before stat'ing, the same way it already guards EISDIR (#216).
  test.skipIf(!supportsSymlinks())('skips a dangling symlink instead of throwing ENOENT (#274)', () => {
    const dir = makeTempDir('fs-walk-broken-symlink');
    try {
      fs.writeFileSync(path.join(dir, 'top.md'), 'top');
      const subDir = path.join(dir, 'sub');
      fs.mkdirSync(subDir);
      fs.symlinkSync(path.join(dir, 'nonexistent-target'), path.join(subDir, 'broken-link'));

      expect(() => walkFilesAbs(dir)).not.toThrow();
      const files = walkFilesAbs(dir);
      expect(files).toEqual([path.join(dir, 'top.md')]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('makeTempDir', () => {
  test('creates a real, empty directory under the OS tmpdir', () => {
    const dir = makeTempDir('fs-maketempdir');
    try {
      expect(fs.existsSync(dir)).toBe(true);
      expect(fs.statSync(dir).isDirectory()).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('two calls with the same prefix return two distinct directories', () => {
    const a = makeTempDir('fs-maketempdir-dup');
    const b = makeTempDir('fs-maketempdir-dup');
    try {
      expect(a).not.toEqual(b);
    } finally {
      fs.rmSync(a, { recursive: true, force: true });
      fs.rmSync(b, { recursive: true, force: true });
    }
  });

  test('defaults to a generic prefix when none is supplied', () => {
    const dir = makeTempDir();
    try {
      expect(fs.existsSync(dir)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cleanupDirEntries', () => {
  test('empties a directory containing only files, leaving the directory itself intact', () => {
    const dir = makeTempDir('fs-cleanup-files');
    try {
      fs.writeFileSync(path.join(dir, 'a.md'), 'a');
      fs.writeFileSync(path.join(dir, 'b.md'), 'b');
      cleanupDirEntries(dir);
      expect(fs.existsSync(dir)).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // #226 regression: a subdirectory entry inside the directory being cleaned must not throw —
  // the cleanup must recursively remove subdirectories, not assume every entry is a plain file.
  test('handles a subdirectory entry without throwing (regression #226)', () => {
    const dir = makeTempDir('fs-cleanup-subdir');
    try {
      fs.writeFileSync(path.join(dir, 'top.md'), 'top');
      const subDir = path.join(dir, 'sub');
      fs.mkdirSync(subDir);
      fs.writeFileSync(path.join(subDir, 'nested.md'), 'nested');

      expect(() => cleanupDirEntries(dir)).not.toThrow();
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// #280: one shared labeled JSON read/parse helper — call sites across scripts/ previously
// hand-rolled near-identical try/catch wrappers or did a bare JSON.parse(readFileSync(...))
// with no error context.
describe('readJsonFile', () => {
  test('returns the parsed object for a valid JSON file', () => {
    const dir = makeTempDir('fs-readjson-valid');
    try {
      const filePath = path.join(dir, 'data.json');
      fs.writeFileSync(filePath, JSON.stringify({ a: 1, b: 'two' }));
      expect(readJsonFile(filePath, 'test file')).toEqual({ a: 1, b: 'two' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('throws an error prefixed with the label when the file contains malformed JSON', () => {
    const dir = makeTempDir('fs-readjson-malformed');
    try {
      const filePath = path.join(dir, 'bad.json');
      fs.writeFileSync(filePath, '{ not valid json');
      expect(() => readJsonFile(filePath, 'malformed file')).toThrow(/^malformed file: /);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('throws an error prefixed with the label when the file does not exist', () => {
    const dir = makeTempDir('fs-readjson-missing');
    try {
      const filePath = path.join(dir, 'does-not-exist.json');
      expect(() => readJsonFile(filePath, 'missing file')).toThrow(/^missing file: /);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('writeJsonAtomic', () => {
  test('writes pretty-printed JSON with a trailing newline by default and leaves no .tmp behind', () => {
    const dir = makeTempDir('fs-writejson-default');
    try {
      const filePath = path.join(dir, 'state.json');
      writeJsonAtomic(filePath, { a: 1, nested: { ok: true } });
      expect(fs.readFileSync(filePath, 'utf-8')).toBe('{\n  "a": 1,\n  "nested": {\n    "ok": true\n  }\n}\n');
      expect(fs.existsSync(`${filePath}.tmp`)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('supports compact formatting (indent: 0) with or without a trailing newline', () => {
    const dir = makeTempDir('fs-writejson-compact');
    try {
      const withNl = path.join(dir, 'with-nl.json');
      const noNl = path.join(dir, 'no-nl.json');
      writeJsonAtomic(withNl, { a: 1, b: [2, 3] }, { indent: 0 });
      writeJsonAtomic(noNl, { a: 1, b: [2, 3] }, { indent: 0, trailingNewline: false });
      expect(fs.readFileSync(withNl, 'utf-8')).toBe('{"a":1,"b":[2,3]}\n');
      expect(fs.readFileSync(noNl, 'utf-8')).toBe('{"a":1,"b":[2,3]}');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('supports trailingNewline: false with default indentation', () => {
    const dir = makeTempDir('fs-writejson-nonl');
    try {
      const filePath = path.join(dir, 'slots.json');
      writeJsonAtomic(filePath, { version: 1, slots: [] }, { trailingNewline: false });
      expect(fs.readFileSync(filePath, 'utf-8')).toBe('{\n  "version": 1,\n  "slots": []\n}');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('creates missing parent directories only when ensureDir is true', () => {
    const dir = makeTempDir('fs-writejson-dir');
    try {
      const missingTarget = path.join(dir, 'absent', 'file.json');
      expect(() => writeJsonAtomic(missingTarget, { a: 1 })).toThrow();
      expect(fs.existsSync(missingTarget)).toBe(false);

      const nestedTarget = path.join(dir, 'nested', 'deep', 'file.json');
      writeJsonAtomic(nestedTarget, { a: 1 }, { ensureDir: true });
      expect(readJsonFile(nestedTarget, nestedTarget)).toEqual({ a: 1 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('supports PID-scoped temp files and leaves no PID temp file behind', () => {
    const dir = makeTempDir('fs-writejson-pid');
    try {
      const filePath = path.join(dir, 'slots.json');
      writeJsonAtomic(filePath, { ok: true }, { pidScopedTmp: true, trailingNewline: false });
      expect(fs.readFileSync(filePath, 'utf-8')).toBe('{\n  "ok": true\n}');
      expect(fs.existsSync(`${filePath}.${process.pid}.tmp`)).toBe(false);
      expect(fs.existsSync(`${filePath}.tmp`)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('supports read-back parse verification before renaming', () => {
    const dir = makeTempDir('fs-writejson-verify');
    try {
      const filePath = path.join(dir, 'verified.json');
      writeJsonAtomic(filePath, { verified: true }, { verifyReadBack: true });
      expect(readJsonFile(filePath, filePath)).toEqual({ verified: true });
      expect(fs.existsSync(`${filePath}.tmp`)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('removes orphaned temp file on failure when cleanupTmpOnError is true and preserves existing target', () => {
    const dir = makeTempDir('fs-writejson-cleanup');
    try {
      // Point target at an existing directory so renameSync fails after writeFileSync succeeds.
      const targetDir = path.join(dir, 'live-dir');
      fs.mkdirSync(targetDir);
      const sentinel = path.join(targetDir, 'keep.txt');
      fs.writeFileSync(sentinel, 'untouched');

      expect(() => writeJsonAtomic(targetDir, { a: 1 }, { cleanupTmpOnError: true })).toThrow();
      expect(fs.existsSync(`${targetDir}.tmp`)).toBe(false);
      expect(fs.readFileSync(sentinel, 'utf-8')).toBe('untouched');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('JSON-lines logs', () => {
  const isAny = (v: unknown): v is unknown => v !== undefined;
  let dir: string;
  let warn: ReturnType<typeof spyOn>;
  beforeEach(() => {
    dir = makeTempDir('fs-jsonl');
    warn = spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('a missing log has no lines and no warning; one that cannot be read says so', () => {
    expect(readJsonl(path.join(dir, 'absent.jsonl'), isAny)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    const log = path.join(dir, 'log.jsonl');
    fs.mkdirSync(log);
    expect(readJsonl(log, isAny)).toEqual([]);
    expect(String(warn.mock.calls[0]?.[0])).toContain(log);
  });

  test('a log that cannot be read is never replaced', () => {
    const log = path.join(dir, 'log.jsonl');
    writeJsonlCapped(log, [{ n: 1 }, { n: 2 }], 10);
    const denied = spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });
    try {
      expect(() => writeJsonlCapped(log, [{ n: 3 }], 10)).toThrow(/EACCES/);
    } finally {
      denied.mockRestore();
    }
    expect(readJsonl(log, isAny)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  test('uses PID-scoped unique temp paths with utf-8 encoding and leaves no .tmp behind', () => {
    const log = path.join(dir, 'usage-history.jsonl');
    const writeSpy = spyOn(fs, 'writeFileSync');
    try {
      writeJsonlCapped(log, [{ n: 1 }], 10);
      writeJsonlCapped(log, [{ n: 1 }, { n: 2 }], 10);

      const calls = writeSpy.mock.calls.filter(([target]) => String(target).startsWith(`${log}.`));
      expect(calls).toHaveLength(2);
      const [firstTmp, , firstEnc] = calls[0];
      const [secondTmp, , secondEnc] = calls[1];
      const pattern = new RegExp(`^${log.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.${process.pid}\\.[0-9a-f]{8}\\.tmp$`);
      expect(String(firstTmp)).toMatch(pattern);
      expect(String(secondTmp)).toMatch(pattern);
      expect(String(firstTmp)).not.toBe(String(secondTmp));
      expect(firstEnc).toBe('utf-8');
      expect(secondEnc).toBe('utf-8');
    } finally {
      writeSpy.mockRestore();
    }
    expect(fs.readdirSync(dir)).toEqual(['usage-history.jsonl']);
    expect(readJsonl(log, isAny)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  test('removes orphaned temp file on rename failure and preserves existing log', () => {
    const log = path.join(dir, 'pace-log.jsonl');
    writeJsonlCapped(log, [{ n: 1 }], 10);

    const renameSpy = spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('EPERM: rename failed'), { code: 'EPERM' });
    });
    try {
      expect(() => writeJsonlCapped(log, [{ n: 1 }, { n: 2 }], 10)).toThrow(/EPERM/);
    } finally {
      renameSpy.mockRestore();
    }
    expect(fs.readdirSync(dir)).toEqual(['pace-log.jsonl']);
    expect(readJsonl(log, isAny)).toEqual([{ n: 1 }]);
  });

  test('caps records to newest maxLines and treats maxLines <= 0 as empty', () => {
    const log = path.join(dir, 'capped.jsonl');
    writeJsonlCapped(log, [{ n: 1 }, { n: 2 }, { n: 3 }], 2);
    expect(readJsonl(log, isAny)).toEqual([{ n: 2 }, { n: 3 }]);

    writeJsonlCapped(log, [{ n: 1 }, { n: 2 }], 0);
    expect(fs.readFileSync(log, 'utf-8')).toBe('');
    expect(readJsonl(log, isAny)).toEqual([]);

    writeJsonlCapped(log, [{ n: 1 }, { n: 2 }], -5);
    expect(fs.readFileSync(log, 'utf-8')).toBe('');
    expect(readJsonl(log, isAny)).toEqual([]);
  });
});
