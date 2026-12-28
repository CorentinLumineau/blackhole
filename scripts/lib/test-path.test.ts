import { describe, expect, test } from 'bun:test';
import { holdsTests, isTestFile } from './test-path.ts';

describe('isTestFile', () => {
  test.each([
    'src/a.test.ts',
    'src/a.spec.tsx',
    'scripts/a.test.mjs',
    'pkg/a_test.go',
    'pkg/a_test.py',
    'app/test_a.py',
    'test_root.py',
    'tests/cli.bats',
    'fixtures/sample.test.ts',
  ])('matches %s', (path) => {
    expect(isTestFile(path)).toBe(true);
  });

  test.each([
    'src/a.ts',
    'tests/helper.ts',
    'fixtures/data.json',
    'app/contest_a.py',
    'README.md',
  ])('does not match %s', (path) => {
    expect(isTestFile(path)).toBe(false);
  });
});

describe('holdsTests', () => {
  test.each([
    'src/a.test.ts',
    'src/a.spec.tsx',
    'scripts/a.test.mjs',
    'pkg/a_test.go',
    'pkg/a_test.py',
    'app/test_a.py',
    'tests/cli.bats',
    'tests/helper.ts',
    'test/utils.js',
    '__tests__/setup.ts',
    'spec/support.rb',
    'tests/fixtures-helper.ts',
    'src/my_fixtures/a.test.ts',
  ])('returns true for %s', (path) => {
    expect(holdsTests(path)).toBe(true);
  });

  test.each([
    'src/index.ts',
    'README.md',
    'fixtures/data.json',
    'tests/fixtures/data.json',
    'fixtures/sample.test.ts',
    'tests/fixtures/helper.test.ts',
    'tests/fixtures/a_test.py',
    'fixtures/test_a.py',
    'tests/fixtures/foo_test.go',
    'src/Fixtures/sample.spec.ts',
    'fixtures/cli.bats',
  ])('returns false for %s', (path) => {
    expect(holdsTests(path)).toBe(false);
  });
});
