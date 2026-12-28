import { describe, expect, test } from 'bun:test';
import * as stackParent from './stack-parent.ts';
import {
  expandBraces,
  globsMatchFiles,
  isBroad,
  isFilePath,
  mayTouch,
  narrowPaths,
  pathsMeet,
  segmentsMeet,
  staticPrefix,
  touchPathsOverlap,
} from './touch-path-glob.ts';

describe('staticPrefix and isBroad', () => {
  test('extracts the literal prefix before the first wildcard', () => {
    expect(staticPrefix('src/lib/a.ts')).toBe('src/lib/a.ts');
    expect(staticPrefix('src/lib/**')).toBe('src/lib');
    expect(staticPrefix('src/*.ts')).toBe('src');
    expect(staticPrefix('*.md')).toBe('');
    expect(staticPrefix('**')).toBe('');
    expect(staticPrefix('{src,docs}/a.ts')).toBe('');
    expect(staticPrefix('./src/**')).toBe('src');
    expect(staticPrefix('././src/**')).toBe('src');
    expect(staticPrefix('/src/**')).toBe('src');
    expect(staticPrefix('./src/lib/**')).toBe('src/lib');
    expect(staticPrefix('./*.md')).toBe('');
    expect(staticPrefix('./**')).toBe('');
    expect(staticPrefix('./.github/workflows/**')).toBe('.github/workflows');
  });

  test('classifies broad globs (at most one literal segment before a wildcard)', () => {
    expect(isBroad('**')).toBe(true);
    expect(isBroad('*.md')).toBe(true);
    expect(isBroad('src/**')).toBe(true);
    expect(isBroad('src/*.ts')).toBe(true);
    expect(isBroad('./src/**')).toBe(true);
    expect(isBroad('././src/**')).toBe(true);
    expect(isBroad('/src/**')).toBe(true);
    expect(isBroad('./src/*.ts')).toBe(true);
    expect(isBroad('src/lib/**')).toBe(false);
    expect(isBroad('./src/lib/**')).toBe(false);
    expect(isBroad('/src/lib/**')).toBe(false);
    expect(isBroad('src/lib/a.ts')).toBe(false);
    expect(isBroad('app/[id]/page.tsx')).toBe(false);
  });
});

describe('expandBraces', () => {
  test('expands single and multiple brace groups', () => {
    expect(expandBraces('src/a.ts')).toEqual(['src/a.ts']);
    expect(expandBraces('scripts/lib/foo.{ts,test.ts}')).toEqual([
      'scripts/lib/foo.ts',
      'scripts/lib/foo.test.ts',
    ]);
    expect(expandBraces('{src,docs}/{a,b}.ts')).toEqual([
      'src/a.ts',
      'src/b.ts',
      'docs/a.ts',
      'docs/b.ts',
    ]);
  });

  test('returns null when expansion exceeds MAX_SPELLINGS (256)', () => {
    expect(expandBraces('src/' + '{a,b}'.repeat(9))).toBeNull();
  });

  test('leaves single-item braces unexpanded', () => {
    expect(expandBraces('src/{only}/a.ts')).toEqual(['src/{only}/a.ts']);
  });
});

describe('segmentsMeet and pathsMeet', () => {
  test('segmentsMeet matches identical, wildcard, and character-class segments', () => {
    expect(segmentsMeet('foo.ts', 'foo.ts')).toBe(true);
    expect(segmentsMeet('foo.ts', 'bar.ts')).toBe(false);
    expect(segmentsMeet('pace-*.ts', 'pace-gate.ts')).toBe(true);
    expect(segmentsMeet('pace-*.ts', 'wave-*.ts')).toBe(false);
    expect(segmentsMeet('*.ts', '*.md')).toBe(false);
    expect(segmentsMeet('v[0-9].sql', 'v1.sql')).toBe(true);
    expect(segmentsMeet('v[0-9].sql', 'va.sql')).toBe(false);
  });

  test('pathsMeet handles prefixless patterns, **, and directory prefixes', () => {
    expect(pathsMeet('**', 'src/a.ts')).toBe(false);
    expect(pathsMeet('*.md', 'README.md')).toBe(true);
    expect(pathsMeet('*.md', '*.md')).toBe(true);
    expect(pathsMeet('*.md', 'docs/README.md')).toBe(false);
    expect(pathsMeet('src/a/**', 'src/a/b/c.ts')).toBe(true);
    expect(pathsMeet('src/a', 'src/a/b.ts')).toBe(true);
    expect(pathsMeet('./src/a/', 'src/a/b.ts')).toBe(true);
    expect(pathsMeet('./**', './src/a.ts')).toBe(false);
    expect(pathsMeet('./*.md', 'README.md')).toBe(true);
    expect(pathsMeet('src/a', 'src/ab')).toBe(false);
  });
});

describe('mayTouch, isFilePath, narrowPaths', () => {
  test('mayTouch normalizes case, leading/trailing slashes, and dot segments', () => {
    expect(mayTouch('./SRC/Secret/K.ts', 'src/secret/**')).toBe(true);
    expect(mayTouch('src/../db/a.ts', 'db/**')).toBe(true);
    expect(mayTouch('db/../src/a.ts', 'db/**')).toBe(false);
    expect(mayTouch('src/lib', 'src/secret/**')).toBe(false);
    expect(mayTouch('src', 'src/secret/**')).toBe(true);
  });

  test('isFilePath distinguishes single files from globs and directories', () => {
    expect(isFilePath('app/[id]/page.tsx')).toBe(true);
    expect(isFilePath('src/*.ts')).toBe(false);
    expect(isFilePath('src/lib')).toBe(false);
  });

  test('narrowPaths requires non-empty non-default non-broad paths', () => {
    expect(narrowPaths([])).toBe(false);
    expect(narrowPaths(['src/**'])).toBe(false);
    expect(narrowPaths(['./src/**'], ['src/**'])).toBe(false);
    expect(narrowPaths(['/src/**'], ['src/**'])).toBe(false);
    expect(narrowPaths(['src/a/b.ts'], ['src/a/b.ts'])).toBe(false);
    expect(narrowPaths(['./src/a/b.ts'], ['src/a/b.ts'])).toBe(false);
    expect(narrowPaths(['src/a/b.ts', 'scripts/lib/**'], ['src/**'])).toBe(true);
  });
});

describe('touchPathsOverlap and globsMatchFiles', () => {
  test('touchPathsOverlap treats oversized brace expansions conservatively when both sides are non-empty', () => {
    const huge = 'src/' + '{a,b}'.repeat(10);
    expect(touchPathsOverlap([huge], ['docs/a.md'])).toBe(true);
    expect(touchPathsOverlap([huge], [])).toBe(false);
    expect(touchPathsOverlap([], [huge])).toBe(false);
  });

  test('globsMatchFiles handles exact files, directories, wildcards, and brackets', () => {
    expect(globsMatchFiles(['src/a'], ['src/a/b.ts'])).toBe(true);
    expect(globsMatchFiles(['src/a/'], ['src/ab/b.ts'])).toBe(false);
    expect(globsMatchFiles(['app/[id]'], ['app/[id]/page.tsx'])).toBe(true);
    expect(globsMatchFiles(['db/v[0-9].sql'], ['db/v2.sql'])).toBe(true);
    expect(globsMatchFiles(['db/v[0-9].sql'], ['db/vx.sql'])).toBe(false);
  });

  test('globsMatchFiles normalizes leading ./ and / on both globs and files', () => {
    expect(globsMatchFiles(['./src/a.ts'], ['src/a.ts'])).toBe(true);
    expect(globsMatchFiles(['./src/a.ts'], ['./src/a.ts'])).toBe(true);
    expect(globsMatchFiles(['src/a.ts'], ['./src/a.ts'])).toBe(true);
    expect(globsMatchFiles(['././src/a.ts'], ['src/a.ts'])).toBe(true);
    expect(globsMatchFiles(['/src/a.ts'], ['src/a.ts'])).toBe(true);
    expect(globsMatchFiles(['./src/a/'], ['src/a/b.ts'])).toBe(true);
    expect(globsMatchFiles(['./src/a/'], ['src/ab/b.ts'])).toBe(false);
    expect(globsMatchFiles(['./src/a/*.ts'], ['src/a/b.ts'])).toBe(true);
    expect(globsMatchFiles(['src/a/*.ts'], ['./src/a/b.ts'])).toBe(true);
  });
});

describe('stack-parent barrel re-export parity (touch-path-glob)', () => {
  test('re-exports exact function references from stack-parent.ts', () => {
    expect(stackParent.mayTouch).toBe(mayTouch);
    expect(stackParent.isFilePath).toBe(isFilePath);
    expect(stackParent.narrowPaths).toBe(narrowPaths);
    expect(stackParent.touchPathsOverlap).toBe(touchPathsOverlap);
    expect(stackParent.globsMatchFiles).toBe(globsMatchFiles);
  });
});
