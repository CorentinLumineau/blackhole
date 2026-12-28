import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  checkTestHygiene,
  findTestHygieneViolations,
  type TestFile,
  type TestHygieneExemption,
} from './checks/test-hygiene.check.ts';
import { withTempDirAsync } from './lib/test-fixtures.ts';

describe('findTestHygieneViolations (V-TESTHYG-01)', () => {
  test('flags Bun.sleepSync calls', () => {
    const files: TestFile[] = [{ path: 'scripts/a.test.ts', content: 'test("x", () => {\n  Bun.sleepSync(5);\n});\n' }];
    const errors = findTestHygieneViolations(files, []);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('scripts/a.test.ts:2');
    expect(errors[0]).toContain('Bun.sleep');
  });

  test('flags Bun.sleep calls', () => {
    const files: TestFile[] = [{ path: 'scripts/a.test.ts', content: 'test("x", async () => {\n  await Bun.sleep(10);\n});\n' }];
    const errors = findTestHygieneViolations(files, []);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('scripts/a.test.ts:2');
    expect(errors[0]).toContain('Bun.sleep');
  });

  test('flags hardcoded /tmp/ paths in strings and template literals', () => {
    const files: TestFile[] = [
      { path: 'scripts/b.test.ts', content: 'const p = "/tmp/my-sentinel-file";\n' },
      { path: 'scripts/b2.test.ts', content: "const p = '/tmp/foo';\n" },
      { path: 'scripts/b3.test.ts', content: 'const p = `/tmp/${x}`;\n' },
    ];
    const errors = findTestHygieneViolations(files, []);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('scripts/b.test.ts:1');
    expect(errors[0]).toContain('/tmp/');
    expect(errors[1]).toContain('scripts/b2.test.ts:1');
    expect(errors[1]).toContain('/tmp/');
    expect(errors[2]).toContain('scripts/b3.test.ts:1');
    expect(errors[2]).toContain('/tmp/');
  });

  test('reports the line of each /tmp/ inside a literal, also a multi-line or an escaped one', () => {
    const lines = (content: string): (string | undefined)[] =>
      findTestHygieneViolations([{ path: 'a.test.ts', content }], []).map((e) => /a\.test\.ts:(\d+)/.exec(e)?.[1]);
    expect(lines("const a = 1;\nconst p = '/tmp/x';\n")).toEqual(['2']);
    expect(lines('const s = `first\n/tmp/a\nthird\n/tmp/b`;\n')).toEqual(['2', '4']);
    expect(lines("const a = 1;\nconst p = '\\/tmp\\/x';\n")).toEqual(['2']);
  });

  test('does not match /tmp/ in a trailing comment after a string literal (#3852)', () => {
    const files: TestFile[] = [
      { path: 'scripts/comment-tmp.test.ts', content: "const x = 'ok'; // replaced /tmp/old\n" },
    ];
    expect(findTestHygieneViolations(files, [])).toEqual([]);
  });

  test('does not let commented-out cleanup bypass no-uncleaned-tempdir (#3852)', () => {
    const files: TestFile[] = [
      {
        path: 'scripts/commented-cleanup.test.ts',
        content: '// TODO: finally { rmSync(d) }\nconst d = fs.mkdtempSync(p);\n',
      },
      {
        path: 'scripts/string-cleanup.test.ts',
        content: "const note = 'afterEach(() => rmSync(d))';\nconst d = fs.mkdtempSync(p);\n",
      },
    ];
    const errors = findTestHygieneViolations(files, []);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('scripts/commented-cleanup.test.ts:2');
    expect(errors[0]).toContain('mkdtempSync/makeTempDir');
    expect(errors[1]).toContain('scripts/string-cleanup.test.ts:2');
    expect(errors[1]).toContain('mkdtempSync/makeTempDir');
  });

  test('flags mkdtempSync without cleanup', () => {
    const files: TestFile[] = [{ path: 'scripts/c.test.ts', content: 'const d = fs.mkdtempSync(path.join(os.tmpdir(), "x-"));\n' }];
    const errors = findTestHygieneViolations(files, []);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('scripts/c.test.ts:1');
    expect(errors[0]).toContain('mkdtempSync/makeTempDir');
  });

  test('flags makeTempDir without cleanup', () => {
    const files: TestFile[] = [{ path: 'scripts/d.test.ts', content: 'const d = makeTempDir("x-");\n' }];
    const errors = findTestHygieneViolations(files, []);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('scripts/d.test.ts:1');
    expect(errors[0]).toContain('mkdtempSync/makeTempDir');
  });

  test('allows mkdtempSync/makeTempDir with try/finally or afterEach cleanup, and withTempDir', () => {
    const files: TestFile[] = [
      { path: 'scripts/ok1.test.ts', content: 'const d = makeTempDir("x-");\ntry { use(d); } finally { fs.rmSync(d, { recursive: true, force: true }); }\n' },
      { path: 'scripts/ok2.test.ts', content: 'afterEach(() => fs.rmSync(d, { recursive: true, force: true }));\nconst d = fs.mkdtempSync("x-");\n' },
      { path: 'scripts/ok3.test.ts', content: 'withTempDir("x", (dir) => { expect(dir).toBeTruthy(); });\n' },
    ];
    expect(findTestHygieneViolations(files, [])).toEqual([]);
  });

  test('suppresses allowlisted violation and fails on stale allowlist entry', () => {
    const files: TestFile[] = [{ path: 'scripts/fixture.test.ts', content: 'const s = "/tmp/pure-string";\n' }];
    const allow: TestHygieneExemption[] = [
      { file: 'scripts/fixture.test.ts', rule: 'no-hardcoded-tmp', why: 'pure string fixture' },
    ];
    expect(findTestHygieneViolations(files, allow)).toEqual([]);

    const stale = findTestHygieneViolations([{ path: 'scripts/fixture.test.ts', content: 'const s = "clean";\n' }], allow);
    expect(stale).toHaveLength(1);
    expect(stale[0]).toContain('allowlist entry scripts/fixture.test.ts (no-hardcoded-tmp) matches no violation');
  });

  test('passes on the live repository', () => {
    expect(checkTestHygiene()).toEqual({ id: 'V-TESTHYG-01', ok: true });
  });
});

describe('withTempDirAsync', () => {
  test('removes directory on resolve and on reject', async () => {
    let resolvedDir = '';
    const value = await withTempDirAsync('hygiene-async-ok', async (dir) => {
      resolvedDir = dir;
      fs.writeFileSync(path.join(dir, 'a.txt'), 'ok');
      expect(fs.existsSync(dir)).toBe(true);
      return 42;
    });
    expect(value).toBe(42);
    expect(fs.existsSync(resolvedDir)).toBe(false);

    let rejectedDir = '';
    await expect(
      withTempDirAsync('hygiene-async-err', async (dir) => {
        rejectedDir = dir;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(fs.existsSync(rejectedDir)).toBe(false);
  });
});
