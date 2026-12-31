import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

// A cross-process lock file taken with O_EXCL (`wx`): the create is the atomic test-and-set, so two
// callers racing for one path yield exactly one holder. The file carries the holder's pid and
// acquisition time; a later caller reclaims it when that pid is dead or the lease has run out. A lock
// file is removed only under the `.guard` mutex, after re-reading it, so no caller removes another's.

export type LockHolder = { pid: number; acquired_at: number };
export type LockHandle = { release: () => void };
export type LockOptions = { now: () => number; pidAlive: (pid: number) => boolean; leaseMs: number };

/** True when `pid` names a live process; EPERM means it exists but belongs to another user. */
export const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** A mutex directory older than this belongs to a crashed holder (the critical section is milliseconds). */
const MUTEX_STALE_MS = 10_000;
const MUTEX_WAIT_MS = 5_000;

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const isStaleDir = (dir: string): boolean => {
  try {
    return Date.now() - fs.statSync(dir).mtimeMs > MUTEX_STALE_MS;
  } catch {
    return false; // gone
  }
};

const removeDir = (dir: string): void => {
  try {
    fs.rmdirSync(dir);
  } catch {
    // another session removed it first
  }
};

/**
 * Removes a stale mutex directory. Only the holder of a second exclusive claim removes it, after reading
 * its age again, so a waiter that judged it stale earlier never removes a successor's fresh one. A claim
 * left by a breaker that crashed is cleared once stale; that clearing is not itself exclusive, so it takes
 * two crashed holders and racing waiters for two to enter.
 */
const breakStale = (lock: string): void => {
  const claim = `${lock}.break`;
  try {
    fs.mkdirSync(claim);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (isStaleDir(claim)) removeDir(claim);
    return;
  }
  try {
    if (isStaleDir(lock)) removeDir(lock);
  } finally {
    removeDir(claim);
  }
};

/** Runs `fn` under a mkdir mutex (atomic on every filesystem) that is itself broken when stale. */
export const withDirMutex = <T>(lock: string, fn: () => T): T => {
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + MUTEX_WAIT_MS;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (isStaleDir(lock)) breakStale(lock);
      if (Date.now() > deadline) throw new Error(`mutex ${lock} held for over ${MUTEX_WAIT_MS} ms`);
      sleep(20);
    }
  }
  try {
    return fn();
  } finally {
    removeDir(lock);
  }
};

const readHolder = (lockPath: string): { raw: string; holder: LockHolder | null } | null => {
  let raw: string;
  try {
    raw = fs.readFileSync(lockPath, 'utf-8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<LockHolder>;
    const ok = Number.isInteger(parsed.pid) && typeof parsed.acquired_at === 'number';
    return { raw, holder: ok ? (parsed as LockHolder) : null };
  } catch {
    return { raw, holder: null };
  }
};

const tryCreate = (lockPath: string, body: string): boolean => {
  try {
    fs.writeFileSync(lockPath, body, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
};

/**
 * The lock at `lockPath`, or null while a live holder within its lease owns it. A lock file that is
 * not parseable is a holder caught mid-write: it is reclaimed only once its mtime is past the lease.
 */
export const acquireLock = (lockPath: string, { now, pidAlive, leaseMs }: LockOptions): LockHandle | null => {
  // The token tells this handle's lock from a later one taken by the same process at the same time.
  const body = JSON.stringify({ pid: process.pid, acquired_at: now(), token: crypto.randomUUID() });
  const guard = `${lockPath}.guard`;
  const handle: LockHandle = { release: () =>
    withDirMutex(guard, () => {
      if (readHolder(lockPath)?.raw === body) fs.rmSync(lockPath, { force: true });
    }) };
  if (tryCreate(lockPath, body)) return handle;

  const seen = readHolder(lockPath);
  if (seen === null) return tryCreate(lockPath, body) ? handle : null;
  let stale: boolean;
  if (seen.holder) {
    stale = !pidAlive(seen.holder.pid) || now() - seen.holder.acquired_at > leaseMs;
  } else {
    try {
      stale = now() - fs.statSync(lockPath).mtimeMs > leaseMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return tryCreate(lockPath, body) ? handle : null; // released since it was read
    }
  }
  if (!stale) return null;
  return withDirMutex(guard, () => {
    // Another reclaimer may have replaced the stale lock since it was read.
    if (readHolder(lockPath)?.raw !== seen.raw) return null;
    fs.rmSync(lockPath, { force: true });
    return tryCreate(lockPath, body) ? handle : null;
  });
};

/**
 * Runs `fn` holding the lock at `lockPath`, waiting up to `waitMs` for it. Past that it throws, naming
 * the holder. A dead holder, or one past `leaseMs`, is reclaimed (`acquireLock`).
 */
export const withFileLock = <T>(lockPath: string, { waitMs, leaseMs }: { waitMs: number; leaseMs: number }, fn: () => T): T => {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + waitMs;
  let handle: LockHandle | null;
  while (!(handle = acquireLock(lockPath, { now: Date.now, pidAlive: processAlive, leaseMs }))) {
    if (Date.now() > deadline) {
      const holder = readHolder(lockPath)?.holder;
      const who = holder ? `pid ${holder.pid} since ${new Date(holder.acquired_at).toISOString()}` : 'an unreadable lock file';
      throw new Error(`${lockPath} is held by ${who}; gave up after ${waitMs} ms`);
    }
    sleep(20);
  }
  try {
    return fn();
  } finally {
    handle.release();
  }
};
