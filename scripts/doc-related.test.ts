import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const CLI = path.join(import.meta.dir, 'doc-related.ts');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const makeRepo = (): string => {
  const dir = makeTempDir('doc-related-cli-');
  tempDirs.push(dir);
  return dir;
};

describe('scripts/doc-related.ts CLI', () => {
  test('exits 0 and emits one JSON line on empty/missing corpus without writing any files', () => {
    const repoRoot = makeRepo();
    const before = fs.readdirSync(repoRoot);
    const res = spawnSync('bun', ['run', CLI, '--title', 'Add cache guard', '--issue', '12', '--repo-root', repoRoot], {
      encoding: 'utf-8',
    });
    expect(res.status).toBe(0);
    const lines = res.stdout.trim().split('\n');
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!);
    expect(parsed).toEqual({
      advisory: true,
      corpus_size: 0,
      query_tokens: ['add', 'cache', 'guard'],
      related: [],
      duplicate_plan: null,
    });
    expect(fs.readdirSync(repoRoot)).toEqual(before);
  });

  test('ranks matching docs and returns expected JSON shape with --limit', () => {
    const repoRoot = makeRepo();
    const auditsDir = path.join(repoRoot, 'documentation', 'audits');
    const plansDir = path.join(repoRoot, 'documentation', 'plans');
    fs.mkdirSync(auditsDir, { recursive: true });
    fs.mkdirSync(plansDir, { recursive: true });
    fs.writeFileSync(
      path.join(auditsDir, 'cache-guard.md'),
      '---\ntype: audit\nstatus: current\nsummary: "Cache guard notes"\n---\n',
    );
    fs.writeFileSync(
      path.join(plansDir, 'plan-cache-guard.md'),
      '---\ntype: plan\nstatus: current\nsummary: "Own cache guard plan"\n---\n',
    );
    fs.writeFileSync(
      path.join(plansDir, 'plan-cache-guard-v2.md'),
      '---\ntype: plan\nstatus: current\nsummary: "Prior cache guard plan"\n---\n',
    );

    const res = spawnSync(
      'bun',
      ['run', CLI, '--title', 'Cache guard', '--issue', '99', '--repo-root', repoRoot, '--limit', '1'],
      { encoding: 'utf-8' },
    );
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout.trim());
    expect(parsed.advisory).toBe(true);
    expect(parsed.corpus_size).toBe(3);
    expect(parsed.related).toHaveLength(1);
    expect(parsed.related[0]).toEqual({
      path: 'documentation/audits/cache-guard.md',
      type: 'audit',
      status: 'current',
      score: 1,
      matched: ['cache', 'guard'],
    });
    expect(parsed.duplicate_plan).toEqual({
      path: 'documentation/plans/plan-cache-guard-v2.md',
      jaccard: 1,
    });
  });

  test('exits 2 with usage when --title is missing or an unknown flag is passed', () => {
    const missing = spawnSync('bun', ['run', CLI], { encoding: 'utf-8' });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('Usage:');

    const unknown = spawnSync('bun', ['run', CLI, '--title', 'foo', '--bogus', '1'], { encoding: 'utf-8' });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('Usage:');

    const badLimit = spawnSync('bun', ['run', CLI, '--title', 'foo', '--limit', 'abc'], { encoding: 'utf-8' });
    expect(badLimit.status).toBe(2);
    expect(badLimit.stderr).toContain('Usage:');
  });
});
