import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import path from 'node:path';
import type { MergeCheckDeps } from './lib/merge-gate/merge-check.ts';
import { makeTempDir } from './lib/fs.ts';
import { main } from './merge-check.ts';

const HEAD = 'a'.repeat(40);

describe('merge-check main', () => {
  let dir: string;
  let config: string;
  beforeEach(() => {
    dir = makeTempDir('merge-check');
    config = path.join(dir, 'config.json');
    fs.writeFileSync(config, JSON.stringify({ repo: 'o/n', target_branch: 'trunk' }));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = (args: string[], status = 'approved') => {
    const out: string[] = [];
    const err: string[] = [];
    const reads: string[] = [];
    const deps: MergeCheckDeps = {
      now: () => new Date('2026-12-26T12:00:00Z'),
      readiness: (repo, pr) => {
        reads.push(`readiness:${repo}#${pr}`);
        return { pr, head_sha: HEAD, base_ref: 'trunk', gate_run: { status: 'completed', conclusion: 'success' }, labels: [], mergeable: true, owner_approved_fresh: null, blocking_reasons: [] };
      },
      targetHealth: (repo, branch) => {
        reads.push(`target:${repo}@${branch}`);
        return { verdict: 'green', failing: [], pending: [], ignored: [] };
      },
      review: () => ({ head_sha: HEAD, status, reviewer: 'reviewer' }),
      pendingLabel: 'needs-owner',
    };
    return { code: main(args, { makeDeps: () => deps, write: (l) => out.push(l), error: (l) => err.push(l) }), out, err, reads };
  };

  test('prints one object and exits 0 when the PR can merge, against the configured repo and target', () => {
    const r = run(['--pr', '4', '--config', config]);
    expect(r.code).toBe(0);
    expect(r.out).toHaveLength(1);
    expect(JSON.parse(r.out[0])).toMatchObject({ pr: 4, mergeable: true, target: { branch: 'trunk', state: 'green' } });
    expect(r.reads).toEqual(['readiness:o/n#4', 'target:o/n@trunk']);
  });

  test('exits 1 and still prints the object when the PR cannot merge', () => {
    const r = run(['--pr', '4', '--config', config], 'changes_requested');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out[0])).toMatchObject({ mergeable: false, reasons: ['review: changes_requested'] });
  });

  test.each([[[]], [['--pr']], [['--pr', '0']], [['--pr', '4x']], [['--pr', '4', '--queue', 'q']], [['--pr', '4', '--config']]])('%p exits 2 with usage', (args) => {
    const r = run(args);
    expect(r.code).toBe(2);
    expect(r.err[0]).toContain('Usage:');
    expect(r.out).toEqual([]);
  });

  test('a config without a repo, or no config, exits 2', () => {
    fs.writeFileSync(config, '{}');
    expect(run(['--pr', '4', '--config', config]).code).toBe(2);
    expect(run(['--pr', '4', '--config', path.join(dir, 'none.json')]).code).toBe(2);
  });
});
