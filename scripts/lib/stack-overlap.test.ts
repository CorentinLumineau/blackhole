import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempDir } from './fs.ts';
import { CLAUDE_NATIVE_GENERATED_DIRS, isGeneratedBuildPath, ownsBuildOutput } from './build/paths.ts';
import type { OpenPrSnapshot, SnapshotPr } from './open-pr-snapshot.ts';
import {
  chainDepth,
  chainTip,
  mergeTreeVerdict,
  REGENERATED_PATHS,
  sharedFiles,
  withoutRegenerated,
  onlyAddsLines,
  pureAdditionFiles,
  pickParent,
  reachesNode,
  effectiveParent,
  verifiedPrMergeTree,
  STACK_DEPTH_CAP,
  type ConflictVerdict,
} from './stack-overlap.ts';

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

const snapshot = (...prs: SnapshotPr[]): OpenPrSnapshot => ({ status: 'ok', prs, filesSource: 'refs' });

const always =
  (v: ConflictVerdict) =>
  (): ConflictVerdict =>
    v;

describe('pickParent', () => {
  test('a non-queue open PR touching the same file is picked as parent', () => {
    const snap = snapshot(spr(7, ['CLAUDE.md']), spr(9, ['CLAUDE.md', 'x.ts']));
    expect(pickParent(9, snap, { conflicts: always('conflict') })).toEqual({
      kind: 'stack',
      parent: 7,
      parentBranch: 'feat-7',
      alsoOverlaps: [],
      depth: 2,
    });
  });

  test('a fork-head PR is never picked and is reported unstackable: fork', () => {
    const snap = snapshot(spr(7, ['a.ts'], { isFork: true }), spr(9, ['a.ts']));
    expect(pickParent(9, snap, { conflicts: always('conflict') })).toEqual({
      kind: 'unstackable',
      reason: 'fork',
      parent: 7,
    });
  });

  test('two overlapping chains: the tip of the lowest-numbered root is picked, the other is reported', () => {
    const snap = snapshot(
      spr(10, ['a.ts']),
      spr(12, ['a.ts'], { baseRefName: 'feat-10' }),
      spr(11, ['a.ts']),
      spr(20, ['a.ts']),
    );
    expect(pickParent(20, snap, { conflicts: always('conflict') })).toEqual({
      kind: 'stack',
      parent: 12,
      parentBranch: 'feat-12',
      alsoOverlaps: [11],
      depth: 3,
    });
  });

  test('a candidate whose base chain reaches the child is refused as a cycle', () => {
    const snap = snapshot(spr(5, ['a.ts']), spr(6, ['a.ts'], { baseRefName: 'feat-5' }));
    expect(pickParent(5, snap, { conflicts: always('conflict') })).toEqual({ kind: 'none' });
  });

  test('a corrupt base cycle in the data does not hang and is reported unknown', () => {
    const snap = snapshot(
      spr(1, ['a.ts'], { baseRefName: 'feat-2' }),
      spr(2, ['a.ts'], { baseRefName: 'feat-1' }),
      spr(3, ['a.ts']),
    );
    expect(pickParent(3, snap, { conflicts: always('conflict') })).toMatchObject({ kind: 'unknown', reason: expect.stringContaining('cycle') });
  });

  test('with D1(b), a file overlap whose merge-tree is clean yields no parent', () => {
    const snap = snapshot(spr(7, ['documentation/INDEX.md']), spr(9, ['documentation/INDEX.md']));
    expect(pickParent(9, snap, { conflicts: always('clean') })).toEqual({ kind: 'none' });
  });

  test('the merge-tree decider runs only for file-overlapping pairs', () => {
    const asked: Array<[number, number]> = [];
    const snap = snapshot(spr(7, ['a.ts']), spr(8, ['b.ts']), spr(9, ['a.ts']));
    pickParent(9, snap, {
      conflicts: (me, other) => {
        asked.push([me.number, other.number]);
        return 'conflict';
      },
    });
    expect(asked).toEqual([[9, 7]]);
  });

  test('#1303 mcp channel: two PRs sharing only the regenerated documentation/INDEX.md never reach the decider', () => {
    const asked: number[] = [];
    const snap = snapshot(spr(7, ['documentation/INDEX.md', 'x.ts']), spr(9, ['documentation/INDEX.md', 'y.ts']));
    const result = pickParent(9, snap, {
      conflicts: (_me, other) => {
        asked.push(other.number);
        return 'conflict';
      },
    });
    expect(result).toEqual({ kind: 'none' });
    expect(asked).toEqual([]);
  });

  test('#1303 a real source conflict still stacks when documentation/INDEX.md is also shared', () => {
    const snap = snapshot(spr(7, ['a.ts', 'documentation/INDEX.md']), spr(9, ['a.ts', 'documentation/INDEX.md']));
    expect(pickParent(9, snap, { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 7 });
  });

  test('#4047 regenerated per-folder plans/INDEX.md and reviews/INDEX.md are in REGENERATED_PATHS and do not stack', () => {
    expect(REGENERATED_PATHS.has('documentation/INDEX.md')).toBe(true);
    expect(REGENERATED_PATHS.has('documentation/plans/INDEX.md')).toBe(true);
    expect(REGENERATED_PATHS.has('documentation/reviews/INDEX.md')).toBe(true);

    for (const indexPath of ['documentation/plans/INDEX.md', 'documentation/reviews/INDEX.md']) {
      const asked: number[] = [];
      const snap = snapshot(spr(7, [indexPath, 'x.ts']), spr(9, [indexPath, 'y.ts']));
      const result = pickParent(9, snap, {
        conflicts: (_me, other) => {
          asked.push(other.number);
          return 'conflict';
        },
      });
      expect(result).toEqual({ kind: 'none' });
      expect(asked).toEqual([]);
      expect(withoutRegenerated([indexPath, 'a.ts'])).toEqual(['a.ts']);
    }
  });

  test('an undecidable merge-tree is unknown, never none, and names the other PRs', () => {
    const snap = snapshot(spr(8, ['a.ts']), spr(7, ['a.ts']), spr(9, ['a.ts']));
    expect(pickParent(9, snap, { conflicts: always('unknown') })).toEqual({
      kind: 'unknown',
      reason: 'merge-tree could not decide a file overlap with PR #7, #8',
    });
  });

  test('an unknown snapshot is unknown, never none', () => {
    expect(pickParent(9, { status: 'unknown', reason: 'rate limited' }, { conflicts: always('conflict') })).toEqual({
      kind: 'unknown',
      reason: 'rate limited',
    });
  });

  test('a PR missing from the snapshot is unknown', () => {
    expect(pickParent(9, snapshot(spr(7, ['a.ts'])), { conflicts: always('conflict') })).toMatchObject({ kind: 'unknown' });
  });

  test('a PR with unreadable files makes a no-overlap answer unknown, but not a found parent', () => {
    const noOverlap = snapshot(spr(7, null), spr(9, ['a.ts']));
    expect(pickParent(9, noOverlap, { conflicts: always('conflict') })).toMatchObject({ kind: 'unknown' });
    const found = snapshot(spr(7, null), spr(8, ['a.ts']), spr(9, ['a.ts']));
    expect(pickParent(9, found, { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 8 });
  });

  test('my own files being unreadable is unknown', () => {
    expect(pickParent(9, snapshot(spr(7, ['a.ts']), spr(9, null)), { conflicts: always('conflict') })).toMatchObject({
      kind: 'unknown',
    });
  });

  test('a PR already stacked on the overlapping PR needs nothing', () => {
    const snap = snapshot(spr(10, ['a.ts']), spr(11, ['a.ts'], { baseRefName: 'feat-10' }));
    expect(pickParent(11, snap, { conflicts: always('conflict') })).toEqual({ kind: 'none' });
  });

  test('stacked on a non-tip of a chain that has since grown, the tip is picked', () => {
    const snap = snapshot(
      spr(10, ['a.ts']),
      spr(11, ['a.ts'], { baseRefName: 'feat-10' }),
      spr(12, ['a.ts'], { baseRefName: 'feat-10' }),
    );
    expect(pickParent(12, snap, { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 11 });
  });

  test('a PR with an open parent is not moved to another chain: the parent stays and the other PR is named', () => {
    const snap = snapshot(spr(1, ['a.ts']), spr(2, ['b.ts']), spr(3, ['a.ts', 'b.ts'], { baseRefName: 'feat-2' }));
    expect(pickParent(3, snap, { conflicts: always('conflict') })).toEqual({ kind: 'keep', parent: 2, parentBranch: 'feat-2', alsoOverlaps: [1] });
  });

  test('a sibling branch of the same root is another chain too', () => {
    const snap = snapshot(
      spr(1, ['x.ts']),
      spr(2, ['a.ts'], { baseRefName: 'feat-1' }),
      spr(3, ['b.ts'], { baseRefName: 'feat-1' }),
      spr(4, ['a.ts', 'b.ts'], { baseRefName: 'feat-3' }),
    );
    expect(pickParent(4, snap, { conflicts: always('conflict') })).toMatchObject({ kind: 'keep', parent: 3, alsoOverlaps: [2] });
  });

  test('growth above the open parent is followed even when a lower-numbered chain overlaps too', () => {
    const snap = snapshot(
      spr(1, ['b.ts']),
      spr(2, ['a.ts']),
      spr(3, ['a.ts'], { baseRefName: 'feat-2' }),
      spr(4, ['a.ts', 'b.ts'], { baseRefName: 'feat-2' }),
    );
    expect(pickParent(4, snap, { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 3, alsoOverlaps: [1] });
  });

  test('an overlap that could not be read is unknown, never a kept parent', () => {
    const files = snapshot(spr(1, ['b.ts']), spr(2, ['a.ts']), spr(3, null), spr(4, ['a.ts', 'b.ts'], { baseRefName: 'feat-2' }));
    expect(pickParent(4, files, { conflicts: always('conflict') }).kind).toBe('unknown');
    const verdict = snapshot(spr(1, ['b.ts']), spr(2, ['a.ts']), spr(3, ['b.ts']), spr(4, ['a.ts', 'b.ts'], { baseRefName: 'feat-2' }));
    expect(pickParent(4, verdict, { conflicts: (_me, other) => (other.number === 3 ? 'unknown' : 'conflict') }).kind).toBe('unknown');
  });

  test('a chain already at the depth cap defers the next PR', () => {
    const chain = [
      spr(1, ['a.ts']),
      spr(2, ['a.ts'], { baseRefName: 'feat-1' }),
      spr(3, ['a.ts'], { baseRefName: 'feat-2' }),
      spr(4, ['a.ts'], { baseRefName: 'feat-3' }),
    ];
    expect(STACK_DEPTH_CAP).toBe(4);
    expect(pickParent(9, snapshot(...chain, spr(9, ['a.ts'])), { conflicts: always('conflict') })).toEqual({
      kind: 'defer',
      reason: 'depth',
      parent: 4,
    });
    expect(pickParent(9, snapshot(...chain.slice(0, 3), spr(9, ['a.ts'])), { conflicts: always('conflict') })).toMatchObject({
      kind: 'stack',
      parent: 3,
      depth: 4,
    });
  });

  test('a parent below the top of its native stack is deferred; the top of the stack is a valid parent', () => {
    const middle = spr(1, ['a.ts'], { nativeStack: { number: 7, position: 2, size: 3, bottom: 5 } });
    expect(pickParent(9, snapshot(middle, spr(9, ['a.ts'])), { conflicts: always('conflict') })).toEqual({
      kind: 'defer',
      reason: 'native-stack',
      parent: 1,
    });
    const top = spr(1, ['a.ts'], { nativeStack: { number: 7, position: 3, size: 3, bottom: 5 } });
    expect(pickParent(9, snapshot(top, spr(9, ['a.ts'])), { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 1 });
  });

  test('a parent with a null or absent nativeStack is picked exactly as before', () => {
    const plain = spr(1, ['a.ts'], { nativeStack: null });
    expect(pickParent(9, snapshot(plain, spr(9, ['a.ts'])), { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 1 });
  });

  test('a branching tree: the parent is the tip under the overlapping PR, not an unrelated sibling', () => {
    const snap = snapshot(
      spr(10, ['root.ts']),
      spr(11, ['other.ts'], { baseRefName: 'feat-10' }),
      spr(12, ['a.ts'], { baseRefName: 'feat-10' }),
      spr(13, ['z.ts'], { baseRefName: 'feat-12' }),
      spr(20, ['a.ts']),
    );
    expect(pickParent(20, snap, { conflicts: always('conflict') })).toMatchObject({
      kind: 'stack',
      parent: 13,
      parentBranch: 'feat-13',
      depth: 4,
    });
  });

  test('a branching tree: a childless overlapping branch is itself the parent', () => {
    const snap = snapshot(
      spr(10, ['root.ts']),
      spr(11, ['other.ts'], { baseRefName: 'feat-10' }),
      spr(12, ['a.ts'], { baseRefName: 'feat-10' }),
      spr(20, ['a.ts']),
    );
    expect(pickParent(20, snap, { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 12, depth: 3 });
  });

  test('a draft PR is a valid parent', () => {
    const snap = snapshot(spr(7, ['a.ts'], { draft: true }), spr(9, ['a.ts']));
    expect(pickParent(9, snap, { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 7 });
  });
});

describe('sharedFiles', () => {
  test('is the intersection of both lists, and undefined when either is unreadable', () => {
    expect([...(sharedFiles({ files: ['a', 'b'] }, { files: ['b', 'c'] }) ?? [])]).toEqual(['b']);
    expect(sharedFiles({ files: null }, { files: ['b'] })).toBeUndefined();
    expect(sharedFiles({ files: ['a'] }, {})).toBeUndefined();
  });
});

describe('graph helpers', () => {
  const parents: Record<number, number | null> = { 1: null, 2: 1, 3: 2, 4: 1 };
  const graph = { nodes: () => [1, 2, 3, 4], has: (n: number) => n in parents, parentOf: (n: number) => parents[n] ?? null };

  test('reachesNode follows parent edges and stops on a loop', () => {
    expect(reachesNode(graph, 3, 1)).toBe(true);
    expect(reachesNode(graph, 1, 3)).toBe(false);
    const loop = { nodes: () => [1, 2], has: () => true, parentOf: (n: number) => (n === 1 ? 2 : 1) };
    expect(reachesNode(loop, 1, 9)).toBe(false);
  });

  test('chainTip is the deepest descendant, lowest number breaking ties', () => {
    expect(chainTip(graph, 1)).toBe(3);
  });

  test('chainTip follows the deepest branch, not the lowest-numbered child', () => {
    const p: Record<number, number | null> = { 1: null, 2: 1, 3: 1, 4: 3 };
    const g = { nodes: () => [1, 2, 3, 4], has: (n: number) => n in p, parentOf: (n: number) => p[n] ?? null };
    expect(chainTip(g, 1)).toBe(4);
  });

  test('chainTip with a preferred set walks toward it first, then extends to that branch tip', () => {
    const p: Record<number, number | null> = { 1: null, 2: 1, 3: 1, 4: 2, 5: 4, 6: 3 };
    const g = { nodes: () => [1, 2, 3, 4, 5, 6], has: (n: number) => n in p, parentOf: (n: number) => p[n] ?? null };
    expect(chainTip(g, 1, new Set(), new Set([6]))).toBe(6);
    expect(chainTip(g, 1, new Set(), new Set([2]))).toBe(5);
  });

  test('chainDepth counts the node itself', () => {
    expect(chainDepth(graph, 1)).toBe(1);
    expect(chainDepth(graph, 3)).toBe(3);
  });
});

describe('mergeTreeVerdict (real git)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]): string => {
    const r = Bun.spawnSync(
      ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd, stdout: 'pipe', stderr: 'pipe' },
    );
    return r.stdout.toString().trim();
  };
  const runner = (cwd: string) => (args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };

  test('reports conflict for overlapping edits, clean for disjoint ones, and unknown for a bad rev', () => {
    const repo = makeTempDir('merge-tree-verdict');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'shared.txt'), 'one\ntwo\nthree\n');
    fs.writeFileSync(path.join(repo, 'other.txt'), 'o\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'checkout', '-q', '-b', 'a');
    fs.writeFileSync(path.join(repo, 'shared.txt'), 'one\nA\nthree\n');
    git(repo, 'commit', '-q', '-am', 'a');
    git(repo, 'checkout', '-q', '-b', 'b', 'main');
    fs.writeFileSync(path.join(repo, 'shared.txt'), 'one\nB\nthree\n');
    git(repo, 'commit', '-q', '-am', 'b');
    git(repo, 'checkout', '-q', '-b', 'c', 'main');
    fs.writeFileSync(path.join(repo, 'other.txt'), 'changed\n');
    git(repo, 'commit', '-q', '-am', 'c');

    const run = runner(repo);
    expect(mergeTreeVerdict(run, 'a', 'b')).toBe('conflict');
    expect(mergeTreeVerdict(run, 'a', 'c')).toBe('clean');
    expect(mergeTreeVerdict(run, 'a', 'no-such-rev')).toBe('unknown');
  });

  // `fresh` branches from an advanced main (trunk.txt already edited there); `old` branched from the
  // stale base and edits trunk.txt differently, so merge-tree conflicts on trunk.txt. The two PRs
  // overlap only on shared.txt, where the edits sit 7 lines apart or on the same line.
  const staleBaseFixture = (sharedConflict: boolean): string => {
    const repo = makeTempDir('merge-tree-stale-base');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'trunk.txt'), 'trunk\n');
    fs.writeFileSync(path.join(repo, 'shared.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    const edit = (file: string, line: number, text: string) => {
      const lines = fs.readFileSync(path.join(repo, file), 'utf-8').split('\n');
      lines[line - 1] = text;
      fs.writeFileSync(path.join(repo, file), lines.join('\n'));
    };
    git(repo, 'checkout', '-q', '-b', 'old', 'main');
    fs.writeFileSync(path.join(repo, 'trunk.txt'), 'old-trunk\n');
    edit('shared.txt', 1, 'old-edit');
    git(repo, 'commit', '-q', '-am', 'old');
    git(repo, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(repo, 'trunk.txt'), 'main-trunk\n');
    git(repo, 'commit', '-q', '-am', 'main advances');
    git(repo, 'checkout', '-q', '-b', 'fresh', 'main');
    edit('shared.txt', sharedConflict ? 1 : 8, 'fresh-edit');
    git(repo, 'commit', '-q', '-am', 'fresh');
    return repo;
  };

  test('a conflict only on a file outside the touched set is clean, and pickParent gives none', () => {
    const run = runner(staleBaseFixture(false));
    const touched = new Set(['shared.txt']);
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'fresh', 'old']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'fresh', 'old')).toBe('conflict');
    expect(mergeTreeVerdict(run, 'fresh', 'old', undefined, undefined, false, touched)).toBe('clean');
    const snap = snapshot(
      spr(7, ['shared.txt', 'trunk.txt'], { headRefName: 'old' }),
      spr(9, ['shared.txt'], { headRefName: 'fresh' }),
    );
    const viaGit = pickParent(9, snap, {
      conflicts: (me, other) => mergeTreeVerdict(run, me.headRefName, other.headRefName, undefined, undefined, false, touched),
    });
    expect(viaGit).toEqual({ kind: 'none' });
  });

  // Base holds x.txt; side `a` renames it to y.txt, side `b` renames it to z.txt or deletes it (git merges a rename against a plain edit cleanly, so a
  // delete is the other rename conflict that hides under the old name).
  // Each branch's plain --name-only list carries new names only, so the two lists share no file.
  const renameFixture = (bRenames: boolean): { run: ReturnType<typeof runner>; touched: ReadonlySet<string> } => {
    const repo = makeTempDir('merge-tree-rename');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'x.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'checkout', '-q', '-b', 'a', 'main');
    git(repo, 'mv', 'x.txt', 'y.txt');
    git(repo, 'commit', '-q', '-m', 'a renames');
    git(repo, 'checkout', '-q', '-b', 'b', 'main');
    if (bRenames) git(repo, 'mv', 'x.txt', 'z.txt');
    else git(repo, 'rm', '-q', 'x.txt');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'b');
    const names = (rev: string) => git(repo, 'diff', '--name-only', `main...${rev}`).split('\n');
    const touched = sharedFiles({ files: names('a') }, { files: names('b') })!;
    return { run: runner(repo), touched };
  };

  test('rename-vs-rename of one source stays a conflict under the touched set', () => {
    const { run, touched } = renameFixture(true);
    expect([...touched]).toEqual([]);
    expect(mergeTreeVerdict(run, 'a', 'b')).toBe('conflict');
    expect(mergeTreeVerdict(run, 'a', 'b', undefined, undefined, false, touched)).toBe('conflict');
  });

  test('rename-vs-delete of one source stays a conflict under the touched set', () => {
    const { run, touched } = renameFixture(false);
    expect([...touched]).toEqual([]);
    expect(mergeTreeVerdict(run, 'a', 'b')).toBe('conflict');
    expect(mergeTreeVerdict(run, 'a', 'b', undefined, undefined, false, touched)).toBe('conflict');
  });

  test('a failed rename probe disables narrowing instead of trusting the touched set', () => {
    const { run, touched } = renameFixture(true);
    const failing = (args: string[]) => (args[0] === 'diff' ? { code: 128, stdout: '', stderr: 'boom' } : run(args));
    expect(mergeTreeVerdict(failing, 'a', 'b', undefined, undefined, false, touched)).toBe('conflict');
  });

  // Pins ref `refs/blackhole/pr/<n>` to each branch so verifiedPrMergeTree reads the real-git verdict.
  const prRefs = (repo: string) => {
    const old = git(repo, 'rev-parse', 'old');
    const fresh = git(repo, 'rev-parse', 'fresh');
    git(repo, 'update-ref', 'refs/blackhole/pr/7', old);
    git(repo, 'update-ref', 'refs/blackhole/pr/9', fresh);
    return { me: { number: 9, headSha: fresh, files: ['shared.txt'] }, other: { number: 7, headSha: old, files: ['shared.txt', 'trunk.txt'] } };
  };

  test('verifiedPrMergeTree forwards the shared files: an unrelated stale-base conflict is clean', () => {
    const repo = staleBaseFixture(false);
    const { me, other } = prRefs(repo);
    const run = runner(repo);
    expect(verifiedPrMergeTree(run, 'refs/blackhole/pr/', me, other, () => ['main'])).toBe('clean');
    expect(verifiedPrMergeTree(run, 'refs/blackhole/pr/', { ...me, files: null }, other, () => ['main'])).toBe('conflict');
  });

  test('verifiedPrMergeTree still reports a conflict on a file both PRs changed', () => {
    const repo = staleBaseFixture(true);
    const { me, other } = prRefs(repo);
    expect(verifiedPrMergeTree(runner(repo), 'refs/blackhole/pr/', me, other, () => ['main'])).toBe('conflict');
  });

  test('a conflict on a mutually touched file stays a conflict under the touched set', () => {
    const run = runner(staleBaseFixture(true));
    const touched = new Set(['shared.txt']);
    expect(mergeTreeVerdict(run, 'fresh', 'old', undefined, undefined, false, touched)).toBe('conflict');
    const snap = snapshot(
      spr(7, ['shared.txt', 'trunk.txt'], { headRefName: 'old' }),
      spr(9, ['shared.txt'], { headRefName: 'fresh' }),
    );
    const viaGit = pickParent(9, snap, {
      conflicts: (me, other) => mergeTreeVerdict(run, me.headRefName, other.headRefName, undefined, undefined, false, touched),
    });
    expect(viaGit).toMatchObject({ kind: 'stack', parent: 7 });
  });

  // p1 and p2 each insert their own row right after the same INDEX row, a genuine merge-tree
  // conflict on INDEX.md; the line arguments pick which a.ts line each side edits ('' = none).
  const indexFixture = (p1Line: string, p2Line: string): string => {
    const repo = makeTempDir('merge-tree-regenerated');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, 'documentation'));
    fs.writeFileSync(path.join(repo, 'documentation/INDEX.md'), '| a |\n| m |\n| z |\n');
    fs.writeFileSync(path.join(repo, 'a.ts'), '1\n2\n3\n4\n5\n6\n7\n8\n');
    fs.writeFileSync(path.join(repo, 'b.ts'), 'b\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    const side = (branch: string, row: string, line: string) => {
      git(repo, 'checkout', '-q', '-b', branch, 'main');
      fs.writeFileSync(path.join(repo, 'documentation/INDEX.md'), `| a |\n| m |\n| ${row} |\n| z |\n`);
      if (line) {
        const lines = fs.readFileSync(path.join(repo, 'a.ts'), 'utf-8').split('\n');
        lines[Number(line) - 1] = `${branch}-edit`;
        fs.writeFileSync(path.join(repo, 'a.ts'), lines.join('\n'));
      }
      git(repo, 'commit', '-q', '-am', branch);
    };
    side('p1', 'n1', p1Line);
    side('p2', 'n2', p2Line);
    return repo;
  };

  test('#1303 git channel: a conflict confined to documentation/INDEX.md is clean, and pickParent gives none', () => {
    const run = runner(indexFixture('', ''));
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('clean');
    const snap = snapshot(
      spr(7, ['documentation/INDEX.md'], { headRefName: 'p1' }),
      spr(9, ['documentation/INDEX.md', 'b.ts'], { headRefName: 'p2' }),
    );
    const viaGit = pickParent(9, snap, { conflicts: (me, other) => mergeTreeVerdict(run, me.headRefName, other.headRefName) });
    expect(viaGit).toEqual({ kind: 'none' });
  });

  test('#1303 git channel: a mixed pair whose only conflict is the INDEX row is clean', () => {
    const run = runner(indexFixture('1', '8'));
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('clean');
    const snap = snapshot(
      spr(7, ['a.ts', 'documentation/INDEX.md'], { headRefName: 'p1' }),
      spr(9, ['a.ts', 'documentation/INDEX.md'], { headRefName: 'p2' }),
    );
    const viaGit = pickParent(9, snap, { conflicts: (me, other) => mergeTreeVerdict(run, me.headRefName, other.headRefName) });
    expect(viaGit).toEqual({ kind: 'none' });
  });

  // Both sides edit the same line of a build-output file and of `second`; no other path conflicts.
  const buildOutputFixture = (second: string): string => {
    const repo = makeTempDir('merge-tree-build-output');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    for (const f of ['plugins/blackhole-claude/ref.md', second]) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), 'one\ntwo\nthree\n');
    }
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    for (const side of ['p1', 'p2']) {
      git(repo, 'checkout', '-q', '-b', side, 'main');
      for (const f of ['plugins/blackhole-claude/ref.md', second]) fs.writeFileSync(path.join(repo, f), `one\n${side}\nthree\n`);
      git(repo, 'commit', '-q', '-am', side);
    }
    return repo;
  };

  test('build-output-only conflict is clean; the same conflict in a source file still conflicts', () => {
    const generatedOnly = runner(buildOutputFixture('.claude/skills/blackhole/SKILL.md'));
    expect(generatedOnly(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(generatedOnly, 'p1', 'p2', undefined, undefined, true)).toBe('clean');
    const withSource = runner(buildOutputFixture('src/references/x.md'));
    expect(mergeTreeVerdict(withSource, 'p1', 'p2', undefined, undefined, true)).toBe('conflict');
    const maintainerState = runner(buildOutputFixture('.claude/settings.json'));
    expect(mergeTreeVerdict(maintainerState, 'p1', 'p2', undefined, undefined, true)).toBe('conflict');
  });

  test('in a consumer repo the same build-output-shaped conflict stays a conflict', () => {
    const generatedOnly = runner(buildOutputFixture('.claude/skills/blackhole/SKILL.md'));
    expect(mergeTreeVerdict(generatedOnly, 'p1', 'p2')).toBe('conflict');
    expect(mergeTreeVerdict(generatedOnly, 'p1', 'p2', undefined, undefined, false)).toBe('conflict');
  });

  // Two PRs each touch documentation/decisions/INDEX.md in the same gap (a row after the last one).
  // `edit` rewrites the existing row 'ADR-001' instead of only adding one.
  const adrIndexFixture = (p2Edits: boolean): string => {
    const repo = makeTempDir('merge-tree-adr-index');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, 'documentation/decisions'), { recursive: true });
    const idx = path.join(repo, 'documentation/decisions/INDEX.md');
    fs.writeFileSync(idx, '| ADR-001 |\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'checkout', '-q', '-b', 'p1', 'main');
    fs.writeFileSync(idx, '| ADR-001 |\n| ADR-002 |\n');
    git(repo, 'commit', '-q', '-am', 'p1');
    git(repo, 'checkout', '-q', '-b', 'p2', 'main');
    fs.writeFileSync(idx, p2Edits ? '| ADR-001 amended |\n| ADR-003 |\n' : '| ADR-001 |\n| ADR-003 |\n');
    git(repo, 'commit', '-q', '-am', 'p2');
    return repo;
  };

  test('#1537: two PRs that only append distinct rows to decisions/INDEX.md are no overlap', () => {
    const run = runner(adrIndexFixture(false));
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('clean');
    const snap = snapshot(
      spr(7, ['documentation/decisions/INDEX.md'], { headRefName: 'p1' }),
      spr(9, ['documentation/decisions/INDEX.md'], { headRefName: 'p2' }),
    );
    const viaGit = pickParent(9, snap, { conflicts: (me, other) => mergeTreeVerdict(run, me.headRefName, other.headRefName) });
    expect(viaGit).toEqual({ kind: 'none' });
  });

  test('#1537: a PR that edits an existing decisions/INDEX.md row still overlaps', () => {
    const run = runner(adrIndexFixture(true));
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  test('the append-only exemption can be switched off: with no append-only paths a pure-addition conflict stays a conflict', () => {
    const run = runner(adrIndexFixture(false));
    expect(mergeTreeVerdict(run, 'p1', 'p2', new Set(), new Set())).toBe('conflict');
  });

  // p1 and p2 conflict on decisions/INDEX.md plus an optional second conflicted file, with p2's
  // INDEX change chosen by `p2Index`.
  const adrFixtureWith = (p2Index: string, extra = false): string => {
    const repo = makeTempDir('merge-tree-adr-extra');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, 'documentation/decisions'), { recursive: true });
    const idx = path.join(repo, 'documentation/decisions/INDEX.md');
    fs.writeFileSync(idx, '| ADR-001 |\n| ADR-002 |\n');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'x\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'checkout', '-q', '-b', 'p1', 'main');
    fs.writeFileSync(idx, '| ADR-001 edited |\n| ADR-002 |\n| ADR-010 |\n');
    if (extra) fs.writeFileSync(path.join(repo, 'a.ts'), 'p1\n');
    git(repo, 'commit', '-q', '-am', 'p1');
    git(repo, 'checkout', '-q', '-b', 'p2', 'main');
    fs.writeFileSync(idx, p2Index);
    if (extra) fs.writeFileSync(path.join(repo, 'a.ts'), 'p2\n');
    git(repo, 'commit', '-q', '-am', 'p2');
    return repo;
  };

  test('one side editing an existing row while the other only adds is a conflict', () => {
    const run = runner(adrFixtureWith('| ADR-001 |\n| ADR-002 |\n| ADR-011 |\n'));
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  test('one side deleting a row is a conflict', () => {
    const run = runner(adrFixtureWith('| ADR-001 |\n| ADR-011 |\n'));
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  test('a second conflicted non-exempt file next to pure INDEX additions is a conflict', () => {
    const repo = adrFixtureWith('| ADR-001 |\n| ADR-002 |\n| ADR-011 |\n', true);
    // p1 only adds here too, so the INDEX alone would be exempt; a.ts is what must conflict.
    git(repo, 'checkout', '-q', 'p1');
    fs.writeFileSync(path.join(repo, 'documentation/decisions/INDEX.md'), '| ADR-001 |\n| ADR-002 |\n| ADR-010 |\n');
    git(repo, 'commit', '-q', '-am', 'p1 adds only');
    const run = runner(repo);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  test('an add/add creation conflict on an append-only file is a conflict', () => {
    const repo = makeTempDir('merge-tree-add-add');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'seed.txt'), 's\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    for (const [b, row] of [['p1', 'ADR-001'], ['p2', 'ADR-002']] as const) {
      git(repo, 'checkout', '-q', '-b', b, 'main');
      fs.mkdirSync(path.join(repo, 'documentation/decisions'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'documentation/decisions/INDEX.md'), `| ${row} |\n`);
      git(repo, 'add', '.');
      git(repo, 'commit', '-q', '-m', b);
    }
    const run = runner(repo);
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  const LOG = 'documentation/reference/decision-log.md';
  const logText = (date: string, ...rows: string[]): string => `---\nlast_updated: ${date}\n---\n\n${['| 1 |', ...rows].join('\n')}\n`;
  /** p1 and p2 each write the decision log, and `extra` a source file, from a base dated 2026-01-01 with one row. */
  const logFixture = (p1: string, p2: string, extra = false): string => {
    const repo = makeTempDir('merge-tree-decision-log');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, path.dirname(LOG)), { recursive: true });
    fs.writeFileSync(path.join(repo, LOG), logText('2026-01-01'));
    fs.writeFileSync(path.join(repo, 'a.ts'), 'x\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    for (const [b, text] of [['p1', p1], ['p2', p2]] as const) {
      git(repo, 'checkout', '-q', '-b', b, 'main');
      fs.writeFileSync(path.join(repo, LOG), text);
      if (extra) fs.writeFileSync(path.join(repo, 'a.ts'), `${b}\n`);
      git(repo, 'commit', '-q', '-am', b);
    }
    return repo;
  };

  test.each([
    ['on the same day', '2026-01-01', '2026-01-01'],
    ['and one writes the date of a new day', '2026-01-02', '2026-01-01'],
    ['and both write a date', '2026-01-02', '2026-01-03'],
  ])('two PRs that only append rows to the decision log %s are no overlap', (_when, d1, d2) => {
    const run = runner(logFixture(logText(d1, '| 2 |'), logText(d2, '| 3 |')));
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('clean');
  });

  test.each([
    ['edits a row', logText('2026-01-01').replace('| 1 |', '| 1 edited |\n| 3 |')],
    ['removes a row', logText('2026-01-01', '| 3 |').replace('| 1 |\n', '')],
    ['removes a row and writes a date', logText('2026-01-02', '| 3 |').replace('| 1 |\n', '')],
    ['writes something else on the date line', logText('soon', '| 3 |')],
  ])('a PR that %s of the decision log still overlaps', (_what, p2) => {
    const run = runner(logFixture(logText('2026-01-01', '| 2 |'), p2));
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  test('a source conflict next to appended decision log rows still overlaps', () => {
    const run = runner(logFixture(logText('2026-01-01', '| 2 |'), logText('2026-01-01', '| 3 |'), true));
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  /**
   * p1 forks from main and appends row 2; row 5 then lands on main; p2 forks from there and writes `p2`.
   * The merge base of the pair is older than row 5, so only p2's own base shows what p2 does to that row.
   */
  const landedRowFixture = (p2: string): string => {
    const repo = logFixture(logText('2026-01-01', '| 2 |'), logText('2026-01-01'));
    git(repo, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(repo, LOG), logText('2026-01-01', '| 5 |'));
    git(repo, 'commit', '-q', '-am', 'row 5 lands');
    git(repo, 'checkout', '-q', '-B', 'p2', 'main');
    fs.writeFileSync(path.join(repo, LOG), p2);
    git(repo, 'commit', '-q', '-am', 'p2 on the new main');
    return repo;
  };
  const verdictOnMain = (repo: string) => mergeTreeVerdict(runner(repo), 'p1', 'p2', undefined, undefined, false, undefined, [['main'], ['main']]);

  test.each([
    ['removes', logText('2026-01-01', '| 3 |')],
    ['edits', logText('2026-01-01', '| 5 edited |', '| 3 |')],
  ])('a PR that %s a row that landed after the other PR forked still overlaps', (_what, p2) => {
    expect(verdictOnMain(landedRowFixture(p2))).toBe('conflict');
  });

  test('a PR that appends below a row that landed after the other PR forked is no overlap', () => {
    const repo = landedRowFixture(logText('2026-01-01', '| 5 |', '| 3 |'));
    expect(runner(repo)(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(verdictOnMain(repo)).toBe('clean');
  });

  test('a row that main corrects between two forks is no edit of the younger PR', () => {
    const repo = logFixture(logText('2026-01-01', '| 2 |'), logText('2026-01-01'));
    const corrected = (...rows: string[]) => logText('2026-01-01', ...rows).replace('| 1 |', '| 1 corrected |');
    git(repo, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(repo, LOG), corrected());
    git(repo, 'commit', '-q', '-am', 'main corrects row 1');
    git(repo, 'checkout', '-q', '-B', 'p2', 'main');
    fs.writeFileSync(path.join(repo, LOG), corrected('| 3 |'));
    git(repo, 'commit', '-q', '-am', 'p2 appends');
    expect(runner(repo)(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(verdictOnMain(repo)).toBe('clean');
  });

  test.each([
    ['is no edit of two PRs stacked on it that only append', ['| 7 |'], 'clean'],
    ['does not hide a stacked PR that removes a row of that parent', [], 'conflict'],
  ] as const)('a row that a parent PR corrects %s', (_what, kept, verdict) => {
    const repo = logFixture(logText('2026-01-01', '| 2 |').replace('| 1 |', '| 1 corrected |'), logText('2026-01-01'));
    git(repo, 'checkout', '-q', 'p1');
    const text = fs.readFileSync(path.join(repo, LOG), 'utf8');
    for (const [b, body] of [['c1', `${text}| 6 |\n`], ['c2', kept.length ? `${text}| 7 |\n` : `${text.replace('| 2 |\n', '')}| 7 |\n`]] as const) {
      git(repo, 'checkout', '-q', '-b', b, 'p1');
      fs.writeFileSync(path.join(repo, LOG), body);
      git(repo, 'commit', '-q', '-am', b);
    }
    expect(runner(repo)(['merge-tree', '--write-tree', '--no-messages', 'c1', 'c2']).code).toBe(1);
    expect(mergeTreeVerdict(runner(repo), 'c1', 'c2', undefined, undefined, false, undefined, [['p1', 'main'], ['p1', 'main']])).toBe(verdict);
  });

  // The parent only takes row 5 back out, so its log equals the merge base of the pair and git merges parent and p1 cleanly.
  test('a landed row that a parent PR removes is seen through the PR stacked on it', () => {
    const repo = landedRowFixture(logText('2026-01-01'));
    git(repo, 'checkout', '-q', '-b', 'c1', 'p2');
    fs.writeFileSync(path.join(repo, LOG), logText('2026-01-01', '| 7 |'));
    git(repo, 'commit', '-q', '-am', 'c1 appends');
    expect(runner(repo)(['merge-tree', '--write-tree', '--no-messages', 'p1', 'c1']).code).toBe(1);
    expect(mergeTreeVerdict(runner(repo), 'p1', 'c1', undefined, undefined, false, undefined, [['main'], ['p2', 'main']])).toBe('conflict');
  });

  // p3 is stacked on p1 and has merged main itself, so row 5 is in neither its parent nor its fork from p2.
  test('a stacked PR that merged main and removes a landed row still overlaps', () => {
    const repo = logFixture(logText('2026-01-01', '| 2 |'), logText('2026-01-01', '| 3 |'));
    const write = (message: string, ...rows: string[]) => {
      fs.writeFileSync(path.join(repo, LOG), logText('2026-01-01', ...rows));
      git(repo, 'commit', '-q', '-am', message);
    };
    git(repo, 'checkout', '-q', 'main');
    write('row 5 lands', '| 5 |');
    git(repo, 'checkout', '-q', '-b', 'p3', 'p1');
    git(repo, 'merge', '-q', '--no-commit', 'main');
    write('merge main', '| 2 |', '| 5 |');
    write('row 5 goes, row 7 comes', '| 2 |', '| 7 |');
    const verdict = (own: string[]) => mergeTreeVerdict(runner(repo), 'p2', 'p3', undefined, undefined, false, undefined, [['main'], own]);
    expect(runner(repo)(['merge-tree', '--write-tree', '--no-messages', 'p2', 'p3']).code).toBe(1);
    expect(verdict(['p1'])).toBe('clean');
    expect(verdict(['p1', 'main'])).toBe('conflict');
  });

  test('a base that git cannot resolve is an overlap, never a pure addition', () => {
    const run = runner(logFixture(logText('2026-01-01', '| 2 |'), logText('2026-01-01', '| 3 |')));
    expect(mergeTreeVerdict(run, 'p1', 'p2', undefined, undefined, false, undefined, [['main'], ['main']])).toBe('clean');
    expect(mergeTreeVerdict(run, 'p1', 'p2', undefined, undefined, false, undefined, [['main'], ['gone']])).toBe('conflict');
    expect(mergeTreeVerdict(run, 'p1', 'p2', undefined, undefined, false, undefined, [['main'], []])).toBe('conflict');
  });

  // Branches x (row 2) and y (row 3) are both merged into p1 and p2, so the pair has two merge bases,
  // and each of them knows only one of the two rows.
  test.each(['| 2 |', '| 3 |'])('with two merge bases, a PR that removes row %s still overlaps', (removed) => {
    const repo = logFixture(logText('2026-01-01', '| 2 |'), logText('2026-01-01', '| 3 |'));
    git(repo, 'branch', '-m', 'p1', 'x');
    git(repo, 'branch', '-m', 'p2', 'y');
    const kept = ['| 2 |', '| 3 |'].filter((r) => r !== removed);
    for (const [b, first, second, rows] of [['p1', 'x', 'y', ['| 2 |', '| 3 |', '| 7 |']], ['p2', 'y', 'x', [...kept, '| 8 |']]] as const) {
      git(repo, 'checkout', '-q', '-b', b, first);
      git(repo, 'merge', '-q', '--no-commit', second);
      fs.writeFileSync(path.join(repo, LOG), logText('2026-01-01', '| 2 |', '| 3 |'));
      git(repo, 'add', '.');
      git(repo, 'commit', '-q', '-m', `${b} merges both`);
      fs.writeFileSync(path.join(repo, LOG), logText('2026-01-01', ...rows));
      git(repo, 'commit', '-q', '-am', b);
    }
    const run = runner(repo);
    expect(run(['merge-base', '--all', 'p1', 'p2']).stdout.trim().split('\n')).toHaveLength(2);
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  test('a PR that moves the date line out of the frontmatter still overlaps', () => {
    const moved = `${logText('2026-01-01', '| 3 |').replace('last_updated: 2026-01-01\n', '')}last_updated: 2026-01-03\n`;
    const run = runner(logFixture(logText('2026-01-01', '| 2 |'), moved));
    expect(run(['merge-tree', '--write-tree', '--no-messages', 'p1', 'p2']).code).toBe(1);
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
  });

  test('verifiedPrMergeTree measures each PR against its own base', () => {
    const repo = landedRowFixture(logText('2026-01-01', '| 3 |'));
    const pr = (number: number, branch: string) => {
      const headSha = git(repo, 'rev-parse', branch);
      git(repo, 'update-ref', `refs/blackhole/pr/${number}`, headSha);
      return { number, headSha, files: [LOG] };
    };
    expect(verifiedPrMergeTree(runner(repo), 'refs/blackhole/pr/', pr(9, 'p2'), pr(7, 'p1'), () => ['main'])).toBe('conflict');
  });

  test('at dispatch a parent PR that appends rows and writes the date is a pure row addition', () => {
    const run = runner(logFixture(logText('2026-01-02', '| 2 |'), logText('2026-01-02')));
    expect(pureAdditionFiles(run, 'main', 'p1', [LOG])).toEqual([LOG]);
    // Only the date: no row was added.
    expect(pureAdditionFiles(run, 'main', 'p2', [LOG])).toEqual([]);
  });

  test('#1303 git channel: a same-line source conflict beside the INDEX row still conflicts', () => {
    const run = runner(indexFixture('1', '1'));
    expect(mergeTreeVerdict(run, 'p1', 'p2')).toBe('conflict');
    const snap = snapshot(
      spr(7, ['a.ts', 'documentation/INDEX.md'], { headRefName: 'p1' }),
      spr(9, ['a.ts', 'documentation/INDEX.md'], { headRefName: 'p2' }),
    );
    const viaGit = pickParent(9, snap, { conflicts: (me, other) => mergeTreeVerdict(run, me.headRefName, other.headRefName) });
    expect(viaGit).toMatchObject({ kind: 'stack', parent: 7 });
  });

  test('#1303 an exit-1 merge-tree with an empty conflicted-path list stays a conflict', () => {
    const oidOnly = () => ({ code: 1, stdout: `${'a'.repeat(40)}\n`, stderr: '' });
    expect(mergeTreeVerdict(oidOnly, 'x', 'y')).toBe('conflict');
  });
});

describe('verifiedPrMergeTree (real git)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]): string => {
    const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return r.stdout.toString().trim();
  };
  const runner = (cwd: string) => (args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };

  test('reads the merge-tree only when both PR refs equal the snapshot heads', () => {
    const repo = makeTempDir('verified-merge-tree');
    dirs.push(repo);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'f.txt'), 'one\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    const oldHead = git(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repo, 'f.txt'), 'two\n');
    git(repo, 'commit', '-q', '-am', 'next');
    const newHead = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'update-ref', 'refs/blackhole/pr/1', newHead);
    git(repo, 'update-ref', 'refs/blackhole/pr/2', newHead);
    const run = runner(repo);
    const pfx = 'refs/blackhole/pr/';

    expect(verifiedPrMergeTree(run, pfx, { number: 1, headSha: newHead }, { number: 2, headSha: newHead }, () => ['main'])).toBe('clean');
    // The snapshot moved on (a fix-round push) but the ref fetch failed: the stale ref must not certify anything.
    expect(verifiedPrMergeTree(run, pfx, { number: 1, headSha: 'f'.repeat(40) }, { number: 2, headSha: newHead }, () => ['main'])).toBe('unknown');
    git(repo, 'update-ref', 'refs/blackhole/pr/2', oldHead);
    expect(verifiedPrMergeTree(run, pfx, { number: 1, headSha: newHead }, { number: 2, headSha: newHead }, () => ['main'])).toBe('unknown');
    expect(verifiedPrMergeTree(run, pfx, { number: 1, headSha: newHead }, { number: 9, headSha: newHead }, () => ['main'])).toBe('unknown');
  });
});

describe('effectiveParent', () => {
  const issues = { '7': { pr: 70 }, '9': { pr: 90, stacked_on_pr: 70 }, '8': { pr: 80, stacked_on: 7, stacked_on_pr: 99 }, '5': { pr: 50, stacked_on_pr: 1234 } };
  test('prefers stacked_on, falls back to the issue owning stacked_on_pr, else null', () => {
    expect(effectiveParent(issues, issues['9'])).toBe(7);
    expect(effectiveParent(issues, issues['8'])).toBe(7);
    expect(effectiveParent(issues, issues['5'])).toBeNull();
    expect(effectiveParent(issues, issues['7'])).toBeNull();
  });

  test('ignores cross-repo entries whose pr matches stacked_on_pr when no same-repo issue matches', () => {
    const crossRepoOnly = { 'org/other#42': { pr: 70 } };
    expect(effectiveParent(crossRepoOnly, { stacked_on_pr: 70 })).toBeNull();
  });

  test('skips a cross-repo entry preceding a same-repo entry with the same pr', () => {
    const mixed = { 'org/other#42': { pr: 70 }, '7': { pr: 70 } };
    expect(effectiveParent(mixed, { stacked_on_pr: 70 })).toBe(7);
  });
});

describe('onlyAddsLines (stub git)', () => {
  const stub =
    (numstat: string, mergeBase = { code: 0, stdout: 'base\n' }) =>
    (args: string[]) => {
      if (args[0] === 'merge-base') return { ...mergeBase, stderr: '' };
      if (args[0] === 'cat-file') return { code: 0, stdout: '', stderr: '' };
      return { code: 0, stdout: numstat, stderr: '' };
    };

  test('pure additions on both sides are true', () => {
    expect(onlyAddsLines(stub('2\t0\tf\n'), 'a', 'b', 'f')).toBe(true);
  });

  test('a binary diff ("-\t-\t") is false', () => {
    expect(onlyAddsLines(stub('-\t-\tf\n'), 'a', 'b', 'f')).toBe(false);
  });

  test('a failing merge-base is false', () => {
    expect(onlyAddsLines(stub('2\t0\tf\n', { code: 1, stdout: '' }), 'a', 'b', 'f')).toBe(false);
  });
});

describe('pureAdditionFiles (stub git)', () => {
  const IDX = 'documentation/decisions/INDEX.md';
  const stub =
    (numstat: string, opts: { mergeBase?: number; atBase?: number } = {}) =>
    (args: string[]) => {
      if (args[0] === 'merge-base') return { code: opts.mergeBase ?? 0, stdout: 'base\n', stderr: '' };
      if (args[0] === 'cat-file') return { code: opts.atBase ?? 0, stdout: '', stderr: '' };
      return { code: 0, stdout: numstat, stderr: '' };
    };

  test('an append-only file the PR only adds rows to is returned', () => {
    expect(pureAdditionFiles(stub(`2\t0\t${IDX}\n`), 'origin/main', 'pr', [IDX, 'src/a.ts'])).toEqual([IDX]);
  });

  test('an edited (deleted lines) append-only file is not returned', () => {
    expect(pureAdditionFiles(stub(`2\t1\t${IDX}\n`), 'origin/main', 'pr', [IDX])).toEqual([]);
  });

  test('a file absent at the merge base, or a failing merge-base, is not returned', () => {
    expect(pureAdditionFiles(stub(`2\t0\t${IDX}\n`, { atBase: 1 }), 'origin/main', 'pr', [IDX])).toEqual([]);
    expect(pureAdditionFiles(stub(`2\t0\t${IDX}\n`, { mergeBase: 1 }), 'origin/main', 'pr', [IDX])).toEqual([]);
  });

  test('a file outside the append-only set is never returned', () => {
    expect(pureAdditionFiles(stub('2\t0\tsrc/a.ts\n'), 'origin/main', 'pr', ['src/a.ts'])).toEqual([]);
  });
});

describe('isGeneratedBuildPath', () => {
  test('matches every committed build-output tree and nothing else', () => {
    const generated = [
      'plugins/blackhole-claude/skills/blackhole/references/merge-gate.md',
      'plugins/blackhole/rules/x.md',
      '.cursor/rules/x.mdc',
      'skills/blackhole/SKILL.md',
      'references/x.md',
      'agents/x.md',
      'rules/x.mdc',
      '.agents/build/rules/x.md',
      '.gemini-plugin/x.json',
      '.claude-plugin/marketplace.json',
      'SKILL.md',
      'workflows/campaign-chains.js',
    ];
    for (const f of generated) expect(isGeneratedBuildPath(f)).toBe(true);
    for (const d of CLAUDE_NATIVE_GENERATED_DIRS) expect(isGeneratedBuildPath(`${d}/x.md`)).toBe(true);
    const source = [
      'src/references/x.md',
      'src/agents/x.md',
      'scripts/lib/build/paths.ts',
      'templates/hooks/x.js',
      'documentation/decisions/INDEX.md',
      '.claude/settings.json',
      '.claude/progress.md',
      '.claude/CLAUDE.md',
      '.claude/initiatives/_registry.json',
      '.claude/skills/prj-create-release/SKILL.md',
      '.agents/handoff/x.md',
      'plugins-notes.md',
      'workflows/src/campaign-chains/plan.js',
      'workflows/campaign-chains.test.ts',
    ];
    for (const f of source) expect(isGeneratedBuildPath(f)).toBe(false);
  });

  test('withoutRegenerated drops build-output paths only for the repo that owns the build', () => {
    const files = ['plugins/blackhole-claude/a.md', 'skills/x/SKILL.md', 'src/a.md', 'documentation/INDEX.md'];
    expect(withoutRegenerated(files, undefined, true)).toEqual(['src/a.md']);
    expect(withoutRegenerated(files)).toEqual(['plugins/blackhole-claude/a.md', 'skills/x/SKILL.md', 'src/a.md']);
  });

  test('pickParent: two PRs sharing only build-output files overlap in a consumer repo, not in the build repo', () => {
    const snap = snapshot(spr(7, ['skills/x/SKILL.md']), spr(9, ['skills/x/SKILL.md']));
    expect(pickParent(9, snap, { conflicts: always('conflict') })).toMatchObject({ kind: 'stack', parent: 7 });
    expect(pickParent(9, snap, { conflicts: always('conflict'), buildOutput: true })).toEqual({ kind: 'none' });
  });
});

describe('ownsBuildOutput', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const repoWith = (files: string[]): string => {
    const repo = makeTempDir('owns-build-output');
    dirs.push(repo);
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), '');
    }
    return repo;
  };

  test('true only when the repo carries both the build entry and its path registry', () => {
    expect(ownsBuildOutput(repoWith(['scripts/build.ts', 'scripts/lib/build/paths.ts']))).toBe(true);
    expect(ownsBuildOutput(repoWith(['scripts/build.ts']))).toBe(false);
    expect(ownsBuildOutput(repoWith(['skills/a/SKILL.md', 'agents/b.md', '.cursor/rules/c.mdc']))).toBe(false);
  });

  test('is true for this repository', () => {
    expect(ownsBuildOutput(path.resolve(import.meta.dirname, '../..'))).toBe(true);
  });
});
