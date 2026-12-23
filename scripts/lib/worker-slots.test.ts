import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { acquireSlot, capWorkersBySlots, liveSlots, parseSlotFile, readSlotPressure, releaseSlots, resolveStore, slotsByAccount, slotStatus, type SlotStore } from './worker-slots.ts';

let dir: string;
let store: SlotStore;
const T0 = Date.parse('2026-12-03T10:00:00Z');
const minutes = (n: number): number => T0 + n * 60_000;
const req = (session: string, issue: number, cap = 2) => ({ session, repo: 'blackhole', issue, cap });

beforeEach(() => {
  dir = makeTempDir('worker-slots');
  store = resolveStore({ dir, account: 'acct', host: 'host' });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('acquireSlot', () => {
  test('two sessions acquiring past the cap: the third is refused and takes nothing', () => {
    expect(acquireSlot(store, req('a', 1), T0).acquired).toBe(true);
    expect(acquireSlot(store, req('b', 2), T0).acquired).toBe(true);
    const refused = acquireSlot(store, req('b', 3), T0);
    expect(refused.acquired).toBe(false);
    expect(refused.slot).toBeNull();
    expect(slotStatus(store, T0).live.map((s) => s.issue)).toEqual([1, 2]);
  });

  test('re-acquiring a held slot renews the lease, keeps since, and does not count twice', () => {
    const first = acquireSlot(store, { ...req('a', 1, 1), leaseMinutes: 10 }, T0);
    const again = acquireSlot(store, { ...req('a', 1, 1), leaseMinutes: 10 }, minutes(5));
    expect(again.acquired).toBe(true);
    expect(again.slot?.since).toBe(first.slot?.since as string);
    expect(again.slot?.lease_until).toBe(new Date(minutes(15)).toISOString());
    expect(again.live).toHaveLength(1);
  });

  test('a lapsed lease is reclaimed: a crashed session leaves its slot, a later acquire takes it', () => {
    acquireSlot(store, { ...req('crashed', 1, 1), leaseMinutes: 10 }, T0);
    expect(acquireSlot(store, req('b', 2, 1), minutes(5)).acquired).toBe(false);
    const after = acquireSlot(store, req('b', 2, 1), minutes(11));
    expect(after.acquired).toBe(true);
    expect(after.reclaimed.map((s) => s.session)).toEqual(['crashed']);
    expect(slotStatus(store, minutes(11)).live.map((s) => s.session)).toEqual(['b']);
  });

  test('a slot taken while the clock was 30 days ahead does not hold the cap once it is corrected (#2957)', () => {
    acquireSlot(store, req('ahead', 1, 1), minutes(30 * 24 * 60));
    const after = acquireSlot(store, req('b', 2, 1), T0);
    expect(after.acquired).toBe(true);
    expect(after.reclaimed.map((s) => s.session)).toEqual(['ahead']);
  });

  test('a long lease and a slightly fast clock stay live (#2957)', () => {
    acquireSlot(store, { ...req('long', 1, 1), leaseMinutes: 24 * 60 }, minutes(3));
    expect(acquireSlot(store, req('b', 2, 1), T0).acquired).toBe(false);
  });

  test('a slot written without a lease length keeps a long lease (#2957)', () => {
    const slot = { session: 'old', repo: 'blackhole', issue: 1, since: new Date(T0).toISOString(), lease_until: new Date(minutes(8 * 60)).toISOString() };
    expect(liveSlots([slot], T0)).toEqual([slot]);
    expect(liveSlots([{ ...slot, lease_until: new Date(minutes(30 * 24 * 60)).toISOString() }], T0)).toEqual([]);
  });

  test('a mutex directory left by a crashed holder is broken once stale', () => {
    const lock = path.join(dir, 'acct@host.lock');
    fs.mkdirSync(lock);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    expect(acquireSlot(store, req('a', 1), Date.now()).acquired).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });
});

describe('releaseSlots', () => {
  test('releases one (repo, issue) or every slot of the session, never another session', () => {
    acquireSlot(store, req('a', 1, 5), T0);
    acquireSlot(store, req('a', 2, 5), T0);
    acquireSlot(store, req('b', 3, 5), T0);
    expect(releaseSlots(store, { session: 'a', repo: 'blackhole', issue: 1 }, T0).map((s) => s.issue)).toEqual([1]);
    expect(releaseSlots(store, { session: 'a' }, T0).map((s) => s.issue)).toEqual([2]);
    expect(slotStatus(store, T0).live.map((s) => s.session)).toEqual(['b']);
  });
});

describe('slotStatus and parsing', () => {
  test('lists lapsed slots apart from live ones, read-only', () => {
    acquireSlot(store, { ...req('a', 1), leaseMinutes: 1 }, T0);
    const status = slotStatus(store, minutes(2));
    expect(status.live).toEqual([]);
    expect(status.expired.map((s) => s.issue)).toEqual([1]);
    expect(status.key).toBe('acct@host');
    expect(slotStatus(store, T0).live).toHaveLength(1);
  });

  test('a slot file that cannot be read is an error, not a free pool', () => {
    expect(slotStatus(store, T0).live).toEqual([]);
    fs.mkdirSync(path.join(dir, 'acct@host.json'), { recursive: true });
    expect(() => slotStatus(store, T0)).toThrow();
  });

  test('a torn or foreign file holds no slots', () => {
    expect(parseSlotFile('{not json')).toEqual([]);
    expect(parseSlotFile('{"slots":[{"session":"a"},{"nonsense":1}]}')).toEqual([]);
    expect(liveSlots([], T0)).toEqual([]);
  });

  test('the key separates accounts and hosts', () => {
    const other = resolveStore({ dir, account: 'other', host: 'host' });
    acquireSlot(store, req('a', 1, 1), T0);
    expect(acquireSlot(other, req('a', 1, 1), T0).acquired).toBe(true);
  });
});

describe('slotsByAccount', () => {
  test('gives each account its live slots and sessions, and never another host name', () => {
    const dir = makeTempDir('slots-accounts-');
    const at = (account: string, host: string) => ({ dir, account, host });
    const now = Date.parse('2026-12-23T08:00:00.000Z');
    for (const [session, issue] of [['s1', 1], ['s1', 2], ['s2', 3]] as const) acquireSlot(at('ab12', 'laptop'), { session, repo: 'o/a', issue, cap: 9 }, now);
    acquireSlot(at('codex', 'mini.example'), { session: 's3', repo: 'o/a', issue: 4, cap: 9, leaseMinutes: 1 }, now);
    const read = slotsByAccount(dir, now + 5 * 60_000, 'laptop');
    expect(read).toEqual([
      { account: 'ab12', host: 'this host', held: 3, sessions: 2, lapsed: 0 },
      { account: 'codex', host: expect.stringMatching(/^host [0-9a-f]{8}$/), held: 0, sessions: 0, lapsed: 1 },
    ]);
    expect(JSON.stringify(read)).not.toContain('mini');
    expect(slotsByAccount(path.join(dir, 'none'))).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('capWorkersBySlots and readSlotPressure', () => {
  test('lowers workers to the free slots, to zero when none are free, and ignores a null cap', () => {
    expect(capWorkersBySlots(4, 3, 1)).toMatchObject({ workers: 2, applied: true });
    expect(capWorkersBySlots(4, 3, 3)).toMatchObject({ workers: 0, applied: true });
    expect(capWorkersBySlots(2, 5, 1)).toMatchObject({ workers: 2, applied: false, reason: null });
    expect(capWorkersBySlots(4, null, 9)).toMatchObject({ workers: 4, applied: false });
  });

  test('counts live slots from the dir, and fails open on a bad cap', () => {
    acquireSlot(resolveStore({ dir }), req('a', 1, 5), Date.now());
    const pressure = readSlotPressure('3', dir);
    expect(pressure).toMatchObject({ cap: 3, warning: null });
    expect(pressure.live).toBe(acquireSlotCountFor(dir));
    expect(readSlotPressure('zero', dir)).toMatchObject({ cap: null, warning: expect.stringContaining('--slot-cap') });
    expect(readSlotPressure(undefined, dir)).toEqual({ cap: null, live: 0, warning: null });
  });
});

const acquireSlotCountFor = (d: string): number => slotStatus(resolveStore({ dir: d }), Date.now()).live.length;
