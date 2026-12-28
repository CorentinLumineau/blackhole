import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'cancel-stale-queued-runs.ts');

const makeFakeGh = (dir: string, scriptBody: string): string => {
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const ghPath = path.join(binDir, 'gh');
  fs.writeFileSync(ghPath, `#!/bin/sh\n${scriptBody}\n`, { mode: 0o755 });
  return binDir;
};

describe('cancel-stale-queued-runs CLI', () => {
  test('exits 2 when neither or both --dry-run and --apply are passed, or unknown flag', () => {
    expect(spawnSync('bun', ['run', script, '--repo', 'o/r'], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--repo', 'o/r', '--dry-run', '--apply'], { encoding: 'utf-8' }).status).toBe(2);
    expect(spawnSync('bun', ['run', script, '--repo', 'o/r', '--dry-run', '--bogus'], { encoding: 'utf-8' }).status).toBe(2);
  });

  test('dry-run classifies old zero-job queued run as stuck without mutating', () => {
    const dir = makeTempDir('cancel-stale-cli');
    try {
      const oldIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
      const binDir = makeFakeGh(
        dir,
        `case "$*" in
          *"actions/runs?status=queued"*) echo '{"workflow_runs":[{"id":501,"status":"queued","created_at":"${oldIso}","name":"Verify","head_branch":"feat"}]}' ;;
          *"actions/runs/501/jobs"*) echo '{"total_count":0,"jobs":[]}' ;;
          *) echo "unexpected: $*" >&2; exit 97 ;;
        esac`,
      );
      const r = spawnSync('bun', ['run', script, '--repo', 'acme/widgets', '--dry-run'], {
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}` },
      });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout.trim())).toMatchObject({ run_id: 501, job_count: 0, action: 'would_remediate' });
      expect(r.stderr).toContain('stuck=1 remediated=0 mode=dry-run');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('apply cancels a stuck queued run and reports remediated=1', () => {
    const dir = makeTempDir('cancel-stale-apply');
    try {
      const oldIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
      const binDir = makeFakeGh(
        dir,
        `case "$*" in
          *"actions/runs?status=queued"*) echo '{"workflow_runs":[{"id":502,"status":"queued","created_at":"${oldIso}","name":"Verify","head_branch":"feat"}]}' ;;
          *"actions/runs/502/jobs"*) echo '{"total_count":0,"jobs":[]}' ;;
          *"actions/runs/502/cancel"*) echo '{}' ;;
          *) echo "unexpected: $*" >&2; exit 97 ;;
        esac`,
      );
      const r = spawnSync('bun', ['run', script, '--repo', 'acme/widgets', '--apply'], {
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}` },
      });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout.trim())).toMatchObject({ run_id: 502, action: 'remediate' });
      expect(r.stderr).toContain('stuck=1 remediated=1 mode=apply');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('without --repo, resolves the origin of the working directory, not of the plugin checkout', () => {
    const dir = makeTempDir('cancel-stale-cwd');
    try {
      expect(spawnSync('git', ['init', '-q', dir]).status).toBe(0);
      expect(spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/acme/other.git']).status).toBe(0);
      const binDir = makeFakeGh(
        dir,
        `case "$*" in
          *"repos/acme/other/actions/runs?status=queued"*) echo '{"workflow_runs":[]}' ;;
          *) echo "unexpected: $*" >&2; exit 97 ;;
        esac`,
      );
      const r = spawnSync('bun', ['run', script, '--dry-run'], {
        cwd: dir,
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}` },
      });
      expect(r.stderr).toContain('repo=acme/other');
      expect(r.status).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('without --repo, refuses an origin that is not on GitHub', () => {
    const dir = makeTempDir('cancel-stale-host');
    try {
      expect(spawnSync('git', ['init', '-q', dir]).status).toBe(0);
      expect(spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://gitlab.com/acme/other.git']).status).toBe(0);
      const binDir = makeFakeGh(dir, `echo '{"workflow_runs":[]}'`);
      const r = spawnSync('bun', ['run', script, '--dry-run'], {
        cwd: dir,
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}` },
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('could not resolve repo');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
