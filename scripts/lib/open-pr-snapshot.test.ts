import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { ForgeAdapter, ForgePr, ForgeStack } from './forge-adapter/types.ts';
import { makeTempDir } from './fs.ts';
import {
  adapterSnapshotIo,
  buildOpenPrSnapshot,
  fsPrFilesCacheIo,
  MAX_OPEN_PRS,
  prBaseRevs,
  type GitResult,
  type PrFilesCache,
  type SnapshotIo,
} from './open-pr-snapshot.ts';

const pr = (number: number, extra: Partial<ForgePr> = {}): ForgePr => ({
  number,
  title: `p${number}`,
  body: '',
  headRefName: `feat-${number}`,
  headRefOid: `sha${number}`,
  baseRefName: 'main',
  headRepoIsFork: false,
  draft: false,
  createdAt: '2026-11-01T00:00:00Z',
  state: 'OPEN',
  mergedAt: null,
  ...extra,
});

type Harness = {
  io: SnapshotIo;
  gitCalls: string[][];
  prFilesCalls: number[];
  listCalls: number[];
  written: PrFilesCache[];
};

// The injected runner: every forge call and every git call is recorded, so a test can count them.
const harness = (opts: {
  prs: ForgePr[];
  files: Record<number, string[]>;
  fetchCode?: number;
  cache?: PrFilesCache | null;
  listThrows?: boolean;
  prFilesThrows?: number[];
}): Harness => {
  const gitCalls: string[][] = [];
  const prFilesCalls: number[] = [];
  const listCalls: number[] = [];
  const written: PrFilesCache[] = [];
  const git = (args: string[]): GitResult => {
    gitCalls.push(args);
    if (args[0] === 'fetch') return { code: opts.fetchCode ?? 0, stdout: '', stderr: 'fetch failed' };
    if (args[0] === 'merge-base') return { code: 0, stdout: `mb:${args[2]}\n`, stderr: '' };
    if (args[0] === 'diff') {
      const ref = args[args.length - 1];
      const n = Number(ref.split('/').pop());
      return { code: 0, stdout: (opts.files[n] ?? []).join('\n') + '\n', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected git call' };
  };
  const io: SnapshotIo = {
    listOpenPrs: async (limit) => {
      listCalls.push(limit);
      if (opts.listThrows) throw new Error('rate limited');
      return opts.prs;
    },
    prFiles: async (n) => {
      prFilesCalls.push(n);
      if (opts.prFilesThrows?.includes(n)) throw new Error('boom');
      return opts.files[n] ?? [];
    },
    git,
    readCache: () => opts.cache ?? null,
    writeCache: (c) => {
      written.push(c);
    },
  };
  return { io, gitCalls, prFilesCalls, listCalls, written };
};

describe('buildOpenPrSnapshot, refs path', () => {
  test('one git fetch for the whole open set and no per-PR API call', async () => {
    const prs = Array.from({ length: 250 }, (_, i) => pr(i + 1));
    const files = Object.fromEntries(prs.map((p) => [p.number, [`src/f${p.number}.ts`]]));
    const h = harness({ prs, files });
    const snap = await buildOpenPrSnapshot(h.io);
    expect(snap.status).toBe('ok');
    if (snap.status !== 'ok') return;
    expect(snap.prs).toHaveLength(250);
    expect(snap.prs[0]).toMatchObject({ number: 1, headSha: 'sha1', files: ['src/f1.ts'], isFork: false });
    expect(h.gitCalls.filter((c) => c[0] === 'fetch')).toHaveLength(1);
    expect(h.prFilesCalls).toEqual([]);
    expect(snap.filesSource).toBe('refs');
  });

  test('the single fetch carries one refspec per open PR and no wildcard', async () => {
    const h = harness({ prs: [pr(1), pr(2)], files: {} });
    await buildOpenPrSnapshot(h.io);
    const fetch = h.gitCalls.find((c) => c[0] === 'fetch')!;
    expect(fetch).toContain('+refs/pull/1/head:refs/blackhole/pr/1');
    expect(fetch).toContain('+refs/pull/2/head:refs/blackhole/pr/2');
    expect(fetch.some((a) => a.includes('refs/pull/*'))).toBe(false);
  });

  test('a PR stacked on another open PR is diffed against that PR, not against the default branch', async () => {
    const prs = [pr(1), pr(2, { baseRefName: 'feat-1' })];
    const h = harness({ prs, files: { 1: ['a.ts'], 2: ['b.ts'] } });
    await buildOpenPrSnapshot(h.io);
    const mergeBase2 = h.gitCalls.find((c) => c[0] === 'merge-base' && c[2] === 'refs/blackhole/pr/2')!;
    expect(mergeBase2[1]).toBe('refs/blackhole/pr/1');
    const mergeBase1 = h.gitCalls.find((c) => c[0] === 'merge-base' && c[2] === 'refs/blackhole/pr/1')!;
    expect(mergeBase1[1]).toBe('refs/remotes/origin/main');
  });

  test('a fork head branch is never taken as the base of another PR', async () => {
    const prs = [pr(1, { headRefName: 'main', headRepoIsFork: true }), pr(2)];
    const h = harness({ prs, files: {} });
    await buildOpenPrSnapshot(h.io);
    const mergeBase2 = h.gitCalls.find((c) => c[0] === 'merge-base' && c[2] === 'refs/blackhole/pr/2')!;
    expect(mergeBase2[1]).toBe('refs/remotes/origin/main');
  });
});

describe('buildOpenPrSnapshot, unknown is never empty', () => {
  test('more than 1000 open PRs returns unknown', async () => {
    const prs = Array.from({ length: MAX_OPEN_PRS + 1 }, (_, i) => pr(i + 1));
    const h = harness({ prs, files: {} });
    const snap = await buildOpenPrSnapshot(h.io);
    expect(snap.status).toBe('unknown');
    expect(h.listCalls).toEqual([MAX_OPEN_PRS + 1]);
  });

  test('a failed list call returns unknown, never an empty snapshot', async () => {
    const h = harness({ prs: [], files: {}, listThrows: true });
    const snap = await buildOpenPrSnapshot(h.io);
    expect(snap).toEqual({ status: 'unknown', reason: 'open PR list failed: rate limited' });
  });

  test('a row without a head sha, base ref or fork flag returns unknown', async () => {
    for (const bad of [{ headRefOid: undefined }, { baseRefName: undefined }, { headRepoIsFork: undefined }]) {
      const h = harness({ prs: [pr(1, bad as Partial<ForgePr>)], files: {} });
      expect((await buildOpenPrSnapshot(h.io)).status).toBe('unknown');
    }
  });

  test('an empty open list is a real, empty snapshot', async () => {
    const h = harness({ prs: [], files: {} });
    expect(await buildOpenPrSnapshot(h.io)).toMatchObject({ status: 'ok', prs: [] });
  });
});

describe('buildOpenPrSnapshot, REST fallback', () => {
  const cacheOf = (entries: PrFilesCache['entries']): PrFilesCache => ({ version: 1, entries });

  test('only PRs whose head sha changed against the cache are re-read', async () => {
    const prs = [pr(1), pr(2, { headRefOid: 'sha2-new' }), pr(3)];
    const cache = cacheOf({
      '1': { headSha: 'sha1', baseRefName: 'main', files: ['cached1.ts'] },
      '2': { headSha: 'sha2-old', baseRefName: 'main', files: ['stale.ts'] },
    });
    const h = harness({ prs, files: { 2: ['fresh2.ts'], 3: ['fresh3.ts'] }, fetchCode: 1, cache });
    const snap = await buildOpenPrSnapshot(h.io);
    expect(h.prFilesCalls.sort()).toEqual([2, 3]);
    if (snap.status !== 'ok') throw new Error('expected ok');
    expect(snap.prs.map((p) => p.files)).toEqual([['cached1.ts'], ['fresh2.ts'], ['fresh3.ts']]);
    expect(snap.filesSource).toBe('rest');
  });

  test('a changed base ref also invalidates the cached entry', async () => {
    const cache = cacheOf({ '1': { headSha: 'sha1', baseRefName: 'old-base', files: ['x.ts'] } });
    const h = harness({ prs: [pr(1)], files: { 1: ['y.ts'] }, fetchCode: 1, cache });
    await buildOpenPrSnapshot(h.io);
    expect(h.prFilesCalls).toEqual([1]);
  });

  test('the refreshed cache is written back, keyed by head sha, and drops closed PRs', async () => {
    const cache = cacheOf({ '99': { headSha: 'gone', baseRefName: 'main', files: ['z.ts'] } });
    const h = harness({ prs: [pr(1)], files: { 1: ['a.ts'] }, fetchCode: 1, cache });
    await buildOpenPrSnapshot(h.io);
    expect(h.written).toEqual([cacheOf({ '1': { headSha: 'sha1', baseRefName: 'main', files: ['a.ts'] } })]);
  });

  test('a PR whose files cannot be read has null files, and the snapshot stays ok', async () => {
    const h = harness({ prs: [pr(1), pr(2)], files: { 2: ['b.ts'] }, fetchCode: 1, prFilesThrows: [1] });
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const snap = await buildOpenPrSnapshot(h.io);
      if (snap.status !== 'ok') throw new Error('expected ok');
      expect(snap.prs.map((p) => p.files)).toEqual([null, ['b.ts']]);
      expect(error.mock.calls).toEqual([['files of PR #1 not read: boom']]);
    } finally {
      error.mockRestore();
    }
  });

  test('a PR whose local diff fails falls back to REST for that PR alone', async () => {
    const h = harness({ prs: [pr(1), pr(2)], files: { 1: ['a.ts'], 2: ['b.ts'] } });
    const realGit = h.io.git;
    h.io.git = (args) =>
      args[0] === 'merge-base' && args[2] === 'refs/blackhole/pr/2' ? { code: 1, stdout: '', stderr: 'no merge base' } : realGit(args);
    const snap = await buildOpenPrSnapshot(h.io);
    expect(h.prFilesCalls).toEqual([2]);
    if (snap.status !== 'ok') throw new Error('expected ok');
    expect(snap.prs.map((p) => p.files)).toEqual([['a.ts'], ['b.ts']]);
    expect(snap.filesSource).toBe('mixed');
  });
});

describe('fsPrFilesCacheIo', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  test('reads null for a missing or corrupt file and round-trips a written cache', () => {
    const dir = makeTempDir('pr-files-cache');
    dirs.push(dir);
    const file = path.join(dir, '.blackhole', 'pr-files-cache.json');
    const io = fsPrFilesCacheIo(file);
    expect(io.readCache()).toBeNull();
    const cache: PrFilesCache = { version: 1, entries: { '1': { headSha: 's', baseRefName: 'main', files: ['a'] } } };
    io.writeCache(cache);
    expect(io.readCache()).toEqual(cache);
    fs.writeFileSync(file, '{not json');
    expect(io.readCache()).toBeNull();
  });
});

describe('native stacks in the snapshot', () => {
  // A chain main <- feat-1 <- feat-2 <- feat-3, listed out of order to prove API order is not trusted.
  const chain = [pr(1), pr(2, { baseRefName: 'feat-1' }), pr(3, { baseRefName: 'feat-2' })];
  const stack = (numbers: number[]): ForgeStack => ({
    number: 9,
    open: true,
    base: 'main',
    members: numbers.map((n) => ({ number: n, state: 'open', headRef: `feat-${n}`, headSha: `sha${n}` })),
  });
  const build = async (prs: ForgePr[], stacks: ForgeStack[] | Error) => {
    const h = harness({ prs, files: {} });
    h.io.listNativeStacks = async () => {
      if (stacks instanceof Error) throw stacks;
      return stacks;
    };
    return buildOpenPrSnapshot(h.io);
  };
  const refs = (snap: Awaited<ReturnType<typeof build>>) => (snap.status === 'ok' ? snap.prs.map((p) => p.nativeStack ?? null) : null);

  test('a linear 3-member stack gets positions 1,2,3, size 3 and the bottom PR, whatever the API order', async () => {
    const snap = await build(chain, [stack([3, 1, 2])]);
    expect(refs(snap)).toEqual([
      { number: 9, position: 1, size: 3, bottom: 1 },
      { number: 9, position: 2, size: 3, bottom: 1 },
      { number: 9, position: 3, size: 3, bottom: 1 },
    ]);
  });

  test('a fan-out stack (two PRs on one member head) marks every member unsupported', async () => {
    const fan = [pr(1), pr(2, { baseRefName: 'feat-1' }), pr(3, { baseRefName: 'feat-1' })];
    expect(refs(await build(fan, [stack([1, 2, 3])]))).toEqual([{ number: 9, position: 0, size: 0, unsupported: true }, { number: 9, position: 0, size: 0, unsupported: true }, { number: 9, position: 0, size: 0, unsupported: true }]);
  });

  test('a fork-head member marks every member unsupported', async () => {
    const forked = [pr(1), pr(2, { baseRefName: 'feat-1', headRepoIsFork: true })];
    expect(refs(await build(forked, [stack([1, 2])]))).toEqual([{ number: 9, position: 0, size: 0, unsupported: true }, { number: 9, position: 0, size: 0, unsupported: true }]);
  });

  test('a member missing from the open-PR list marks the visible members unsupported', async () => {
    expect(refs(await build(chain.slice(0, 2), [stack([1, 2, 3])]))).toEqual([{ number: 9, position: 0, size: 0, unsupported: true }, { number: 9, position: 0, size: 0, unsupported: true }]);
  });

  test('a PR outside every stack stays null', async () => {
    expect(refs(await build([...chain, pr(4)], [stack([1, 2, 3])]))?.[3]).toBeNull();
  });

  test('a failed stack read makes the snapshot unknown, never clear', async () => {
    const snap = await build(chain, new Error('HTTP 403'));
    expect(snap).toEqual({ status: 'unknown', reason: 'native stack list failed: HTTP 403' });
  });

  test('without a stack reader no PR carries a stack ref', async () => {
    const snap = await buildOpenPrSnapshot(harness({ prs: chain, files: {} }).io);
    expect(snap.status === 'ok' && snap.prs.every((p) => p.nativeStack === undefined)).toBe(true);
  });

  describe('adapterSnapshotIo binds the read only when the stack API is available on GitHub', () => {
    const adapterWith = (forge: 'github' | 'gitea', calls: number[]): ForgeAdapter =>
      ({ forge, repo: 'o/r', stacks: async () => (calls.push(1), []) }) as unknown as ForgeAdapter;

    test('unknown, unavailable or omitted: no reader, zero stack calls', async () => {
      for (const status of [undefined, 'unknown', 'unavailable'] as const) {
        const calls: number[] = [];
        const io = adapterSnapshotIo(adapterWith('github', calls), '/repo', '/repo/cache.json', status);
        expect(io.listNativeStacks).toBeUndefined();
        expect(calls).toHaveLength(0);
      }
    });

    test('available on GitHub binds the adapter read; on Gitea it does not', async () => {
      const calls: number[] = [];
      const io = adapterSnapshotIo(adapterWith('github', calls), '/repo', '/repo/cache.json', 'available');
      await io.listNativeStacks!();
      expect(calls).toHaveLength(1);
      expect(adapterSnapshotIo(adapterWith('gitea', calls), '/repo', '/repo/cache.json', 'available').listNativeStacks).toBeUndefined();
    });
  });
});

describe('prBaseRevs', () => {
  test('gives the origin branch, for a stacked PR every base below it too, and none for an unknown PR', async () => {
    const prs = [pr(1), pr(2, { baseRefName: 'feat-1' }), pr(3, { headRefName: 'main', headRepoIsFork: true }), pr(4, { baseRefName: 'feat-2' })];
    const revsOf = prBaseRevs(await buildOpenPrSnapshot(harness({ prs, files: {} }).io));
    const main = 'refs/remotes/origin/main';
    expect([1, 2, 3, 4, 5].map(revsOf)).toEqual([[main], ['refs/blackhole/pr/1', main], [main], ['refs/blackhole/pr/2', 'refs/blackhole/pr/1', main], []]);
    expect(prBaseRevs({ status: 'unknown', reason: 'x' })(1)).toEqual([]);
  });

  test('two PRs based on each other end the walk', async () => {
    const prs = [pr(1, { baseRefName: 'feat-2' }), pr(2, { baseRefName: 'feat-1' })];
    const revsOf = prBaseRevs(await buildOpenPrSnapshot(harness({ prs, files: {} }).io));
    expect(revsOf(1)).toEqual(['refs/blackhole/pr/2', 'refs/blackhole/pr/1']);
  });
});
