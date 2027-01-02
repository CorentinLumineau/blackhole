import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { cleanupDirEntries, makeTempDir } from './fs.ts';
import { acquireLock, processAlive, withDirMutex, type LockOptions } from './file-lock.ts';

const LEASE = 600_000;
const opts = (over: Partial<LockOptions> = {}): LockOptions => ({ now: () => 1_000_000, pidAlive: () => true, leaseMs: LEASE, ...over });

describe('acquireLock', () => {
  let dir: string;
  let lockPath: string;
  beforeEach(() => {
    dir = makeTempDir('file-lock');
    lockPath = path.join(dir, 'q.json.lock');
  });
  afterEach(() => {
    cleanupDirEntries(dir);
    fs.rmdirSync(dir);
  });

  test('a second acquire on a held path returns null', () => {
    expect(acquireLock(lockPath, opts())).not.toBeNull();
    expect(acquireLock(lockPath, opts())).toBeNull();
  });

  test('two concurrent acquires on one path yield exactly one handle', async () => {
    const results = await Promise.all([1, 2, 3].map(async () => acquireLock(lockPath, opts())));
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  test('a lock whose pid is dead is reclaimed', () => {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 424242, acquired_at: 999_000 }));
    const handle = acquireLock(lockPath, opts({ pidAlive: () => false }));
    expect(handle).not.toBeNull();
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf-8')).pid).toBe(process.pid);
  });

  test('a lock older than the lease is reclaimed even when its pid is alive', () => {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 424242, acquired_at: 1_000_000 - LEASE - 1 }));
    expect(acquireLock(lockPath, opts())).not.toBeNull();
  });

  test('a live holder inside its lease keeps the lock', () => {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 424242, acquired_at: 1_000_000 - LEASE + 1000 }));
    expect(acquireLock(lockPath, opts())).toBeNull();
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf-8')).pid).toBe(424242);
  });

  test('release removes the file and a later acquire succeeds', () => {
    const handle = acquireLock(lockPath, opts());
    handle?.release();
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(acquireLock(lockPath, opts())).not.toBeNull();
  });

  test('release by a holder past its lease leaves the successor lock (#2957)', () => {
    const first = acquireLock(lockPath, opts());
    expect(acquireLock(lockPath, opts({ now: () => 1_000_000 + LEASE + 1 }))).not.toBeNull();
    first?.release();
    expect(acquireLock(lockPath, opts({ now: () => 1_000_000 + LEASE + 1 }))).toBeNull();
  });

  test('a second reclaimer arriving between the stale check and the removal gets no second handle (#2957)', async () => {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 424242, acquired_at: 0 }));
    const code = `import { acquireLock } from ${JSON.stringify(path.join(import.meta.dir, 'file-lock.ts'))};
      const held = acquireLock(${JSON.stringify(lockPath)}, { now: () => 1_000_000, pidAlive: (p) => p !== 424242, leaseMs: ${LEASE} });
      process.stdout.write(held ? 'held' : 'refused');`;
    let rival: Bun.Subprocess<'ignore', 'pipe', 'inherit'> | undefined;
    const realRm = fs.rmSync;
    const rm = spyOn(fs, 'rmSync').mockImplementation((target, options) => {
      if (target === lockPath && !rival) {
        rival = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe' });
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
      }
      realRm(target, options);
    });
    let mine;
    try {
      mine = acquireLock(lockPath, opts({ pidAlive: (p) => p !== 424242 }));
    } finally {
      rm.mockRestore();
    }
    const theirs = await new Response(rival!.stdout).text();
    expect([mine ? 'held' : 'refused', theirs].filter((r) => r === 'held')).toHaveLength(1);
  }, 20_000);

  test('an unparseable fresh lock is treated as held', () => {
    fs.writeFileSync(lockPath, '{"pid":');
    expect(acquireLock(lockPath, { now: () => Date.now(), pidAlive: () => false, leaseMs: LEASE })).toBeNull();
  });

  test('a lock removed before its mtime is read counts as free (#3528)', () => {
    fs.writeFileSync(lockPath, '{"pid":');
    let calls = 0;
    // The first call stamps the lock body; the second is evaluated just before the stat.
    const now = (): number => {
      if (++calls === 2) fs.rmSync(lockPath);
      return 1_000_000;
    };
    expect(acquireLock(lockPath, opts({ now }))).not.toBeNull();
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf-8')).pid).toBe(process.pid);
  });

  test('a stat failure other than a missing file is rethrown', () => {
    fs.writeFileSync(lockPath, '{"pid":');
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const realStat = fs.statSync;
    const stat = spyOn(fs, 'statSync').mockImplementation(((target: fs.PathLike, options?: fs.StatSyncOptions) => {
      if (target === lockPath) throw denied;
      return realStat(target, options);
    }) as typeof fs.statSync);
    try {
      expect(() => acquireLock(lockPath, opts())).toThrow(denied);
    } finally {
      stat.mockRestore();
    }
  });
});

describe('withDirMutex', () => {
  test('two waiters breaking one stale guard never both enter (#2957)', async () => {
    const dir = makeTempDir('dir-mutex');
    const lock = path.join(dir, 'guard');
    const inside = path.join(dir, 'inside');
    fs.mkdirSync(lock);
    fs.utimesSync(lock, new Date(0), new Date(0));
    const code = `import * as fs from 'fs';
      import { withDirMutex } from ${JSON.stringify(path.join(import.meta.dir, 'file-lock.ts'))};
      withDirMutex(${JSON.stringify(lock)}, () => {
        fs.writeFileSync(${JSON.stringify(inside)}, '');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
        fs.rmSync(${JSON.stringify(inside)});
      });`;
    let rival: Bun.Subprocess | undefined;
    const realRmdir = fs.rmdirSync;
    // The rival arrives after this process judged the guard stale and before it removes it.
    const rmdir = spyOn(fs, 'rmdirSync').mockImplementation((target) => {
      if (target === lock && !rival) {
        rival = Bun.spawn([process.execPath, '-e', code]);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      }
      realRmdir(target);
    });
    let overlapped: boolean;
    try {
      overlapped = withDirMutex(lock, () => fs.existsSync(inside));
    } finally {
      rmdir.mockRestore();
    }
    expect(await rival!.exited).toBe(0);
    expect(overlapped).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 20_000);

  test('a stale break claim left by a crashed breaker does not block the guard', () => {
    const dir = makeTempDir('dir-mutex');
    const lock = path.join(dir, 'guard');
    for (const left of [lock, `${lock}.break`]) {
      fs.mkdirSync(left);
      fs.utimesSync(left, new Date(0), new Date(0));
    }
    expect(withDirMutex(lock, () => 'ran')).toBe('ran');
    expect(fs.readdirSync(dir)).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('processAlive', () => {
  test('this process is alive, an absurd pid is not', () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 22 + 12345)).toBe(false);
  });
});
