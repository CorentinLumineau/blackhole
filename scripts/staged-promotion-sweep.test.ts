import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { carryManifest, loadManifest } from './lib/carry-staged-artifacts.ts';
import { makeTempDir } from './lib/fs.ts';
import { runStageDocument } from './stage-document.ts';
import { createGitTargetReader } from './staged-promotion-sweep.ts';

const script = path.join(import.meta.dirname, 'staged-promotion-sweep.ts');

let repo: string;
let campaign: string;

const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
const write = (rel: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), body);
};
const stage = (issue: number, manifest: unknown) => write(`.blackhole/staged/${issue}/manifest.json`, JSON.stringify(manifest));
const entry = (target: string, staged: string) => ({ staged_path: staged, target_path: target, target_kind: 'new_file' });
const sweep = (...extra: string[]) => {
  const r = spawnSync('bun', ['run', script, '--campaign-dir', campaign, '--repo-root', repo, '--ref', 'HEAD', ...extra], { encoding: 'utf8' });
  return { code: r.status, rows: r.status === 0 ? JSON.parse(r.stdout) : null, stderr: r.stderr };
};

beforeEach(() => {
  repo = makeTempDir('sweep-cli');
  campaign = path.join(repo, '.blackhole');
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  write('documentation/carried.md', 'x');
  git('add', 'documentation');
  git('commit', '-q', '-m', 'seed');
  write('.blackhole/queue.json', JSON.stringify({ issues: { '1': { status: 'merged' }, '2': { status: 'merged' }, '3': { status: 'merged' } } }));
  write('.blackhole/staged/2/leftover.md', 'staged body');
});

afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('staged-promotion-sweep CLI', () => {
  test('classifies a carried target, an unpromoted merged target and a bare-array manifest', () => {
    stage(1, { issue: 1, entries: [entry('documentation/carried.md', '.blackhole/staged/1/a.md')] });
    stage(2, { issue: 2, entries: [entry('documentation/absent.md', '.blackhole/staged/2/leftover.md')] });
    stage(3, [entry('documentation/x.md', '.blackhole/staged/3/x.md')]);
    const { code, rows } = sweep();
    expect(code).toBe(0);
    const byIssue = Object.fromEntries(rows.map((r: { issue: number; state: string }) => [r.issue, r.state]));
    expect(byIssue).toEqual({ 1: 'carried', 2: 'unpromoted_merged', 3: 'legacy_manifest_shape' });
  });

  test('--issue restricts the sweep to one staged directory', () => {
    stage(1, { issue: 1, entries: [entry('documentation/carried.md', '.blackhole/staged/1/a.md')] });
    stage(2, { issue: 2, entries: [entry('documentation/absent.md', '.blackhole/staged/2/leftover.md')] });
    const { rows } = sweep('--issue', '2');
    expect(rows.map((r: { issue: number }) => r.issue)).toEqual([2]);
  });

  test('--package-root admits a per-package documentation tree', () => {
    stage(2, { issue: 2, entries: [entry('services/b/documentation/d.md', '.blackhole/staged/2/leftover.md')] });
    expect(sweep().rows[0].state).toBe('target_outside_allowlist');
    expect(sweep('--package-root', 'services/b').rows[0].state).toBe('unpromoted_merged');
  });

  test('a malformed queue.json exits 1 naming the file; an absent one is treated as no queue', () => {
    write('.blackhole/queue.json', '{ not json');
    const bad = sweep();
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('queue.json');
    fs.rmSync(path.join(campaign, 'queue.json'));
    expect(sweep().code).toBe(0);
  });

  test('an unknown flag exits 2 with usage', () => {
    const { code, stderr } = sweep('--bogus', 'x');
    expect(code).toBe(2);
    expect(stderr).toContain('Usage:');
  });

  test('a missing required flag exits 2', () => {
    const r = spawnSync('bun', ['run', script, '--repo-root', repo], { encoding: 'utf8' });
    expect(r.status).toBe(2);
  });

  // beforeEach leaves staged/2 without a manifest; readdir order is filesystem-dependent, so pin the issue.
  test('an append_row is carried only when the decisions INDEX already holds the staged row', () => {
    const header = '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
    const rowA = '| ADR-001-a.md | A | adr | accepted | on ADR acceptance |';
    const rowB = '| ADR-002-b.md | B | adr | accepted | on ADR acceptance |';
    write('documentation/decisions/INDEX.md', `${header}${rowA}\n`);
    git('add', 'documentation');
    git('commit', '-q', '-m', 'index');
    write('.blackhole/staged/1/row.md', `${rowB}\n`);
    stage(1, { issue: 1, entries: [{ ...entry('documentation/decisions/INDEX.md', '.blackhole/staged/1/row.md'), target_kind: 'append_row' }] });
    expect(sweep('--issue', '1').rows[0].state).toBe('unpromoted_merged');
    write('documentation/decisions/INDEX.md', `${header}${rowA}\n${rowB}\n`);
    git('add', 'documentation');
    git('commit', '-q', '-m', 'index with row');
    expect(sweep('--issue', '1').rows[0].state).toBe('carried');
  });

  test('infers verified workspace package roots on disk when --package-root is omitted', () => {
    fs.mkdirSync(path.join(repo, 'apps/voyage'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'services/clauderr'), { recursive: true });
    write('apps/voyage/documentation/decisions/ADR-005.md', '# ADR 005\n');
    git('add', 'apps/voyage/documentation');
    git('commit', '-q', '-m', 'voyage adr');
    write('.blackhole/queue.json', JSON.stringify({ issues: { '1': { status: 'merged' }, '2': { status: 'blocked' } } }));
    stage(1, { issue: 1, entries: [entry('apps/voyage/documentation/decisions/ADR-005.md', '.blackhole/staged/1/adr.md')] });
    stage(2, { issue: 2, entries: [entry('services/clauderr/documentation/plans/p.md', '.blackhole/staged/2/leftover.md')] });
    const { code, rows } = sweep();
    expect(code).toBe(0);
    expect(rows.find((r: { issue: number }) => r.issue === 1)?.state).toBe('carried');
    expect(rows.find((r: { issue: number }) => r.issue === 2)?.state).toBe('pending_open_issue');
  });

  test('--check blocks merge/closure on uncarried entries with remediation message naming target_path, passes on carried or waived, and skips when docs_governance is off', () => {
    write('.blackhole/config.json', JSON.stringify({ docs_governance: { enabled: true } }));
    stage(2, { issue: 2, entries: [entry('documentation/absent.md', '.blackhole/staged/2/leftover.md')] });
    const blocked = sweep('--issue', '2', '--check');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('documentation/absent.md');
    expect(blocked.stderr).toContain('waiver_reason');

    stage(2, {
      issue: 2,
      entries: [{ ...entry('documentation/absent.md', '.blackhole/staged/2/leftover.md'), waiver_reason: 'superseded by #99' }],
    });
    const waived = sweep('--issue', '2', '--check');
    expect(waived.code).toBe(0);
    expect(waived.rows[0].state).toBe('waived');

    stage(1, { issue: 1, entries: [entry('documentation/carried.md', '.blackhole/staged/1/a.md')] });
    expect(sweep('--issue', '1', '--check').code).toBe(0);

    // docs_governance.enabled: false skips the gate cleanly even for uncarried entries.
    write('.blackhole/config.json', JSON.stringify({ docs_governance: { enabled: false } }));
    stage(2, { issue: 2, entries: [entry('documentation/absent.md', '.blackhole/staged/2/leftover.md')] });
    expect(sweep('--issue', '2', '--check').code).toBe(0);
  });

  test('a plan staged again after the carry is reported as out of date without blocking, until it is carried again', () => {
    write('.blackhole/queue.json', JSON.stringify({ issues: { '7': { status: 'in-flight', title: 'Warm the pool' } } }));
    write('.blackhole/plans/issue-7.md', '---\nissue: 7\n---\n\n# Plan\n');
    const restage = () => runStageDocument(['plan', '--issue', '7', '--campaign-dir', campaign]);
    const target = restage().target_path;
    const carry = () => {
      carryManifest(loadManifest(path.join(campaign, 'staged/7/manifest.json'))!, repo);
      git('add', 'documentation');
      git('commit', '-q', '-m', 'carry');
    };
    carry();
    expect(sweep('--issue', '7', '--check').rows[0].state).toBe('carried');

    write('.blackhole/plans/issue-7.md', '---\nissue: 7\n---\n\n# Plan\n\nRevised\n');
    restage();
    const stale = sweep('--issue', '7', '--check');
    expect(stale.code).toBe(0);
    expect(stale.rows[0].state).toBe('carried_out_of_date');
    expect(stale.stderr).toContain(target);

    fs.rmSync(path.join(repo, target));
    carry();
    const fresh = sweep('--issue', '7', '--check');
    expect(fresh.rows[0].state).toBe('carried');
    expect(fresh.stderr).toBe('');

    write('.blackhole/plans/issue-7.md', '---\nissue: 7\n---\n\n# Plan\n\nAfter the merge\n');
    restage();
    write('.blackhole/queue.json', JSON.stringify({ issues: { '7': { status: 'merged' } } }));
    expect(sweep('--issue', '7').rows[0].state).toBe('carried');
  });

  test('--check without --issue is a usage error (exit 2) so one issue cannot block every merge', () => {
    const r = sweep('--check');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--check requires --issue');
  });

  test('#3487 rejects malformed or bare --issue values with exit 2 (with and without --check) while valid --issue 42 works', () => {
    write('.blackhole/staged/42/leftover.md', 'staged body');
    stage(42, { issue: 42, entries: [entry('documentation/absent.md', '.blackhole/staged/42/leftover.md')] });

    const invalidArgvs: string[][] = [
      ['--issue', '#42'],
      ['--issue', '0'],
      ['--issue', '042'],
      ['--issue', ''],
      ['--issue'],
    ];
    for (const args of invalidArgvs) {
      for (const extra of [[], ['--check']]) {
        const r = sweep(...extra, ...args);
        expect(r.code).toBe(2);
        expect(r.stderr).toContain('--issue must be a positive integer');
        expect(r.stderr).toContain('Usage:');
      }
    }
    expect(sweep('--issue', '--check').code).toBe(2);
    expect(sweep('--ref').code).toBe(2);
    expect(sweep('--package-root').code).toBe(2);

    const ok = sweep('--issue', '42');
    expect(ok.code).toBe(0);
    expect(ok.rows.map((row: { issue: number; state: string }) => [row.issue, row.state])).toEqual([[42, 'pending_open_issue']]);
    expect(sweep('--check', '--issue', '42').code).toBe(1);
  });
});

describe('staged-promotion-sweep default ref', () => {
  test('#2940 without --ref the target is read on origin/<target_branch>', () => {
    git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    write('.blackhole/config.json', JSON.stringify({ target_branch: 'develop' }));
    stage(1, { issue: 1, entries: [entry('documentation/carried.md', '.blackhole/staged/1/a.md')] });
    const r = spawnSync('bun', ['run', script, '--campaign-dir', campaign, '--repo-root', repo, '--issue', '1'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).map((row: { state: string }) => row.state)).toEqual(['carried']);
  });
});

describe('createGitTargetReader (#3248)', () => {
  test('batches targetExists into one lazy git ls-tree call and memoizes git show per target', () => {
    const calls: string[][] = [];
    const reader = createGitTargetReader('/repo', 'origin/main', (args) => {
      calls.push(args);
      if (args[0] === 'ls-tree') {
        return { status: 0, stdout: 'documentation/a.md\0documentation/decisions/INDEX.md\0documentation/with spaces.md\0' };
      }
      if (args[0] === 'show' && args[1] === 'origin/main:documentation/decisions/INDEX.md') {
        return { status: 0, stdout: '# Index\n' };
      }
      return { status: 128, stdout: '' };
    });

    expect(calls).toEqual([]);
    expect(reader.targetExists('documentation/a.md')).toBe(true);
    expect(reader.targetExists('./documentation/a.md')).toBe(true);
    expect(reader.targetExists('documentation//sub/../a.md')).toBe(true);
    expect(reader.targetExists('documentation\\a.md')).toBe(true);
    expect(reader.targetExists('documentation/with spaces.md')).toBe(true);
    expect(reader.targetExists('documentation/missing.md')).toBe(false);
    expect(reader.targetExists('.')).toBe(false);
    expect(reader.targetExists('')).toBe(false);
    expect(calls).toEqual([['ls-tree', '-r', '-z', '--name-only', 'origin/main']]);

    expect(reader.readTarget('documentation/decisions/INDEX.md')).toBe('# Index\n');
    expect(reader.readTarget('./documentation/decisions/INDEX.md')).toBe('# Index\n');
    expect(reader.readTarget('documentation/missing.md')).toBeNull();
    expect(reader.readTarget('documentation/missing.md')).toBeNull();
    expect(reader.readTarget('.')).toBeNull();
    expect(calls).toEqual([
      ['ls-tree', '-r', '-z', '--name-only', 'origin/main'],
      ['show', 'origin/main:documentation/decisions/INDEX.md'],
    ]);
  });

  test('handles empty trees without cat-file fallback and memoizes empty-string file bodies', () => {
    const calls: string[][] = [];
    const emptyTreeReader = createGitTargetReader('/repo', 'HEAD', (args) => {
      calls.push(args);
      return { status: 0, stdout: '' };
    });
    expect(emptyTreeReader.targetExists('documentation/a.md')).toBe(false);
    expect(calls).toEqual([['ls-tree', '-r', '-z', '--name-only', 'HEAD']]);

    const showCalls: string[][] = [];
    const emptyFileReader = createGitTargetReader('/repo', 'HEAD', (args) => {
      showCalls.push(args);
      return { status: 0, stdout: '' };
    });
    expect(emptyFileReader.readTarget('documentation/empty.md')).toBe('');
    expect(emptyFileReader.readTarget('./documentation/empty.md')).toBe('');
    expect(showCalls).toEqual([['show', 'HEAD:documentation/empty.md']]);
  });

  test('falls back to memoized cat-file -e when ls-tree fails and caches null git show results', () => {
    const calls: string[][] = [];
    const reader = createGitTargetReader('/repo', 'HEAD', (args) => {
      calls.push(args);
      if (args[0] === 'ls-tree') return { status: 128, stdout: '' };
      if (args[0] === 'cat-file') return { status: args[2] === 'HEAD:documentation/a.md' ? 0 : 1, stdout: '' };
      return { status: 128, stdout: '' };
    });

    expect(reader.targetExists('documentation/a.md')).toBe(true);
    expect(reader.targetExists('documentation/a.md')).toBe(true);
    expect(reader.targetExists('documentation/b.md')).toBe(false);
    expect(reader.readTarget('documentation/missing.md')).toBeNull();
    expect(reader.readTarget('documentation/missing.md')).toBeNull();
    expect(calls).toEqual([
      ['ls-tree', '-r', '-z', '--name-only', 'HEAD'],
      ['cat-file', '-e', 'HEAD:documentation/a.md'],
      ['cat-file', '-e', 'HEAD:documentation/b.md'],
      ['show', 'HEAD:documentation/missing.md'],
    ]);
  });
});
