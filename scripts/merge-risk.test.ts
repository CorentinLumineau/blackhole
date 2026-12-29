import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { parseMergeRiskSnapshot } from './lib/merge-gate/merge-risk.ts';

const script = path.join(import.meta.dir, 'merge-risk.ts');

describe('merge-risk CLI', () => {
  test('exits 2 on missing input or conflicting flags', () => {
    expect(spawnSync('bun', ['run', script], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--files', 'a.json', '--name-status', 'b.txt'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test.each(['patches', 'head-ref', 'config'])('exits 2 when --%s has no value', (flag) => {
    const dir = makeTempDir('merge-risk-cli-bare');
    try {
      const list = path.join(dir, 'list');
      fs.writeFileSync(list, 'M\tsrc/a.ts\n');
      const r = spawnSync('bun', ['run', script, '--name-status', list, `--${flag}`, '--head-is-fork', 'false'], { encoding: 'utf-8' });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain(`--${flag} needs a value\n`);
      const empty = spawnSync('bun', ['run', script, '--name-status', list, `--${flag}`, '', '--head-is-fork', 'false'], { encoding: 'utf-8' });
      expect(empty.status).toBe(2);
      expect(empty.stderr).toContain(`--${flag} needs a value\n`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('exits 0 for low-risk files and 1 for held workflow files', () => {
    const dir = makeTempDir('merge-risk-cli');
    try {
      const lowRisk = path.join(dir, 'low.json');
      fs.writeFileSync(lowRisk, JSON.stringify({ files: [{ path: 'src/utils.ts', status: 'M' }] }));
      const r0 = spawnSync('bun', ['run', script, '--files', lowRisk], { encoding: 'utf-8' });
      expect(r0.status).toBe(0);
      expect(JSON.parse(r0.stdout).automerge).toBe(true);

      const highRisk = path.join(dir, 'high.txt');
      fs.writeFileSync(highRisk, 'M\t.github/workflows/verify.yml\n');
      const r1 = spawnSync('bun', ['run', script, '--name-status', highRisk], { encoding: 'utf-8' });
      expect(r1.status).toBe(1);
      expect(JSON.parse(r1.stdout).automerge).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  test('reads the release block through the shared contract reader', () => {
    const dir = makeTempDir('merge-risk-cli-config');
    try {
      const files = path.join(dir, 'files.json');
      fs.writeFileSync(files, JSON.stringify({ files: [{ path: 'docs/x.md', status: 'M' }] }));
      const held = path.join(dir, 'held.json');
      fs.writeFileSync(held, JSON.stringify({ release: { version_bump: 'per-pr', hold_paths: ['docs/**'] } }));
      const r1 = spawnSync('bun', ['run', script, '--files', files, '--config', held], { encoding: 'utf-8' });
      expect(r1.status).toBe(1);
      expect(JSON.parse(r1.stdout).automerge).toBe(false);
      expect(spawnSync('bun', ['run', script, '--files', files], { encoding: 'utf-8' }).status).toBe(0);

      const malformed = path.join(dir, 'malformed.json');
      fs.writeFileSync(malformed, JSON.stringify({ release: { pr_trailers: 'x' } }));
      const r2 = spawnSync('bun', ['run', script, '--files', files, '--config', malformed], { encoding: 'utf-8' });
      expect(r2.status).toBe(2);
      expect(r2.stderr).toContain('release.pr_trailers');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('exits 2 on empty or malformed --name-status and empty --files, and accepts valid CRLF name-status', () => {
    const dir = makeTempDir('merge-risk-cli-fail-closed');
    try {
      const emptyNs = path.join(dir, 'empty.txt');
      fs.writeFileSync(emptyNs, '');
      const rEmpty = spawnSync('bun', ['run', script, '--name-status', emptyNs], { encoding: 'utf-8' });
      expect(rEmpty.status).toBe(2);
      expect(rEmpty.stderr).toContain('empty diff snapshot');

      const wsNs = path.join(dir, 'ws.txt');
      fs.writeFileSync(wsNs, ' \t\r\n\n');
      const rWs = spawnSync('bun', ['run', script, '--name-status', wsNs], { encoding: 'utf-8' });
      expect(rWs.status).toBe(2);
      expect(rWs.stderr).toContain('empty diff snapshot');

      const badNs = path.join(dir, 'bad.txt');
      fs.writeFileSync(badNs, 'src/utils.ts\n');
      const rBad = spawnSync('bun', ['run', script, '--name-status', badNs], { encoding: 'utf-8' });
      expect(rBad.status).toBe(2);
      expect(rBad.stderr).toContain('line 1');

      const emptyFiles = path.join(dir, 'empty.json');
      fs.writeFileSync(emptyFiles, JSON.stringify({ files: [] }));
      const rEmptyFiles = spawnSync('bun', ['run', script, '--files', emptyFiles], { encoding: 'utf-8' });
      expect(rEmptyFiles.status).toBe(2);
      expect(rEmptyFiles.stderr).toContain('empty diff snapshot');

      const validNs = path.join(dir, 'valid.txt');
      fs.writeFileSync(validNs, 'A\tsrc/a.ts\r\nM\tsrc/b.ts\r\nD\tsrc/c.ts\r\nR100\tsrc/old.ts\tsrc/new.ts\r\nC100\tsrc/x.ts\tsrc/y.ts\r\n');
      const rValid = spawnSync('bun', ['run', script, '--name-status', validNs, '--head-ref', 'blackhole/issue-2559', '--head-is-fork', 'false'], { encoding: 'utf-8' });
      expect(rValid.status).toBe(0);
      expect(JSON.parse(rValid.stdout).automerge).toBe(true);

      const head = (...extra: string[]) => spawnSync('bun', ['run', script, '--name-status', validNs, '--head-ref', 'blackhole/issue-2559', ...extra], { encoding: 'utf-8' });
      expect(head('--head-is-fork', 'true').status).toBe(1);
      expect(head().status).toBe(2);
      expect(head('--head-is-fork', 'null').status).toBe(2);
      const snapshot = path.join(dir, 'snapshot.json');
      const files = [{ path: 'src/a.ts', status: 'M' }];
      for (const [headIsFork, status] of [[true, 1], [false, 0], [undefined, 2]] as const) {
        fs.writeFileSync(snapshot, JSON.stringify({ files, headRef: 'blackhole/issue-2559', headIsFork }));
        expect(spawnSync('bun', ['run', script, '--files', snapshot]).status).toBe(status);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  test('exits 2 on empty, whitespace-only, or ./-only path, previousPath, or patch path in --files snapshots, while valid rename holds deletes-data', () => {
    const dir = makeTempDir('merge-risk-cli-empty-paths');
    try {
      const cases: Array<[string, unknown, string]> = [
        ['empty-path.json', { files: [{ path: '', status: 'M' }], headRef: 'blackhole/issue-4054', headIsFork: false }, 'files[0].path must not be empty'],
        ['ws-path.json', { files: [{ path: '   ', status: 'M' }], headRef: 'blackhole/issue-4054', headIsFork: false }, 'files[0].path must not be empty'],
        ['dot-slash-path.json', { files: [{ path: './', status: 'M' }] }, 'files[0].path must not be empty'],
        ['empty-prev.json', { files: [{ path: 'src/a.ts', status: 'R', previousPath: '' }], headRef: 'blackhole/issue-4054', headIsFork: false }, 'files[0].previousPath must not be empty'],
        ['ws-prev.json', { files: [{ path: 'src/a.ts', status: 'R', previousPath: '  \t ' }], headRef: 'blackhole/issue-4054', headIsFork: false }, 'files[0].previousPath must not be empty'],
        ['dot-slash-prev.json', { files: [{ path: 'src/a.ts', status: 'R', previousPath: './' }], headRef: 'blackhole/issue-4054', headIsFork: false }, 'files[0].previousPath must not be empty'],
        ['dot-slash-patch.json', { files: [{ path: 'src/a.ts', status: 'M' }], patches: [{ path: 'src/a.ts', patch: '@@ -1 +1 @@\n-a\n+b' }, { path: './', patch: '@@ -1 +1 @@\n-a\n+b' }], headRef: 'blackhole/issue-4054', headIsFork: false }, 'patches[1].path must not be empty'],
      ];
      for (const [name, payload, expectedErr] of cases) {
        const snap = path.join(dir, name);
        fs.writeFileSync(snap, JSON.stringify(payload));
        const res = spawnSync('bun', ['run', script, '--files', snap], { encoding: 'utf-8' });
        expect(res.status, name).toBe(2);
        expect(res.stdout, name).toBe('');
        expect(res.stderr, name).toContain(expectedErr);
      }

      const validRename = path.join(dir, 'valid-rename.json');
      fs.writeFileSync(
        validRename,
        JSON.stringify({ files: [{ path: 'src/a.ts', status: 'R', previousPath: 'data/x.csv' }], headRef: 'blackhole/issue-4054', headIsFork: false }),
      );
      const rHeld = spawnSync('bun', ['run', script, '--files', validRename], { encoding: 'utf-8' });
      expect(rHeld.status).toBe(1);
      expect(JSON.parse(rHeld.stdout)).toMatchObject({
        automerge: false,
        reasons: [{ category: 'deletes-data', paths: ['data/x.csv'] }],
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('merge-risk --patches', () => {
  const LIST = 'M\tpackage.json\nM\tscripts/clean.ts\nR100\tsrc/old.ts\tsrc/new.ts\nM\t"docs/caf\\303\\251.md"\n';
  const VERSION = 'diff --git a/package.json b/package.json\n@@ -1 +1 @@\n-  "version": "1.0.0",\n+  "version": "1.0.1",\n';
  const CLEAN = 'diff --git a/scripts/clean.ts b/scripts/clean.ts\n@@ -0,0 +1 @@\n+await db.query("DELETE FROM users");\n';
  const REST = 'diff --git a/src/old.ts b/src/new.ts\nsimilarity index 100%\nrename from src/old.ts\nrename to src/new.ts\ndiff --git "a/docs/caf\\303\\251.md" "b/docs/caf\\303\\251.md"\n@@ -0,0 +1 @@\n+text\n';
  const run = (list: string, patches: string) => {
    const dir = makeTempDir('merge-risk-patches');
    try {
      fs.writeFileSync(path.join(dir, 'list'), list);
      fs.writeFileSync(path.join(dir, 'patches'), patches);
      return spawnSync('bun', ['run', script, '--name-status', path.join(dir, 'list'), '--patches', path.join(dir, 'patches')], { encoding: 'utf-8' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test('a full diff is judged', () => {
    const r = run(LIST, VERSION + CLEAN + REST);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).reasons.map((x: { category: string }) => x.category)).toEqual(['release-tag', 'deletes-data']);
    expect(run('M\tsrc/a.ts\n', 'diff --git a/src/a.ts b/src/a.ts\n@@ -0,0 +1 @@\n+ok\n').status).toBe(0);
  });

  test.each([
    ['empty', '', 'package.json, scripts/clean.ts, src/new.ts, docs/café.md'],
    ['an error text', 'HTTP 406: Sorry, the diff exceeded the maximum number of files (300)\n', 'package.json, scripts/clean.ts, src/new.ts, docs/café.md'],
    ['a diff of other files', 'diff --git a/src/x.ts b/src/x.ts\n@@ -0,0 +1 @@\n+ok\n', 'package.json, scripts/clean.ts, src/new.ts, docs/café.md'],
    ['partial', VERSION + REST, 'scripts/clean.ts'],
  ])('a file that is %s exits 2 and names what is missing', (_, patches, missing) => {
    const r = run(LIST, patches);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(`no change of ${missing}\n`);
  });

  test.each([
    ['its first line', ''],
    ['its index line', 'index 111..222 100644\n'],
    ['its path lines', 'index 111..222 100644\n--- a/scripts/clean.ts\n+++ b/scripts/clean.ts\n'],
    ['the mode of a new file', 'new file mode 100644\n'],
    ['the index of a new file', 'new file mode 100644\nindex 0000000..222\n'],
  ])('a diff cut after %s of the last file exits 2', (_, header) => {
    const r = run('M\tsrc/a.ts\nM\tscripts/clean.ts\n', `diff --git a/src/a.ts b/src/a.ts\n@@ -0,0 +1 @@\n+ok\ndiff --git a/scripts/clean.ts b/scripts/clean.ts\n${header}`);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('no change of scripts/clean.ts\n');
  });

  test('a diff that stops between the two sections of a file that changes type exits 2', () => {
    const gone = 'diff --git a/link.ts b/link.ts\ndeleted file mode 120000\nindex 1..0\n--- a/link.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-b.ts\n\\ No newline at end of file\n';
    const added = 'diff --git a/link.ts b/link.ts\nnew file mode 100644\nindex 0..2\n--- /dev/null\n+++ b/link.ts\n@@ -0,0 +1 @@\n+db.run("DROP TABLE users");\n';
    expect(run('T\tlink.ts\n', gone + added).status).toBe(1);
    const r = run('T\tlink.ts\n', gone);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('no change of link.ts\n');
  });

  test('a diff cut inside its last hunk exits 2', () => {
    const kept = 'diff --git a/package.json b/package.json\nindex 1..2 100644\n--- a/package.json\n+++ b/package.json\n@@ -1,4 +1,4 @@\n {\n   "name": "x",\n-  "version": "1.0.0"\n';
    expect(run('M\tpackage.json\n', `${kept}+  "version": "1.0.1"\n }\n`).status).toBe(1);
    const r = run('M\tpackage.json\n', kept);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('no change of package.json\n');
  });

  test.each([
    ['an empty new file', 'A', 'new file mode 100644\nindex 0000000..e69de29\n'],
    ['a mode change', 'M', 'old mode 100644\nnew mode 100755\n'],
    ['a binary file', 'M', 'index 111..222 100644\nBinary files a/src/a and b/src/a differ\n'],
  ])('%s has no hunk and is whole', (_, status, header) => {
    expect(run(`${status}\tsrc/a\n`, `diff --git a/src/a b/src/a\n${header}`).status).toBe(0);
  });

  test('a data file renamed away unchanged is held as deleted data', () => {
    const r = run('R100\tdb/old.sql\tsrc/renamed.ts\n', 'diff --git a/db/old.sql b/src/renamed.ts\nsimilarity index 100%\nrename from db/old.sql\nrename to src/renamed.ts\n');
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).reasons).toEqual([{ category: 'deletes-data', paths: ['db/old.sql'] }]);
  });

  test('a rename listed as a deletion and an addition is covered by either side', () => {
    expect(run('D\tsrc/old.ts\nA\tsrc/new.ts\n', 'diff --git a/src/old.ts b/src/new.ts\nsimilarity index 100%\nrename from src/old.ts\nrename to src/new.ts\n').status).toBe(0);
  });
});

describe('merge-risk --files with patches', () => {
  const run = (patches: unknown) => {
    const dir = makeTempDir('merge-risk-snapshot');
    try {
      const snapshot = path.join(dir, 'snapshot.json');
      fs.writeFileSync(snapshot, JSON.stringify({ files: [{ path: 'src/a.ts', status: 'M' }, { path: 'src/b.ts', status: 'M' }], patches }));
      return spawnSync('bun', ['run', script, '--files', snapshot], { encoding: 'utf-8' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const A = { path: 'src/a.ts', patch: '@@ -1 +1 @@\n-a\n+b' };

  test('patches of every file, or none at all, are judged', () => {
    expect(run([A, { path: 'src/b.ts', patch: '@@ -1 +1 @@\n-a\n+b\n' }]).status).toBe(0);
    expect(run(undefined).status).toBe(0);
  });

  test.each([
    ['a string', 'oops', 'snapshot.patches must be an array'],
    ['null', null, 'snapshot.patches must be an array'],
    ['an empty list', [], 'no change of src/a.ts, src/b.ts\n'],
    ['a list without a listed file', [A], 'no change of src/b.ts\n'],
    ['a list with an empty patch', [A, { path: 'src/b.ts', patch: '' }], 'no change of src/b.ts\n'],
    ['a list with a blank patch', [A, { path: 'src/b.ts', patch: ' ' }], 'no change of src/b.ts\n'],
    ['a list with a text that is no patch', [A, { path: 'src/b.ts', patch: 'garbage' }], 'no change of src/b.ts\n'],
    ['a list with a cut patch', [A, { path: 'src/b.ts', patch: '@@ -1,2 +1,2 @@\n a\n' }], 'no change of src/b.ts\n'],
  ])('patches that is %s exits 2', (_, patches, message) => {
    const r = run(patches);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(message);
  });
});

describe('parseMergeRiskSnapshot', () => {
  test('keeps string fields, previousPath only when a string, patches and headRef when present', () => {
    expect(
      parseMergeRiskSnapshot({
        files: [{ path: 'a', status: 'R', previousPath: 'b', extra: 1 }, { path: 'c', status: 'M', previousPath: 3 }],
        patches: [{ path: 'a', patch: '+x' }],
        headRef: 'claude/x',
      }),
    ).toEqual({
      files: [{ path: 'a', status: 'R', previousPath: 'b' }, { path: 'c', status: 'M' }],
      patches: [{ path: 'a', patch: '+x' }],
      headRef: 'claude/x',
    });
    expect(parseMergeRiskSnapshot({ files: [] })).toEqual({ files: [], patches: undefined, headRef: undefined, headIsFork: undefined });
  });

  test.each([
    [null, 'merge-risk snapshot must be an object'],
    [{ files: {} }, 'merge-risk snapshot.files must be an array'],
    [{ files: [null] }, 'files[0] must be an object'],
    [{ files: [{ path: 'a' }] }, 'files[0] needs string path and status'],
    [{ files: [{ path: '', status: 'M' }] }, 'files[0].path must not be empty'],
    [{ files: [{ path: '   ', status: 'M' }] }, 'files[0].path must not be empty'],
    [{ files: [{ path: './', status: 'M' }] }, 'files[0].path must not be empty'],
    [{ files: [{ path: 'a', status: 'renamed' }] }, 'files[0] is a rename and needs its previousPath'],
    [{ files: [{ path: 'a', status: 'R', previousPath: '' }] }, 'files[0].previousPath must not be empty'],
    [{ files: [{ path: 'a', status: 'R', previousPath: '   ' }] }, 'files[0].previousPath must not be empty'],
    [{ files: [{ path: 'a', status: 'R', previousPath: './' }] }, 'files[0].previousPath must not be empty'],
    [{ files: [], headRef: '' }, 'merge-risk snapshot.headRef must not be empty'],
    [{ files: [], headRef: 1 }, 'merge-risk snapshot.headRef must be a string'],
    [{ files: [], headIsFork: 'true' }, 'merge-risk snapshot.headIsFork must be a boolean'],
    [{ files: [], patches: ['x'] }, 'patches[0] must be an object'],
    [{ files: [], patches: [{ path: 'a', patch: 2 }] }, 'patches[0] needs string path and patch'],
    [{ files: [], patches: [{ path: '', patch: '+x' }] }, 'patches[0].path must not be empty'],
    [{ files: [], patches: [{ path: '   ', patch: '+x' }] }, 'patches[0].path must not be empty'],
    [{ files: [], patches: [{ path: './', patch: '+x' }] }, 'patches[0].path must not be empty'],
  ])('rejects %j', (raw, message) => {
    expect(() => parseMergeRiskSnapshot(raw)).toThrow(message as string);
  });
});
