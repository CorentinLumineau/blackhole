import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempDir } from './lib/fs.ts';
import { PR_REF_PREFIX, type OpenPrSnapshot, type SnapshotPr } from './lib/open-pr-snapshot.ts';
import { evaluateStackGate, gitConflicts } from './stack-check.ts';

// V-STACK-02: a PR that would conflict with another open PR must be stacked on it. Exit codes
// follow merge-base-guard.ts: 0 proceed, 1 refuse, 2 usage, 3 could not check.

const spr = (number: number, files: string[] | null, extra: Partial<SnapshotPr> = {}): SnapshotPr => ({
  number,
  headRefName: `feat-${number}`,
  headSha: `sha${number}`,
  baseRefName: 'main',
  isFork: false,
  draft: false,
  createdAt: null,
  files,
  ...extra,
});
const snap = (...prs: SnapshotPr[]): OpenPrSnapshot => ({ status: 'ok', prs, filesSource: 'refs' });
const conflict = () => 'conflict' as const;

describe('evaluateStackGate', () => {
  test('overlapping and not stacked: exit 1 naming V-STACK-02 and both PRs', () => {
    const r = evaluateStackGate(9, snap(spr(7, ['a.ts']), spr(9, ['a.ts'])), conflict);
    expect(r.exit).toBe(1);
    expect(r.message).toContain('V-STACK-02');
    expect(r.message).toContain('#9');
    expect(r.message).toContain('#7');
    expect(r.message).toContain('feat-7');
  });

  test('a parent below the top of a native stack: exit 1 with the native-stack reason, not the depth cap', () => {
    const middle = spr(7, ['a.ts'], { nativeStack: { number: 3, position: 1, size: 2, bottom: 7 } });
    const r = evaluateStackGate(9, snap(middle, spr(9, ['a.ts'])), conflict);
    expect(r.exit).toBe(1);
    expect(r.message).toContain('native stack');
    expect(r.message).not.toContain('depth cap');
  });

  test('stacked on the right tip of the chain: exit 0', () => {
    const r = evaluateStackGate(9, snap(spr(7, ['a.ts']), spr(8, ['a.ts'], { baseRefName: 'feat-7' }), spr(9, ['a.ts'], { baseRefName: 'feat-8' })), conflict);
    expect(r.exit).toBe(0);
  });

  test('stacked on a non-tip of the same chain: exit 1, pointing at the tip', () => {
    const r = evaluateStackGate(9, snap(spr(7, ['a.ts']), spr(8, ['a.ts'], { baseRefName: 'feat-7' }), spr(9, ['a.ts'], { baseRefName: 'feat-7' })), conflict);
    expect(r.exit).toBe(1);
    expect(r.message).toContain('#8');
  });

  test('no overlap with any other open PR: exit 0', () => {
    expect(evaluateStackGate(9, snap(spr(7, ['a.ts']), spr(9, ['b.ts'])), conflict).exit).toBe(0);
  });

  test('a younger overlapping PR is not a reason to fail the older one', () => {
    expect(evaluateStackGate(7, snap(spr(7, ['a.ts']), spr(9, ['a.ts'])), conflict).exit).toBe(0);
  });

  test('a fork parent is exempt: exit 0 with the exemption reason printed', () => {
    const r = evaluateStackGate(9, snap(spr(7, ['a.ts'], { isFork: true }), spr(9, ['a.ts'])), conflict);
    expect(r.exit).toBe(0);
    expect(r.message).toContain('unstackable-parent:fork:#7');
  });

  test('stacked on one of two unrelated overlapping PRs: exit 0, naming the parent and the other PR', () => {
    const r = evaluateStackGate(9, snap(spr(5, ['a.ts']), spr(7, ['b.ts']), spr(9, ['a.ts', 'b.ts'], { baseRefName: 'feat-7' })), conflict);
    expect(r.exit).toBe(0);
    expect(r.message).toContain('#7');
    expect(r.message).toContain('also-overlaps:#5');
  });

  test('a stack deeper than the cap: exit 1', () => {
    const chain = [spr(1, ['a.ts']), spr(2, ['a.ts'], { baseRefName: 'feat-1' }), spr(3, ['a.ts'], { baseRefName: 'feat-2' }), spr(4, ['a.ts'], { baseRefName: 'feat-3' })];
    const r = evaluateStackGate(9, snap(...chain, spr(9, ['a.ts'])), conflict);
    expect(r.exit).toBe(1);
    expect(r.message).toContain('depth');
  });

  test('an unknown snapshot is exit 3, never 0', () => {
    const r = evaluateStackGate(9, { status: 'unknown', reason: 'forge down' }, conflict);
    expect(r.exit).toBe(3);
    expect(r.message).toContain('forge down');
  });

  test('a PR missing from the snapshot is exit 3', () => {
    expect(evaluateStackGate(9, snap(spr(7, ['a.ts'])), conflict).exit).toBe(3);
  });

  test('a merge-tree verdict that cannot be read is exit 3', () => {
    expect(evaluateStackGate(9, snap(spr(7, ['a.ts']), spr(9, ['a.ts'])), () => 'unknown').exit).toBe(3);
  });

  test('a shared file that merges clean is not an overlap', () => {
    expect(evaluateStackGate(9, snap(spr(7, ['a.ts']), spr(9, ['a.ts'])), () => 'clean').exit).toBe(0);
  });
});

const cli = (...args: string[]) => {
  const r = Bun.spawnSync(['bun', 'run', path.join(import.meta.dir, 'stack-check.ts'), ...args]);
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
};

describe('stack-check CLI', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const openPrs = (value: unknown): string => {
    const dir = makeTempDir('stack-check-');
    dirs.push(dir);
    const file = path.join(dir, 'open-prs.json');
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };

  test('malformed flags are exit 2', () => {
    expect(cli().code).toBe(2);
    expect(cli('--pr', 'abc').code).toBe(2);
    expect(cli('--pr', '9', '--bogus', 'x').code).toBe(2);
  });

  test('--open-prs serves the snapshot: overlap is exit 1, --fix prints the restack hint', () => {
    const file = openPrs(snap(spr(7, ['a.ts']), spr(9, ['a.ts'])));
    const r = cli('--pr', '9', '--open-prs', file, '--fix');
    expect(r.code).toBe(1);
    expect(r.out).toContain('V-STACK-02');
    expect(r.out).toContain('stack-repair.ts" restack');
    expect(r.out).toContain('--parent-branch feat-7 --parent-pr 7');
    const gitea = cli('--pr', '9', '--open-prs', file, '--fix', '--forge', 'gitea', '--queue', '/c/.blackhole/queue.json');
    expect(gitea.out).toContain('--queue /c/.blackhole/queue.json');
    expect(gitea.out).toContain('--forge gitea');
  });

  test('--open-prs with no overlap is exit 0', () => {
    expect(cli('--pr', '9', '--open-prs', openPrs(snap(spr(7, ['a.ts']), spr(9, ['b.ts'])))).code).toBe(0);
  });

  test('an unreadable --open-prs file is exit 3', () => {
    expect(cli('--pr', '9', '--open-prs', '/nonexistent/open-prs.json').code).toBe(3);
  });

  test('an unknown snapshot in --open-prs is exit 3', () => {
    expect(cli('--pr', '9', '--open-prs', openPrs({ status: 'unknown', reason: 'x' })).code).toBe(3);
  });

  test('an ok snapshot without a prs array is exit 3, not a crash', () => {
    expect(cli('--pr', '9', '--open-prs', openPrs({ status: 'ok' })).code).toBe(3);
    expect(cli('--pr', '9', '--open-prs', openPrs({ status: 'ok', prs: 'x' })).code).toBe(3);
  });

  test('an unknown --forge value is exit 2', () => {
    expect(cli('--pr', '9', '--repo-slug', 'o/r', '--forge', 'bogus').code).toBe(2);
  });
});

describe('gitConflicts (real git)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]): string => {
    const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
    return r.stdout.toString().trim();
  };
  const runner = (cwd: string) => (args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
    return { code: r.exitCode ?? 1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };
  // PR 7 branched from a stale base and edits trunk.txt (which main later changed) plus shared.txt line 1;
  // PR 9 branched from the advanced main and edits shared.txt on `freshLine`.
  const fixture = (freshLine: number): string => {
    const repo = makeTempDir('git-conflicts');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'trunk.txt'), 'trunk\n');
    fs.writeFileSync(path.join(repo, 'shared.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    const editShared = (line: number, text: string) => {
      const lines = fs.readFileSync(path.join(repo, 'shared.txt'), 'utf-8').split('\n');
      lines[line - 1] = text;
      fs.writeFileSync(path.join(repo, 'shared.txt'), lines.join('\n'));
    };
    git(repo, 'checkout', '-q', '-b', 'old', 'main');
    fs.writeFileSync(path.join(repo, 'trunk.txt'), 'old-trunk\n');
    editShared(1, 'old-edit');
    git(repo, 'commit', '-q', '-am', 'old');
    git(repo, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(repo, 'trunk.txt'), 'main-trunk\n');
    git(repo, 'commit', '-q', '-am', 'main advances');
    git(repo, 'checkout', '-q', '-b', 'fresh', 'main');
    editShared(freshLine, 'fresh-edit');
    git(repo, 'commit', '-q', '-am', 'fresh');
    git(repo, 'update-ref', `${PR_REF_PREFIX}7`, git(repo, 'rev-parse', 'old'));
    git(repo, 'update-ref', `${PR_REF_PREFIX}9`, git(repo, 'rev-parse', 'fresh'));
    return repo;
  };
  const prAt = (repo: string, number: number, branch: string, files: string[]) => ({ number, headSha: git(repo, 'rev-parse', branch), files });
  const verdictOf = (repo: string, files: { me: string[]; other: string[] }) =>
    gitConflicts(runner(repo), false, () => ['main'])(prAt(repo, 9, 'fresh', files.me), prAt(repo, 7, 'old', files.other));
  const files = { me: ['shared.txt'], other: ['shared.txt', 'trunk.txt'] };

  test('forwards the shared files: a conflict only on an unrelated file is clean', () => {
    expect(verdictOf(fixture(8), files)).toBe('clean');
  });

  test('a conflict on a file both PRs changed stays a conflict', () => {
    expect(verdictOf(fixture(1), files)).toBe('conflict');
  });

  test('a local ref that is not at the head of its PR decides nothing: the gate exits 3, never 0', () => {
    const repo = fixture(1);
    git(repo, 'update-ref', `${PR_REF_PREFIX}7`, git(repo, 'rev-parse', 'main'));
    expect(verdictOf(repo, files)).toBe('unknown');
    const prs = [spr(7, files.other, { headSha: git(repo, 'rev-parse', 'old') }), spr(9, files.me, { headSha: git(repo, 'rev-parse', 'fresh') })];
    expect(evaluateStackGate(9, snap(...prs), gitConflicts(runner(repo), false, () => ['main'])).exit).toBe(3);
  });

  test('measures each PR against its own base: removing a row that landed after the older PR forked is a conflict', () => {
    const log = 'documentation/reference/decision-log.md';
    const repo = makeTempDir('git-conflicts-log');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, path.dirname(log)), { recursive: true });
    const commit = (branch: string, from: string, ...rows: string[]) => {
      git(repo, 'checkout', '-q', '-B', branch, from);
      fs.writeFileSync(path.join(repo, log), `${['| 1 |', ...rows].join('\n')}\n`);
      git(repo, 'add', '.');
      git(repo, 'commit', '-q', '-m', branch);
    };
    commit('main', 'HEAD');
    commit('old', 'main', '| 2 |');
    commit('main', 'main', '| 5 |');
    commit('fresh', 'main', '| 3 |');
    git(repo, 'update-ref', `${PR_REF_PREFIX}7`, git(repo, 'rev-parse', 'old'));
    git(repo, 'update-ref', `${PR_REF_PREFIX}9`, git(repo, 'rev-parse', 'fresh'));
    expect(verdictOf(repo, { me: [log], other: [log] })).toBe('conflict');
  });
});
