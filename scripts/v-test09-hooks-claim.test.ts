import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'v-test09-hooks-claim.ts');

describe('v-test09-hooks-claim CLI', () => {
  test('exits 2 when required flags are missing', () => {
    const r = spawnSync('bun', ['run', script], { encoding: 'utf-8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Usage:');
  });

  test('prints V-TEST-09 advisory JSON for files and claim text on disk', () => {
    const dir = makeTempDir('v-test09-cli');
    try {
      const filesFile = path.join(dir, 'files.txt');
      const claimFile = path.join(dir, 'claim.txt');
      fs.writeFileSync(filesFile, 'src/hooks/guard.sh\n');
      fs.writeFileSync(claimFile, 'No source code changes, hooks only.\n');
      const r = spawnSync('bun', ['run', script, '--files-file', filesFile, '--claim-file', claimFile], {
        encoding: 'utf-8',
      });
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout);
      expect(parsed.id).toBe('V-TEST-09');
      expect(parsed.ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
