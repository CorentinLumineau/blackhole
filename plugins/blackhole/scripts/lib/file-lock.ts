import * as fs from 'fs';

// A cross-process lock file taken with O_EXCL (`wx`): the create is the atomic test-and-set, so two
// callers racing for one path yield exactly one holder. The file carries the holder's pid and
// acquisition time; a later caller reclaims it when that pid is dead or the lease has run out.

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
  const body = JSON.stringify({ pid: process.pid, acquired_at: now() } satisfies LockHolder);
  const handle: LockHandle = { release: () => fs.rmSync(lockPath, { force: true }) };
  if (tryCreate(lockPath, body)) return handle;

  const seen = readHolder(lockPath);
  if (seen === null) return tryCreate(lockPath, body) ? handle : null;
  const stale = seen.holder
    ? !pidAlive(seen.holder.pid) || now() - seen.holder.acquired_at > leaseMs
    : now() - fs.statSync(lockPath).mtimeMs > leaseMs;
  if (!stale) return null;
  // Remove only the very content judged stale, so a lock another caller just took is never deleted.
  if (readHolder(lockPath)?.raw !== seen.raw) return null;
  fs.rmSync(lockPath, { force: true });
  return tryCreate(lockPath, body) ? handle : null;
};
