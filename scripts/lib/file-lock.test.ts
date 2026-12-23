import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { cleanupDirEntries, makeTempDir } from './fs.ts';
import { acquireLock, processAlive, type LockOptions } from './file-lock.ts';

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
});

describe('processAlive', () => {
  test('this process is alive, an absurd pid is not', () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 22 + 12345)).toBe(false);
  });
});
