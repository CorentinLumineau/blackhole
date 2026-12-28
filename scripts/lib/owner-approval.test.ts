import { describe, expect, test } from 'bun:test';
import { runOwnerApproval, type OwnerApprovalInput, type RestResult } from './owner-approval.ts';
import type { OwnerDecision } from './campaign-status/types.ts';

const HEAD = 'a'.repeat(40);
const MOVED = 'b'.repeat(40);
const TOKEN = 'ghp_FAKEOWNERTOKEN0123456789';
const PUSHED_AT = '2026-11-13T10:00:00Z';
const LABELED_AT = '2026-11-13T10:05:00Z';
const approve: OwnerDecision = { date: '2026-11-13', text: 'Ship PR 7? → Approve', id: 'PD-3', answer: 'Approve' };

type Call = { method: string; path: string; body?: unknown };
type Script = {
  heads?: string[];
  user?: { login: string; type: string };
  del?: number;
  delSeq?: number[];
  post?: number;
  events?: unknown[];
  pushedAt?: string;
  throwOn?: (c: Call) => void;
};

/** A fake GitHub: every call is recorded; the PR head advances through `heads` on each read. */
function fake(script: Script = {}) {
  const calls: Call[] = [];
  const heads = [...(script.heads ?? [HEAD])];
  const rest = (method: string, path: string, body?: unknown): RestResult => {
    const call = { method, path, ...(body === undefined ? {} : { body }) };
    calls.push(call);
    script.throwOn?.(call);
    if (method === 'GET' && path === 'user') return { status: 200, body: script.user ?? { login: 'the-owner', type: 'User' } };
    if (method === 'GET' && /^repos\/o\/r\/pulls\/7$/.test(path)) return { status: 200, body: { head: { ref: 'b', repo: { full_name: 'o/r' }, sha: heads.length > 1 ? heads.shift() : heads[0] } } };
    if (method === 'DELETE') return { status: script.delSeq?.shift() ?? script.del ?? 204, body: null };
    if (method === 'POST' && path.endsWith('/labels')) return { status: script.post ?? 200, body: [] };
    if (method === 'GET' && path.includes('/events')) {
      const events = script.events ?? [
        { event: 'labeled', label: { name: 'owner-approved' }, created_at: '2026-11-13T09:00:00Z', actor: { login: 'the-owner' } },
        { event: 'unlabeled', label: { name: 'owner-approved' }, created_at: '2026-11-13T10:04:00Z', actor: { login: 'the-owner' } },
        { event: 'labeled', label: { name: 'owner-approved' }, created_at: LABELED_AT, actor: { login: 'the-owner' } },
      ];
      return { status: 200, body: path.includes('page=1') ? events : [] };
    }
    if (method === 'GET' && path.startsWith('repos/o/r/activity?')) return { status: 200, body: [{ ref: 'refs/heads/b', after: HEAD, timestamp: script.pushedAt ?? PUSHED_AT }] };
    if (method === 'POST' && path.endsWith('/comments')) return { status: 201, body: {} };
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { rest, calls, mutations: () => calls.filter((c) => c.method !== 'GET') };
}

const run = (f: ReturnType<typeof fake>, over: Partial<OwnerApprovalInput> = {}) =>
  runOwnerApproval({
    pr: 7,
    expectedHead: HEAD,
    decision: 'PD-3',
    repo: 'o/r',
    label: 'owner-approved',
    decisions: [approve],
    ownerToken: TOKEN,
    agentTokens: [],
    rest: f.rest,
    ...over,
  });

describe('runOwnerApproval', () => {
  test('#2941 the latest answer recorded for a decision id wins', () => {
    const reject: OwnerDecision = { ...approve, answer: 'Reject' };
    const next = (row: OwnerDecision): OwnerDecision => ({ ...row, date: '2026-11-14' });
    expect(() => run(fake(), { decisions: [approve, next(reject)] })).toThrow(/not an approval/);
    expect(run(fake(), { decisions: [reject, next(approve)] }).decision).toBe('PD-3');
  });

  test('#2936 a refusal on the latest date of an id is not overridden by an approval of the same day', () => {
    const reject: OwnerDecision = { ...approve, answer: 'No' };
    expect(() => run(fake(), { decisions: [reject, { date: approve.date, text: 'hold 5', answer: 'hold' }, approve] })).toThrow(/not an approval/);
  });

  test.each([
    ['missing date', {}],
    ['null date', { date: null }],
    ['non-ISO date', { date: 'bad-date' }],
  ])('#3773 malformed row with %s does not shadow a dated refusal', (_label, badDate) => {
    const reject: OwnerDecision = { ...approve, date: '2026-11-14', answer: 'Reject' };
    const malformed = { ...badDate, id: approve.id, text: 'malformed entry', answer: 'Approve' } as unknown as OwnerDecision;
    const f = fake();
    expect(() => run(f, { decisions: [approve, reject, malformed] })).toThrow(/not an approval/);
    expect(f.calls).toEqual([]);
  });

  test('an approved decision whose refs include this PR is accepted (issue 1804)', () => {
    const f = fake();
    expect(run(f, { decisions: [{ ...approve, refs: [7] }] }).decision).toBe('PD-3');
  });

  test('an approved decision bound to another PR is refused naming the id and PR, with no forge call (issue 1804)', () => {
    const f = fake();
    expect(() => run(f, { decisions: [{ ...approve, refs: [8] }] })).toThrow(/PD-3.*#7|#7.*PD-3/);
    expect(f.calls).toEqual([]);
  });

  test('an approved decision with no refs is accepted (issue 1804)', () => {
    const f = fake();
    expect(run(f, { decisions: [{ ...approve }] }).decision).toBe('PD-3');
  });

  test('refuses when the PR head moved, before any mutation', () => {
    const f = fake({ heads: [MOVED] });
    expect(() => run(f)).toThrow(/head moved/);
    expect(f.mutations()).toEqual([]);
  });

  test('re-applies the label: DELETE then POST, verifies the newest event, prints the contract', () => {
    const f = fake();
    const out = run(f);
    expect(out).toEqual({ pr: 7, head: HEAD, labeled_at: LABELED_AT, decision: 'PD-3' });
    const order = f.mutations().map((c) => `${c.method} ${c.path}`);
    expect(order).toEqual([
      'DELETE repos/o/r/issues/7/labels/owner-approved',
      'POST repos/o/r/issues/7/labels',
      'POST repos/o/r/issues/7/comments',
    ]);
    expect(f.mutations()[1].body).toEqual({ labels: ['owner-approved'] });
  });

  test('a failed remove (403/500) throws with no POST and no comment; a 404 proceeds', () => {
    for (const del of [403, 500]) {
      const f = fake({ del });
      expect(() => run(f)).toThrow(/remove/);
      expect(f.mutations().map((c) => c.method)).toEqual(['DELETE']);
    }
    const ok = fake({ del: 404 });
    expect(run(ok).labeled_at).toBe(LABELED_AT);
  });

  test('refuses an agent token: equal to GH_TOKEN, or a Bot user, with no mutation', () => {
    const same = fake();
    expect(() => run(same, { agentTokens: ['x', TOKEN] })).toThrow(/agent/i);
    expect(same.calls).toEqual([]);
    for (const user of [{ login: 'app[bot]', type: 'User' }, { login: 'app', type: 'Bot' }]) {
      const f = fake({ user });
      expect(() => run(f)).toThrow(/bot|not a user/i);
      expect(f.mutations()).toEqual([]);
    }
  });

  test('the decision gate refuses before any REST call', () => {
    const cases: Array<[string, OwnerDecision[], string?]> = [
      ['unknown id', [approve], 'PD-9'],
      ['legacy row without id', [{ date: '2026-11-13', text: 'Ship PR 7? → Approve' }]],
      ['rejected answer', [{ ...approve, answer: 'Hold' }]],
      ['no answer', [{ ...approve, answer: 'no' }]],
      ['conditional answer', [{ ...approve, answer: 'yes, but fix the migration first' }]],
      ['unresolved id (empty store)', []],
    ];
    for (const [name, decisions, decision] of cases) {
      const f = fake();
      expect(() => run(f, { decisions, ...(decision ? { decision } : {}) }), name).toThrow(/decision/i);
      expect(f.calls, name).toEqual([]);
    }
    expect(run(fake(), { decisions: [{ ...approve, answer: 'yes' }] }).decision).toBe('PD-3');
  });

  test('#2873 a labeled event not newer than the head arrival on the branch, or by another actor, throws with no comment', () => {
    const stale = fake({ pushedAt: '2026-11-13T10:30:00Z' });
    expect(() => run(stale)).toThrow(/not newer/);
    expect(stale.mutations().some((c) => c.path.endsWith('/comments'))).toBe(false);
    const other = fake({
      events: [{ event: 'labeled', label: { name: 'owner-approved' }, created_at: LABELED_AT, actor: { login: 'someone-else' } }],
    });
    expect(() => run(other)).toThrow(/actor/);
    expect(other.mutations().some((c) => c.path.endsWith('/comments'))).toBe(false);
  });

  test('a head that moves after the label is added removes the label again and throws', () => {
    const f = fake({ heads: [HEAD, MOVED] });
    expect(() => run(f)).toThrow(/head moved/);
    const m = f.mutations().map((c) => `${c.method} ${c.path}`);
    expect(m[m.length - 1]).toBe('DELETE repos/o/r/issues/7/labels/owner-approved');
    expect(m.some((x) => x.endsWith('/comments'))).toBe(false);
  });

  test('a failure after the label POST removes the label and reports a failed removal', () => {
    const stale = fake({ pushedAt: '2026-11-13T10:30:00Z' });
    expect(() => run(stale)).toThrow(/not newer.*label removed/);
    expect(stale.mutations().at(-1)).toEqual({ method: 'DELETE', path: 'repos/o/r/issues/7/labels/owner-approved' });
    const stuck = fake({ pushedAt: '2026-11-13T10:30:00Z', delSeq: [204, 500] });
    expect(() => run(stuck)).toThrow(/not newer.*label NOT removed \(HTTP 500\), remove it manually/);
    const moved = fake({ heads: [HEAD, MOVED], delSeq: [204, 500] });
    expect(() => run(moved)).toThrow(/head moved.*label NOT removed.*manually/);
  });

  test('success posts exactly one comment citing the decision id and head', () => {
    const f = fake();
    run(f);
    const comments = f.mutations().filter((c) => c.path.endsWith('/comments'));
    expect(comments).toHaveLength(1);
    const body = (comments[0].body as { body: string }).body;
    expect(body).toContain('PD-3');
    expect(body).toContain(HEAD);
  });

  test('the owner token never appears in a thrown message or a comment', () => {
    const f = fake({ throwOn: (c) => { if (c.method === 'POST' && c.path.endsWith('/labels')) throw new Error(`gh: bad credentials ${TOKEN}`); } });
    let message = '';
    try { run(f); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('bad credentials');
    expect(message).not.toContain(TOKEN);
    expect(JSON.stringify(f.calls)).not.toContain(TOKEN);
  });

  test('#3565 non-2xx on GET /events page 2 fails and rolls back label instead of trusting stale page-1 event', () => {
    const page1 = [
      { event: 'labeled', label: { name: 'owner-approved' }, created_at: '2026-11-13T10:01:00Z', actor: { login: 'the-owner' } },
      ...Array.from({ length: 99 }, () => ({ event: 'commented', created_at: '2026-11-13T10:02:00Z', actor: { login: 'someone' } })),
    ];
    const base = fake();
    const rest: OwnerApprovalInput['rest'] = (method, path, body) => {
      if (method === 'GET' && path.includes('/events')) {
        if (path.endsWith('&page=1')) return { status: 200, body: page1 };
        return { status: 500, body: { message: 'Server Error' } };
      }
      return base.rest(method, path, body);
    };
    expect(() => run(base, { rest })).toThrow(/events.*page 2.*HTTP 500.*label removed/i);
    expect(base.mutations().map((c) => `${c.method} ${c.path}`)).toEqual([
      'DELETE repos/o/r/issues/7/labels/owner-approved',
      'POST repos/o/r/issues/7/labels',
      'DELETE repos/o/r/issues/7/labels/owner-approved',
    ]);
  });

  test('#3565 non-2xx on GET /pulls fails with HTTP status (before mutation and after POST with rollback)', () => {
    const before = fake();
    const failBefore: OwnerApprovalInput['rest'] = (method, path, body) =>
      method === 'GET' && /^repos\/o\/r\/pulls\/7$/.test(path) ? { status: 503, body: { message: 'Unavailable' } } : before.rest(method, path, body);
    expect(() => run(before, { rest: failBefore })).toThrow(/PR #7.*HTTP 503/);
    expect(before.mutations()).toEqual([]);

    const after = fake();
    let pullReads = 0;
    const failAfter: OwnerApprovalInput['rest'] = (method, path, body) => {
      if (method === 'GET' && /^repos\/o\/r\/pulls\/7$/.test(path) && ++pullReads === 2) {
        return { status: 502, body: { message: 'Bad Gateway' } };
      }
      return after.rest(method, path, body);
    };
    expect(() => run(after, { rest: failAfter })).toThrow(/PR #7.*HTTP 502.*label removed/);
    expect(after.mutations().at(-1)).toEqual({ method: 'DELETE', path: 'repos/o/r/issues/7/labels/owner-approved' });
  });

  test('#3565 non-2xx on GET head arrival fails with HTTP status and rolls back label', () => {
    const f = fake();
    const rest: OwnerApprovalInput['rest'] = (method, path, body) =>
      method === 'GET' && path.startsWith('repos/o/r/activity?') ? { status: 403, body: { message: 'rate limit' } } : f.rest(method, path, body);
    expect(() => run(f, { rest })).toThrow(/head arrival.*HTTP 403.*label removed/i);
    expect(f.mutations().some((c) => c.path.endsWith('/comments'))).toBe(false);
    expect(f.mutations().at(-1)).toEqual({ method: 'DELETE', path: 'repos/o/r/issues/7/labels/owner-approved' });
  });
});
