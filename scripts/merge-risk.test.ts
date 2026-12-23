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
    expect(parseMergeRiskSnapshot({ files: [], patches: 'no', headRef: 1 })).toEqual({ files: [], patches: undefined, headRef: undefined });
  });

  test.each([
    [null, 'merge-risk snapshot must be an object'],
    [{ files: {} }, 'merge-risk snapshot.files must be an array'],
    [{ files: [null] }, 'files[0] must be an object'],
    [{ files: [{ path: 'a' }] }, 'files[0] needs string path and status'],
    [{ files: [], patches: ['x'] }, 'patches[0] must be an object'],
    [{ files: [], patches: [{ path: 'a', patch: 2 }] }, 'patches[0] needs string path and patch'],
  ])('rejects %j', (raw, message) => {
    expect(() => parseMergeRiskSnapshot(raw)).toThrow(message as string);
  });
});
