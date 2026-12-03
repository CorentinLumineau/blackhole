import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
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
