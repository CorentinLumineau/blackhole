import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  acquireClaims,
  checkClaim,
  CLAIM_GRACE_MS,
  CLAIM_LEASE_MS,
  claimGit,
  claimHolder,
  claimRef,
  gitClaimStore,
  isClaimAbandoned,
  releaseClaims,
  renewClaims,
  standingOf,
  type ClaimHolder,
  type ClaimStore,
  type ClaimTip,
} from './claim-ref.ts';
import { claimRecord as held, memoryStore } from './claim-ref-fake.ts';
import { DEFAULT_CLAIM_LEASE_HOURS } from './lane.ts';

const T0 = Date.parse('2026-12-22T10:00:00Z');
const HOUR = 3_600_000;
const A: ClaimHolder = { lane: 'claude', holder: 'aaaaaaaaaaaa' };
const B: ClaimHolder = { lane: 'claude', holder: 'bbbbbbbbbbbb' };


describe('standingOf', () => {
  test.each([
    ['no ref', null, 'free'],
    ['a released claim', { ...held(B, T0), state: 'free' as const }, 'free'],
    ['this holder, however old', held(A, T0 - 90 * HOUR), 'mine'],
    ['another holder inside the lease', held(B, T0 - HOUR), 'held'],
    ['another holder in the grace', held(B, T0 - CLAIM_LEASE_MS - HOUR), 'held'],
    ['another holder past the grace', held(B, T0 - CLAIM_LEASE_MS - CLAIM_GRACE_MS - 1), 'expired'],
    ['another lane of the same campaign dir', held({ ...A, lane: 'antigravity' }, T0), 'held'],
    ['a clock far in the future does not hold for ever', held(B, T0 + 90 * HOUR), 'expired'],
  ])('%s', (_name, record, expected) => {
    expect(standingOf(record, A, T0)).toBe(expected as never);
  });

  test.each([
    ['a released one: its label came later', { ...held(B, T0 - 90 * HOUR), state: 'free' as const }, false],
    ['an own one inside the lease: another session of this folder may work under it', held(A, T0 - HOUR), false],
    ['an own one past the lease', held(A, T0 - CLAIM_LEASE_MS - 1), true],
    ['another holder in the grace', held(B, T0 - CLAIM_LEASE_MS - HOUR), false],
    ['another holder past the grace', held(B, T0 - CLAIM_LEASE_MS - CLAIM_GRACE_MS - 1), true],
    ['one older than the label lease: its own label is swept by then, so this label came later', held(B, T0 - DEFAULT_CLAIM_LEASE_HOURS * HOUR - 1), false],
  ])('isClaimAbandoned: %s', (_name, record, expected) => {
    expect(isClaimAbandoned(record, A, T0)).toBe(expected);
  });

  test('a session that shares its state through the state branch resumes the claim of the one before it after the lease, without the grace', () => {
    const before = held({ ...B, shared: true }, T0 - CLAIM_LEASE_MS - 1);
    expect(standingOf(before, { ...A, shared: true }, T0)).toBe('expired');
    expect(standingOf(before, A, T0)).toBe('held');
    expect(standingOf(held({ ...B, shared: true }, T0 - HOUR), { ...A, shared: true }, T0)).toBe('held');
  });

  test.each([
    ['same lane and host, past the lease', { host: 'h1' }, { host: 'h1' }, CLAIM_LEASE_MS + 1, 'expired'],
    ['same lane and host, still renewed', { host: 'h1' }, { host: 'h1' }, CLAIM_LEASE_MS, 'held'],
    ['another host, in the grace', { host: 'h1' }, { host: 'h2' }, CLAIM_LEASE_MS + CLAIM_GRACE_MS, 'held'],
    ['another host, past the grace', { host: 'h1' }, { host: 'h2' }, CLAIM_LEASE_MS + CLAIM_GRACE_MS + 1, 'expired'],
    ['another lane on the same host', { host: 'h1', lane: 'antigravity' }, { host: 'h1' }, CLAIM_LEASE_MS + 1, 'held'],
    ['records without a host', {}, {}, CLAIM_LEASE_MS + 1, 'held'],
  ])('a stopped session, local state: %s', (_name, before, after, idle, expected) => {
    expect(standingOf(held({ ...B, ...before }, T0 - idle), { ...A, ...after }, T0)).toBe(expected as never);
  });
});

describe('acquireClaims', () => {
  test('of two holders that both read a free issue, exactly one wins and the other learns who', () => {
    const { store, hooks } = memoryStore();
    let rival: ReturnType<typeof acquireClaims> | undefined;
    hooks.beforeWrite.push(() => (rival = acquireClaims(store, [7], B, T0)));
    const mine = acquireClaims(store, [7], A, T0);
    expect(rival?.won).toEqual([7]);
    expect(mine).toMatchObject({ won: [], lost: [{ issue: 7, by: { holder: B.holder } }] });
  });

  test('of two holders taking over the same expired claim, exactly one wins', () => {
    const { store, refs, hooks } = memoryStore();
    refs.set(7, { oid: 'dead', record: held({ lane: 'claude', holder: 'cccccccccccc' }, T0 - 24 * HOUR) });
    hooks.beforeWrite.push(() => void acquireClaims(store, [7], B, T0));
    expect(acquireClaims(store, [7], A, T0).won).toEqual([]);
    expect(refs.get(7)?.record.holder).toBe(B.holder);
  });

  test('a late renewal of the old holder does not undo a takeover', () => {
    const { store, refs, hooks } = memoryStore();
    refs.set(7, { oid: 'old', record: held(B, T0 - 24 * HOUR) });
    hooks.beforeWrite.push(() => void acquireClaims(store, [7], A, T0));
    expect(renewClaims(store, [7], B, T0)).toEqual([]);
    expect(refs.get(7)?.record.holder).toBe(A.holder);
  });

  test('several issues are won together or not at all; one held elsewhere is named and left out', () => {
    const { store, refs, hooks } = memoryStore();
    refs.set(2, { oid: 'x', record: held(B, T0) });
    // The rival takes #3 between the read and the write: the first write must leave nothing of #1 behind on its own.
    hooks.beforeWrite.push(() => void acquireClaims(store, [3], B, T0));
    const out = acquireClaims(store, [1, 2, 3], A, T0);
    expect(out.won).toEqual([1]);
    expect(out.lost.map((l) => l.issue)).toEqual([2, 3]);
  });

  test('it names who held a claim it took over', () => {
    const { store, refs } = memoryStore();
    refs.set(7, { oid: 'old', record: held({ ...B, lane: 'antigravity' }, T0 - 24 * HOUR) });
    expect(acquireClaims(store, [7], A, T0).before.get(7)?.lane).toBe('antigravity');
  });

  test('a forge that takes no write on an unchanged ref is reported as refusing, never as lost or won', () => {
    const { store } = memoryStore({ refuses: true });
    expect(acquireClaims(store, [7], A, T0)).toMatchObject({ won: [], lost: [], refused: 'namespace not allowed' });
  });
});

describe('renew, release, check', () => {
  test('only an own claim older than the given age is renewed', () => {
    const { store, refs } = memoryStore();
    refs.set(1, { oid: 'a', record: held(A, T0 - HOUR) });
    refs.set(2, { oid: 'b', record: held(A, T0 - 60_000) });
    refs.set(3, { oid: 'c', record: held(B, T0 - HOUR) });
    expect(renewClaims(store, [1, 2, 3], A, T0, 30 * 60_000)).toEqual([1]);
    expect(refs.get(1)?.record.at).toBe(new Date(T0).toISOString());
  });

  test('release frees an own claim, keeps the ref and leaves a foreign one', () => {
    const { store, refs } = memoryStore();
    refs.set(1, { oid: 'a', record: held(A, T0) });
    refs.set(3, { oid: 'c', record: held(B, T0) });
    expect(releaseClaims(store, [1, 3, 9], A, T0)).toEqual([1]);
    expect(refs.get(1)?.record.state).toBe('free');
    expect(refs.get(3)?.record).toMatchObject({ state: 'held', holder: B.holder });
  });

  test('check says OWN and renews, LOST with the new holder, NONE without a claim', () => {
    const { store, refs } = memoryStore();
    refs.set(1, { oid: 'a', record: held(A, T0 - 5 * HOUR) });
    refs.set(3, { oid: 'c', record: held(B, T0) });
    expect(checkClaim(store, 1, A, T0)).toEqual({ verdict: 'OWN' });
    expect(refs.get(1)?.record.at).toBe(new Date(T0).toISOString());
    expect(checkClaim(store, 3, A, T0)).toMatchObject({ verdict: 'LOST', by: { holder: B.holder } });
    expect(checkClaim(store, 9, A, T0)).toEqual({ verdict: 'NONE' });
  });

  test('a claim taken over between the read and the renewal is LOST', () => {
    const { store, refs, hooks } = memoryStore();
    refs.set(1, { oid: 'a', record: held(A, T0 - 9 * HOUR) });
    hooks.beforeWrite.push(() => void acquireClaims(store, [1], B, T0));
    expect(checkClaim(store, 1, A, T0)).toMatchObject({ verdict: 'LOST', by: { holder: B.holder } });
  });
});

describe('claimHolder', () => {
  let dir: string;
  beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holder-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('names neither the host nor the path, is stable, and differs per campaign dir', () => {
    fs.mkdirSync(path.join(dir, 'other'));
    fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ route: { state_store: 'local' } }));
    const me = claimHolder(dir, 'claude');
    expect(me.holder).toMatch(/^[0-9a-f]{12}$/);
    expect(claimHolder(dir, 'claude')).toEqual(me);
    expect(claimHolder(path.join(dir, 'other'), 'claude').holder).not.toBe(me.holder);
    expect(me.shared).toBeUndefined();
  });

  test('gives two campaign folders the same host only for one account and one repository', () => {
    const folder = (name: string, origin: string): string => {
      const at = path.join(dir, name);
      claimGit(dir, ['init', '-q', name]);
      claimGit(at, ['remote', 'add', 'origin', origin]);
      return at;
    };
    const host = (at: string, account: string) => claimHolder(at, 'claude', { BLACKHOLE_ACCOUNT: account }).host;
    const one = host(folder('one', 'https://forge.invalid/x.git'), 'a');
    expect(one).toMatch(/^[0-9a-f]{12}$/);
    expect(host(folder('two', 'https://forge.invalid/x.git'), 'a')).toBe(one);
    expect(host(path.join(dir, 'two'), 'b')).not.toBe(one);
    expect(host(folder('elsewhere', 'https://forge.invalid/y.git'), 'a')).not.toBe(one);
  });

  test('is marked shared when the campaign keeps its state on the state branch', () => {
    fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ route: { state_store: 'branch' } }));
    expect(claimHolder(dir, 'claude').shared).toBe(true);
  });
});

describe('gitClaimStore on a real remote', () => {
  let dir: string;
  const run = (cwd: string, ...args: string[]): string => {
    const r = claimGit(cwd, args);
    if (!r.ok) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const clone = (name: string): ClaimStore => {
    run(dir, 'clone', '-q', path.join(dir, 'remote.git'), name);
    return gitClaimStore(path.join(dir, name)) as ClaimStore;
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-ref-'));
    run(dir, 'init', '-q', '--bare', 'remote.git');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('two clones: create, foreign read, release, reacquire and a stale write', () => {
    const a = clone('a');
    const b = clone('b');
    expect(acquireClaims(a, [7, 8], A, T0).won).toEqual([7, 8]);
    expect(acquireClaims(b, [7], B, T0).lost).toMatchObject([{ issue: 7, by: { lane: 'claude', holder: A.holder } }]);

    // A writer that still believes the ref does not exist is refused by the server.
    expect(b.write([{ issue: 7, parent: null, record: held(B, T0) }], { atomic: true }).landed).toEqual([]);

    const old = b.read([7]).get(7) as ClaimTip;
    expect(releaseClaims(a, [7], A, T0)).toEqual([7]);
    expect(b.write([{ issue: 7, parent: old.oid, record: held(B, T0) }], { atomic: true }).landed).toEqual([]);
    expect(acquireClaims(b, [7], B, T0 + 1).won).toEqual([7]);
    expect([...a.read()].map(([n, t]) => [n, t.record.holder])).toEqual([[7, B.holder], [8, A.holder]]);
  });

  describe('two containers with one host name and one path', () => {
    const lane = 'claude';
    /** A session of a new container: a clone at the path the one before it had, on the same host name. */
    const session = (store: 'branch' | 'local' = 'branch'): { me: ClaimHolder; claims: ClaimStore } => {
      const at = path.join(dir, 'repo');
      if (fs.existsSync(at)) fs.renameSync(at, fs.mkdtempSync(path.join(dir, 'gone-')));
      const claims = clone('repo');
      const campaign = path.join(at, '.blackhole');
      fs.mkdirSync(campaign);
      fs.writeFileSync(path.join(campaign, 'run-context.json'), JSON.stringify({ route: { state_store: store } }));
      const me = claimHolder(campaign, lane);
      expect(claimHolder(campaign, lane)).toEqual(me);
      return { me, claims };
    };

    test('exactly one wins an issue; the other can neither pass its check nor free it', () => {
      const first = session();
      expect(acquireClaims(first.claims, [7], first.me, T0).won).toEqual([7]);
      const second = session();
      expect(acquireClaims(second.claims, [7], second.me, T0 + 1)).toMatchObject({ won: [], lost: [{ issue: 7, by: { holder: first.me.holder } }] });
      expect(checkClaim(second.claims, 7, second.me, T0 + 1)).toMatchObject({ verdict: 'LOST' });
      expect(releaseClaims(second.claims, [7], second.me, T0 + 1)).toEqual([]);
      expect(checkClaim(second.claims, 7, first.me, T0 + 1)).toEqual({ verdict: 'OWN' });
    });

    test('the later one continues the work after the lease, on the state branch as on local state', () => {
      for (const [issue, store] of [[7, 'branch'], [8, 'local']] as const) {
        const first = session(store);
        acquireClaims(first.claims, [issue], first.me, T0);
        const next = session(store);
        expect(acquireClaims(next.claims, [issue], next.me, T0 + CLAIM_LEASE_MS).won).toEqual([]);
        expect(acquireClaims(next.claims, [issue], next.me, T0 + CLAIM_LEASE_MS + 1).won).toEqual([issue]);
      }
    });
  });

  test('a check before a merge takes over what the last container of this work left, after the lease, and nothing else', () => {
    const [a, b, c] = [clone('a'), clone('b'), clone('c')];
    const [gone, next, rival] = ['a', 'b', 'c'].map((h): ClaimHolder => ({ lane: 'claude', holder: h.repeat(12), shared: true }));
    const late = T0 + CLAIM_LEASE_MS + 1;
    acquireClaims(a, [7, 8], gone, T0);
    expect(checkClaim(b, 7, next, late - 1)).toMatchObject({ verdict: 'LOST', by: { holder: gone.holder } });
    expect(checkClaim(b, 7, next, late)).toEqual({ verdict: 'OWN' });
    expect(checkClaim(c, 7, rival, late + 1)).toMatchObject({ verdict: 'LOST', by: { holder: next.holder } });

    const foreign = { ...rival, lane: 'cursor' };
    expect(checkClaim(c, 8, foreign, late + CLAIM_GRACE_MS)).toMatchObject({ verdict: 'LOST', by: { holder: gone.holder } });
  });

  test('a replaced holder gets its claim back from a new dispatch only, never from the check', () => {
    const [a, b] = [clone('a'), clone('b')];
    const [old, next] = ['a', 'b'].map((h): ClaimHolder => ({ lane: 'claude', holder: h.repeat(12), shared: true }));
    const step = CLAIM_LEASE_MS + 1;
    acquireClaims(a, [7], old, T0);
    expect(acquireClaims(b, [7], next, T0 + step).won).toEqual([7]);
    expect(renewClaims(b, [7], next, T0 + step + 1)).toEqual([7]);
    expect(checkClaim(a, 7, old, T0 + 3 * step)).toMatchObject({ verdict: 'LOST', by: { holder: next.holder } });
    expect(acquireClaims(a, [7], old, T0 + 3 * step).won).toEqual([7]);
    expect(checkClaim(a, 7, old, T0 + 3 * step + 1)).toEqual({ verdict: 'OWN' });
    expect(checkClaim(b, 7, next, T0 + 5 * step)).toMatchObject({ verdict: 'LOST' });
  });

  test('a copy of a clone is another holder than its original', () => {
    clone('a');
    const holderOf = (name: string): string => claimHolder(path.join(dir, name, '.blackhole'), 'claude').holder;
    const original = holderOf('a');
    fs.cpSync(path.join(dir, 'a'), path.join(dir, 'b'), { recursive: true });
    expect(holderOf('b')).not.toBe(original);
    expect(holderOf('a')).toBe(original);
  });

  test('a git directory that takes no file gives an identity that matches no claim', () => {
    clone('a');
    fs.writeFileSync(path.join(dir, 'a', '.git', 'blackhole'), 'not a directory');
    const holderOf = (): string => claimHolder(path.join(dir, 'a', '.blackhole'), 'claude').holder;
    expect(holderOf()).toMatch(/^[0-9a-f]{12}$/);
    expect(holderOf()).not.toBe(holderOf());
  });

  test('a new worktree on the same host takes over the claim of a stopped session after the lease', () => {
    const [old, next] = ['a', 'b'].map((name) => ({ store: clone(name), me: claimHolder(path.join(dir, name), 'claude', {}) }));
    expect([old.me.shared, next.me.shared]).toEqual([undefined, undefined]);
    acquireClaims(old.store, [7], old.me, T0);
    expect(acquireClaims(next.store, [7], next.me, T0 + CLAIM_LEASE_MS).won).toEqual([]);
    expect(acquireClaims(next.store, [7], next.me, T0 + CLAIM_LEASE_MS + 1).won).toEqual([7]);
    expect(checkClaim(old.store, 7, old.me, T0 + CLAIM_LEASE_MS + 2).verdict).toBe('LOST');
  });

  test('an atomic write lands on every ref or on none', () => {
    const a = clone('a');
    const b = clone('b');
    acquireClaims(b, [2], B, T0);
    const writes = [1, 2].map((issue) => ({ issue, parent: null, record: held(A, T0) }));
    expect(a.write(writes, { atomic: true }).landed).toEqual([]);
    expect([...a.read().keys()]).toEqual([2]);
    expect(a.write(writes, { atomic: false }).landed).toEqual([1]);
  });

  test('the claim commit carries no name, address, host or path', () => {
    const a = clone('a');
    acquireClaims(a, [7], claimHolder(path.join(dir, 'a'), 'claude'), T0);
    const shown = run(path.join(dir, 'remote.git'), 'log', '-1', '--format=%an %ae %cn %ce %B', claimRef(7));
    expect(shown).toMatch(/^blackhole \S+ blackhole \S+ \{"v":1,/);
    expect(shown).not.toContain(os.hostname());
    expect(shown).not.toContain(dir);
    expect(shown).not.toContain(os.homedir());
  });

  test('a ref whose message is not a claim holds from its commit time', () => {
    const a = clone('a');
    const cwd = path.join(dir, 'a');
    const oid = run(cwd, 'commit-tree', run(cwd, 'mktree'), '-m', 'hello');
    run(cwd, 'push', '-q', 'origin', `${oid}:${claimRef(5)}`);
    expect(standingOf(a.read([5]).get(5)?.record ?? null, A, Date.now())).toBe('held');
    expect(standingOf(a.read([5]).get(5)?.record ?? null, A, Date.now() + 7 * HOUR)).toBe('expired');
  });

  test('no remote means no store; an unreadable remote throws, so nothing is claimed blindly', () => {
    run(dir, 'init', '-q', 'alone');
    expect(gitClaimStore(path.join(dir, 'alone'))).toBeNull();
    expect(gitClaimStore(path.join(dir, 'missing'))).toBeNull();
    run(path.join(dir, 'alone'), 'remote', 'add', 'origin', path.join(dir, 'gone.git'));
    expect(() => gitClaimStore(path.join(dir, 'alone'))?.read()).toThrow(/claim refs/);
  });
});
