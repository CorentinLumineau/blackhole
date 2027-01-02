import { describe, expect, test } from 'bun:test';
import {
  ANOTHER_SESSION,
  claimsOf,
  commandOfArgs,
  detectPeers,
  isHostProcessVerified,
  isSessionId,
  joinTarget,
  livePeers,
  liveProcessesFromPs,
  liveResumedSessionsFromPs,
  ownerGoneAt,
  parseRecord,
  pidUnverifiedSessions,
  pidVerifiedSessions,
  peersUndetermined,
  supersededSessions,
  goneSessions,
  withForgeLeg,
  PEER_LEASE_MINUTES,
  labelClaims,
  peerClaims,
  sessionClaims,
  sessionsReplacedOn,
  type DetectedPeer,
  type LiveProcessInfo,
  type PeerRecord,
  type RegistryEntry,
  type SelfIdentity,
} from './peer-campaigns.ts';

const NOW = Date.parse('2026-11-18T12:00:00.000Z');
const minutesAgo = (m: number): string => new Date(NOW - m * 60_000).toISOString();

const record = (over: Partial<PeerRecord> = {}): PeerRecord => ({
  version: 1,
  session: 'a1b2c3d4-0000-4000-8000-000000000001',
  worktree: '/repo/.claude/worktrees/other',
  host: 'box',
  host_session: null,
  host_pid: null,
  role: 'solo',
  manager_session: null,
  turn: 12,
  started_at: minutesAgo(120),
  heartbeat_at: minutesAgo(5),
  claims: [1240, 1241],
  ...over,
});

const self: SelfIdentity = {
  session: 'ffffffff-0000-4000-8000-000000000009',
  worktree: '/repo',
  host: 'box',
  host_session: null,
  manager_session: null,
  superseded: [],
};

/** A registry file holding `r` (or raw text), written `mtimeAgo` minutes before NOW. */
const entry = (r: PeerRecord | string, mtimeAgo = 0, file?: string): RegistryEntry => ({
  file: file ?? (typeof r === 'string' ? 'garbage.json' : `${r.session}.json`),
  text: typeof r === 'string' ? r : JSON.stringify(r),
  mtimeMs: NOW - mtimeAgo * 60_000,
});

describe('parseRecord', () => {
  test('a well-formed record round-trips', () => {
    expect(parseRecord(JSON.stringify(record()))).toEqual(record());
  });

  test('a torn or invalid record reads as null, never throws', () => {
    expect(parseRecord('{"version":1,"session":"a1b2')).toBeNull();
    expect(parseRecord('')).toBeNull();
    expect(parseRecord('[]')).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), heartbeat_at: 'yesterday' }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), claims: ['1240'] }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), role: 'boss' }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), version: 2 }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), host_pid: -1 }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), host_pid: '12' }))).toBeNull();
  });

  test('host_pid is optional: an older record without it reads as null', () => {
    const { host_pid: _omit, ...older } = record();
    expect(parseRecord(JSON.stringify(older))).toEqual(record());
    expect(parseRecord(JSON.stringify(record({ host_pid: 4242 })))?.host_pid).toBe(4242);
  });

  test('a session id that is not a safe file name is rejected', () => {
    expect(parseRecord(JSON.stringify(record({ session: '../../hooks/pre-commit' })))).toBeNull();
    expect(isSessionId('../x')).toBe(false);
    expect(isSessionId('a1b2c3d4-0000-4000-8000-000000000001')).toBe(true);
  });

  test('worktree, host and session strings that could break a double-quoted argument are rejected', () => {
    expect(parseRecord(JSON.stringify(record({ worktree: 'relative/path' })))).toBeNull();
    expect(parseRecord(JSON.stringify(record({ worktree: '/repo\n$(rm -rf ~)' })))).toBeNull();
    for (const bad of ['/repo/a"b', '/repo/$HOME', '/repo/`id`', '/repo/a\\b']) expect(parseRecord(JSON.stringify(record({ worktree: bad })))).toBeNull();
    expect(parseRecord(JSON.stringify(record({ host: 'box$(id)' })))).toBeNull();
    expect(parseRecord(JSON.stringify(record({ host: 'box with space' })))).toBeNull();
    expect(parseRecord(JSON.stringify(record({ host_session: 'a" --gate x' })))).toBeNull();
    expect(parseRecord(JSON.stringify(record({ manager_session: '`id`' })))).toBeNull();
    expect(parseRecord(JSON.stringify(record({ host_session: 'session_01AbC:2' })))).not.toBeNull();
  });

  test("ordinary path punctuation is accepted: /home/x/R&D/wt it's", () => {
    expect(parseRecord(JSON.stringify(record({ worktree: "/home/x/R&D/wt it's" })))?.worktree).toBe("/home/x/R&D/wt it's");
    expect(parseRecord(JSON.stringify(record({ worktree: 'C:/work/repo' })))).not.toBeNull();
  });
});

describe('parseRecord campaign_dir', () => {
  test('a record with campaign_dir round-trips and one without reads as absent', () => {
    expect(parseRecord(JSON.stringify(record({ campaign_dir: '/repo/.blackhole' })))?.campaign_dir).toBe('/repo/.blackhole');
    expect(parseRecord(JSON.stringify(record()))?.campaign_dir).toBeUndefined();
  });

  test('a campaign_dir carrying a double quote, a non-string or a relative path makes the record unreadable', () => {
    for (const bad of ['/repo/"x', '/repo/$x', 'rel/.blackhole', 7, null]) {
      expect(parseRecord(JSON.stringify({ ...record(), campaign_dir: bad }))).toBeNull();
    }
  });

  test('detectPeers carries campaign_dir to the peer and omits it when the record has none', () => {
    const withDir = record({ session: 'with-dir', campaign_dir: '/other/.blackhole' });
    const without = record({ session: 'no-dir' });
    const peers = detectPeers([entry(withDir), entry(without)], self, NOW).peers;
    expect(peers.find((p) => p.session === 'with-dir')?.campaign_dir).toBe('/other/.blackhole');
    expect('campaign_dir' in (peers.find((p) => p.session === 'no-dir') as object)).toBe(false);
  });
});

describe('sessionClaims', () => {
  const queue = (issues: Record<string, { status?: string; pr?: number | null; notes?: string | null }>) => ({ issues }) as never;
  const q = queue({
    '10': { status: 'in-flight', pr: null },
    '11': { status: 'blocked', pr: 90 },
    '12': { status: 'ready', pr: null },
    '13': { status: 'merged', pr: 91 },
    '14': { status: 'in-flight', pr: null, notes: `${ANOTHER_SESSION} peer-x` },
    '15': { status: 'in-flight', pr: null },
  });
  const me = { session: 'mine', started_at: minutesAgo(60) };
  const base = { queue: q, recorded: [], inherited: [], captured: [], liveRecords: [], self: me };

  test('keeps captured, recorded and inherited units, sorted and deduplicated', () => {
    expect(sessionClaims({ ...base, recorded: [11, 10], inherited: [15], captured: [10] })).toEqual([10, 11, 15]);
  });

  test('publishes no unclaimed in-flight unit (orphans are not published)', () => {
    expect(sessionClaims({ ...base, captured: [10] })).toEqual([10]);
    expect(sessionClaims(base)).toEqual([]);
  });

  test('drops a unit whose queue entry is missing, done or held for a peer', () => {
    expect(sessionClaims({ ...base, captured: [10, 13, 14, 99] })).toEqual([10]);
  });

  test('a unit a live older record also claims goes to the older session only', () => {
    const older = record({ session: 'older', started_at: minutesAgo(120), claims: [10] });
    expect(sessionClaims({ ...base, captured: [10, 15], liveRecords: [older] })).toEqual([15]);
    const youngerPeer = record({ session: 'younger', started_at: minutesAgo(5), claims: [10] });
    expect(sessionClaims({ ...base, captured: [10], liveRecords: [youngerPeer] })).toEqual([10]);
  });

  test('equal started_at breaks the tie by session id', () => {
    const peer = record({ session: 'aaa', started_at: me.started_at, claims: [10] });
    expect(sessionClaims({ ...base, captured: [10], liveRecords: [peer] })).toEqual([]);
    const later = record({ session: 'zzz', started_at: me.started_at, claims: [10] });
    expect(sessionClaims({ ...base, captured: [10], liveRecords: [later] })).toEqual([10]);
  });
});

describe('livePeers', () => {
  test(`the lease is ${PEER_LEASE_MINUTES} minutes: 39 is live, exactly 40 is live, 41 is not`, () => {
    expect(PEER_LEASE_MINUTES).toBe(40);
    expect(livePeers([record({ heartbeat_at: minutesAgo(39) })], self, NOW)).toHaveLength(1);
    expect(livePeers([record({ heartbeat_at: minutesAgo(40) })], self, NOW)).toHaveLength(1);
    expect(livePeers([record({ heartbeat_at: minutesAgo(41) })], self, NOW)).toHaveLength(0);
  });

  test('a future heartbeat is capped at now + lease: 39 minutes ahead is live, 41 ahead is not', () => {
    expect(livePeers([record({ heartbeat_at: minutesAgo(-39) })], self, NOW)).toHaveLength(1);
    expect(livePeers([record({ heartbeat_at: minutesAgo(-41) })], self, NOW)).toHaveLength(0);
  });

  test('the self session is excluded', () => {
    expect(livePeers([record({ session: self.session })], self, NOW)).toEqual([]);
  });

  test('another session on the same worktree and host is a peer unless judged superseded', () => {
    const r = record({ worktree: self.worktree, host: self.host });
    expect(livePeers([r], self, NOW)).toHaveLength(1);
    expect(livePeers([r], { ...self, superseded: [r.session] }, NOW)).toEqual([]);
  });

  test('the same worktree path on another host is a peer', () => {
    expect(livePeers([record({ worktree: self.worktree, host: 'other-box' })], self, NOW)).toHaveLength(1);
  });
});

describe('goneSessions', () => {
  const alive = (pid: number) => pid === 200;
  const there = (over: Partial<PeerRecord>) => record({ host: self.host, ...over });

  test('a record on this host whose host process is gone is dead, whatever its worktree', () => {
    const r = there({ host_pid: 300 });
    expect(goneSessions([r], self.host, self.session, alive)).toEqual([r.session]);
    expect(livePeers([r], self, NOW)).toHaveLength(1);
    expect(livePeers([r], { ...self, gone: [r.session] }, NOW)).toEqual([]);
  });

  test('a live pid, no pid, another host and this session itself keep the lease behaviour', () => {
    expect(goneSessions([there({ host_pid: 200 })], self.host, self.session, alive)).toEqual([]);
    expect(goneSessions([there({ host_pid: null })], self.host, self.session, alive)).toEqual([]);
    expect(goneSessions([there({ host: 'other-box', host_pid: 300 })], self.host, self.session, alive)).toEqual([]);
    expect(goneSessions([there({ session: self.session, host_pid: 300 })], self.host, self.session, alive)).toEqual([]);
  });

  test('detectPeers reports solo once the only peer is dead', () => {
    const r = there({ host_pid: 300 });
    expect(detectPeers([entry(r)], { ...self, gone: [r.session] }, NOW).verdict).toBe('solo');
  });

  test('a record with a dead pid and fresh heartbeat stays live when the same session id is running under another pid (#3377)', () => {
    const r = there({ host_pid: 300, heartbeat_at: minutesAgo(12) });
    const sessionAlive = (s: string) => s === r.session;
    expect(goneSessions([r], self.host, self.session, alive, sessionAlive)).toEqual([]);
    const detected = detectPeers([entry(r)], { ...self, gone: goneSessions([r], self.host, self.session, alive, sessionAlive) }, NOW);
    expect(detected.verdict).toBe('peers');
    expect(detected.peers).toHaveLength(1);
    expect(detected.peers[0]?.session).toBe(r.session);
    // An expired heartbeat still lapses even if the session id is running.
    const expired = there({ host_pid: 300, heartbeat_at: minutesAgo(45) });
    expect(livePeers([expired], { ...self, gone: goneSessions([expired], self.host, self.session, alive, sessionAlive) }, NOW)).toEqual([]);
    // Without a live process for that session id, #3148 still drops it at once.
    expect(goneSessions([r], self.host, self.session, alive, () => false)).toEqual([r.session]);
  });
});

describe('liveResumedSessionsFromPs', () => {
  test('parses --resume, --session-id and claude -r from non-zombie processes and skips excludePid, leading-dash flags and non-host -r flags', () => {
    const ps = [
      '  100 Ss   claude --resume a1b2c3d4-0000-4000-8000-000000000001 --verbose',
      '  101 S    /usr/local/bin/claude --resume=sess_eq',
      '  102 S    node /opt/bin/claude -r sess_short_r',
      '  103 S    custom-host --session-id "sess_quoted"',
      '  104 Z+   claude --resume sess_zombie',
      '  105 S    claude --resume sess_self_excluded',
      '  106 S    grep -r sess_grep_false_positive /path/to/claude',
      '  107 S    rm -r sess_rm_false_positive',
      '  108 S    claude --resume ../unsafe',
      '  109 S    claude --resume --verbose',
      '  110 S    env FOO=1 BAR=2 claude -r sess_env_claude',
    ].join('\n');
    expect([...liveResumedSessionsFromPs(ps, 105)].sort()).toEqual([
      'a1b2c3d4-0000-4000-8000-000000000001',
      'sess_env_claude',
      'sess_eq',
      'sess_quoted',
      'sess_short_r',
    ]);
  });
});

describe('supersededSessions', () => {
  const me = { session: self.session, worktree: self.worktree, host: self.host, hostScoped: true, pid: 100 as number | null, lastSession: null as string | null, startedAtMs: null as number | null };
  const here = (over: Partial<PeerRecord>) => record({ worktree: self.worktree, host: self.host, ...over });
  const alive = (pid: number) => pid === 200;

  test('a same-worktree record whose host process is gone is superseded', () => {
    expect(supersededSessions([here({ host_pid: 300 })], me, alive)).toEqual([here({}).session]);
  });

  test('a same-worktree record from this same host process (/clear) is superseded', () => {
    expect(supersededSessions([here({ host_pid: 100 })], me, alive)).toEqual([here({}).session]);
  });

  test('a same-worktree record whose host process is alive is a concurrent peer', () => {
    expect(supersededSessions([here({ host_pid: 200 })], me, alive)).toEqual([]);
  });

  test('without a pid, the last owner of the campaign dir is superseded until it heartbeats after this session started', () => {
    const r = here({ heartbeat_at: minutesAgo(5) });
    expect(supersededSessions([r], { ...me, lastSession: r.session }, alive)).toEqual([r.session]);
    // Its last heartbeat came before this session's first one: superseded.
    expect(supersededSessions([r], { ...me, lastSession: r.session, startedAtMs: NOW - 1 * 60_000 }, alive)).toEqual([r.session]);
    // It heartbeated after this session started: it is running concurrently, a peer.
    expect(supersededSessions([r], { ...me, lastSession: r.session, startedAtMs: NOW - 10 * 60_000 }, alive)).toEqual([]);
    expect(supersededSessions([r], { ...me, lastSession: 'someone-else' }, alive)).toEqual([]);
  });

  test('with a token id, any pid-less same-worktree record is this campaign before its token was lost', () => {
    const token = { ...me, hostScoped: false, pid: null };
    expect(supersededSessions([here({})], token, alive)).toEqual([here({}).session]);
    expect(supersededSessions([here({ host_pid: 300 })], token, alive)).toEqual([here({}).session]);
  });

  test("with a token id, a live host-scoped session's record is a peer, never this campaign's", () => {
    expect(supersededSessions([here({ host_pid: 200 })], { ...me, hostScoped: false, pid: null }, alive)).toEqual([]);
  });

  test('another worktree, another host and this session itself are never superseded', () => {
    expect(supersededSessions([record({ host_pid: 300 })], me, alive)).toEqual([]);
    expect(supersededSessions([here({ host: 'other-box', host_pid: 300 })], me, alive)).toEqual([]);
    expect(supersededSessions([here({ session: self.session, host_pid: 300 })], me, alive)).toEqual([]);
  });

  test('a same-worktree record with a dead pid is not superseded while its session id is running under another pid (#3377)', () => {
    const r = here({ host_pid: 300 });
    expect(supersededSessions([r], me, alive, (s) => s === r.session)).toEqual([]);
    expect(supersededSessions([r], me, alive, () => false)).toEqual([r.session]);
    // Same host process (/clear) is still superseded.
    expect(supersededSessions([here({ host_pid: 100 })], me, alive, () => true)).toEqual([r.session]);
  });
});

describe('labelClaims', () => {
  const legacy = new Set(['claude', 'blackhole']);
  test('an own-lane in-progress label on an entry with no PR, no stamp and no own claim is a claim', () => {
    expect(labelClaims({ '1': { status: 'ready', labels: ['kind/bug', 'in-progress:claude'] }, '2': { status: 'ready', labels: ['kind/bug'] } }, legacy, [])).toEqual({ '1': 'in-progress:claude' });
  });
  test('an own claim, a PR, a dispatch stamp or a done entry is not a label claim', () => {
    const l = ['in-progress:blackhole'];
    const issues = {
      '1': { status: 'ready', labels: l },
      '2': { status: 'ready', labels: l, pr: 20 },
      '3': { status: 'in-flight', labels: l, dispatch: { receipt_id: 'r', role: 'planner', step: 'plan', at: 't' } },
      '4': { status: 'merged', labels: l },
    };
    expect(labelClaims(issues, legacy, [1])).toEqual({});
  });
  test('an entry this campaign moved past handle, or an initiative milestone member, is not a label claim', () => {
    const l = ['in-progress:claude'];
    const issues = {
      '1': { status: 'ready', phase: 'handle', labels: l },
      '2': { status: 'ready', phase: 'plan', labels: l },
      '3': { status: 'ready', labels: l, initiative: 'ini', milestone_id: 'm1' },
    };
    expect(labelClaims(issues, legacy, [])).toEqual({ '1': 'in-progress:claude' });
  });
  test('another lane\'s label and an agent:* label are not label claims', () => {
    expect(labelClaims({ '1': { status: 'ready', labels: ['in-progress:claude'] }, '2': { status: 'ready', labels: ['agent:acct'] } }, new Set(['acct']), [])).toEqual({});
  });
});

describe('peerClaims', () => {
  test('maps each live peer claim to its session id', () => {
    const a = record();
    const b = record({ session: 'b0000000-0000-4000-8000-000000000002', worktree: '/repo/wt-b', claims: [7] });
    expect(peerClaims([a, b])).toEqual({ '1240': a.session, '1241': a.session, '7': b.session });
  });

  test('takes detected peers as well as records', () => {
    const detected: Pick<DetectedPeer, 'session' | 'claims'>[] = [{ session: 'c0000000-0000-4000-8000-000000000003', claims: [9] }];
    expect(peerClaims(detected)).toEqual({ '9': 'c0000000-0000-4000-8000-000000000003' });
  });
});

describe('claimsOf', () => {
  test('every non-done entry that is in-flight or carries a pr is claimed', () => {
    const claims = claimsOf({
      issues: {
        '1': { status: 'in-flight', pr: null },
        '2': { status: 'blocked', pr: 50 },
        '3': { status: 'ready', pr: null },
        '4': { status: 'merged', pr: 51 },
        '5': { status: 'closed', pr: null },
        '6': { status: 'blocked', pr: null },
      },
    });
    expect(claims).toEqual([1, 2]);
  });

  test('no queue claims nothing', () => {
    expect(claimsOf(null)).toEqual([]);
  });

  test('an entry held for another session is not claimed back, so a peer claim is never mirrored back', () => {
    const claims = claimsOf({
      issues: {
        '1': { status: 'blocked', pr: 50, notes: `${ANOTHER_SESSION} b0000000-0000-4000-8000-000000000002` },
        '2': { status: 'in-flight', pr: 51, notes: `${ANOTHER_SESSION} b0000000-0000-4000-8000-000000000002` },
        '3': { status: 'blocked', pr: 52, notes: 'another sessions: not the hold note' },
      },
    });
    expect(claims).toEqual([2, 3]);
  });
});

describe('detectPeers', () => {
  test('no live peer is solo, and reach is stated as the clone', () => {
    expect(detectPeers([entry(record({ heartbeat_at: minutesAgo(90) }), 90)], self, NOW)).toEqual({
      verdict: 'solo',
      reach: 'clone',
      unreadable: 0,
      unreadable_files: [],
      peers: [],
    });
  });

  test('a live peer is reported with its age and claims', () => {
    const result = detectPeers([entry(record())], self, NOW);
    expect(result.verdict).toBe('peers');
    expect(result.peers).toHaveLength(1);
    expect(result.peers[0]).toMatchObject({
      worktree: '/repo/.claude/worktrees/other',
      turn: 12,
      heartbeat_age_minutes: 5,
      claims: [1240, 1241],
      names_me: false,
      coordinated: false,
    });
  });

  test('a peer whose manager_session is my host_session names me and is coordinated', () => {
    const me = { ...self, host_session: 'session_me' };
    const [peer] = detectPeers([entry(record({ role: 'peer', manager_session: 'session_me' }))], me, NOW).peers;
    expect(peer.names_me).toBe(true);
    expect(peer.coordinated).toBe(true);
  });

  test('the peer I joined as manager is coordinated, so the gate does not ask again', () => {
    const me = { ...self, manager_session: 'session_mgr' };
    const [peer] = detectPeers([entry(record({ host_session: 'session_mgr', role: 'manager' }))], me, NOW).peers;
    expect(peer.names_me).toBe(false);
    expect(peer.coordinated).toBe(true);
  });

  test('two peers of one manager are coordinated with each other', () => {
    const me = { ...self, manager_session: 'session_mgr' };
    const sibling = record({ session: 'b0000000-0000-4000-8000-000000000002', role: 'peer', manager_session: 'session_mgr' });
    const [peer] = detectPeers([entry(sibling)], me, NOW).peers;
    expect(peer.coordinated).toBe(true);
  });

  test('a null host_session never matches a null manager_session', () => {
    const [peer] = detectPeers([entry(record())], self, NOW).peers;
    expect(peer.names_me).toBe(false);
    expect(peer.coordinated).toBe(false);
  });

  test('fresh unreadable files fail closed: version 2, garbage JSON and a misnamed file each count', () => {
    const skewed = entry(JSON.stringify({ ...record(), version: 2 }), 1, 'skewed.json');
    const garbage = entry('{"version":1,', 1);
    const misnamed = entry(record(), 1, 'not-the-session.json');
    expect(detectPeers([skewed, garbage, misnamed], self, NOW)).toEqual({
      verdict: 'unknown',
      reach: 'clone',
      unreadable: 3,
      unreadable_files: ['garbage.json', 'not-the-session.json', 'skewed.json'],
      peers: [],
    });
  });

  test('an unreadable file older than the lease is dead and not counted', () => {
    expect(detectPeers([entry('garbage', 41)], self, NOW)).toMatchObject({ verdict: 'solo', unreadable: 0 });
  });

  test('a record dated beyond now + lease is untrusted: unreadable while its file is fresh', () => {
    expect(detectPeers([entry(record({ heartbeat_at: minutesAgo(-120) }), 0)], self, NOW)).toMatchObject({ verdict: 'unknown', unreadable: 1 });
    expect(detectPeers([entry(record({ heartbeat_at: minutesAgo(-120) }), 60)], self, NOW)).toMatchObject({ verdict: 'solo', unreadable: 0 });
  });

  test('my own unreadable file is not counted: the next heartbeat rewrites it', () => {
    expect(detectPeers([entry('garbage', 0, `${self.session}.json`)], self, NOW).unreadable).toBe(0);
  });

  test('an unreadable registry dir counts as one unreadable entry', () => {
    expect(detectPeers([], self, NOW, { dirError: true })).toEqual({
      verdict: 'unknown',
      reach: 'clone',
      unreadable: 1,
      unreadable_files: ['(registry dir)'],
      peers: [],
    });
  });

  test('an unreadable file with a future mtime lapses: beyond one lease ahead it is not counted', () => {
    expect(detectPeers([entry('garbage', -39)], self, NOW).unreadable).toBe(1);
    expect(detectPeers([entry('garbage', -41)], self, NOW).unreadable).toBe(0);
  });

  test('a non-regular entry (text null) counts by its own mtime', () => {
    const dir: RegistryEntry = { file: 'dir.json', text: null, mtimeMs: NOW - 60_000 };
    const old: RegistryEntry = { file: 'old.json', text: null, mtimeMs: NOW - 90 * 60_000 };
    expect(detectPeers([dir, old], self, NOW)).toMatchObject({ unreadable: 1, unreadable_files: ['dir.json'] });
  });

  test('detectPeers marks within-lease peers as lease and pid-verified lapsed peers as pid-verified (#4079)', () => {
    const freshRec = record({ session: 'a0000000-0000-4000-8000-000000000001', heartbeat_at: minutesAgo(5) });
    const lapsedRec = record({ session: 'b0000000-0000-4000-8000-000000000002', heartbeat_at: minutesAgo(90), host_pid: 9001 });
    const res = detectPeers([entry(freshRec), entry(lapsedRec, 90)], { ...self, pid_verified: [lapsedRec.session] }, NOW);
    expect(res.verdict).toBe('peers');
    expect(res.peers.map((p) => [p.session, p.liveness])).toEqual([
      [freshRec.session, 'lease'],
      [lapsedRec.session, 'pid-verified'],
    ]);
  });
});

describe('pid-verified liveness helpers (#4079)', () => {
  test('parseRecord accepts optional host_pid_started_at and host_pid_cmd and rejects malformed values', () => {
    const valid = parseRecord(JSON.stringify(record({ host_pid: 42, host_pid_started_at: minutesAgo(10), host_pid_cmd: 'claude' })));
    expect(valid).toMatchObject({ host_pid: 42, host_pid_started_at: minutesAgo(10), host_pid_cmd: 'claude' });
    expect(parseRecord(JSON.stringify({ ...record(), host_pid_started_at: 'not-a-date' }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), host_pid_cmd: 'bad cmd with space' }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record(), host_pid_cmd: 'bad"quote' }))).toBeNull();
  });

  test('commandOfArgs unwraps env and normalises claude invocations', () => {
    expect(commandOfArgs('/usr/local/bin/claude --model sonnet')).toBe('claude');
    expect(commandOfArgs('env FOO=1 node /opt/bin/claude --resume abc')).toBe('claude');
    expect(commandOfArgs('env -- /usr/bin/bun run script.ts')).toBe('bun');
    expect(commandOfArgs('   ')).toBeNull();
  });

  test('liveProcessesFromPs parses UTC lstart, zombie state and args, and excludes excludePid', () => {
    const sample = [
      '  101 Ss   Tue Dec 29 10:35:00 2026     /usr/local/bin/claude',
      '  202 Z+   Tue Dec 29 10:36:00 2026     (claude)',
      '  303 S    Tue Dec 29 10:37:00 2026     /bin/sleep 999',
    ].join('\n');
    const map = liveProcessesFromPs(sample, 303);
    expect(map.has(303)).toBe(false);
    expect(map.get(101)).toEqual({
      pid: 101,
      startedAtMs: Date.parse('Tue Dec 29 10:35:00 2026 UTC'),
      args: '/usr/local/bin/claude',
      zombie: false,
    });
    expect(map.get(202)?.zombie).toBe(true);
  });

  test('liveResumedSessionsFromPs ignores --fork-session processes so forked ancestors are not kept alive', () => {
    const forked = '11111111-1111-4111-8111-111111111111';
    const live = '22222222-2222-4222-8222-222222222222';
    const sample = [
      `  101 Ss   claude --resume ${forked} --fork-session`,
      `  102 Ss   claude -r ${forked} --fork-session`,
      `  103 Ss   claude --resume ${live}`,
    ].join('\n');
    const sessions = liveResumedSessionsFromPs(sample);
    expect(sessions.has(forked)).toBe(false);
    expect(sessions.has(live)).toBe(true);
  });

  test('isHostProcessVerified rejects zombies, null startedAtMs, forked argv and reused pids, and accepts matching identity or session argv', () => {
    const r = record({ host_pid: 500, heartbeat_at: minutesAgo(90), host_pid_started_at: minutesAgo(95), host_pid_cmd: 'claude' });
    const exact: LiveProcessInfo = { pid: 500, startedAtMs: Date.parse(minutesAgo(95)) + 1_000, args: '/usr/local/bin/claude', zombie: false };
    expect(isHostProcessVerified(r, exact)).toBe(true);
    expect(isHostProcessVerified(r, { ...exact, zombie: true })).toBe(false);
    expect(isHostProcessVerified(r, { ...exact, startedAtMs: null })).toBe(false);
    // Load-bearing on legacy records (host_pid_started_at undefined): null must not coerce to 0 <= heartbeat_at.
    expect(isHostProcessVerified(record({ host_pid: 500, heartbeat_at: minutesAgo(90) }), { ...exact, startedAtMs: null })).toBe(false);
    expect(isHostProcessVerified(r, { ...exact, args: '/bin/sleep 99' })).toBe(false);
    expect(isHostProcessVerified(r, { ...exact, startedAtMs: Date.parse(minutesAgo(10)) })).toBe(false);
    // Explicit session id in argv verifies even without matching start time (e.g. resumed session),
    // unless --fork-session is present (a forked child runs a new session id).
    expect(isHostProcessVerified(r, { pid: 500, startedAtMs: Date.parse(minutesAgo(1)), args: `claude --resume ${r.session}`, zombie: false })).toBe(true);
    expect(isHostProcessVerified(r, { pid: 500, startedAtMs: Date.parse(minutesAgo(1)), args: `claude --resume ${r.session} --fork-session`, zombie: false })).toBe(false);
  });

  test('pidVerifiedSessions excludes records with no host_pid, other hosts, within-lease records, and unverified pids, and keeps resumed sessions via sessionAlive', () => {
    const ok = record({ session: 'a0000000-0000-4000-8000-000000000001', host_pid: 10, heartbeat_at: minutesAgo(90), host_pid_started_at: minutesAgo(95), host_pid_cmd: 'claude' });
    const noPid = record({ session: 'b0000000-0000-4000-8000-000000000002', host_pid: null, heartbeat_at: minutesAgo(90) });
    const otherHost = record({ session: 'c0000000-0000-4000-8000-000000000003', host: 'other-box', host_pid: 10, heartbeat_at: minutesAgo(90), host_pid_started_at: minutesAgo(95), host_pid_cmd: 'claude' });
    const reused = record({ session: 'd0000000-0000-4000-8000-000000000004', host_pid: 20, heartbeat_at: minutesAgo(90), host_pid_started_at: minutesAgo(95), host_pid_cmd: 'claude' });
    const withinLease = record({ session: 'e0000000-0000-4000-8000-000000000005', host_pid: 10, heartbeat_at: minutesAgo(5), host_pid_started_at: minutesAgo(95), host_pid_cmd: 'claude' });
    const resumedNewPid = record({ session: 'f0000000-0000-4000-8000-000000000006', host_pid: 99, heartbeat_at: minutesAgo(90), host_pid_started_at: minutesAgo(95), host_pid_cmd: 'claude' });
    const procs: Record<number, LiveProcessInfo> = {
      10: { pid: 10, startedAtMs: Date.parse(minutesAgo(95)), args: 'claude', zombie: false },
      20: { pid: 20, startedAtMs: Date.parse(minutesAgo(2)), args: '/bin/sleep 999', zombie: false },
    };
    // Even if sessionAlive returns true for noPid, a record with host_pid: null keeps pure lease behaviour.
    const aliveSessions = new Set([resumedNewPid.session, noPid.session]);
    const verified = pidVerifiedSessions(
      [ok, noPid, otherHost, reused, withinLease, resumedNewPid],
      'box',
      self.session,
      NOW,
      (p) => p in procs,
      (p) => procs[p] ?? null,
      (s) => aliveSessions.has(s),
    );
    expect(verified).toEqual([ok.session, resumedNewPid.session]);
  });
});

describe('joinTarget', () => {
  const peer = (over: Partial<DetectedPeer>): DetectedPeer => ({
    ...record(),
    heartbeat_age_minutes: 0,
    liveness: 'lease',
    names_me: false,
    coordinated: false,
    ...over,
  });
  const solo = peer({ session: 'a0000000-0000-4000-8000-000000000001', host_session: 'session_solo' });
  const sub = peer({ session: 'b0000000-0000-4000-8000-000000000002', role: 'peer', host_session: 'session_sub', manager_session: 'session_mgr' });
  const mgr = peer({ session: 'c0000000-0000-4000-8000-000000000003', role: 'manager', host_session: 'session_mgr' });

  test('a manager record is preferred, whatever the order', () => {
    expect(joinTarget([solo, sub, mgr])).toBe('session_mgr');
    expect(joinTarget([mgr, sub, solo])).toBe('session_mgr');
  });

  test('without a manager record, a peer names its manager', () => {
    expect(joinTarget([solo, sub])).toBe('session_mgr');
    expect(joinTarget([sub, solo])).toBe('session_mgr');
  });

  test('only solo peers: the one with a host_session, by session order', () => {
    const other = peer({ session: 'd0000000-0000-4000-8000-000000000004', host_session: 'session_other' });
    expect(joinTarget([other, solo])).toBe('session_solo');
  });

  test('no host_session anywhere: no join target', () => {
    expect(joinTarget([peer({})])).toBeNull();
  });
});

describe('withForgeLeg', () => {
  const solo = detectPeers([], self, NOW);
  const hold = [{ issue: 7, held_by: 'open-pr' }];
  const leg = (o: Partial<{ checked: number[]; peers: typeof hold; failed: number[] }>) => ({ checked: [7], peers: [], failed: [], ...o });

  test('a forge hold turns solo into peers and widens reach', () => {
    const r = withForgeLeg(solo, leg({ peers: hold }));
    expect(r).toMatchObject({ verdict: 'peers', reach: 'clone+forge', forge_peers: hold, forge_checked: [7], forge_failed: [] });
  });

  test('no forge hold keeps solo, widens reach and reports what was checked', () => {
    expect(withForgeLeg(solo, leg({ checked: [7, 8] }))).toEqual({ ...solo, reach: 'clone+forge', forge_peers: [], forge_checked: [7, 8], forge_failed: [] });
  });

  test('a failed forge read never leaves solo: the verdict becomes unknown and names the issue', () => {
    const r = withForgeLeg(solo, leg({ checked: [7, 8], failed: [8] }));
    expect(r).toMatchObject({ verdict: 'unknown', forge_peers: [], forge_failed: [8] });
  });

  test('a hold on one issue outranks a failure on another', () => {
    expect(withForgeLeg(solo, leg({ checked: [7, 8], peers: hold, failed: [8] })).verdict).toBe('peers');
  });

  test('unknown stays unknown and peers stays peers, with or without a hold', () => {
    const unknown = { ...solo, verdict: 'unknown' as const, unreadable: 1 };
    expect(withForgeLeg(unknown, leg({ peers: hold })).verdict).toBe('unknown');
    const peers = { ...solo, verdict: 'peers' as const };
    expect(withForgeLeg(peers, leg({})).verdict).toBe('peers');
    expect(withForgeLeg(peers, leg({ failed: [7] })).verdict).toBe('peers');
  });
});

describe('ownerGoneAt', () => {
  const at = Date.parse('2026-12-01T10:00:00.000Z');
  const ran = (over: Partial<PeerRecord> = {}): PeerRecord => record({ host: 'box', host_pid: 11, started_at: '2026-12-01T09:00:00.000Z', heartbeat_at: '2026-12-01T10:05:00.000Z', ...over });
  const gone = (records: PeerRecord[], alive: number[] = []) => ownerGoneAt(records, 'box', (pid) => alive.includes(pid))(at);

  test('is true only when the process of each session running then no longer exists', () => {
    expect(gone([ran()])).toBe(true);
    expect(gone([ran()], [11])).toBe(false);
    expect(gone([ran(), ran({ session: 'other', host_pid: 12 })], [12])).toBe(false);
  });

  test('proves nothing from no record, another host, a missing process id or a session that ran at another time', () => {
    expect(gone([])).toBe(false);
    expect(gone([ran({ host: 'elsewhere' })])).toBe(false);
    expect(gone([ran({ host_pid: null })])).toBe(false);
    expect(gone([ran({ started_at: '2026-12-01T10:30:00.000Z', heartbeat_at: '2026-12-01T10:40:00.000Z' })])).toBe(false);
    expect(gone([ran({ started_at: '2026-12-01T01:00:00.000Z', heartbeat_at: '2026-12-01T02:00:00.000Z' })])).toBe(false);
  });

  test('is false when a dead-pid record belongs to a session resumed under another pid (#3377)', () => {
    const r = ran({ session: 'resumed-owner', host_pid: 11 });
    expect(ownerGoneAt([r], 'box', () => false, (s) => s === 'resumed-owner')(at)).toBe(false);
    expect(ownerGoneAt([r], 'box', () => false, () => false)(at)).toBe(true);
    const otherDead = ran({ session: 'actually-dead', host_pid: 12 });
    expect(ownerGoneAt([r, otherDead], 'box', () => false, (s) => s === 'resumed-owner')(at)).toBe(false);
  });
});

describe('a process scan that is unknown', () => {
  const there = (over: Partial<PeerRecord> = {}) => record({ host: self.host, host_pid: 300, ...over });
  const dead = () => false;
  const alive = () => true;
  const unknown = () => 'unknown' as const;
  const lapsed = there({ heartbeat_at: minutesAgo(90) });

  test('never makes a record gone, superseded or its owner gone', () => {
    const me = { session: self.session, worktree: lapsed.worktree, host: self.host, hostScoped: true, pid: 100, lastSession: null, startedAtMs: null };
    expect(goneSessions([lapsed], self.host, self.session, dead, unknown)).toEqual([]);
    expect(supersededSessions([lapsed], me, dead, unknown)).toEqual([]);
    expect(ownerGoneAt([lapsed], self.host, dead, unknown)(Date.parse(lapsed.heartbeat_at))).toBe(false);
  });

  test('a lapsed record is unverified, not verified, when its process or its session could not be checked', () => {
    const run = (pidAlive: () => boolean, info: () => null | 'unknown', session: () => boolean | 'unknown') => ({
      verified: pidVerifiedSessions([lapsed], self.host, self.session, NOW, pidAlive, info, session),
      unverified: pidUnverifiedSessions([lapsed], self.host, self.session, NOW, pidAlive, info, session),
    });
    const named = { verified: [], unverified: [lapsed.session] };
    expect(run(alive, unknown, () => false)).toEqual(named);
    expect(run(dead, () => null, unknown)).toEqual(named);
    expect(run(dead, unknown, () => false)).toEqual({ verified: [], unverified: [] });
    expect(run(alive, unknown, () => true)).toEqual({ verified: [lapsed.session], unverified: [] });
  });

  test('a record within its lease or without a process id is never unverified', () => {
    for (const r of [there(), there({ heartbeat_at: minutesAgo(90), host_pid: null })]) {
      expect(pidUnverifiedSessions([r], self.host, self.session, NOW, alive, unknown, unknown)).toEqual([]);
    }
  });

  test('detectPeers reads unknown, names the sessions, and a live peer wins', () => {
    const only = detectPeers([entry(lapsed)], { ...self, pid_unverified: [lapsed.session] }, NOW);
    expect(only).toMatchObject({ verdict: 'unknown', unreadable: 0, unverified_sessions: [lapsed.session] });
    expect(peersUndetermined(only)).toBe(true);
    const fresh = there({ session: 'b0000000-0000-4000-8000-000000000002' });
    const both = detectPeers([entry(lapsed), entry(fresh)], { ...self, pid_unverified: [lapsed.session] }, NOW);
    expect(both).toMatchObject({ verdict: 'peers', unverified_sessions: [lapsed.session] });
    const clean = detectPeers([], self, NOW);
    expect(clean.unverified_sessions).toBeUndefined();
    expect(peersUndetermined(clean)).toBe(false);
    expect(peersUndetermined(null)).toBe(false);
  });
});

describe('a record whose session was replaced on its host process', () => {
  const there = (over: Partial<PeerRecord> = {}) => record({ host: self.host, host_pid: 300, heartbeat_at: minutesAgo(90), ...over });
  const NEXT = 'next-0000-4000-8000-000000000004';

  test('parseRecord keeps replaced_by, reads it absent, and rejects a value that is not a session id', () => {
    expect(parseRecord(JSON.stringify(record({ replaced_by: NEXT })))?.replaced_by).toBe(NEXT);
    expect(parseRecord(JSON.stringify(record()))).not.toHaveProperty('replaced_by');
    expect(parseRecord(JSON.stringify({ ...record(), replaced_by: null }))).not.toHaveProperty('replaced_by');
    expect(parseRecord(JSON.stringify({ ...record(), replaced_by: '../x' }))).toBeNull();
  });

  test('is neither pid-verified nor unverified, by either scan', () => {
    const r = there({ replaced_by: NEXT });
    const proc = (pid: number): LiveProcessInfo => ({ pid, startedAtMs: NOW - 200 * 60_000, args: `claude --resume ${r.session}` });
    expect(pidVerifiedSessions([r], self.host, self.session, NOW, () => true, proc, () => true)).toEqual([]);
    expect(pidUnverifiedSessions([r], self.host, self.session, NOW, () => true, () => 'unknown', () => 'unknown')).toEqual([]);
  });

  test('sessionsReplacedOn lists the other records of this host on that pid, comparing a recorded start time', () => {
    const started = NOW - 200 * 60_000;
    const proc = () => ({ pid: 300, startedAtMs: started, args: 'claude' });
    const same = there({ session: 'same', host_pid_started_at: new Date(started).toISOString() });
    const old = there({ session: 'no-start-time' });
    const records = [
      same,
      old,
      there({ session: 'reused-pid', host_pid_started_at: new Date(started - 60_000).toISOString() }),
      there({ session: 'other-pid', host_pid: 301 }),
      there({ session: 'other-host', host: 'elsewhere' }),
      there({ session: 'marked-already', replaced_by: NEXT }),
      there({ session: NEXT }),
    ];
    expect(sessionsReplacedOn(records, self.host, NEXT, 300, proc)).toEqual(['same', 'no-start-time']);
    expect(sessionsReplacedOn(records, self.host, NEXT, 300, () => null)).toEqual(['no-start-time']);
    expect(sessionsReplacedOn(records, self.host, NEXT, 300, () => 'unknown')).toEqual(['no-start-time']);
  });
});
