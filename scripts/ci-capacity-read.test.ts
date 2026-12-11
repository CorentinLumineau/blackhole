import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'ci-capacity-read.ts');

describe('ci-capacity-read CLI', () => {
  test('exits 2 on unknown flag or invalid timeout', () => {
    expect(spawnSync('bun', ['run', script, '--bogus'], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--timeout-ms', '0'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('exits 0 with empty stdout when ci_capacity is disabled', () => {
    const dir = makeTempDir('ci-cap-disabled');
    try {
      const cfg = path.join(dir, 'config.json');
      fs.writeFileSync(cfg, JSON.stringify({ repo: 'acme/widgets', ci_capacity: { enabled: false } }));
      const r = spawnSync('bun', ['run', script, '--config', cfg], { encoding: 'utf-8' });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('warns to stderr and exits 0 when enabled on non-GitHub forge or missing repo', () => {
    const dir = makeTempDir('ci-cap-warn');
    try {
      const bh = path.join(dir, '.blackhole');
      fs.mkdirSync(bh, { recursive: true });
      const noRepo = path.join(bh, 'no-repo.json');
      fs.writeFileSync(noRepo, JSON.stringify({ ci_capacity: { enabled: true } }));
      const r1 = spawnSync('bun', ['run', script, '--config', noRepo], { encoding: 'utf-8' });
      expect(r1.status).toBe(0);
      expect(r1.stderr).toContain('config has no "repo"');

      const gitea = path.join(bh, 'gitea.json');
      fs.writeFileSync(gitea, JSON.stringify({ repo: 'codeberg.org/a/b', forge: 'gitea', ci_capacity: { enabled: true } }));
      const r2 = spawnSync('bun', ['run', script, '--config', gitea], { encoding: 'utf-8' });
      expect(r2.status).toBe(0);
      expect(r2.stderr).toContain('no runner reader for forge gitea');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
