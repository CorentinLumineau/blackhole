import { describe, expect, test } from 'bun:test';
import {
  filesFromNameStatus,
  filesWithoutPatch,
  gitPath,
  patchesFromUnifiedDiff,
  type ChangedFile,
  type FilePatch,
} from './git-diff-parse.ts';
import * as mergeRisk from './merge-risk.ts';

describe('gitPath', () => {
  test('returns unquoted and partially-quoted paths unchanged', () => {
    expect(gitPath('src/foo.ts')).toBe('src/foo.ts');
    expect(gitPath('docs/my guide.md')).toBe('docs/my guide.md');
    expect(gitPath('"unterminated')).toBe('"unterminated');
    expect(gitPath('unopened"')).toBe('unopened"');
  });

  test('decodes C escapes, octal UTF-8 sequences, and mixed non-Latin1 literals', () => {
    expect(gitPath('"data/caf\\303\\251.sql"')).toBe('data/café.sql');
    expect(gitPath('"a \\"b\\"\\\\c\\td\\ne\\rf\\ag\\bh\\vi\\fj"')).toBe('a "b"\\c\td\ne\rf\x07g\bh\vi\fj');
    expect(gitPath('"price€\\t\\303\\250.txt"')).toBe('price€\tè.txt');
    expect(gitPath('"unknown\\qescape"')).toBe('unknownqescape');
  });

  test('decodes Latin-1 non-ASCII (U+0080..U+00FF) and astral UTF-8 characters in quoted paths', () => {
    expect(gitPath('"data/café\\t.sql"')).toBe('data/café\t.sql');
    expect(gitPath('"data/\u0080ÿ\\t.sql"')).toBe('data/\u0080ÿ\t.sql');
    expect(gitPath('"data/🚀\\t.sql"')).toBe('data/🚀\t.sql');
    expect(gitPath('"café/\\303\\250/€\\t🚀.txt"')).toBe('café/è/€\t🚀.txt');
  });
});

describe('filesFromNameStatus', () => {
  test('parses single-path codes, renames, copies, spaces, quoted paths, and CRLF', () => {
    const input = [
      '',
      '   ',
      'A\tsrc/add.ts\r',
      'M\tsrc/mod file.ts\r',
      'D\t"data/caf\\303\\251.sql"',
      'T\tscripts/link.sh',
      'U\tconflict.ts',
      'X\tunknown.ts',
      'B\tbroken.ts',
      'R100\tsrc/old file.ts\tsrc/new file.ts',
      'R\ta.ts\tb.ts',
      'C095\t"a \\"b\\".ts"\t"tab\\there.ts"',
      'M\t"data/café\\t.sql"',
      'A\t"data/🚀\\t.sql"',
      'R100\t"café/\\303\\250.sql"\t"🚀/\\303\\251.sql"',
      '',
    ].join('\n');

    expect(filesFromNameStatus(input)).toEqual([
      { path: 'src/add.ts', status: 'A' },
      { path: 'src/mod file.ts', status: 'M' },
      { path: 'data/café.sql', status: 'D' },
      { path: 'scripts/link.sh', status: 'T' },
      { path: 'conflict.ts', status: 'U' },
      { path: 'unknown.ts', status: 'X' },
      { path: 'broken.ts', status: 'B' },
      { path: 'src/new file.ts', status: 'R', previousPath: 'src/old file.ts' },
      { path: 'b.ts', status: 'R', previousPath: 'a.ts' },
      { path: 'tab\there.ts', status: 'C', previousPath: 'a "b".ts' },
      { path: 'data/café\t.sql', status: 'M' },
      { path: 'data/🚀\t.sql', status: 'A' },
      { path: '🚀/é.sql', status: 'R', previousPath: 'café/è.sql' },
    ]);
  });

  test.each([
    ['src/no-tab.ts\n', /malformed --name-status line 1: invalid status or missing tab delimiter/],
    ['M\tsrc/ok.ts\nZ\tbad.ts\n', /malformed --name-status line 2: invalid status or missing tab delimiter/],
    ['R100x\told.ts\tnew.ts\n', /malformed --name-status line 1: invalid status or missing tab delimiter/],
    ['R100\told.ts\n', /malformed --name-status line 1: expected "<R\|C>\[score\]\\t<old>\\t<new>"/],
    ['C100\told.ts\t   \n', /malformed --name-status line 1: expected "<R\|C>\[score\]\\t<old>\\t<new>"/],
    ['M\ta.ts\tb.ts\n', /malformed --name-status line 1: expected "<status>\\t<path>"/],
    ['A\t   \n', /malformed --name-status line 1: expected "<status>\\t<path>"/],
  ])('rejects malformed line %j with exact line number and reason', (text, pattern) => {
    expect(() => filesFromNameStatus(text)).toThrow(pattern);
  });
});

describe('patchesFromUnifiedDiff', () => {
  test('returns empty list for blank input and wraps headerless text at (patch)', () => {
    expect(patchesFromUnifiedDiff('')).toEqual([]);
    expect(patchesFromUnifiedDiff('  \n\t\n')).toEqual([]);
    expect(patchesFromUnifiedDiff('+ raw snippet')).toEqual([{ path: '(patch)', patch: '+ raw snippet' }]);
  });

  test('splits multi-file diffs, handles quoted paths, " b/" in paths, renames, and copies', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      'diff --git "a/data/caf\\303\\251.sql" "b/data/caf\\303\\251.sql"',
      '@@ -1 +0,0 @@',
      '-x',
      'diff --git a/x b/y.ts b/x b/y.ts',
      '@@ -0,0 +1 @@',
      '+1',
      'diff --git a/old b/a.ts b/new b/a.ts',
      'similarity index 90%',
      'rename from old b/a.ts',
      'rename to new b/a.ts',
      'diff --git a/src/orig.ts b/src/dup.ts',
      'similarity index 100%',
      'copy from src/orig.ts',
      'copy to src/dup.ts',
      'diff --git "a/data/café\\t.sql" "b/data/café\\t.sql"',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      'diff --git "a/data/🚀\\t.sql" "b/data/🚀\\t.sql"',
      '@@ -0,0 +1 @@',
      '+launch',
      '',
    ].join('\n');

    const patches = patchesFromUnifiedDiff(diff);
    expect(patches).toHaveLength(7);
    expect(patches[0]).toMatchObject({ path: 'src/a.ts' });
    expect(patches[0].previousPath).toBeUndefined();
    expect(patches[1]).toMatchObject({ path: 'data/café.sql' });
    expect(patches[2]).toMatchObject({ path: 'x b/y.ts' });
    expect(patches[3]).toMatchObject({ path: 'new b/a.ts', previousPath: 'old b/a.ts' });
    expect(patches[4]).toMatchObject({ path: 'src/dup.ts', previousPath: 'src/orig.ts' });
    expect(patches[5]).toMatchObject({ path: 'data/café\t.sql' });
    expect(patches[6]).toMatchObject({ path: 'data/🚀\t.sql' });
  });
});

describe('filesWithoutPatch', () => {
  const missingFor = (files: ChangedFile[], diffText: string) =>
    filesWithoutPatch(files, patchesFromUnifiedDiff(diffText));

  test('flags missing files and accepts complete single/multi-hunk diffs including suppressBlankEmpty', () => {
    const valid = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,3 +1,3 @@ fn',
      ' one',
      '-two',
      '+TWO',
      '',
      '@@ -9 +9,0 @@',
      '-nine',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    expect(missingFor([{ path: 'a.ts', status: 'M' }], valid)).toEqual([]);
    expect(missingFor([{ path: 'a.ts', status: 'M' }, { path: 'b.ts', status: 'M' }], valid)).toEqual(['b.ts']);
  });

  test('detects truncated hunks, unexpected lines inside a hunk, and malformed hunk headers', () => {
    const isCut = (...lines: string[]) =>
      missingFor([{ path: 'a.ts', status: 'M' }], ['diff --git a/a.ts b/a.ts', ...lines].join('\n')).length > 0;

    expect(isCut('@@ -1,2 +1,2 @@', ' one')).toBe(true);
    expect(isCut('@@ -1,3 +1,3 @@', ' one', 'error: stream reset')).toBe(true);
    expect(isCut('@@ -1,3 +1,3 @@', ' one', '@@ -9 +9 @@', '-a', '+b')).toBe(true);
    expect(isCut('@')).toBe(true);
    expect(isCut('@@ -1,2 +1,2')).toBe(true);
  });

  test('distinguishes valid hunkless sections from truncated headers', () => {
    const isCut = (status: string, ...lines: string[]) =>
      missingFor([{ path: 'a.ts', status }], ['diff --git a/a.ts b/a.ts', ...lines].join('\n')).length > 0;

    for (const [status, whole] of [
      ['M', ['old mode 100644', 'new mode 100755']],
      ['A', ['new file mode 100644', 'index 0000000..e69de29']],
      ['D', ['deleted file mode 100644', 'index 473a0f4c3be8a93681a267e3b1e9a7dcda118543..0000000000000000000000000000000000000000']],
      ['M', ['index 111..222 100644', 'Binary files a/a.ts and b/a.ts differ']],
      ['M', ['index 111..222 100644', 'GIT binary patch', 'literal 1', 'Ic${NkU|;|M00aO5']],
      ['R', ['similarity index 100%', 'rename from old.ts', 'rename to a.ts']],
      ['C', ['similarity index 100%', 'copy from old.ts', 'copy to a.ts']],
    ] as const) {
      expect(isCut(status, ...whole)).toBe(false);
    }

    for (const cut of [
      [''],
      ['index 111..222 100644'],
      ['new file mode 100644', 'index 0000000..1234567'],
      ['old mode 100644', 'new mode 1007'],
      ['index 111..222 100644', 'Binary files a/a.ts and'],
      ['similarity index 90%', 'rename from old.ts', 'rename to a.ts'],
      ['similarity index 90%', 'copy from old.ts', 'copy to a.ts'],
    ]) {
      expect(isCut('M', ...cut)).toBe(true);
    }
  });

  test('requires both delete and add sections for typechange (T) and covers renames via previousPath', () => {
    const gone = 'diff --git a/a.ts b/a.ts\ndeleted file mode 120000\n--- a/a.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-b.ts\n';
    const added = 'diff --git a/a.ts b/a.ts\nnew file mode 100644\n--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1 @@\n+one\n';
    expect(missingFor([{ path: 'a.ts', status: 'T' }], gone + added)).toEqual([]);
    expect(missingFor([{ path: 'a.ts', status: 'T' }], gone)).toEqual(['a.ts']);
    expect(missingFor([{ path: 'a.ts', status: 'T' }], added)).toEqual(['a.ts']);
    expect(missingFor([{ path: 'a.ts', status: 'M' }], gone)).toEqual(['a.ts']);
    expect(missingFor([{ path: 'a.ts', status: 'D' }], gone)).toEqual([]);

    const renameDiff = 'diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts\n';
    expect(missingFor([{ path: 'old.ts', status: 'D' }, { path: 'new.ts', status: 'A' }], renameDiff)).toEqual([]);
  });
});

describe('merge-risk re-export parity', () => {
  test('merge-risk.ts re-exports the exact parser functions and types from git-diff-parse.ts', () => {
    expect(mergeRisk.filesFromNameStatus).toBe(filesFromNameStatus);
    expect(mergeRisk.filesWithoutPatch).toBe(filesWithoutPatch);
    expect(mergeRisk.patchesFromUnifiedDiff).toBe(patchesFromUnifiedDiff);

    const sampleFile: mergeRisk.ChangedFile = { path: 'a.ts', status: 'M' };
    const samplePatch: mergeRisk.FilePatch = { path: 'a.ts', patch: '@@ -1 +1 @@\n-a\n+b' };
    const directFile: ChangedFile = sampleFile;
    const directPatch: FilePatch = samplePatch;
    expect(mergeRisk.filesWithoutPatch([directFile], [directPatch])).toEqual([]);
  });
});
