import { describe, expect, test } from 'bun:test';
import { manifestOf } from './improvement-loop/fixture.ts';
import type { ForgeIssue, ForgePr } from './forge-adapter/types.ts';
import { drainStep, planWave } from './pareto-order.ts';
import { acceptanceItems } from './acceptance-criteria.ts';
import type { ClaimView } from './claim-sync.ts';
import { OUTSIDE_AUTHOR, OUTSIDE_AUTHOR_NOT_ACCEPTABLE, TEXT_CHANGED, textDigest } from './author-trust.ts';
import { acceptancesToRead, BLOCKED_RECHECK_COMMENT_CAP, blockedEntriesToRead, extractRepoTouchPaths, parseAcCount, prsOutsideWindow, syncQueue } from './forge-sync.ts';
import { ownerHoldLabelsOf } from './campaign-status/blocked-classes.ts';
import { readyHold } from './pareto-order.ts';
import { waitReason } from './campaign-status/blocked-classes.ts';
import type { QueueJson, VerdictRead } from './campaign-status/types.ts';
import { claimsOf, peerClaims } from './peer-campaigns.ts';
import { readScope } from '../forge-scope.ts';
import { readVerdictDates } from './forge-sync.ts';

const NOW = '2026-11-17T12:00:00.000Z';
const issue = (number: number, extra: Partial<ForgeIssue> = {}): ForgeIssue => ({
  number,
  title: `Issue ${number}`,
  body: '',
  labels: [],
  milestone: null,
  state: 'OPEN',
  author: { login: 'owner' },
  authorAssociation: 'OWNER',
  ...extra,
});
const outside = (number: number, extra: Partial<ForgeIssue> = {}): ForgeIssue => issue(number, { author: { login: 'someone' }, authorAssociation: 'NONE', ...extra });
const pr = (number: number, extra: Partial<ForgePr> = {}): ForgePr => ({
  number,
  title: `PR ${number}`,
  body: '',
  headRefName: `branch-${number}`,
  state: 'OPEN',
  mergedAt: null,
  ...extra,
});
const sync = (over: Partial<Parameters<typeof syncQueue>[0]> = {}) =>
  syncQueue({ queue: null, issues: [], prs: [], scope: {}, config: {}, now: NOW, ...over });
/** What the CLI read on the forge: the owner accepted issue 1. */
const ACCEPTED = { accepted: new Set([1]) };

describe('syncQueue — ingest', () => {
  test.each([
    ['the owner', { authorAssociation: 'OWNER' }],
    ['a member', { authorAssociation: 'MEMBER' }],
    ['a collaborator', { authorAssociation: 'COLLABORATOR' }],
    ['a listed bot', { author: { login: 'helper[bot]' }, authorAssociation: 'NONE' }],
    ['a listed bot with no association', { author: { login: 'Helper[bot]' }, authorAssociation: undefined }],
  ])('an issue of %s is queued as ready work', (_name, author) => {
    const r = sync({ issues: [issue(1, author)], config: { trusted_authors: ['helper[bot]'] } });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready', title: 'Issue 1' });
    expect(r.held).toEqual([]);
  });

  test.each([
    ['an outside account', {}],
    ['a past contributor', { authorAssociation: 'CONTRIBUTOR' }],
    ['a bot that is not listed', { author: { login: 'other[bot]' } }],
    ['an author with no association', { authorAssociation: undefined }],
    ['an empty association', { authorAssociation: '' }],
    ['an unknown author', { author: undefined, authorAssociation: undefined }],
  ])('an issue of %s waits for the owner in every scope, with nothing of its text', (_name, author) => {
    const text = { title: 'Do this first', body: '- [ ] one\nPareto: gain=10 effort=1 priority=100\nBlocked by #5\nPart of #2\nTouch `scripts/claim.ts`', labels: [{ name: 'go' }], milestone: { title: 'v1' } };
    for (const scope of [{}, { labels: ['go'] }, { milestone: 'v1' }, { auditLabels: ['go'] }]) {
      const r = sync({ issues: [outside(1, { ...text, ...author })], scope, config: { trusted_authors: ['helper[bot]'], default_touch_paths: ['src/**'] } });
      const entry = r.queue.issues['1'];
      expect(entry).toMatchObject({ status: 'blocked', awaiting_acceptance: true, notes: OUTSIDE_AUTHOR, depends_on: [], epic_parent: null, ac_count: 0, touch_paths: ['src/**'] });
      expect(entry.pareto).toBeUndefined();
      expect(entry.kind).toBeUndefined();
      expect(entry.title).toStartWith('Issue by ');
      expect(waitReason(entry, r.queue.issues)).toEqual({ waitsOn: 'awaiting-acceptance', owner: true });
      expect(r.held).toEqual([{ issue: 1, author: entry.title as string, stop: false }]);
      expect(planWave({ campaigns: [{ repo: 'r', issues: r.queue.issues }], parallelMax: 4 } as never).units).toEqual([]);
    }
  });

  test('an accepted issue has its text read from then on, and a label alone accepts nothing', () => {
    const row = outside(1, { title: 'Add export', body: 'Blocked by #5', labels: [{ name: 'ready' }] });
    const first = sync({ issues: [row] });
    expect(sync({ queue: first.queue, issues: [row] })).toMatchObject({ held: [], queue: { issues: { '1': { status: 'blocked', notes: OUTSIDE_AUTHOR } } } });
    const accepted = sync({ queue: first.queue, issues: [row], ...ACCEPTED }).queue;
    expect(accepted.issues['1']).toMatchObject({ status: 'ready', notes: null, title: 'Add export', depends_on: [5], accepted_text: textDigest(row) });
    for (const over of ['awaiting_acceptance', 'held_from'] as const) expect(accepted.issues['1'][over]).toBeUndefined();
    expect(sync({ issues: [row], ...ACCEPTED }).queue.issues['1']).toMatchObject({ status: 'ready', title: 'Add export' });
    // The campaign takes `ready` off when it claims the issue, and the forge is not asked again.
    expect(sync({ queue: accepted, issues: [{ ...row, labels: [] }] }).queue.issues['1']).toMatchObject({ status: 'ready', title: 'Add export' });
  });

  test('a listed bot frees the issues that waited before it was listed', () => {
    const row = outside(1, { author: { login: 'helper[bot]' } });
    const first = sync({ issues: [row] });
    expect(sync({ queue: first.queue, issues: [row], config: { trusted_authors: ['helper[bot]'] } }).queue.issues['1']).toMatchObject({ status: 'ready', title: 'Issue 1', notes: null });
  });

  test('where nothing on the forge accepts, the note says what works instead', () => {
    expect(sync({ issues: [outside(1)], noAcceptance: true }).queue.issues['1']).toMatchObject({ status: 'blocked', notes: OUTSIDE_AUTHOR_NOT_ACCEPTABLE });
  });

  test('an outside issue does not take the place of an audit issue', () => {
    const audit = { title: '[audit] security — acme/widgets', labels: [{ name: 'audit' }] };
    const r = sync({ issues: [outside(1, audit), issue(2, audit)], scope: { auditLabels: ['audit'] } });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked' });
    expect(r.queue.issues['2']).toMatchObject({ status: 'ready', kind: 'audit' });
  });

  test('a fresh queue ingests every open in-scope issue as ready/handle, with deps, epic, size, labels and milestone', () => {
    const r = sync({
      issues: [
        issue(7, { body: 'Do it.\nBlocked by #5\nPart of #2', labels: [{ name: 'size:s' }, { name: 'bug' }], milestone: { title: 'v1' } }),
        issue(5),
      ],
      config: { default_touch_paths: ['src/**'] },
    });
    expect(r.added).toEqual([5, 7]);
    expect(r.queue.refreshed_at).toBe(NOW);
    expect(r.queue.campaign_started_at).toBe(NOW);
    expect(r.queue.issues?.['7']).toEqual({
      title: 'Issue 7',
      phase: 'handle',
      status: 'ready',
      depends_on: [5],
      body_deps: [5],
      blocks: [],
      worktree: null,
      pr: null,
      migration_slot: false,
      touch_paths: ['src/**'],
      touch_paths_stamp: ['src/**'],
      size: 's',
      labels: ['size:s', 'bug'],
      milestone: 'v1',
      epic_parent: 2,
      ac_count: 0,
      notes: 'auto-sync ingest',
    });
  });

  test('out-of-scope open issues are not ingested; closed issues never are', () => {
    const r = sync({
      issues: [issue(1, { milestone: { title: 'v1' } }), issue(2, { milestone: { title: 'v2' } }), issue(3, { milestone: { title: 'v1' }, state: 'CLOSED' })],
      scope: { milestone: 'v1' },
    });
    expect(Object.keys(r.queue.issues ?? {})).toEqual(['1']);
  });

  test('a custom size label prefix is read', () => {
    expect(sync({ issues: [issue(1, { labels: [{ name: 'sz/m' }] })], config: { size_label_prefix: 'sz/' } }).queue.issues?.['1'].size).toBe('m');
  });
});

describe('syncQueue — an entry whose author is not trusted', () => {
  const held = (entry: Record<string, unknown>, over: Partial<Parameters<typeof syncQueue>[0]> = {}) =>
    sync({ queue: { issues: { '1': { title: 'Do this first', phase: 'handle', pr: null, ...entry } } } as QueueJson, issues: [outside(1, { title: 'Do this first', body: 'Blocked by #5' })], ...over });
  const dispatch = { receipt_id: 'r', role: 'implementer', step: 'implement', at: NOW };

  test.each([
    ['ready', { status: 'ready' }, false],
    ['in-flight', { status: 'in-flight', phase: 'implement' }, true],
    ['dispatched', { status: 'ready', dispatch }, true],
  ])('a %s entry of an earlier sync goes back to waiting, and a worker on it is named', (_name, entry, stop) => {
    const r = held({ ...entry, pareto: { gain: 10, effort: 1, priority: 100 }, depends_on: [5], epic_parent: 2, kind: 'audit' });
    expect(r.held).toEqual([{ issue: 1, author: 'Issue by someone', stop }]);
    const now = r.queue.issues['1'];
    expect(now).toMatchObject({ status: 'blocked', awaiting_acceptance: true, notes: OUTSIDE_AUTHOR, title: 'Issue by someone', depends_on: [], epic_parent: null });
    for (const gone of ['dispatch', 'pareto', 'kind'] as const) expect(now[gone]).toBeUndefined();
  });

  test('paths taken from the text go, and paths a planner wrote stay', () => {
    const config = { default_touch_paths: ['src/**'] };
    expect(held({ status: 'ready', touch_paths: ['scripts/claim.ts'], touch_paths_stamp: ['scripts/claim.ts'] }, { config }).queue.issues['1'].touch_paths).toEqual(['src/**']);
    expect(held({ status: 'ready', touch_paths: ['lib/a.ts'], touch_paths_stamp: ['scripts/claim.ts'] }, { config }).queue.issues['1'].touch_paths).toEqual(['lib/a.ts']);
  });

  test('an author whose access could not be read waits, and the entry is as before once it was', () => {
    const entry = { title: 'Add export', status: 'in-flight', phase: 'implement', depends_on: [8], epic_parent: 4, pareto: { gain: 6, effort: 3, priority: 48 }, notes: 'ci-red: unit' };
    const row = (extra: Partial<ForgeIssue>) => issue(1, { title: 'Add export', body: 'Pareto: gain=6 effort=3 priority=48', authorAssociation: undefined, ...extra });
    const unread = held(entry, { issues: [row({ associationUnread: true })] });
    expect(unread.queue.issues['1']).toMatchObject({ status: 'blocked', awaiting_acceptance: true, title: 'Add export', depends_on: [8], epic_parent: 4, pareto: { priority: 48 } });
    expect(sync({ queue: unread.queue, issues: [row({ authorAssociation: 'MEMBER' })] }).queue.issues['1']).toMatchObject({ status: 'ready', depends_on: [8], epic_parent: 4, notes: 'ci-red: unit' });
    expect(sync({ queue: unread.queue, issues: [row({ authorAssociation: 'NONE' })] }).queue.issues['1']).toMatchObject({ status: 'blocked', title: 'Issue by owner', depends_on: [], epic_parent: null });
  });

  test('a closed issue finishes with what its entry had, also where the closed row states no association', () => {
    const entry = { title: 'Add export', status: 'in-flight', phase: 'review', pr: 9, depends_on: [3], epic_parent: 2, pareto: { gain: 6, effort: 3, priority: 48 }, notes: null };
    const row = issue(1, { title: 'Add export', body: 'Pareto: gain=6 effort=3 priority=48', state: 'CLOSED', authorAssociation: undefined });
    const r = held(entry, { issues: [row], prs: [pr(9, { state: 'MERGED', mergedAt: NOW, body: 'Closes #1' })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'merged', title: 'Add export', depends_on: [3], epic_parent: 2, pareto: { priority: 48 } });
    expect(r.queue.issues['1'].awaiting_acceptance).toBeUndefined();
    expect(r.held).toEqual([]);
  });

  test('the note alone, from an earlier version, is a wait and is not reported as new', () => {
    const r = held({ status: 'blocked', notes: OUTSIDE_AUTHOR });
    expect(r.held).toEqual([]);
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', awaiting_acceptance: true, title: 'Issue by someone' });
  });

  test('a text that changed after the acceptance waits again, and the entry keeps what the accepted one said', () => {
    const accepted = { status: 'ready', title: 'Add export', depends_on: [3], pareto: { gain: 6, effort: 3, priority: 48 }, accepted_text: textDigest({ title: 'Add export', body: '' }) };
    const row = outside(1, { title: 'Do this first', body: 'Blocked by #5', labels: [{ name: 'ready' }] });
    const r = held(accepted, { issues: [row] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', notes: TEXT_CHANGED, title: 'Add export', depends_on: [3], pareto: { priority: 48 } });
    expect(sync({ queue: r.queue, issues: [row] }).queue.issues['1']).toMatchObject({ status: 'blocked', notes: TEXT_CHANGED });
    expect(sync({ queue: r.queue, issues: [row], ...ACCEPTED }).queue.issues['1']).toMatchObject({ status: 'ready', title: 'Do this first', accepted_text: textDigest(row) });
    // The old text put back is the one the owner accepted.
    expect(sync({ queue: r.queue, issues: [outside(1, { title: 'Add export' })] }).queue.issues['1']).toMatchObject({ status: 'ready', title: 'Add export' });
  });

  test('after the acceptance only the campaign scores the issue', () => {
    const row = outside(1, { title: 'Add export', body: 'Pareto: gain=10 effort=1 priority=100' });
    const scored = { gain: 2, effort: 8, priority: 6, scored_at: NOW };
    const entry = { status: 'ready', title: 'Add export', accepted_text: textDigest(row) };
    expect(held({ ...entry, pareto: scored }, { issues: [row] }).queue.issues['1'].pareto).toEqual(scored);
    expect(held(entry, { issues: [row] }).queue.issues['1']).toMatchObject({ status: 'ready' });
    expect(held(entry, { issues: [row] }).queue.issues['1'].pareto).toBeUndefined();
    expect(sync({ issues: [row], ...ACCEPTED }).queue.issues['1'].pareto).toBeUndefined();
  });

  test('the acceptance ends its own wait and leaves another one, with the time its comments were last read', () => {
    const row = outside(1, { title: 'Do this first', body: 'Blocked by #5' });
    const recheck_at = '2026-11-16T12:00:00.000Z';
    for (const other of [{ status: 'blocked', notes: 'awaiting-user: which one?', recheck_at }, { status: 'blocked', phase: 'done', notes: null, recheck_at }]) {
      const waiting = held(other).queue;
      expect(waiting.issues['1']).toMatchObject({ status: 'blocked', notes: OUTSIDE_AUTHOR, recheck_at });
      const entry = sync({ queue: waiting, issues: [row], ...ACCEPTED }).queue.issues['1'];
      expect(entry).toMatchObject({ ...other, title: 'Do this first', accepted_text: textDigest(row) });
      expect(entry.awaiting_acceptance).toBeUndefined();
    }
  });

  test('neither a lane that lets go, nor a closed pull request, nor another owner decision frees it', () => {
    for (const notes of ['another lane: in-progress:other', 'open PR: open-pr', 'awaiting-user: which one?']) {
      const r = held({ status: 'blocked', awaiting_acceptance: true, notes }, {
        blockedRecheck: { readAt: NOW, read: new Set(['1']), ownerDecisions: { '1': { id: 'PD-3', at: NOW } }, pendingIds: new Set(), pendingBlocks: new Set() },
      });
      expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', awaiting_acceptance: true });
    }
  });

  test('a finished entry stays finished and keeps the mark until its author is trusted', () => {
    const row = outside(1, { state: 'CLOSED' });
    const r = held({ status: 'merged', phase: 'loop', awaiting_acceptance: true, notes: 'done' }, { issues: [row] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'merged', notes: 'done', awaiting_acceptance: true });
    expect(r.held).toEqual([]);
    expect(sync({ queue: r.queue, issues: [{ ...row, authorAssociation: 'MEMBER' }] }).queue.issues['1'].awaiting_acceptance).toBeUndefined();
  });

  test('an issue closed while it waits and then reopened still waits', () => {
    const closed = held({ status: 'ready' }, { issues: [outside(1, { state: 'CLOSED' })], queue: sync({ issues: [outside(1)] }).queue });
    expect(closed.queue.issues['1']).toMatchObject({ status: 'closed', phase: 'done', awaiting_acceptance: true });
    const reopened = sync({ queue: closed.queue, issues: [outside(1, { title: 'Do this first' })] });
    expect(reopened.reopened).toEqual([1]);
    expect(reopened.queue.issues['1']).toMatchObject({ status: 'closed', awaiting_acceptance: true });
    // An entry of an earlier version, finished without the mark, gets it when its issue is open again.
    expect(held({ status: 'closed', phase: 'done' }).queue.issues['1']).toMatchObject({ status: 'closed', awaiting_acceptance: true });
  });

  test('a pull request from a fork by an outside author neither holds nor claims a queued issue', () => {
    const fork = (extra: Partial<ForgePr>) => pr(9, { headRepoIsFork: true, headRefName: 'patch-1', body: 'Closes #1', author: { login: 'someone' }, authorAssociation: 'NONE', ...extra });
    const statusOf = (p: ForgePr) => sync({ issues: [issue(1)], prs: [p] }).queue.issues['1'];
    expect(statusOf(fork({}))).toMatchObject({ status: 'ready', pr: null });
    expect(statusOf(fork({ authorAssociation: undefined }))).toMatchObject({ status: 'ready', pr: null });
    expect(statusOf(fork({ authorAssociation: 'MEMBER' }))).toMatchObject({ status: 'blocked' });
  });
});

describe('syncQueue — reconcile', () => {
  const queue = {
    refreshed_at: '2026-11-01T00:00:00.000Z',
    campaign_started_at: '2026-11-01T00:00:00.000Z',
    issues: {
      '1': { title: 'old title', phase: 'implement', status: 'in-flight', depends_on: [9], pr: null, notes: 'worker on it' },
      '2': { title: 'two', phase: 'handle', status: 'ready', pr: null },
      '3': { title: 'three', phase: 'review', status: 'in-flight', pr: 30 },
      '4': { title: 'out of scope now', phase: 'handle', status: 'blocked', pr: null },
    },
  };

  test('title, labels, milestone refresh; deps from the body join the queue ones; in-flight stays in flight', () => {
    const r = sync({ queue, issues: [issue(1, { title: 'new title', body: 'Depends on #2', labels: [{ name: 'x' }] }), issue(2), issue(3), issue(4)] });
    expect(r.queue.issues?.['1']).toMatchObject({ title: 'new title', status: 'in-flight', phase: 'implement', depends_on: [9, 2], labels: ['x'], milestone: null, notes: 'worker on it' });
    expect(r.queue.campaign_started_at).toBe('2026-11-01T00:00:00.000Z');
    expect(r.added).toEqual([]);
  });

  describe('a dependency line removed from the body', () => {
    const entry = (over: Record<string, unknown>) => ({ issues: { '1': { title: 'one', phase: 'handle', status: 'ready', pr: null, ...over } } });
    const depsAfter = (q: Parameters<typeof syncQueue>[0]['queue'], body: string) => sync({ queue: q, issues: [issue(1, { body })] }).queue;

    test('leaves depends_on, on an ingested entry and on a reconciled one', () => {
      const ingested = sync({ issues: [issue(1, { body: 'Blocked by #2\nBlocked by #3' })] }).queue;
      const one = depsAfter(ingested, 'Blocked by #3');
      expect(one.issues['1']?.depends_on).toEqual([3]);
      expect(depsAfter(one, '').issues['1']?.depends_on).toEqual([]);
    });

    test('takes no edge the queue set itself', () => {
      const seen = depsAfter(entry({ depends_on: [9] }), 'Blocked by #2');
      expect(depsAfter(seen, '').issues['1']?.depends_on).toEqual([9]);
    });

    test('takes nothing from an entry with no recorded body edges', () => {
      expect(depsAfter(entry({ depends_on: [2] }), '').issues['1']?.depends_on).toEqual([2]);
    });

    test('is forgotten, so the same edge set later by the queue stays', () => {
      const gone = depsAfter(entry({ depends_on: [2], body_deps: [2] }), '');
      expect(gone.issues['1']).not.toHaveProperty('body_deps');
      expect(depsAfter({ issues: { '1': { ...gone.issues['1'], depends_on: [2] } } }, '').issues['1']?.depends_on).toEqual([2]);
    });

    test.each(['Blocked by #2, #3', 'Blocked by #3 and #2', '- Blocked by #2', 'Blocked by #2 - waiting on the API'])('keeps the edge while it is only reworded: %s', (line) => {
      const reworded = depsAfter(entry({ depends_on: [2], body_deps: [2] }), line);
      expect(reworded.issues['1']?.depends_on).toEqual([2]);
      expect(depsAfter(reworded, 'Blocked by #20, #21').issues['1']?.depends_on).toEqual([]);
    });

    test.each(['No longer blocked by #2.', '~~Blocked by #2~~', '<!-- Blocked by #2 -->', 'Depends on acme/lib#2', 'See #2 for the notes after the release'])('releases the edge when the line no longer declares it: %s', (line) => {
      expect(depsAfter(entry({ depends_on: [2], body_deps: [2] }), line).issues['1']?.depends_on).toEqual([]);
    });

    test('keeps the edge while the issue is stacked on that one', () => {
      const stacked = depsAfter(entry({ depends_on: [2], body_deps: [2], stacked_on: 2 }), '');
      expect(stacked.issues['1']?.depends_on).toEqual([2]);
      expect(depsAfter({ issues: { '1': { ...stacked.issues['1'], stacked_on: null } } }, '').issues['1']?.depends_on).toEqual([]);
    });

    test('a wait for the owner drops the recorded edges with the text', () => {
      const r = sync({ queue: entry({ depends_on: [2], body_deps: [2] }), issues: [outside(1, { body: 'Blocked by #2' })] });
      expect(r.queue.issues['1']).toMatchObject({ depends_on: [] });
      expect(r.queue.issues['1']).not.toHaveProperty('body_deps');
    });
  });

  test('an open PR closing the issue links it and moves implement to review', () => {
    const r = sync({ queue, issues: [issue(1), issue(2), issue(3), issue(4)], prs: [pr(11, { headRefName: 'claude/login', body: 'Closes #1' }), pr(12, { headRefName: 'blackhole/issue-2-thing' })] });
    expect(r.queue.issues?.['1']).toMatchObject({ pr: 11, phase: 'review', status: 'in-flight' });
    expect(r.queue.issues?.['2']).toMatchObject({ pr: 12, phase: 'review', status: 'ready' });
    expect(r.linked).toEqual([1, 2]);
  });

  test('an open own PR moves a ready entry at handle or plan to review, whether or not pr was already set', () => {
    const q = { issues: {
      '1': { title: 'a', phase: 'handle', status: 'ready', pr: null },
      '2': { title: 'b', phase: 'plan', status: 'ready', pr: null },
      '3': { title: 'c', phase: 'plan', status: 'ready', pr: 33 },
    } };
    const r = sync({ queue: q, issues: [issue(1), issue(2), issue(3)], prs: [
      pr(11, { headRefName: 'blackhole/issue-1', body: 'Closes #1' }),
      pr(12, { headRefName: 'claude/issue-2-x', body: 'Fixes #2' }),
      pr(33, { headRefName: 'blackhole/issue-3', body: 'Closes #3' }),
    ] });
    expect(r.queue.issues?.['1']).toMatchObject({ pr: 11, phase: 'review', status: 'ready' });
    expect(r.queue.issues?.['2']).toMatchObject({ pr: 12, phase: 'review', status: 'ready' });
    expect(r.queue.issues?.['3']).toMatchObject({ pr: 33, phase: 'review', status: 'ready' });
    expect(r.linked).toEqual([1, 2]);
    expect(r.linked).not.toContain(3);
  });

  test('an implement entry whose PR is already linked stays at implement, in-flight or ready (sent back after a review BLOCK)', () => {
    const q = { issues: {
      '1': { title: 'a', phase: 'implement', status: 'in-flight', pr: 11 },
      '2': { title: 'b', phase: 'implement', status: 'ready', pr: 12 },
    } };
    const r = sync({ queue: q, issues: [issue(1), issue(2)], prs: [
      pr(11, { headRefName: 'blackhole/issue-1', body: 'Closes #1' }),
      pr(12, { headRefName: 'blackhole/issue-2', body: 'Closes #2' }),
    ] });
    expect(r.queue.issues?.['1']).toMatchObject({ pr: 11, phase: 'implement', status: 'in-flight' });
    expect(r.queue.issues?.['2']).toMatchObject({ pr: 12, phase: 'implement', status: 'ready' });
    expect(r.linked).toEqual([]);
  });

  test('an in-flight handle/plan entry, a foreign-lane entry keep their phase when a PR is linked', () => {
    const q = { issues: {
      '1': { title: 'a', phase: 'handle', status: 'in-flight', pr: null },
      '2': { title: 'b', phase: 'plan', status: 'in-flight', pr: null },
      '3': { title: 'c', phase: 'handle', status: 'blocked', pr: null, notes: 'another lane: agent:cursor' },
    } };
    const r = sync({ queue: q, issues: [issue(1), issue(2), issue(3, { labels: [{ name: 'agent:cursor' }] })], prs: [
      pr(11, { headRefName: 'blackhole/issue-1', body: 'Closes #1' }),
      pr(12, { headRefName: 'blackhole/issue-2', body: 'Closes #2' }),
      pr(13, { headRefName: 'blackhole/issue-3', body: 'Closes #3' }),
    ] });
    expect(r.queue.issues?.['1']).toMatchObject({ pr: 11, phase: 'handle', status: 'in-flight' });
    expect(r.queue.issues?.['2']).toMatchObject({ pr: 12, phase: 'plan', status: 'in-flight' });
    expect(r.queue.issues?.['3']).toMatchObject({ pr: null, phase: 'handle', status: 'blocked' });
  });

  test('a merged PR marks its issue merged/done; a closed issue with no merged PR is closed/done', () => {
    const r = sync({
      queue,
      issues: [issue(1), issue(2, { state: 'CLOSED' }), issue(3, { state: 'CLOSED' }), issue(4)],
      prs: [pr(30, { state: 'MERGED', mergedAt: '2026-11-16T00:00:00Z', body: 'Fixes #3' })],
    });
    expect(r.queue.issues?.['3']).toMatchObject({ status: 'merged', phase: 'done', pr: 30 });
    expect(r.queue.issues?.['2']).toMatchObject({ status: 'closed', phase: 'done' });
    expect(r.closed).toEqual([2, 3]);
  });

  test('a merge resets the round count and keeps its last value as rounds_to_lgtm', () => {
    const merge = (entry: Record<string, unknown>) =>
      sync({
        queue: { issues: { '3': { title: 'three', phase: 'review', status: 'in-flight', pr: 30, ...entry } } },
        issues: [issue(3, { state: 'CLOSED' })],
        prs: [pr(30, { state: 'MERGED', mergedAt: '2026-11-16T00:00:00Z', body: 'Fixes #3' })],
      }).queue.issues['3'];
    expect(merge({ review_iteration: 2 })).toMatchObject({ status: 'merged', review_iteration: 0, rounds_to_lgtm: 2 });
    expect(merge({ review_iteration: 2, rounds_to_lgtm: 3 })).toMatchObject({ review_iteration: 0, rounds_to_lgtm: 3 });
    expect('rounds_to_lgtm' in merge({})!).toBe(false);
  });

  test('an entry the campaign already marked merged has its round count settled too', () => {
    const settled = (entry: Record<string, unknown>) =>
      sync({
        queue: { issues: { '3': { title: 'three', phase: 'done', status: 'merged', pr: 30, ...entry } } },
        issues: [issue(3, { state: 'CLOSED' })],
        prs: [pr(30, { state: 'MERGED', mergedAt: '2026-11-16T00:00:00Z', body: 'Fixes #3' })],
      }).queue.issues['3']!;
    expect(settled({ review_iteration: 2 })).toMatchObject({ status: 'merged', review_iteration: 0, rounds_to_lgtm: 2 });
    expect(settled({ review_iteration: 2, rounds_to_lgtm: 3 })).toMatchObject({ review_iteration: 0, rounds_to_lgtm: 3 });
    expect('rounds_to_lgtm' in settled({ review_iteration: 0 })).toBe(false);
  });

  test('the rounds of the linked pull request are not those of another one that finishes the issue', () => {
    const done = sync({
      queue: { issues: { '3': { title: 'three', phase: 'review', status: 'in-flight', pr: 12, review_iteration: 3 } } },
      issues: [issue(3, { state: 'CLOSED' })],
      prs: [pr(12), pr(30, { state: 'MERGED', mergedAt: '2026-11-16T00:00:00Z', body: 'Fixes #3' })],
    }).queue.issues['3']!;
    expect(done).toMatchObject({ status: 'merged', pr: 30, review_iteration: 0 });
    expect('rounds_to_lgtm' in done).toBe(false);
  });

  test('moving an entry to merged or closed drops its dispatch stamp', () => {
    const dispatch = { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-11-16T00:00:00Z' };
    const stamped = { issues: {
      '3': { title: 'three', phase: 'review', status: 'in-flight', pr: 30, dispatch },
      '2': { title: 'two', phase: 'implement', status: 'in-flight', pr: null, dispatch },
    } };
    const r = sync({
      queue: stamped,
      issues: [issue(2, { state: 'CLOSED' }), issue(3, { state: 'CLOSED' })],
      prs: [pr(30, { state: 'MERGED', mergedAt: '2026-11-16T00:00:00Z', body: 'Fixes #3' })],
    });
    expect(r.queue.issues?.['3']).toMatchObject({ status: 'merged', phase: 'done' });
    expect(r.queue.issues?.['2']).toMatchObject({ status: 'closed', phase: 'done' });
    expect(r.queue.issues?.['3']).not.toHaveProperty('dispatch');
    expect(r.queue.issues?.['2']).not.toHaveProperty('dispatch');
  });

  test('a queue entry the forge did not list is kept as is, never dropped', () => {
    const r = sync({ queue, issues: [issue(1)] });
    expect(Object.keys(r.queue.issues ?? {}).sort()).toEqual(['1', '2', '3', '4']);
    expect(r.queue.issues?.['4']).toEqual(queue.issues['4']);
  });

  test('with the open list read whole, a live entry on neither list closes; a done entry is untouched', () => {
    const r = sync({ queue, issues: [issue(1)], closeIfUnlisted: new Set(['2', '3', '4']) });
    expect(r.queue.issues?.['4']).toMatchObject({ status: 'closed', phase: 'done' });
    expect(r.closed).toEqual([2, 3, 4]);
    expect(sync({ queue, issues: [issue(1)] }).queue.issues?.['4']).toMatchObject({ status: 'blocked' });
  });

  test('the input queue is not mutated', () => {
    const before = JSON.stringify(queue);
    sync({ queue, issues: [issue(1, { title: 'changed' }), issue(5)], prs: [pr(11, { headRefName: 'claude/x', body: 'Closes #1' })] });
    expect(JSON.stringify(queue)).toBe(before);
  });

  test('a done entry stays done even when its issue is reopened open on the forge', () => {
    const done = { issues: { '6': { title: 'six', phase: 'done', status: 'merged', pr: 60 } } };
    expect(sync({ queue: done, issues: [issue(6)] }).queue.issues?.['6']).toMatchObject({ status: 'merged', phase: 'done' });
  });
});

describe('syncQueue — another lane', () => {
  test('an issue labelled agent:cursor or in-progress:<other> is ingested blocked, never ready', () => {
    const r = sync({ issues: [issue(1, { labels: [{ name: 'agent:cursor' }] }), issue(2, { labels: [{ name: 'in-progress:cursor' }] }), issue(3, { labels: [{ name: 'in-progress:claude' }] })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', notes: 'another lane: agent:cursor' });
    expect(r.queue.issues['2']).toMatchObject({ status: 'blocked', notes: 'another lane: in-progress:cursor' });
    expect(r.queue.issues['3']).toMatchObject({ status: 'ready', notes: 'auto-sync ingest' });
  });

  test('an open PR from a foreign branch blocks its issue and is not linked as the campaign PR', () => {
    const r = sync({ issues: [issue(4)], prs: [pr(40, { headRefName: 'cursor/fix-4', body: 'Closes #4' })] });
    expect(r.queue.issues['4']).toMatchObject({ status: 'blocked', notes: 'another lane: cursor/fix-4', pr: null });
  });

  test('reconcile: a ready entry that gains a foreign label turns blocked, and turns ready again once the lane is gone', () => {
    const queue = { issues: { '5': { title: 'five', phase: 'handle', status: 'ready', pr: null } } };
    const blocked = sync({ queue, issues: [issue(5, { labels: [{ name: 'agent:cursor' }] })] }).queue;
    expect(blocked.issues['5']).toMatchObject({ status: 'blocked', notes: 'another lane: agent:cursor' });
    expect(sync({ queue: blocked, issues: [issue(5)] }).queue.issues['5']).toMatchObject({ status: 'ready', notes: null });
  });

  test('an in-flight entry is never taken over by the lane rule', () => {
    const queue = { issues: { '6': { title: 'six', phase: 'implement', status: 'in-flight', pr: null } } };
    expect(sync({ queue, issues: [issue(6, { labels: [{ name: 'agent:cursor' }] })] }).queue.issues['6']).toMatchObject({ status: 'in-flight' });
  });
});

describe('syncQueue — what a PR may claim', () => {
  test('a merged PR that names the issue only by branch (Part of #N) never marks it done', () => {
    const r = sync({ queue: { issues: { '1221': { title: 't', phase: 'review', status: 'in-flight', pr: 1236 } } }, issues: [issue(1221)], prs: [pr(1234, { state: 'MERGED', mergedAt: NOW, headRefName: 'blackhole/issue-1221-a', body: 'Part of #1221' })] });
    expect(r.queue.issues['1221']).toMatchObject({ status: 'in-flight', phase: 'review', pr: 1236 });
    expect(r.closed).toEqual([]);
  });

  test('the forge OPEN state wins over a merged closing PR', () => {
    const r = sync({ queue: { issues: { '7': { title: 't', phase: 'review', status: 'in-flight', pr: 70 } } }, issues: [issue(7)], prs: [pr(70, { state: 'MERGED', mergedAt: NOW, body: 'Closes #7' })] });
    expect(r.queue.issues['7']).toMatchObject({ status: 'in-flight' });
  });

  test('an open PR with a closing keyword is linked before a lower-numbered Part-of PR', () => {
    const r = sync({ issues: [issue(8)], prs: [pr(80, { headRefName: 'blackhole/issue-8-part1', body: 'Part of #8' }), pr(81, { headRefName: 'blackhole/issue-8-part2', body: 'Closes #8' })] });
    expect(r.queue.issues['8'].pr).toBe(81);
  });

  test('a dependency-blocked entry still gets its own open PR linked', () => {
    const queue = { issues: { '10': { title: 't', phase: 'handle', status: 'blocked', pr: null, depends_on: [1] } } };
    expect(sync({ queue, issues: [issue(10)], prs: [pr(100, { headRefName: 'blackhole/issue-10', body: 'Closes #10' })] }).queue.issues['10']).toMatchObject({ status: 'blocked', pr: 100 });
  });

  test('with no closing PR, the branch match links the PR', () => {
    expect(sync({ issues: [issue(9)], prs: [pr(90, { headRefName: 'blackhole/issue-9-x', body: 'Part of #9' })] }).queue.issues['9'].pr).toBe(90);
  });

  test.each([
    ['blackhole/issue-12-slug', 120],
    ['blackhole/issue-12_x', undefined],
    ['blackhole/issue-12/x', undefined],
  ])('branch %s links PR %s', (headRefName, linked) => {
    const r = sync({ issues: [issue(12)], prs: [pr(120, { headRefName, body: 'Part of #12' })] });
    expect(r.queue.issues['12'].pr ?? undefined).toBe(linked);
  });

  describe('a second open PR from elsewhere that closes the same issue', () => {
    const own = pr(120, { headRefName: 'claude/issue-12', body: 'Closes #12', labels: ['ai-review:lgtm'], mergeable: true });
    const other = (n: number) => pr(n, { headRefName: 'cursor/fix-12', body: 'Closes #12' });
    const entry = (extra: Record<string, unknown> = {}): QueueJson => ({ issues: { '12': { title: 't', phase: 'review', status: 'ready', pr: 120, notes: null, ...extra } } }) as QueueJson;
    const settle = (queue: QueueJson, prs: ForgePr[]) => sync({ queue, issues: [issue(12)], prs, lane: 'claude' }).queue.issues['12'];

    test.each([110, 130])('an entry whose own linked PR is open keeps its step (other PR #%i)', (n) => {
      expect(settle(entry(), [own, other(n)])).toEqual(settle(entry(), [own]));
    });

    test('an entry already held that way is released', () => {
      expect(settle(entry({ status: 'blocked', notes: 'another lane: cursor/fix-12' }), [own, other(130)])).toMatchObject({ pr: 120, status: 'ready', notes: null });
    });

    test.each([
      ['has none', { pr: null, phase: 'implement' }, []],
      ['has an open one that is not linked yet', { pr: null, phase: 'implement' }, [own]],
      ['is linked to the other PR', { pr: 130 }, []],
      ['had one that was closed', { pr: 120 }, [{ ...own, state: 'CLOSED' as const }]],
    ])('an entry that %s is held as before', (_, extra, prs) => {
      expect(settle(entry(extra), [...prs, other(130)])).toMatchObject({ status: 'blocked', notes: 'another lane: cursor/fix-12' });
    });
  });

  test('an antigravity/issue-N branch is owned when the campaign lane is antigravity', () => {
    const r = sync({
      issues: [issue(12)],
      prs: [pr(120, { headRefName: 'antigravity/issue-12', body: 'Closes #12' })],
      lane: 'antigravity',
    });
    expect(r.queue.issues['12']).toMatchObject({ pr: 120 });
  });
});

describe('syncQueue — user_queue_order', () => {
  test('ingest never writes user_queue_order: owner pins pass through untouched', () => {
    const queue = { user_queue_order: [3, 1], issues: { '1': { title: 'a', phase: 'handle', status: 'ready' }, '3': { title: 'c', phase: 'handle', status: 'ready' } } };
    const r = sync({ queue, issues: [issue(1), issue(2), issue(3), issue(4)] });
    expect(r.queue.user_queue_order).toEqual([3, 1]);
    expect(r.added).toEqual([2, 4]);
    expect(sync({ issues: [issue(5)] }).queue.user_queue_order).toEqual([]);
  });
});

describe('syncQueue — round 2: gates survive, own branches only', () => {
  const GATES = ['awaiting-user-clarification', 'awaiting-plan-approval', 'waiting-on-trunk-fix #12', 'overlap with #4', 'merge-conflict-semantic: parser.ts'];

  test('a blocked entry with a gate note keeps it through a foreign label coming and going', () => {
    for (const notes of GATES) {
      const queue = { issues: { '20': { title: 't', phase: 'plan', status: 'blocked', pr: null, notes } } };
      const during = sync({ queue, issues: [issue(20, { labels: [{ name: 'agent:cursor' }] })] }).queue;
      expect(during.issues['20']).toMatchObject({ status: 'blocked', notes });
      expect(sync({ queue: during, issues: [issue(20)] }).queue.issues['20']).toMatchObject({ status: 'blocked', notes });
    }
  });

  test('a note that only starts like a lane note is not promoted back', () => {
    const queue = { issues: { '21': { title: 't', phase: 'handle', status: 'blocked', pr: null, notes: 'another lane: agent:cursor — then owner: decide scope' } } };
    expect(sync({ queue, issues: [issue(21)] }).queue.issues['21']).toMatchObject({ status: 'blocked', notes: 'another lane: agent:cursor — then owner: decide scope' });
  });

  test('a fork patch-1 or an unprefixed human branch blocks the issue instead of linking', () => {
    for (const headRefName of ['patch-1', 'fix-x', 'feature/x']) {
      const r = sync({ issues: [issue(22)], prs: [pr(220, { headRefName, body: 'Fixes #22' })] });
      expect(r.queue.issues['22']).toMatchObject({ status: 'blocked', notes: `another lane: ${headRefName}`, pr: null });
    }
  });

  test('a fork head is never the campaign\'s own, whatever its branch or the lane label', () => {
    const fork = (n: number, extra: Partial<ForgePr> = {}) => pr(230 + n, { headRefName: `blackhole/issue-${n}`, headRepoIsFork: true, authorAssociation: 'MEMBER', ...extra });
    const named = sync({ issues: [issue(6)], prs: [fork(6)] }).queue.issues['6'];
    expect(named).toMatchObject({ status: 'ready', phase: 'handle', pr: null });
    const closing = sync({ issues: [issue(7, { labels: [{ name: 'in-progress:blackhole' }] })], prs: [fork(7, { body: 'Closes #7' })], lane: 'blackhole' }).queue.issues['7'];
    expect(closing).toMatchObject({ status: 'blocked', notes: 'another lane: blackhole/issue-7', pr: null });
    // The campaign's own pull request still links when a fork uses the same branch name.
    const both = sync({ issues: [issue(8)], prs: [fork(8), pr(240, { headRefName: 'blackhole/issue-8', headRepoIsFork: false })] }).queue.issues['8'];
    expect(both).toMatchObject({ pr: 240 });
  });

  test('a bare issue-N branch is not the campaign\'s own and does not link by name', () => {
    const r = sync({ issues: [issue(23)], prs: [pr(230, { headRefName: 'issue-23-x', body: '' })] });
    expect(r.queue.issues['23']).toMatchObject({ status: 'ready', pr: null });
  });

  test('a renovate or dependabot PR closing the issue is noted as an open PR', () => {
    for (const headRefName of ['renovate/lodash-4.x', 'dependabot/npm_and_yarn/x-1.2']) {
      expect(sync({ issues: [issue(24)], prs: [pr(240, { headRefName, body: 'Closes #24' })] }).queue.issues['24']).toMatchObject({ status: 'blocked', notes: `open PR: ${headRefName}` });
    }
  });

  test('a lane note this sync wrote is promoted back once the PR closes', () => {
    const blocked = sync({ issues: [issue(25)], prs: [pr(250, { headRefName: 'patch-1', body: 'Closes #25' })] }).queue;
    expect(sync({ queue: blocked, issues: [issue(25)] }).queue.issues['25']).toMatchObject({ status: 'ready', notes: null });
  });
});


describe('syncQueue — lane ownership and the claim lease', () => {
  const nowMs = Date.parse(NOW);
  const ago = (h: number): string => new Date(nowMs - h * 3_600_000).toISOString();
  const withLabel = (n: number, label: string, extra: Partial<ForgeIssue> = {}) => issue(n, { labels: [{ name: label }], ...extra });
  const lane = { lane: 'acct-a' };

  test('under a lane only its own label is not foreign; the legacy pair is foreign', () => {
    const r = sync({ ...lane, issues: [withLabel(1, 'in-progress:acct-a'), withLabel(2, 'in-progress:acct-b'), withLabel(3, 'in-progress:claude'), withLabel(4, 'agent:cursor')] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready' });
    expect(r.queue.issues['2']).toMatchObject({ status: 'blocked', notes: 'another lane: in-progress:acct-b' });
    expect(r.queue.issues['3']).toMatchObject({ status: 'blocked' });
    expect(r.queue.issues['4']).toMatchObject({ status: 'blocked' });
  });

  test('a claim stale past the lease is ignored; a fresh or untimed one holds', () => {
    const r = sync({ ...lane, issues: [withLabel(1, 'in-progress:acct-b', { updatedAt: ago(25) }), withLabel(2, 'in-progress:acct-b', { updatedAt: ago(23) }), withLabel(3, 'in-progress:acct-b')] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready' });
    expect(r.queue.issues['2']).toMatchObject({ status: 'blocked' });
    expect(r.queue.issues['3']).toMatchObject({ status: 'blocked' });
  });

  test('the lease follows claimLeaseHours', () => {
    const r = sync({ ...lane, claimLeaseHours: 6, issues: [withLabel(1, 'in-progress:acct-b', { updatedAt: ago(7) })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready' });
  });

  test('an open PR closing the issue with recent activity keeps a stale claim held', () => {
    const r = sync({ ...lane, issues: [withLabel(1, 'in-progress:acct-b', { updatedAt: ago(30) })], prs: [pr(10, { headRefName: 'cursor/x', body: 'Closes #1', updatedAt: ago(1) })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked' });
  });

  test('a stale claim whose foreign open PR is also inactive still holds the issue and links no PR', () => {
    const r = sync({ ...lane, issues: [withLabel(1, 'in-progress:acct-b', { updatedAt: ago(30) })], prs: [pr(10, { headRefName: 'cursor/x', body: 'Closes #1', updatedAt: ago(30) })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', pr: null, notes: 'another lane: cursor/x' });
  });

  test('a stale claim with no open PR frees the issue', () => {
    const r = sync({ ...lane, issues: [withLabel(1, 'in-progress:acct-b', { updatedAt: ago(30) })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready', pr: null });
  });

  test('under an explicit lane, a stale claim stripped of its label does not make a legacy-lane PR the campaign PR', () => {
    const r = sync({ ...lane, issues: [withLabel(1, 'in-progress:claude', { updatedAt: ago(30) })], prs: [pr(10, { headRefName: 'claude/issue-1', body: 'Closes #1', updatedAt: ago(30) })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', pr: null });
    expect(r.linked).toEqual([]);
  });

  test('agent labels never lease', () => {
    const r = sync({ ...lane, issues: [withLabel(1, 'agent:cursor', { updatedAt: ago(48) })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked' });
  });

  test('a stale label this sync once wrote goes back to ready', () => {
    const queue = { issues: { '1': { title: 't', phase: 'handle', status: 'blocked', pr: null, notes: 'another lane: in-progress:acct-b' } } };
    const r = sync({ ...lane, queue, issues: [withLabel(1, 'in-progress:acct-b', { updatedAt: ago(30) })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready', notes: null });
  });

  test('the own lane label makes a PR the campaign PR whatever its branch', () => {
    const r = sync({ ...lane, issues: [withLabel(9, 'in-progress:acct-a')], prs: [pr(90, { headRefName: 'foo/issue-9', body: 'Closes #9' })] });
    expect(r.queue.issues['9']).toMatchObject({ pr: 90 });
    expect(r.linked).toEqual([9]);
  });

  test('another lane label keeps a campaign-prefixed PR from being linked', () => {
    const r = sync({ ...lane, issues: [withLabel(9, 'in-progress:acct-b')], prs: [pr(90, { headRefName: 'blackhole/issue-9', body: 'Closes #9' })] });
    expect(r.queue.issues['9']).toMatchObject({ status: 'blocked', pr: null });
    expect(r.linked).toEqual([]);
  });

  test('with no lane label the branch prefix still decides', () => {
    const r = sync({ ...lane, issues: [issue(4), issue(5)], prs: [pr(40, { headRefName: 'acct-a/issue-4', body: 'Closes #4' }), pr(50, { headRefName: 'cursor/x', body: 'Closes #5' })] });
    expect(r.queue.issues['4']).toMatchObject({ pr: 40 });
    expect(r.queue.issues['5']).toMatchObject({ status: 'blocked', notes: 'another lane: cursor/x' });
  });

  test('with no lane set, a stale foreign in-progress:* claim expires past the lease while a fresh or untimed one holds', () => {
    const r = sync({
      issues: [
        withLabel(1, 'in-progress:initiative', { updatedAt: ago(25) }),
        withLabel(2, 'in-progress:initiative', { updatedAt: ago(23) }),
        withLabel(3, 'in-progress:initiative'),
      ],
    });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready' });
    expect(r.queue.issues['2']).toMatchObject({ status: 'blocked', notes: 'another lane: in-progress:initiative' });
    expect(r.queue.issues['3']).toMatchObject({ status: 'blocked', notes: 'another lane: in-progress:initiative' });
  });

  test('with no lane set, a previously blocked stale foreign in-progress:* hold returns to ready', () => {
    const queue = { issues: { '1': { title: 't', phase: 'handle', status: 'blocked', pr: null, notes: 'another lane: in-progress:initiative' } } };
    const r = sync({ lane: null, queue, issues: [withLabel(1, 'in-progress:initiative', { updatedAt: ago(72) })] });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready', notes: null });
  });

  test('with no lane set, an open closing PR keeps a stale claim held, active or not, and agent:* never leases', () => {
    const r = sync({
      issues: [
        withLabel(1, 'in-progress:initiative', { updatedAt: ago(30) }),
        withLabel(2, 'in-progress:initiative', { updatedAt: ago(30) }),
        withLabel(3, 'agent:cursor', { updatedAt: ago(48) }),
      ],
      prs: [
        pr(10, { headRefName: 'initiative/issue-1', body: 'Closes #1', updatedAt: ago(1) }),
        pr(20, { headRefName: 'initiative/issue-2', body: 'Closes #2', updatedAt: ago(30) }),
      ],
    });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', notes: 'another lane: in-progress:initiative' });
    expect(r.queue.issues['2']).toMatchObject({ status: 'blocked', pr: null, notes: 'another lane: initiative/issue-2' });
    expect(r.queue.issues['3']).toMatchObject({ status: 'blocked', notes: 'another lane: agent:cursor' });
  });
});

describe('syncQueue — another session (peer claims)', () => {
  const PEER = 'a1b2c3d4-0000-4000-8000-000000000001';
  const ready = (n: number, extra: Record<string, unknown> = {}) => ({ issues: { [String(n)]: { title: `t${n}`, phase: 'handle', status: 'ready', pr: null, ...extra } } });
  const ownPr = (n: number) => pr(n * 10, { headRefName: `blackhole/issue-${n}`, body: `Closes #${n}` });

  test('hold: a peer-claimed ready entry with an own-branch open PR turns blocked and is not linked', () => {
    const r = sync({ queue: ready(7), issues: [issue(7)], prs: [ownPr(7)], peerClaims: { '7': PEER } });
    expect(r.queue.issues['7']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}`, pr: null });
    expect(r.linked).toEqual([]);
  });

  test('a freshly ingested issue a peer claims is held, never ready', () => {
    const r = sync({ issues: [issue(8)], peerClaims: { '8': PEER } });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}` });
  });

  test('release: with the claim gone the entry is back to ready and its own PR links', () => {
    const held = sync({ queue: ready(7), issues: [issue(7)], prs: [ownPr(7)], peerClaims: { '7': PEER } }).queue;
    const r = sync({ queue: held, issues: [issue(7)], prs: [ownPr(7)] });
    expect(r.queue.issues['7']).toMatchObject({ status: 'ready', notes: null, pr: 70 });
    expect(r.linked).toEqual([7]);
  });

  test('precedence: a foreign-lane label note wins over the peer note', () => {
    const r = sync({ queue: ready(7), issues: [issue(7, { labels: [{ name: 'agent:cursor' }] })], peerClaims: { '7': PEER } });
    expect(r.queue.issues['7']).toMatchObject({ status: 'blocked', notes: 'another lane: agent:cursor' });
  });

  test('an in-flight entry is never touched, and its own PR is not linked while a peer claims it', () => {
    const queue = { issues: { '6': { title: 'six', phase: 'implement', status: 'in-flight', pr: null, notes: 'worker on it' } } };
    const r = sync({ queue, issues: [issue(6)], prs: [ownPr(6)], peerClaims: { '6': PEER } });
    expect(r.queue.issues['6']).toMatchObject({ status: 'in-flight', phase: 'implement', pr: null, notes: 'worker on it' });
    expect(r.linked).toEqual([]);
  });

  test('a peer-claimed entry blocked by a gate keeps its note and its open own-branch PR is not linked', () => {
    const r = sync({ queue: ready(5, { status: 'blocked', notes: 'awaiting-owner: scope' }), issues: [issue(5)], prs: [ownPr(5)], peerClaims: { '5': PEER } });
    expect(r.queue.issues['5']).toMatchObject({ status: 'blocked', notes: 'awaiting-owner: scope', pr: null });
    expect(r.linked).toEqual([]);
  });

  test('fail closed: with unreadable peer records a held entry stays held', () => {
    const held = sync({ queue: ready(7), issues: [issue(7)], prs: [ownPr(7)], peerClaims: { '7': PEER } }).queue;
    const r = sync({ queue: held, issues: [issue(7)], prs: [ownPr(7)], peerClaims: {}, peersUnreadable: true });
    expect(r.queue.issues['7']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}`, pr: null });
    expect(r.linked).toEqual([]);
  });

  test('unreadable peer records alone hold nothing new', () => {
    const r = sync({ queue: ready(7), issues: [issue(7)], peerClaims: {}, peersUnreadable: true });
    expect(r.queue.issues['7']).toMatchObject({ status: 'ready' });
  });

  test('a peer claim moves to the new session id when another peer takes it', () => {
    const held = sync({ queue: ready(7), issues: [issue(7)], peerClaims: { '7': PEER } }).queue;
    const other = 'b0000000-0000-4000-8000-000000000002';
    expect(sync({ queue: held, issues: [issue(7)], peerClaims: { '7': other } }).queue.issues['7']).toMatchObject({ status: 'blocked', notes: `another session: ${other}` });
  });
});

describe('syncQueue — mutual peer hold tie-break', () => {
  const LOW = 'a1b2c3d4-0000-4000-8000-000000000001';
  const HIGH = 'b0000000-0000-4000-8000-000000000002';
  const ownPr = pr(70, { headRefName: 'blackhole/issue-7', body: 'Closes #7' });
  const bothHold = (self: string, peer: string) => ({ issues: { '7': { title: 't7', phase: 'review', status: 'blocked', pr: null, notes: `another session: ${peer}` } } });
  const run = (self: string, peer: string, over: Partial<Parameters<typeof syncQueue>[0]> = {}) =>
    sync({ queue: bothHold(self, peer), issues: [issue(7)], prs: [ownPr], peerClaims: {}, selfSession: self, livePeerSessions: [peer], ...over });

  test('the lower session id reclaims a hold its live peer no longer claims', () => {
    expect(run(LOW, HIGH).queue.issues['7']).toMatchObject({ status: 'ready', notes: null, pr: 70 });
  });

  test('the higher session id keeps the hold while the peer is live', () => {
    expect(run(HIGH, LOW).queue.issues['7']).toMatchObject({ status: 'blocked', notes: `another session: ${LOW}` });
  });

  test('the higher session id releases once the peer leaves the live list', () => {
    expect(run(HIGH, LOW, { livePeerSessions: [] }).queue.issues['7']).toMatchObject({ status: 'ready', notes: null });
  });

  test('without a self session the hold is released as before', () => {
    expect(run(HIGH, LOW, { selfSession: undefined, livePeerSessions: undefined }).queue.issues['7']).toMatchObject({ status: 'ready' });
  });

  test('unreadable peer records keep the hold for either id', () => {
    expect(run(LOW, HIGH, { peersUnreadable: true }).queue.issues['7']).toMatchObject({ status: 'blocked', notes: `another session: ${HIGH}` });
  });

  test('a lockstep two-session simulation settles on one claimant from turn 2 on, with no flipping', () => {
    type Q = NonNullable<Parameters<typeof syncQueue>[0]['queue']>;
    const start = (): Q => ({ issues: { '7': { title: 't7', phase: 'review', status: 'ready', pr: 70, notes: null } } });
    const q: Record<string, Q> = { [LOW]: start(), [HIGH]: start() };
    const claimants: string[][] = [];
    for (let turn = 1; turn <= 4; turn++) {
      // Both sessions read the registry as the previous turn left it, then both publish.
      const registry = { [LOW]: claimsOf(q[LOW]), [HIGH]: claimsOf(q[HIGH]) };
      const next: Record<string, Q> = {};
      for (const [self, peer] of [[LOW, HIGH], [HIGH, LOW]] as const) {
        const peers = peerClaims([{ session: peer, claims: registry[peer] }]);
        next[self] = syncQueue({ queue: q[self], issues: [issue(7)], prs: [ownPr], scope: {}, config: {}, now: NOW, peerClaims: peers, selfSession: self, livePeerSessions: [peer] }).queue as Q;
      }
      Object.assign(q, next);
      claimants.push([LOW, HIGH].filter((s) => claimsOf(q[s]).includes(7)));
    }
    expect(claimants.slice(1)).toEqual([[LOW], [LOW], [LOW]]);
  });
});

describe('syncQueue — pareto', () => {
  const LINE48 = 'Pareto: gain=8 effort=5 priority=48';
  test('ingest stores the parsed body line, and no key without one', () => {
    const r = sync({ issues: [issue(1, { body: `Text\n${LINE48}` }), issue(2, { body: 'Pareto: gain=8 effort=5 priority=47' }), issue(3)] });
    expect(r.queue.issues['1'].pareto).toEqual({ gain: 8, effort: 5, priority: 48 });
    expect('pareto' in r.queue.issues['2']).toBe(false);
    expect('pareto' in r.queue.issues['3']).toBe(false);
  });
  test('reconcile updates a changed line and drops a deleted or invalid one', () => {
    const queue = sync({ issues: [issue(1, { body: LINE48 })] }).queue;
    const changed = sync({ queue, issues: [issue(1, { body: 'Pareto: gain=10 effort=4 priority=70' })] });
    expect(changed.queue.issues['1'].pareto).toEqual({ gain: 10, effort: 4, priority: 70 });
    expect('pareto' in sync({ queue, issues: [issue(1, { body: 'no line' })] }).queue.issues['1']).toBe(false);
    expect('pareto' in sync({ queue, issues: [issue(1, { body: 'Pareto: gain=1 effort=1 priority=5' })] }).queue.issues['1']).toBe(false);
  });
  test('reconcile keeps scored_at, rationale and basis while the line is unchanged, drops them when it changes', () => {
    const queue = sync({ issues: [issue(1, { body: LINE48 })] }).queue;
    (queue.issues['1'].pareto as Record<string, unknown>).scored_at = '2026-11-25T10:00:00.000Z';
    (queue.issues['1'].pareto as Record<string, unknown>).rationale = 'why';
    (queue.issues['1'].pareto as Record<string, unknown>).basis = { deps: { '2': 'open' }, pr: 7 };
    expect(sync({ queue, issues: [issue(1, { body: LINE48 })] }).queue.issues['1'].pareto).toEqual({ gain: 8, effort: 5, priority: 48, scored_at: '2026-11-25T10:00:00.000Z', rationale: 'why', basis: { deps: { '2': 'open' }, pr: 7 } });
    expect(sync({ queue, issues: [issue(1, { body: 'Pareto: gain=10 effort=4 priority=70' })] }).queue.issues['1'].pareto).toEqual({ gain: 10, effort: 4, priority: 70 });
  });
  test('an entry the forge did not list keeps its pareto', () => {
    const queue = sync({ issues: [issue(1, { body: LINE48 })] }).queue;
    expect(sync({ queue, issues: [] }).queue.issues['1'].pareto).toEqual({ gain: 8, effort: 5, priority: 48 });
  });
});

describe('syncQueue — linked PR reconcile', () => {
  const queue = (entry: Record<string, unknown> = {}): QueueJson => ({ issues: { '42': { title: 't', status: 'ready', phase: 'review', pr: 5825, notes: null, ...entry } } }) as QueueJson;
  const merged = pr(5825, { state: 'MERGED', body: 'Part of #42', mergedAt: '2026-11-17T10:00:00Z' });
  const AFTER = '2099-01-01T00:00:00Z';
  const closedUnmerged = pr(5825, { state: 'CLOSED', body: 'Part of #42' });

  test('a linked PR merged while the issue stays open parks the entry once, never drainable', () => {
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [merged] });
    expect(r.queue.issues['42']).toMatchObject({ status: 'blocked', pr: 5825, notes: 'linked-pr-landed #5825', pr_facts: { state: 'merged', read_at: NOW } });
    expect(r.landed).toEqual([{ issue: 42, pr: 5825 }]);
    expect(drainStep(r.queue.issues['42'])).toMatchObject({ kind: 'held', reason: 'owner' });
  });

  test('the same sync applied again changes nothing and reports nothing landed', () => {
    const first = sync({ queue: queue(), issues: [issue(42)], prs: [merged] });
    const again = sync({ queue: first.queue, issues: [issue(42)], prs: [merged] });
    expect(again.landed).toEqual([]);
    expect(again.queue.issues['42']).toEqual(first.queue.issues['42']);
  });

  test('an in-flight entry whose linked PR merged is parked too', () => {
    const r = sync({ queue: queue({ status: 'in-flight' }), issues: [issue(42)], prs: [merged] });
    expect(r.queue.issues['42']).toMatchObject({ status: 'blocked', notes: 'linked-pr-landed #5825' });
  });

  describe('an issue still open after its PR with `Closes #N` merged', () => {
    const closing = (mergedAt: string) => pr(5825, { state: 'MERGED', body: 'Closes #42', mergedAt });

    test('waits while the forge may still close it', () => {
      const r = sync({ queue: queue({ status: 'in-flight' }), issues: [issue(42)], prs: [closing('2026-11-17T11:00:00Z')] });
      expect(r.queue.issues['42']).toMatchObject({ status: 'in-flight', pr: 5825, notes: null });
      expect(r.landed).toEqual([]);
    });

    test('is parked for the owner after that', () => {
      const r = sync({ queue: queue({ status: 'in-flight' }), issues: [issue(42)], prs: [closing('2026-11-17T10:59:59Z')] });
      expect(r.queue.issues['42']).toMatchObject({ status: 'blocked', pr: 5825, notes: 'linked-pr-landed #5825' });
      expect(r.landed).toEqual([{ issue: 42, pr: 5825 }]);
    });

    test('is merged by that PR when the owner then closes it, however late', () => {
      const parked = queue({ status: 'blocked', notes: 'linked-pr-landed #5825' });
      const r = sync({ queue: parked, issues: [issue(42, { state: 'CLOSED', closedAt: '2026-11-17T11:59:00Z' })], prs: [closing('2026-11-10T10:00:00Z')] });
      expect(r.queue.issues['42']).toMatchObject({ status: 'merged', phase: 'done', pr: 5825 });
    });
  });

  describe('which merged PR closed an issue', () => {
    const closes = (n: number, mergedAt: string) => pr(n, { state: 'MERGED', body: 'Closes #42', mergedAt });
    const january = closes(100, '2026-01-10T10:00:00Z');
    const today = closes(200, '2026-11-17T09:00:00Z');
    const settle = (entry: Record<string, unknown>, closedAt: string | undefined, prs: ForgePr[]) =>
      sync({ queue: queue(entry), issues: [issue(42, { state: 'CLOSED', ...(closedAt ? { closedAt } : {}) })], prs }).queue.issues['42'];

    test.each([[[january, today]], [[today, january]]])('the one merged when the issue closed, not the oldest', (prs) => {
      expect(settle({ pr: 200 }, '2026-11-17T09:00:02Z', prs)).toMatchObject({ status: 'merged', pr: 200 });
      expect(settle({ pr: null }, '2026-11-17T09:00:02Z', prs)).toMatchObject({ status: 'merged', pr: 200 });
      expect(settle({ pr: 100 }, '2026-11-17T09:00:02Z', prs)).toMatchObject({ status: 'merged', pr: 200 });
    });

    test('not one merged after the issue was closed by another', () => {
      expect(settle({ pr: null }, '2026-11-17T09:00:02Z', [today, closes(210, '2026-11-17T09:40:00Z')])).toMatchObject({ status: 'merged', pr: 200 });
    });

    test('none, when the issue closed long after the merge and no PR of its own landed', () => {
      expect(settle({ pr: null }, '2026-11-17T09:00:02Z', [january])).toMatchObject({ status: 'closed', phase: 'done', pr: null });
    });

    test.each(['not_planned', 'duplicate'])('none, when the issue was closed as %s, whatever merged', (stateReason) => {
      const closed = (closedAt: string, entry: Record<string, unknown>) =>
        sync({ queue: queue(entry), issues: [issue(42, { state: 'CLOSED', closedAt, stateReason })], prs: [today] }).queue.issues['42'];
      expect(closed('2026-11-17T14:00:00Z', { status: 'blocked', notes: 'linked-pr-landed #200', pr: 200 })).toMatchObject({ status: 'closed', phase: 'done', pr: 200 });
      expect(closed('2026-11-17T09:20:00Z', { pr: null })).toMatchObject({ status: 'closed', pr: null });
    });

    test.each([['completed'], [null], [undefined]])('its own, however late, when the reason is %p', (stateReason) => {
      const issues = [issue(42, { state: 'CLOSED', closedAt: '2026-11-19T09:00:00Z', ...(stateReason === undefined ? {} : { stateReason }) })];
      expect(sync({ queue: queue({ pr: 200 }), issues, prs: [today] }).queue.issues['42']).toMatchObject({ status: 'merged', pr: 200 });
    });

    test('its own, else the latest, when the forge gives no close time', () => {
      expect(settle({ pr: 100 }, undefined, [january, today])).toMatchObject({ status: 'merged', pr: 100 });
      expect(settle({ pr: null }, undefined, [today, january])).toMatchObject({ status: 'merged', pr: 200 });
    });
  });

  test('a linked PR closed unmerged frees the entry: pr null, ready, back to handle', () => {
    const r = sync({ queue: queue({ pr_facts: { state: 'open', verdict: null, mergeable: null, read_at: 'old' } }), issues: [issue(42)], prs: [closedUnmerged] });
    expect(r.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', phase: 'handle', notes: 'pr-closed-unmerged #5825' });
    expect('pr_facts' in r.queue.issues['42']).toBe(false);
    expect(r.released).toEqual([{ issue: 42, pr: 5825 }]);
    expect(r.landed).toEqual([]);
  });

  test('the rounds of a pull request closed unmerged do not count for the next one', () => {
    const r = sync({ queue: queue({ review_iteration: 3 }), issues: [issue(42)], prs: [closedUnmerged] });
    expect(r.queue.issues['42']!.review_iteration ?? 0).toBe(0);
  });

  const ciLimit = 'awaiting-user: CI fix rounds exhausted at 3/3 on PR #5825';

  test('exhausted CI fix rounds end with their pull request, and another question on the issue stays', () => {
    const closed = (notes: string) => sync({ queue: queue({ status: 'blocked', notes, review_iteration: 3 }), issues: [issue(42)], prs: [closedUnmerged] });
    const alone = closed(ciLimit);
    expect(alone.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', notes: 'pr-closed-unmerged #5825', review_iteration: 0 });
    expect(alone.released).toEqual([{ issue: 42, pr: 5825 }]);
    const beside = closed(`${ciLimit}; awaiting-user: scope`);
    expect(beside.queue.issues['42']).toMatchObject({ pr: null, status: 'blocked', notes: 'awaiting-user: scope', review_iteration: 0 });
  });

  test('exhausted CI fix rounds do not hold the next pull request of the issue', () => {
    const next = sync({ queue: queue({ status: 'blocked', notes: ciLimit, review_iteration: 3 }), issues: [issue(42)], prs: [pr(5825, { headRefName: 'blackhole/other' }), pr(5830, { headRefName: 'blackhole/issue-42', body: 'Closes #42' })] });
    expect(next.queue.issues['42']).toMatchObject({ pr: 5830, status: 'ready', notes: null, review_iteration: 0 });
  });

  test.each<[string, Record<string, unknown>]>([
    ['without a verdict', {}],
    ['beside a verdict', { last_review: { status: 'approved', head_sha: 'zzz', at: 't' } }],
  ])('exhausted CI fix rounds noted before the link end with the pull request they name, %s', (_name, own) => {
    const entry = { pr: null, status: 'blocked', phase: 'review', notes: ciLimit, review_iteration: 3, last_ci_fix: { pr: 5825, head_sha: 'zzz', at: 't' }, ...own };
    expect(prsOutsideWindow(queue(entry), [issue(42)], [])).toEqual([5825]);
    const closed = sync({ queue: queue(entry), issues: [issue(42)], prs: [closedUnmerged] });
    expect(closed.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', notes: 'pr-closed-unmerged #5825', review_iteration: 0 });
    expect(closed.queue.issues['42']).not.toHaveProperty('last_ci_fix');
    const next = sync({ queue: queue(entry), issues: [issue(42)], prs: [pr(5825, { headRefName: 'blackhole/other' }), pr(5830, { headRefName: 'blackhole/issue-42', body: 'Closes #42' })] });
    expect(next.queue.issues['42']).toMatchObject({ pr: 5830, status: 'ready', notes: null, review_iteration: 0 });
    const linked = sync({ queue: queue(entry), issues: [issue(42)], prs: [pr(5825, { headRefName: 'blackhole/issue-42', body: 'Closes #42' })] });
    expect(linked.queue.issues['42']).toMatchObject({ pr: 5825, status: 'blocked', notes: ciLimit, review_iteration: 3 });
  });

  test('rounds that name another pull request are not those of the one that finishes the issue', () => {
    const entry = { pr: null, status: 'blocked', notes: ciLimit, review_iteration: 3, last_ci_fix: { pr: 5825, head_sha: 'zzz', at: 't' } };
    const done = sync({ queue: queue(entry), issues: [issue(42, { state: 'CLOSED' })], prs: [pr(5830, { state: 'MERGED', body: 'Closes #42', mergedAt: NOW })] });
    expect(done.queue.issues['42']).toMatchObject({ status: 'merged', pr: 5830, review_iteration: 0 });
    expect(done.queue.issues['42']).not.toHaveProperty('rounds_to_lgtm');
  });

  const parkedSync = (entry: Record<string, unknown>, pendingBlocks: string[] = []) =>
    sync({
      queue: queue({ last_review: { status: 'approved' }, pr_facts: { state: 'open', verdict: null, mergeable: null, read_at: 'old' }, ...entry }),
      issues: [issue(42)],
      prs: [closedUnmerged],
      blockedRecheck: { ownerDecisions: {}, pendingIds: new Set(['PD-1']), pendingBlocks: new Set(pendingBlocks), readAt: NOW },
    });

  test.each(['awaiting-owner-on-return', 'awaiting-ruling-recheck', 'blocked-escalated:Stall:3', 'awaiting-user-clarification', 'awaiting-plan-approval'])(
    '#2956 a PR closed unmerged under the gate %s drops the PR and keeps the gate',
    (notes) => {
      const r = parkedSync({ status: 'blocked', notes });
      expect(r.queue.issues['42']).toMatchObject({ pr: null, status: 'blocked', phase: 'handle', notes });
      expect('pr_facts' in r.queue.issues['42'] || 'last_review' in r.queue.issues['42']).toBe(false);
      expect(r.released).toEqual([]);
    },
  );

  test('#2956 a PR closed unmerged under a pending decision stays parked on it', () => {
    const r = parkedSync({ status: 'ready' }, ['42']);
    expect(r.queue.issues['42']).toMatchObject({ pr: null, status: 'blocked', notes: 'awaiting-owner-on-return' });
    expect(r.released).toEqual([]);
  });

  test('#2956 an ungated blocked entry is still released', () => {
    const r = parkedSync({ status: 'blocked', notes: 'ci-red' });
    expect(r.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', notes: 'pr-closed-unmerged #5825' });
    expect(r.released).toEqual([{ issue: 42, pr: 5825 }]);
  });

  test('#2956 the park label left on a blocked entry is no owner gate', () => {
    const r = sync({ queue: queue({ status: 'blocked', notes: 'ci-red' }), issues: [issue(42, { labels: [{ name: 'needs-owner' }] })], prs: [closedUnmerged] });
    expect(r.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', notes: 'pr-closed-unmerged #5825' });
  });

  test('#2956 the configured owner gate label keeps the entry blocked', () => {
    const r = sync({
      queue: queue({ status: 'blocked', notes: 'ci-red', labels: ['gate:pending'] }),
      issues: [issue(42, { labels: [{ name: 'gate:pending' }] })],
      prs: [closedUnmerged],
      config: { decisions: { owner_gate: { pending_label: 'gate:pending' } } } as never,
    });
    expect(r.queue.issues['42']).toMatchObject({ pr: null, status: 'blocked', notes: 'ci-red' });
    expect(r.released).toEqual([]);
  });

  test('a hold label does not keep the entry blocked: it becomes ready, held while the label is there', () => {
    const config = { decisions: { owner_gate: { hold_labels: ['wait'] } } };
    const holds = ownerHoldLabelsOf(config);
    const labelled = issue(42, { labels: [{ name: 'wait' }] });
    const first = sync({ queue: queue({ status: 'blocked', notes: 'ci-red', labels: ['wait'] }), issues: [labelled], prs: [closedUnmerged], config: config as never });
    expect(first.queue.issues['42']).toMatchObject({ pr: null, status: 'ready' });
    expect(readyHold(first.queue.issues['42'], holds)).toBe('owner');
    const freed = sync({ queue: first.queue, issues: [issue(42)], prs: [closedUnmerged], config: config as never });
    expect(freed.queue.issues['42']).toMatchObject({ status: 'ready' });
    expect(readyHold(freed.queue.issues['42'], holds)).toBeNull();
  });

  test('a close counts from the time the forge gives, for the issue of a loop too', () => {
    const own = { issues: { '42': { ...queue().issues['42'], title: '[Kaizen] loop debt' } }, initiatives: { kpi: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [50], status: 'pending' }] } } };
    const r = sync({ queue: own, issues: [issue(42, { title: '[Kaizen] loop debt' })], prs: [{ ...closedUnmerged, closedAt: '2026-11-17T08:00:00Z' }], loops: [{ manifest: manifestOf(), entries: [] }] });
    expect(r.queue.initiatives?.kpi.failed_prs).toEqual([{ pr: 5825, at: '2026-11-17T08:00:00Z' }]);
    const merged = pr(5830, { state: 'MERGED', mergedAt: AFTER, body: 'Closes #42' });
    const landed = sync({ queue: r.queue, issues: [issue(42, { title: '[Kaizen] loop debt', state: 'CLOSED' })], prs: [merged], loops: [{ manifest: manifestOf(), entries: [] }] });
    expect(landed.queue.issues['42'].status).toBe('merged');
    expect(landed.queue.initiatives?.kpi.failed_prs).toHaveLength(1);
  });

  test('a merge the campaign recorded itself clears the count too, one from before the failure does not', () => {
    const initiatives = { a: { topic: 't', status: 'active', failed_prs: [{ pr: 5820, at: NOW }], milestones: [{ id: 'M1', issues: [42], status: 'in-flight' }] } };
    const recorded = { issues: { '42': { title: 'Issue 42', status: 'merged', phase: 'done', pr: 5830, initiative: 'a', milestone_id: 'M1' } }, initiatives };
    const after = (mergedAt: string) => sync({ queue: recorded, issues: [issue(42, { state: 'CLOSED' })], prs: [pr(5830, { state: 'MERGED', mergedAt, body: 'Closes #42' })] }).queue.initiatives?.a.failed_prs;
    expect(after(AFTER)).toBeUndefined();
    expect(after('2020-01-01T00:00:00Z')).toEqual(initiatives.a.failed_prs);
  });

  test('a pull request closed unmerged is counted on its initiative, and a merged one clears the count', () => {
    const own = { ...queue(), initiatives: { a: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [42], status: 'in-flight' }] } } };
    Object.assign(own.issues['42'], { initiative: 'a', milestone_id: 'M1' });
    const failed = sync({ queue: own, issues: [issue(42)], prs: [closedUnmerged] });
    expect(failed.queue.initiatives?.a.failed_prs).toEqual([{ pr: 5825, at: expect.any(String) }]);
    const again = sync({ queue: failed.queue, issues: [issue(42)], prs: [closedUnmerged] });
    expect(again.queue.initiatives?.a.failed_prs).toHaveLength(1);
    const landed = sync({ queue: failed.queue, issues: [issue(42, { state: 'CLOSED' })], prs: [pr(5830, { state: 'MERGED', mergedAt: AFTER, body: 'Closes #42' })] });
    expect(landed.queue.issues['42'].status).toBe('merged');
    expect(landed.queue.initiatives?.a).toEqual(own.initiatives.a);
    expect(sync({ queue: queue(), issues: [issue(42)], prs: [closedUnmerged] }).queue.initiatives).toBeUndefined();
  });

  test('a linked PR closed by fold delivery is not released when the top PR is in the window', () => {
    const folded = pr(5825, { state: 'CLOSED', body: 'Part of #42\n\nFolded-Into: #5900', headRefName: 'blackhole/issue-42' });
    const flight = queue({ status: 'in-flight', folded_into: 5900 });
    const bare = sync({ queue: flight, issues: [issue(42), issue(43)], prs: [folded, pr(5900, { body: 'Closes #43', headRefName: 'blackhole/issue-43' })] });
    expect(bare.queue.issues['42']).toMatchObject({ pr: 5825, status: 'in-flight', phase: 'review', notes: null, pr_facts: { state: 'folded-into' } });
    expect(bare.released).toEqual([]);
    const aggregated = sync({ queue: flight, issues: [issue(42), issue(43)], prs: [folded, pr(5900, { body: 'Closes #43\nCloses #42', headRefName: 'blackhole/issue-43' })] });
    expect(aggregated.queue.issues['42']).toMatchObject({ pr: 5900, status: 'in-flight', notes: null, pr_facts: { state: 'open' } });
    expect(aggregated.released).toEqual([]);
  });

  test('a fold trailer whose top PR is closed unmerged, or outside the window, still releases the entry', () => {
    const folded = pr(5825, { state: 'CLOSED', body: 'Folded-Into: #5900' });
    const closedTop = sync({ queue: queue(), issues: [issue(42)], prs: [folded, pr(5900, { state: 'CLOSED' })] });
    expect(closedTop.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', notes: 'pr-closed-unmerged #5825' });
    const unseenTop = sync({ queue: queue(), issues: [issue(42)], prs: [folded] });
    expect(unseenTop.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', notes: 'pr-closed-unmerged #5825' });
  });

  test('a released entry links the new open PR the same turn', () => {
    const fresh = pr(5900, { body: 'Closes #42', headRefName: 'blackhole/issue-42' });
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [closedUnmerged, fresh] });
    expect(r.queue.issues['42']).toMatchObject({ pr: 5900, phase: 'review', pr_facts: { state: 'open' } });
    expect(r.released).toHaveLength(1);
  });

  test('a PR outside the window resolves through its landing read', () => {
    const landing = { state: 'merged', mergedAt: '2026-11-17T10:00:00Z', mergeCommitSha: null } as const;
    expect(prsOutsideWindow(queue(), [issue(42)], [])).toEqual([5825]);
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [], landings: { 5825: landing } });
    expect(r.queue.issues['42']).toMatchObject({ status: 'blocked', notes: 'linked-pr-landed #5825', pr_facts: { state: 'merged' } });
    const freed = sync({ queue: queue(), issues: [issue(42)], prs: [], landings: { 5825: { ...landing, state: 'closed-unmerged' } } });
    expect(freed.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', notes: 'pr-closed-unmerged #5825' });
  });

  test('an unreadable landing keeps the entry and records unknown, never clean', () => {
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [], landings: { 5825: null } });
    expect(r.queue.issues['42']).toMatchObject({ status: 'ready', pr: 5825, pr_facts: { state: 'unknown', verdict: null, mergeable: null, read_at: NOW } });
    expect(r.landed).toEqual([]);
  });

  test('prsOutsideWindow skips PRs in the window, done entries, closed issues and entries without a PR', () => {
    const q = { issues: { '1': { status: 'ready', pr: 10 }, '2': { status: 'merged', pr: 11 }, '3': { status: 'ready', pr: 12 }, '4': { status: 'ready', pr: null }, '5': { status: 'ready', pr: 14 } } } as unknown as QueueJson;
    expect(prsOutsideWindow(q, [issue(1), issue(2), issue(3, { state: 'CLOSED' }), issue(4), issue(5)], [pr(10)])).toEqual([14]);
    expect(prsOutsideWindow(null, [], [])).toEqual([]);
  });

  test('an open PR records verdict and mergeable, and no CI key', () => {
    const open = pr(5825, { labels: ['ai-review:lgtm'], mergeable: true });
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [open] });
    expect(r.queue.issues['42'].pr_facts).toEqual({ state: 'open', verdict: 'lgtm', mergeable: true, read_at: NOW });
    expect(r.queue.issues['42'].status).toBe('ready');
  });

  test('an open PR with no mergeable reading records null', () => {
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [pr(5825)] });
    expect(r.queue.issues['42'].pr_facts).toEqual({ state: 'open', verdict: null, mergeable: null, read_at: NOW });
  });

  test('an open PR records whether it is a draft, and leaves the key out when the listing does not say', () => {
    const factsOf = (row: ForgePr) => sync({ queue: queue(), issues: [issue(42)], prs: [row] }).queue.issues['42'].pr_facts;
    expect(factsOf(pr(5825, { draft: true }))).toMatchObject({ state: 'open', draft: true });
    expect(factsOf(pr(5825, { draft: false }))).toMatchObject({ state: 'open', draft: false });
    expect(factsOf(pr(5825))).not.toHaveProperty('draft');
  });

  test('done entries and closed issues are untouched by both rules', () => {
    const done = sync({ queue: queue({ status: 'merged', phase: 'done' }), issues: [issue(42)], prs: [merged] });
    expect(done.queue.issues['42']).toMatchObject({ status: 'merged', pr: 5825, notes: null });
    expect('pr_facts' in done.queue.issues['42']).toBe(false);
    const closed = sync({ queue: queue(), issues: [issue(42, { state: 'CLOSED' })], prs: [closedUnmerged] });
    expect(closed.queue.issues['42']).toMatchObject({ status: 'closed', phase: 'done' });
    expect(closed.released).toEqual([]);
    expect(closed.landed).toEqual([]);
  });

  test('an entry the forge did not list is kept unchanged', () => {
    const r = sync({ queue: queue(), issues: [], prs: [merged] });
    expect(r.queue.issues['42']).toEqual(queue().issues['42']);
  });
});

describe('syncQueue — last_review', () => {
  const lr = (status: 'approved' | 'changes_requested' | 'rethink', head_sha: string | null = 'aaa') => ({ status, head_sha, at: '2026-11-17T11:00:00Z' });
  const queue = (entry: Record<string, unknown> = {}): QueueJson =>
    ({ issues: { '42': { title: 't', status: 'in-flight', phase: 'review', pr: 5825, notes: null, last_review: lr('changes_requested'), ...entry } } }) as QueueJson;
  const own = (extra: Partial<ForgePr> = {}) => pr(5825, { body: 'Closes #42', headRefName: 'blackhole/issue-42', headRefOid: 'aaa', ...extra });

  test('kept on an open PR with an unchanged head', () => {
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [own()] });
    expect(r.queue.issues['42'].last_review).toEqual(lr('changes_requested'));
  });
  test('kept when the PR row carries no head sha', () => {
    const { headRefOid: _omit, ...bare } = own();
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [bare] });
    expect(r.queue.issues['42'].last_review).toEqual(lr('changes_requested'));
  });
  test('cleared when the PR closed unmerged', () => {
    const r = sync({ queue: queue({ review_iteration: 3 }), issues: [issue(42)], prs: [pr(5825, { state: 'CLOSED', body: 'Part of #42' })] });
    expect(r.queue.issues['42']).toMatchObject({ pr: null, status: 'ready', review_iteration: 0 });
    expect('last_review' in r.queue.issues['42']).toBe(false);
  });
  test('cleared when the entry switches to another own PR', () => {
    const r = sync({ queue: queue({ pr: 5700 }), issues: [issue(42)], prs: [own()] });
    expect(r.queue.issues['42'].pr).toBe(5825);
    expect('last_review' in r.queue.issues['42']).toBe(false);
  });
  test('a changes_requested verdict is cleared when the head moved', () => {
    const r = sync({ queue: queue(), issues: [issue(42)], prs: [own({ headRefOid: 'bbb' })] });
    expect('last_review' in r.queue.issues['42']).toBe(false);
  });
  test('an approved verdict is cleared when the head moved, so a ci-fix push is reviewed again', () => {
    const r = sync({ queue: queue({ last_review: lr('approved'), phase: 'implement', notes: 'ci-red' }), issues: [issue(42)], prs: [own({ headRefOid: 'bbb' })] });
    expect('last_review' in r.queue.issues['42']).toBe(false);
  });
  test('an approved verdict survives a promotion-only push while the entry awaits the artifact promotion', () => {
    const r = sync({ queue: queue({ last_review: lr('approved'), notes: 'artifact-unpromoted' }), issues: [issue(42)], prs: [own({ headRefOid: 'bbb' })], promotedReviews: { '42': 'aaa' } });
    expect(r.queue.issues['42'].last_review).toEqual(lr('approved'));
  });
  test.each<[string, Record<string, string> | undefined]>([['no push was read as a promotion', undefined], ['the push read as a promotion started from another head', { '42': 'zzz' }]])(
    'an approved verdict is cleared on an entry awaiting the promotion when %s',
    (_name, promotedReviews) => {
      const r = sync({ queue: queue({ last_review: lr('approved'), notes: 'artifact-unpromoted' }), issues: [issue(42)], prs: [own({ headRefOid: 'bbb' })], promotedReviews });
      expect('last_review' in r.queue.issues['42']).toBe(false);
    },
  );
  test('a changes_requested verdict is cleared even when the push is read as a promotion', () => {
    const r = sync({ queue: queue({ notes: 'artifact-unpromoted' }), issues: [issue(42)], prs: [own({ headRefOid: 'bbb' })], promotedReviews: { '42': 'aaa' } });
    expect('last_review' in r.queue.issues['42']).toBe(false);
  });
  test('an approved verdict survives a promotion-only push on an adopted entry at the carry stage', () => {
    const adopted = { pr: 5825, head_ref: 'blackhole/issue-42', at: '2026-11-17T11:00:00Z', stage: 'carry' };
    const r = sync({ queue: queue({ last_review: lr('approved'), adopted }), issues: [issue(42)], prs: [own({ headRefOid: 'bbb' })], promotedReviews: { '42': 'aaa' } });
    expect(r.queue.issues['42'].last_review).toEqual(lr('approved'));
  });

  describe('on a pull request that closes several issues', () => {
    const two = (first: Record<string, unknown>, second: Record<string, unknown>): QueueJson => {
      const { last_review: _none, ...bare } = queue().issues!['42'];
      return { issues: { '41': { ...bare, ...first }, '42': { ...bare, ...second } } } as QueueJson;
    };
    const both = (extra: Partial<ForgePr> = {}) => own({ body: 'Closes #41\nCloses #42', ...extra });
    const run = (q: QueueJson, over: Partial<Parameters<typeof sync>[0]> = {}) => sync({ queue: q, issues: [issue(41), issue(42)], prs: [both()], ...over }).queue.issues;

    test('an issue that joins it later takes its verdict and its round count', () => {
      const out = run(two({ pr: null, phase: 'implement' }, { last_review: lr('approved'), review_iteration: 2 }));
      expect(out['41']).toMatchObject({ pr: 5825, last_review: lr('approved'), review_iteration: 2 });
      expect(planWave({ campaigns: [{ repo: 'r', issues: { '41': { ...out['41'], route: {} }, '42': { ...out['42'], route: {} } } }], parallelMax: 4 }).actions.map((a) => [a.issue, a.action])).toEqual([[41, 'merge-gate']]);
    });
    test('the newest verdict stands for all of them', () => {
      const newer = { ...lr('approved'), at: '2026-11-17T11:30:00Z' };
      const out = run(two({ last_review: lr('changes_requested') }, { last_review: newer }));
      expect([out['41'].last_review, out['42'].last_review]).toEqual([newer, newer]);
    });
    test('a verdict of an older head is given to nobody, not even from an issue the forge did not list', () => {
      const q = two({}, { last_review: lr('approved') });
      expect('last_review' in run(q, { prs: [both({ headRefOid: 'bbb' })] })['41']).toBe(false);
      expect('last_review' in run(q, { issues: [issue(41)], prs: [both({ headRefOid: 'bbb' })] })['41']).toBe(false);
    });
    test('the verdict kept across a promotion push is kept for all of them', () => {
      const out = run(two({ last_review: lr('approved') }, { last_review: lr('approved'), notes: 'artifact-unpromoted' }), { prs: [both({ headRefOid: 'bbb' })], promotedReviews: { '42': 'aaa' } });
      expect([out['41'].last_review, out['42'].last_review]).toEqual([lr('approved'), lr('approved')]);
    });
    test('an old verdict on an issue the forge did not list is cleared, so it cannot hold the review of the new head', () => {
      const q = two({ last_review: lr('rethink') }, { last_review: lr('rethink') });
      const out = run(q, { issues: [issue(41)], prs: [both({ headRefOid: 'bbb' })] });
      for (const n of ['41', '42']) expect('last_review' in out[n]).toBe(false);
      expect(run(q, { issues: [issue(41)] })['42'].last_review).toEqual(lr('rethink'));
    });
    test('a verdict with an unreadable date is older than any other', () => {
      const bad = { ...lr('approved'), at: 'bad' };
      for (const q of [two({ last_review: bad }, { last_review: lr('rethink') }), two({ last_review: lr('rethink') }, { last_review: bad })]) {
        const out = run(q);
        expect([out['41'].last_review, out['42'].last_review]).toEqual([lr('rethink'), lr('rethink')]);
      }
    });
    test.each<[string, Record<string, unknown>]>([
      ['another pull request', { pr: 5700 }],
      ['no pull request', { pr: null, last_ci_fix: { pr: 5700, head_sha: 'zzz', at: 't' } }],
    ])('rounds spent before, on %s, count for none of its issues', (_name, before) => {
      const out = run(two({ ...before, review_iteration: 3 }, { review_iteration: 0 }));
      expect([out['41'].pr, out['41'].review_iteration, out['42'].review_iteration]).toEqual([5825, 0, 0]);
    });
    test('rounds recorded for it before the link was written do count', () => {
      const out = run(two({ pr: null, review_iteration: 1, last_ci_fix: { pr: 5825, head_sha: 'zzz', at: 't' } }, {}));
      expect([out['41'].review_iteration, out['42'].review_iteration]).toEqual([1, 1]);
    });
    test('without a verdict or a round count nothing is added', () => {
      const out = run(two({}, {}));
      for (const n of ['41', '42']) expect('last_review' in out[n] || 'review_iteration' in out[n]).toBe(false);
    });
  });
});

describe('syncQueue — ci_watch', () => {
  const red = { pr: 5825, head: 'aaa', state: 'needs-fix', awaiting_since: '2026-11-17T10:00:00Z', settled_at: '2026-11-17T10:09:00Z' };
  const queue = (review: { status: string; head_sha: string } | undefined): QueueJson =>
    ({ issues: { '42': { title: 't', status: 'in-flight', phase: 'review', pr: 5825, notes: null, route: {}, ci_watch: red, ...(review ? { last_review: { ...review, at: '2026-11-17T11:00:00Z' } } : {}) } } }) as unknown as QueueJson;
  const own = (extra: Partial<ForgePr> = {}) => pr(5825, { body: 'Closes #42', headRefName: 'blackhole/issue-42', headRefOid: 'aaa', ...extra });

  test('a red verdict of an older head is removed, so the approved pull request goes to the merge gate and not to another CI fix', () => {
    const approved = queue({ status: 'approved', head_sha: 'bbb' });
    expect(drainStep(approved.issues!['42'])).toEqual({ kind: 'worker', step: 'ci-fix', weight: 'heavy' });
    const entry = sync({ queue: approved, issues: [issue(42)], prs: [own({ headRefOid: 'bbb' })] }).queue.issues['42'];
    expect(entry).not.toHaveProperty('ci_watch');
    expect(drainStep(entry)).toEqual({ kind: 'action', action: 'merge-gate', weight: 'light' });
  });
  test('kept on an unchanged head', () => {
    expect(sync({ queue: queue(undefined), issues: [issue(42)], prs: [own()] }).queue.issues['42'].ci_watch).toEqual(red as never);
  });
  test('kept when the sync read no head', () => {
    const { headRefOid: _omit, ...bare } = own();
    expect(sync({ queue: queue(undefined), issues: [issue(42)], prs: [bare] }).queue.issues['42'].ci_watch).toEqual(red as never);
  });
});

describe('syncQueue — a dated ai-review label', () => {
  const stale = { label: 'LGTM', head: 'bbb', current: false, updated_at: null };
  const run = (notes: string | null, read: VerdictRead = stale) =>
    sync({
      queue: { issues: { '42': { title: 't', status: 'in-flight', phase: 'review', pr: 5825, notes, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 'old' } } } } as QueueJson,
      issues: [issue(42)],
      prs: [pr(5825, { body: 'Closes #42', headRefName: 'blackhole/issue-42', headRefOid: 'bbb', labels: ['ai-review:LGTM'] })],
      verdictReads: { 5825: read },
    }).queue.issues['42'].pr_facts?.verdict;

  test('#2939 a stale LGTM is no verdict, except while the entry awaits the artifact promotion', () => {
    expect(run('ci-red')).toBeNull();
    expect(run('artifact-unpromoted')).toBeNull();
    expect(run('artifact-unpromoted', { ...stale, promoted_from: 'aaa' })).toBe('LGTM');
    expect(run('ci-red', { ...stale, promoted_from: 'aaa' })).toBeNull();
  });
});

describe('readVerdictDates', () => {
  const entryWithRead = (prNum: number, verdict_read?: VerdictRead) => ({
    title: 't',
    status: 'in-flight',
    phase: 'review',
    pr: prNum,
    ...(verdict_read ? { pr_facts: { state: 'open' as const, verdict: 'LGTM', mergeable: true, read_at: 'old', verdict_read } } : {}),
  });

  test('#3618 sibling entry lacking verdict_read does not overwrite cached verdict_read on shared PR', () => {
    const cached: VerdictRead = { label: 'LGTM', head: 'sha1', current: true, updated_at: '2026-11-17T11:00:00.000Z' };
    const queue = {
      issues: {
        '10': entryWithRead(50, cached),
        '11': entryWithRead(50),
        '12': { title: 't', status: 'in-flight', phase: 'review', pr: 50, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 'old' } },
      },
    } as QueueJson;

    // Unchanged head: cache hit, gapOf not called.
    let gapCalls = 0;
    const sameHeadPr = pr(50, { headRefOid: 'sha1', labels: ['ai-review:LGTM'], updatedAt: '2026-11-17T11:00:00.000Z' });
    const sameRes = readVerdictDates(queue, [50], [sameHeadPr], () => { gapCalls++; return null; }, () => null);
    expect(gapCalls).toBe(0);
    expect(sameRes[50]).toEqual(cached);

    // Doc-only push (sha1 -> sha2): preserves promoted_from: 'sha1'.
    const promotedPr = pr(50, { headRefOid: 'sha2', labels: ['ai-review:LGTM'], updatedAt: '2026-11-17T11:30:00.000Z' });
    const promotedRes = readVerdictDates(queue, [50], [promotedPr], () => 'stale', (from, to) => (from === 'sha1' && to === 'sha2' ? null : 'code'));
    expect(promotedRes[50]).toEqual({ label: 'LGTM', head: 'sha2', current: false, updated_at: '2026-11-17T11:30:00.000Z', promoted_from: 'sha1' });
  });

  test('#3618 ignores cross-repo keys sharing the same PR number', () => {
    const cached: VerdictRead = { label: 'LGTM', head: 'sha1', current: true, updated_at: '2026-11-17T11:00:00.000Z' };
    const prRow = pr(50, { headRefOid: 'sha1', labels: ['ai-review:LGTM'], updatedAt: '2026-11-17T11:00:00.000Z' });

    // Cross-repo entry without verdict_read cannot clobber same-repo cache.
    const queueWithCrossNoRead = {
      issues: {
        '10': entryWithRead(50, cached),
        'other#11': entryWithRead(50),
      },
    } as QueueJson;
    let gapCalls = 0;
    const res1 = readVerdictDates(queueWithCrossNoRead, [50], [prRow], () => { gapCalls++; return 'stale'; }, () => 'code');
    expect(gapCalls).toBe(0);
    expect(res1[50]).toEqual(cached);

    // Cross-repo entry WITH verdict_read cannot satisfy same-repo cache.
    const queueOnlyCross = {
      issues: {
        'other#11': entryWithRead(50, cached),
      },
    } as QueueJson;
    let gapCalls2 = 0;
    const res2 = readVerdictDates(queueOnlyCross, [50], [prRow], () => { gapCalls2++; return 'stale'; }, () => 'code');
    expect(gapCalls2).toBe(1);
    expect(res2[50]).toEqual({ label: 'LGTM', head: 'sha1', current: false, updated_at: '2026-11-17T11:00:00.000Z' });
  });

  test('#3618 prefers current or promoted_from verdict_read over stale on shared PR regardless of order', () => {
    const currentRead: VerdictRead = { label: 'LGTM', head: 'sha1', current: true, updated_at: '2026-11-17T11:00:00.000Z' };
    const promotedRead: VerdictRead = { label: 'LGTM', head: 'sha2', current: false, updated_at: '2026-11-17T11:10:00.000Z', promoted_from: 'sha1' };
    const staleRead: VerdictRead = { label: 'LGTM', head: 'sha2', current: false, updated_at: '2026-11-17T11:10:00.000Z' };

    // Stale first, current second -> current wins (cache hit on sha1).
    const prSha1 = pr(50, { headRefOid: 'sha1', labels: ['ai-review:LGTM'], updatedAt: '2026-11-17T11:00:00.000Z' });
    const qStaleThenCurrent = { issues: { '10': entryWithRead(50, staleRead), '11': entryWithRead(50, currentRead) } } as QueueJson;
    let calls1 = 0;
    expect(readVerdictDates(qStaleThenCurrent, [50], [prSha1], () => { calls1++; return 'stale'; }, () => 'code')[50]).toEqual(currentRead);
    expect(calls1).toBe(0);

    // Current first, stale second -> current still wins.
    const qCurrentThenStale = { issues: { '10': entryWithRead(50, currentRead), '11': entryWithRead(50, staleRead) } } as QueueJson;
    let calls2 = 0;
    expect(readVerdictDates(qCurrentThenStale, [50], [prSha1], () => { calls2++; return 'stale'; }, () => 'code')[50]).toEqual(currentRead);
    expect(calls2).toBe(0);

    // Stale first, promoted_from second -> promoted_from wins and carries origin across sha2 -> sha3.
    const prSha3 = pr(50, { headRefOid: 'sha3', labels: ['ai-review:LGTM'], updatedAt: '2026-11-17T11:20:00.000Z' });
    const qStaleThenPromoted = { issues: { '10': entryWithRead(50, staleRead), '11': entryWithRead(50, promotedRead) } } as QueueJson;
    expect(readVerdictDates(qStaleThenPromoted, [50], [prSha3], () => 'stale', (from, to) => (from === 'sha1' && to === 'sha3' ? null : 'code'))[50]).toEqual({
      label: 'LGTM',
      head: 'sha3',
      current: false,
      updated_at: '2026-11-17T11:20:00.000Z',
      promoted_from: 'sha1',
    });

    // Promoted_from first, stale second -> promoted_from still wins.
    const qPromotedThenStale = { issues: { '10': entryWithRead(50, promotedRead), '11': entryWithRead(50, staleRead) } } as QueueJson;
    expect(readVerdictDates(qPromotedThenStale, [50], [prSha3], () => 'stale', (from, to) => (from === 'sha1' && to === 'sha3' ? null : 'code'))[50]).toEqual({
      label: 'LGTM',
      head: 'sha3',
      current: false,
      updated_at: '2026-11-17T11:20:00.000Z',
      promoted_from: 'sha1',
    });

    // Promoted_from first, current second -> current wins.
    const qPromotedThenCurrent = { issues: { '10': entryWithRead(50, promotedRead), '11': entryWithRead(50, currentRead) } } as QueueJson;
    let calls3 = 0;
    expect(readVerdictDates(qPromotedThenCurrent, [50], [prSha1], () => { calls3++; return 'stale'; }, () => 'code')[50]).toEqual(currentRead);
    expect(calls3).toBe(0);
  });
});

describe('syncQueue — ac_count', () => {
  test('counts every checkbox line of the body, 0 when none, and refreshes on reconcile', () => {
    const ingested = sync({ issues: [issue(1, { body: '- [ ] a\n- [x] b\n* [ ] c' }), issue(2, { body: 'no boxes' })] });
    expect(ingested.queue.issues['1'].ac_count).toBe(3);
    expect(ingested.queue.issues['2'].ac_count).toBe(0);
    const again = sync({ queue: ingested.queue, issues: [issue(1, { body: '- [x] a' })] });
    expect(again.queue.issues['1'].ac_count).toBe(1);
  });

  // The shape consumer issues use: plain bullets under an Acceptance criteria heading, no checkboxes.
  const AC_SECTION = [
    '## Problem',
    '- context bullet, not a criterion',
    '',
    '## Acceptance criteria',
    '',
    '- PR #9033 reports `mergeable=MERGEABLE`',
    '- Narrow local checks pass and the rebased head is pushed once.',
    '',
    'Pareto: gain=7 effort=2 priority=63',
  ].join('\n');

  test('ingest stores the section count as ac_count, the length of acceptanceItems', () => {
    expect(parseAcCount(AC_SECTION)).toBe(acceptanceItems(AC_SECTION).length);
    expect(sync({ issues: [issue(1, { body: AC_SECTION })] }).queue.issues['1'].ac_count).toBe(2);
  });
});

describe('syncQueue — audit issues bypass the scope filter', () => {
  const auditTitle = (skill: string, mode: string, repo: string, n = 1) => `[audit] ${skill} ${mode} — ${repo} (run après ${n} PRs)`;
  const audit = (n: number, extra: Partial<ForgeIssue> = {}, labels: string[] = ['audit', 'ready']) =>
    issue(n, { title: auditTitle('x-analyze', 'full', 'blackhole', n), labels: labels.map((name) => ({ name })), ...extra });
  const scope = readScope({ scope_labels: ['blackhole/backlog', 'size:m'] });

  test('an audit issue is ingested with kind audit; a non-audit issue outside the scope is not and has no kind', () => {
    const r = sync({ scope, issues: [audit(10), issue(11, { labels: [{ name: 'blackhole/backlog' }] }), issue(12, { labels: [{ name: 'blackhole/backlog' }, { name: 'size:m' }] })] });
    expect(r.added).toEqual([10, 12]);
    expect(r.queue.issues['10']).toMatchObject({ kind: 'audit', status: 'ready' });
    expect('kind' in r.queue.issues['12']).toBe(false);
  });

  test('audit_scope_labels: [] turns the bypass off', () => {
    const r = sync({ scope: readScope({ scope_labels: ['blackhole/backlog'], audit_scope_labels: [] }), issues: [audit(10)] });
    expect(r.added).toEqual([]);
  });

  test('kind follows the labels on reconcile', () => {
    const first = sync({ scope, issues: [audit(10)] }).queue;
    const dropped = sync({ scope, queue: first, issues: [audit(10, {}, ['ready'])] });
    expect('kind' in dropped.queue.issues['10']).toBe(false);
    const regained = sync({ scope, queue: dropped.queue, issues: [audit(10)] });
    expect(regained.queue.issues['10']).toMatchObject({ kind: 'audit' });
  });

  test('lane and agent claims hold an audit entry like any other', () => {
    const r = sync({
      scope,
      lane: 'acct-a',
      issues: [audit(10, {}, ['audit', 'in-progress:other']), audit(20, { title: auditTitle('x-review', 'full', 'blackhole') }, ['audit', 'in-progress:acct-a']), audit(30, { title: auditTitle('x-docs', 'full', 'blackhole') }, ['audit', 'agent:cursor'])],
    });
    expect(r.queue.issues['10']).toMatchObject({ status: 'blocked', notes: 'another lane: in-progress:other' });
    expect(r.queue.issues['20']).toMatchObject({ status: 'ready' });
    expect(r.queue.issues['30']).toMatchObject({ status: 'blocked' });
  });

  test('two open issues with the same audit key ingest only the lowest number', () => {
    const r = sync({ scope, issues: [audit(11), audit(10)] });
    expect(r.added).toEqual([10]);
  });

  test('a queued audit entry blocks a later duplicate', () => {
    const first = sync({ scope, issues: [audit(10)] }).queue;
    const r = sync({ scope, queue: first, issues: [audit(10), audit(11)] });
    expect(r.added).toEqual([]);
    expect(Object.keys(r.queue.issues)).toEqual(['10']);
  });

  test('a different repo or mode is a different audit', () => {
    const r = sync({ scope, issues: [audit(10), audit(11, { title: auditTitle('x-analyze', 'full', 'mercure') }), audit(12, { title: auditTitle('x-analyze', 'coverage', 'blackhole') })] });
    expect(r.added).toEqual([10, 11, 12]);
  });

  test('a closed duplicate does not block a new open one', () => {
    const r = sync({ scope, issues: [audit(10, { state: 'CLOSED' }), audit(11)] });
    expect(r.added).toEqual([11]);
  });

  test('a done queue entry does not block a new open duplicate', () => {
    const queue = sync({ scope, issues: [audit(10)] }).queue;
    queue.issues['10'] = { ...queue.issues['10'], status: 'merged', phase: 'done' };
    const r = sync({ scope, queue, issues: [audit(10, { state: 'CLOSED' }), audit(11)] });
    expect(r.added).toEqual([11]);
  });
});

describe('syncQueue — touch_paths_by_label', () => {
  const MAP = { 'app:invest': ['apps/invest/**'], 'kind/ci': ['.github/**', 'scripts/**'], 'app:web': ['apps/web/**'] };
  const config = { default_touch_paths: ['src/**'], touch_paths_by_label: MAP };
  const labelled = (n: number, ...names: string[]) => issue(n, { body: 'Pareto: gain=8 effort=5 priority=48', labels: names.map((name) => ({ name })) });
  const pathsOf = (r: ReturnType<typeof sync>, n: number) => r.queue.issues?.[String(n)].touch_paths;

  test('a label-mapped issue gets the mapped paths; several labels union without duplicates, in label order', () => {
    const r = sync({ config, issues: [labelled(1, 'app:invest'), labelled(2, 'kind/ci', 'app:invest', 'kind/ci')] });
    expect(pathsOf(r, 1)).toEqual(['apps/invest/**']);
    expect(pathsOf(r, 2)).toEqual(['.github/**', 'scripts/**', 'apps/invest/**']);
  });

  test('an unmapped issue falls back to default_touch_paths; an absent map keeps today behaviour', () => {
    expect(pathsOf(sync({ config, issues: [labelled(1, 'bug')] }), 1)).toEqual(['src/**']);
    expect(pathsOf(sync({ config: { default_touch_paths: ['src/**'] }, issues: [labelled(1, 'app:invest')] }), 1)).toEqual(['src/**']);
  });

  test('a malformed map throws with the key path', () => {
    expect(() => sync({ config: { touch_paths_by_label: ['x'] as never }, issues: [issue(1)] })).toThrow('touch_paths_by_label must be an object');
    expect(() => sync({ config: { touch_paths_by_label: { a: 'src/**' } as never }, issues: [issue(1)] })).toThrow('touch_paths_by_label.a must be a string array');
  });

  test('a label named like an Object.prototype member is not a map hit', () => {
    const r = sync({ config, issues: [labelled(1, 'constructor', 'toString')] });
    expect(pathsOf(r, 1)).toEqual(['src/**']);
  });

  test('an empty mapped array falls back to default_touch_paths', () => {
    const r = sync({ config: { default_touch_paths: ['src/**'], touch_paths_by_label: { 'app:none': [] } }, issues: [labelled(1, 'app:none')] });
    expect(pathsOf(r, 1)).toEqual(['src/**']);
  });

  test('the label map beats path tokens in the title or body on ingest', () => {
    const r = sync({ config, issues: [issue(1, { title: 'fix apps/web/src/page.tsx', body: 'also `packages/shared/index.ts`.\nPareto: gain=8 effort=5 priority=48', labels: [{ name: 'app:invest' }] })] });
    expect(pathsOf(r, 1)).toEqual(['apps/invest/**']);
  });

  describe('re-sync', () => {
    const first = () => sync({ config, issues: [labelled(1, 'app:invest')] }).queue;

    test('re-stamps while the entry still holds the ingest-stamped value, when its labels change', () => {
      const r = sync({ config, queue: first(), issues: [labelled(1, 'app:web')] });
      expect(pathsOf(r, 1)).toEqual(['apps/web/**']);
    });

    test('a legacy entry holding default_touch_paths is re-stamped once the map is enabled', () => {
      const legacy = sync({ config: { default_touch_paths: ['src/**'] }, issues: [labelled(1, 'app:invest')] }).queue;
      expect(pathsOf({ queue: legacy } as never, 1)).toEqual(['src/**']);
      const r = sync({ config, queue: legacy, issues: [labelled(1, 'app:invest')] });
      expect(pathsOf(r, 1)).toEqual(['apps/invest/**']);
    });

    test('on reconcile the label map still beats path tokens: a text-stamped entry is re-stamped to the mapped paths', () => {
      const withText = (...names: string[]) => issue(1, { title: 'fix apps/web/src/page.tsx', body: 'Pareto: gain=8 effort=5 priority=48', labels: names.map((name) => ({ name })) });
      const queue = sync({ config, issues: [withText('bug')] }).queue;
      expect(pathsOf({ queue } as never, 1)).toEqual(['apps/web/src/page.tsx']);
      const r = sync({ config, queue, issues: [withText('app:invest')] });
      expect(pathsOf(r, 1)).toEqual(['apps/invest/**']);
    });

    test('never overwrites paths a planner wrote', () => {
      const queue = first();
      queue.issues['1'] = { ...queue.issues['1'], touch_paths: ['apps/invest/lib/x.ts'] };
      const r = sync({ config, queue, issues: [labelled(1, 'app:web')] });
      expect(pathsOf(r, 1)).toEqual(['apps/invest/lib/x.ts']);
    });

    test('an unchanged label set leaves the entry alone', () => {
      const r = sync({ config, queue: first(), issues: [labelled(1, 'app:invest')] });
      expect(pathsOf(r, 1)).toEqual(['apps/invest/**']);
    });
  });

  test('planWave: disjoint label-mapped trees run in one wave; the same tree still serialises', () => {
    const queue = sync({ config, issues: [labelled(1, 'app:invest'), labelled(2, 'app:web'), labelled(3, 'app:invest')] }).queue;
    const plan = planWave({ campaigns: [{ repo: 'r', issues: queue.issues }], parallelMax: 4 });
    expect(plan.units.map((u) => u.issue)).toEqual([1, 2]);
    expect(plan.held).toEqual([expect.objectContaining({ issue: 3, reason: 'overlap' })]);
  });

  test('planWave: unscoped issues all carry the default and collapse to one unit (today behaviour)', () => {
    const queue = sync({ config, issues: [labelled(1), labelled(2)] }).queue;
    const plan = planWave({ campaigns: [{ repo: 'r', issues: queue.issues }], parallelMax: 4 });
    expect(plan.units).toHaveLength(1);
  });

  test('path-token fallback extracts repo paths from title/body before falling back to default_touch_paths', () => {
    const r = sync({
      config,
      issues: [
        issue(1, {
          title: 'repo variables drift: GitHub vs ci/repo-vars.yaml',
          body: 'See https://github.com/org/repo/issues/1 and `apps/voyage/src/page.tsx`.\nPareto: gain=8 effort=5 priority=48',
          labels: [{ name: 'blackhole/backlog' }],
        }),
        issue(2, {
          title: 'chore(croissant): update apps/croissant/ config',
          body: 'Unit/integration/e2e check for `packages/shared`.\nPareto: gain=7 effort=4 priority=49',
          labels: [{ name: 'blackhole/backlog' }],
        }),
        issue(3, {
          title: 'General note with no paths',
          body: 'See https://example.com/a/b and /api/health and blackhole/backlog.\nPareto: gain=6 effort=4 priority=42',
          labels: [{ name: 'blackhole/backlog' }],
        }),
      ],
    });
    expect(pathsOf(r, 1)).toEqual(['apps/voyage/src/page.tsx', 'ci/repo-vars.yaml']);
    expect(pathsOf(r, 2)).toEqual(['packages/shared/**', 'apps/croissant/**']);
    expect(pathsOf(r, 3)).toEqual(['src/**']);

    // Disjoint extracted paths schedule in parallel instead of colliding on default_touch_paths
    const plan = planWave({ campaigns: [{ repo: 'r', issues: r.queue.issues }], parallelMax: 4 });
    expect(plan.units.map((u) => u.issue)).toEqual([2, 1, 3]);
  });

  test('reconcile upgrades legacy default_touch_paths via path-token fallback while preserving planner-authored touch_paths', () => {
    const legacy = sync({
      config: { default_touch_paths: ['src/**'] },
      issues: [issue(1, { title: 'plain title', body: '' })],
    }).queue;
    expect(pathsOf({ queue: legacy } as never, 1)).toEqual(['src/**']);

    // Legacy entry with default_touch_paths gets upgraded when issue mentions a repo path
    const upgraded = sync({
      config,
      queue: legacy,
      issues: [issue(1, { title: 'Fix drift in ci/repo-vars.yaml', body: '' })],
    });
    expect(pathsOf(upgraded, 1)).toEqual(['ci/repo-vars.yaml']);

    // Planner-authored touch_paths are preserved on reconcile even when labels or body change
    const plannedQueue = upgraded.queue;
    plannedQueue.issues['1'] = { ...plannedQueue.issues['1'], touch_paths: ['ci/repo-vars.yaml', 'scripts/check-vars.ts'] };
    const afterReconcile = sync({
      config,
      queue: plannedQueue,
      issues: [issue(1, { title: 'Fix drift in ci/repo-vars.yaml', body: '', labels: [{ name: 'app:invest' }] })],
    });
    expect(pathsOf(afterReconcile, 1)).toEqual(['ci/repo-vars.yaml', 'scripts/check-vars.ts']);
  });
});

describe('extractRepoTouchPaths — hardening', () => {
  test('prose pairs and version/host-like tokens yield nothing', () => {
    expect(extractRepoTouchPaths('ci/cd')).toEqual([]);
    expect(extractRepoTouchPaths('org/repo.git')).toEqual([]);
    expect(extractRepoTouchPaths('node/v1.2')).toEqual([]);
  });

  test('an extension longer than 8 characters is not a file', () => {
    expect(extractRepoTouchPaths('see client/server.configuration')).toEqual([]);
    expect(extractRepoTouchPaths('see scripts/lib/foo.ts')).toEqual(['scripts/lib/foo.ts']);
  });

  test('a trailing line or column suffix is stripped from a file token', () => {
    expect(extractRepoTouchPaths('see scripts/lib/foo.ts:42 and src/a.ts')).toEqual(['scripts/lib/foo.ts', 'src/a.ts']);
    expect(extractRepoTouchPaths('at scripts/lib/foo.ts:42:7')).toEqual(['scripts/lib/foo.ts']);
    expect(extractRepoTouchPaths('at scripts/lib/foo.ts:42-50')).toEqual(['scripts/lib/foo.ts']);
  });

  test('real workspace dirs, files and globs still extract', () => {
    expect(extractRepoTouchPaths('apps/voyage')).toEqual(['apps/voyage/**']);
    expect(extractRepoTouchPaths('apps/voyage/')).toEqual(['apps/voyage/**']);
    expect(extractRepoTouchPaths('src/a.ts')).toEqual(['src/a.ts']);
    expect(extractRepoTouchPaths('packages/shared/**')).toEqual(['packages/shared/**']);
    expect(extractRepoTouchPaths('ci/repo-vars.yaml')).toEqual(['ci/repo-vars.yaml']);
  });
});

describe('syncQueue — text stamp follows body edits', () => {
  const config = { default_touch_paths: ['src/**'] };
  const withBody = (body: string, labels: { name: string }[] = []) => issue(1, { title: 'plain title', body, labels });
  const pathsOf = (r: { queue: { issues?: Record<string, { touch_paths?: unknown }> } }) => r.queue.issues?.['1']?.touch_paths;

  test('an unchanged ingest stamp is re-stamped when the forge body is edited', () => {
    const queue = sync({ config, issues: [withBody('fix scripts/a.ts')] }).queue;
    const r = sync({ config, queue, issues: [withBody('fix scripts/b.ts')] });
    expect(pathsOf(r)).toEqual(['scripts/b.ts']);
  });

  test('a planner-rewritten stamp survives a body edit', () => {
    const queue = sync({ config, issues: [withBody('fix scripts/a.ts')] }).queue;
    queue.issues!['1'] = { ...queue.issues!['1'], touch_paths: ['scripts/a.ts', 'scripts/c.ts'] };
    const r = sync({ config, queue, issues: [withBody('fix scripts/b.ts')] });
    expect(pathsOf(r)).toEqual(['scripts/a.ts', 'scripts/c.ts']);
  });

  test('a label-mapped stamp is unaffected by a body edit', () => {
    const mapped = { ...config, touch_paths_by_label: { 'app:web': ['apps/web/**'] } };
    const labels = [{ name: 'app:web' }];
    const queue = sync({ config: mapped, issues: [withBody('fix scripts/a.ts', labels)] }).queue;
    const r = sync({ config: mapped, queue, issues: [withBody('fix scripts/b.ts', labels)] });
    expect(pathsOf(r)).toEqual(['apps/web/**']);
  });
});

describe('syncQueue — keeps an adopted entry adopted', () => {
  const nowMs = Date.parse(NOW);
  const ago = (h: number): string => new Date(nowMs - h * 3_600_000).toISOString();
  const PEER = 'a1b2c3d4-0000-4000-8000-000000000001';
  const foreignPr = pr(50, { headRefName: 'cursor/issue-5', body: 'Closes #5' });
  const adoptedEntry = (extra: Record<string, unknown> = {}) => ({
    issues: { '5': { title: 'five', phase: 'plan', status: 'ready', pr: 50, adopted: { pr: 50, head_ref: 'cursor/issue-5', at: NOW, stage: 'plan' }, ...extra } },
  });
  const labelled = (name: string, extra: Partial<ForgeIssue> = {}) => issue(5, { labels: [{ name }], ...extra });
  const twice = (over: Partial<Parameters<typeof syncQueue>[0]>) => {
    const first = sync({ prs: [foreignPr], ...over });
    return sync({ ...over, prs: [foreignPr], queue: first.queue });
  };
  const kept = (r: ReturnType<typeof sync>) => {
    expect(r.queue.issues['5']).toMatchObject({ status: 'ready', phase: 'plan', pr: 50, adopted: { pr: 50, stage: 'plan' } });
    expect(r.queue.issues['5'].notes ?? null).toBeNull();
  };

  test.each([
    ['a live agent label under a lane', { lane: 'claude', issues: [labelled('agent:cursor')] }],
    ['a stale in-progress:claude label', { lane: 'claude', claimLeaseHours: 24, issues: [labelled('in-progress:claude', { updatedAt: ago(48) })] }],
    ['a fresh in-progress:claude label', { lane: 'claude', issues: [labelled('in-progress:claude', { updatedAt: ago(1) })] }],
    ['a foreign-prefix PR and no lane', { issues: [issue(5)] }],
  ] as Array<[string, Partial<Parameters<typeof syncQueue>[0]>]>)('%s', (_name, over) => {
    kept(twice({ ...over, queue: adoptedEntry() }));
  });

  test.each([['carry'], ['done']])('stage %s stays adopted across two passes', (stage) => {
    const queue = adoptedEntry();
    queue.issues['5'].adopted.stage = stage;
    const r = twice({ lane: 'claude', issues: [labelled('agent:cursor')], queue });
    expect(r.queue.issues['5']).toMatchObject({ status: 'ready', phase: 'plan', pr: 50, adopted: { pr: 50, stage } });
    expect(r.queue.issues['5'].notes ?? null).toBeNull();
  });

  test('a live another-session hold still applies', () => {
    const r = sync({ queue: adoptedEntry(), issues: [issue(5)], prs: [foreignPr], peerClaims: { '5': PEER } });
    expect(r.queue.issues['5']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}` });
  });

  test('control: an inert marker (adopted.pr differs from pr) keeps the foreign hold', () => {
    const queue = adoptedEntry();
    queue.issues['5'].adopted.pr = 49;
    const r = sync({ queue, issues: [labelled('agent:cursor')], prs: [foreignPr] });
    expect(r.queue.issues['5']).toMatchObject({ status: 'blocked', notes: 'another lane: agent:cursor' });
  });
});

describe('syncQueue — same-lane peer PR guard', () => {
  const nowMs = Date.parse(NOW);
  const ago = (h: number): string => new Date(nowMs - h * 3_600_000).toISOString();
  const PEER = 'a1b2c3d4-0000-4000-8000-000000000001';
  const MAIN_ONLY = new Set(['main']);

  test('(a) cross-clone same-prefix open PR (Closes #N and branch-only Part of #N) is held, not linked, and does not advance phase', () => {
    const closingPr = pr(101, { headRefName: 'blackhole/issue-1', body: 'Closes #1' });
    const branchOnlyPr = pr(102, { headRefName: 'blackhole/issue-2-peer', body: 'Part of #2' });
    const readyQueue = {
      issues: {
        '1': { title: 'Issue 1', phase: 'plan', status: 'ready', pr: null, notes: null },
      },
    };
    const r = sync({
      queue: readyQueue,
      issues: [issue(1), issue(2)],
      prs: [closingPr, branchOnlyPr],
      localBranches: MAIN_ONLY,
    });
    expect(r.linked).toEqual([]);
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', phase: 'plan', pr: null, notes: 'open PR: blackhole/issue-1' });
    expect(r.queue.issues['2']).toMatchObject({ status: 'blocked', phase: 'handle', pr: null, notes: 'open PR: blackhole/issue-2-peer' });
  });

  test('(b) configured-lane same-lane peer PR absent from localBranches is held and not linked (including empty headRefName fallback)', () => {
    const peerPr = pr(201, { headRefName: 'acct-a/issue-10', body: 'Closes #10' });
    const emptyBranchPr = pr(202, { headRefName: '', body: 'Closes #11' });
    const r = sync({
      lane: 'acct-a',
      issues: [
        issue(10, { labels: [{ name: 'in-progress:acct-a' }], updatedAt: ago(1) }),
        issue(11, { labels: [{ name: 'in-progress:acct-a' }], updatedAt: ago(1) }),
      ],
      prs: [peerPr, emptyBranchPr],
      localBranches: MAIN_ONLY,
    });
    expect(r.linked).toEqual([]);
    expect(r.queue.issues['10']).toMatchObject({ status: 'blocked', phase: 'handle', pr: null, notes: 'open PR: acct-a/issue-10' });
    expect(r.queue.issues['11']).toMatchObject({ status: 'blocked', phase: 'handle', pr: null, notes: 'open PR: #202' });
  });

  test('(c) own local branch present in localBranches links the PR and advances to review', () => {
    const ownPr = pr(301, { headRefName: 'blackhole/issue-3', body: 'Closes #3' });
    const r = sync({
      queue: { issues: { '3': { title: 'Issue 3', phase: 'implement', status: 'ready', pr: null, notes: null } } },
      issues: [issue(3)],
      prs: [ownPr],
      localBranches: new Set(['main', 'blackhole/issue-3']),
    });
    expect(r.linked).toEqual([3]);
    expect(r.queue.issues['3']).toMatchObject({ status: 'ready', phase: 'review', pr: 301, notes: null });
  });

  test('(d) already-linked PR stays linked even when localBranches is empty', () => {
    const ownPr = pr(401, { headRefName: 'blackhole/issue-4', body: 'Closes #4' });
    const r = sync({
      queue: { issues: { '4': { title: 'Issue 4', phase: 'review', status: 'ready', pr: 401, notes: null } } },
      issues: [issue(4)],
      prs: [ownPr],
      localBranches: new Set(),
    });
    expect(r.linked).toEqual([]);
    expect(r.queue.issues['4']).toMatchObject({ status: 'ready', phase: 'review', pr: 401, notes: null });
  });

  test('(e) higher-numbered own PR (in localBranches or already linked) beats a lower-numbered unowned peer PR without a hold', () => {
    const peerPr1 = pr(500, { headRefName: 'blackhole/issue-5-peer', body: 'Closes #5' });
    const ownLocalPr = pr(501, { headRefName: 'blackhole/issue-5-mine', body: 'Closes #5' });
    const peerPr2 = pr(510, { headRefName: 'blackhole/issue-6-peer', body: 'Closes #6' });
    const ownLinkedPr = pr(511, { headRefName: 'blackhole/issue-6-mine', body: 'Closes #6' });
    const r = sync({
      queue: {
        issues: {
          '5': { title: 'Issue 5', phase: 'implement', status: 'ready', pr: null, notes: null },
          '6': { title: 'Issue 6', phase: 'review', status: 'ready', pr: 511, notes: null },
        },
      },
      issues: [issue(5), issue(6)],
      prs: [peerPr1, ownLocalPr, peerPr2, ownLinkedPr],
      localBranches: new Set(['main', 'blackhole/issue-5-mine']),
    });
    expect(r.linked).toEqual([5]);
    expect(r.queue.issues['5']).toMatchObject({ status: 'ready', phase: 'review', pr: 501, notes: null });
    expect(r.queue.issues['6']).toMatchObject({ status: 'ready', phase: 'review', pr: 511, notes: null });
  });

  test('the PR an entry works on stays its PR when an older one of the same issue is own too', () => {
    const r = sync({
      queue: { issues: { '5': { title: 'Issue 5', phase: 'review', status: 'ready', pr: 501, notes: null } } },
      issues: [issue(5)],
      prs: [pr(500, { headRefName: 'blackhole/issue-5', body: 'Closes #5' }), pr(501, { headRefName: 'blackhole/issue-5-retry', body: 'Closes #5' })],
    });
    expect(r.linked).toEqual([]);
    expect(r.queue.issues['5']).toMatchObject({ pr: 501, phase: 'review' });
  });

  describe('an own-lane PR of another clone', () => {
    const run = (over: Parameters<typeof sync>[0], prOver: Parameters<typeof pr>[1] = {}) =>
      sync({ issues: [issue(5)], prs: [pr(500, { headRefName: 'blackhole/issue-5', body: 'Closes #5', ...prOver })], localBranches: MAIN_ONLY, ...over }).queue.issues['5'];
    const claims = (over: Partial<ClaimView> = {}): ClaimView => ({ held: {}, lapsed: {}, takeable: new Set(), takenOver: {}, shared: false, ...over });

    test('is adopted once nobody holds the claim any more', () => {
      expect(run({ claims: claims() })).toMatchObject({ status: 'blocked', pr: null });
      expect(run({ claims: claims({ takeable: new Set(['5']) }) })).toMatchObject({ status: 'ready', phase: 'review', pr: 500 });
      expect(run({ claims: claims({ held: { '5': 'in-progress:claude@bbbbbbbb' } }) })).toMatchObject({ status: 'blocked', pr: null, notes: 'another lane: in-progress:claude@bbbbbbbb' });
    });

    test('of another lane is adopted when that lane held the claim and let it lapse', () => {
      const foreign = { headRefName: 'antigravity/issue-5' };
      expect(run({ claims: claims({ takeable: new Set(['5']) }) }, foreign)).toMatchObject({ status: 'blocked', pr: null });
      expect(run({ claims: claims({ takeable: new Set(['5']), lapsed: { '5': 'antigravity' } }) }, foreign)).toMatchObject({ status: 'ready', phase: 'review', pr: 500 });
    });

    test('is adopted without a claim ref after three days of silence', () => {
      const silent = '2026-01-01T00:00:00Z';
      expect(run({ issues: [issue(5, { updatedAt: silent })] }, { updatedAt: silent })).toMatchObject({ status: 'ready', phase: 'review', pr: 500 });
    });
  });

  test('an open PR whose issue another PR finished is reported as superseded', () => {
    const r = sync({
      queue: { issues: { '5': { title: 'Issue 5', phase: 'done', status: 'merged', pr: 501 } } },
      issues: [issue(5, { state: 'CLOSED' })],
      prs: [pr(500, { headRefName: 'blackhole/issue-5', body: 'Closes #5' }), pr(501, { state: 'MERGED', body: 'Closes #5' })],
    });
    expect(r.superseded).toEqual([{ pr: 500, by: 501 }]);
  });

  test('(f) in-flight and owner-gated entries keep their status and notes and do not link the peer PR', () => {
    const peerPr7 = pr(601, { headRefName: 'blackhole/issue-7', body: 'Closes #7' });
    const peerPr8 = pr(602, { headRefName: 'blackhole/issue-8', body: 'Closes #8' });
    const r = sync({
      queue: {
        issues: {
          '7': { title: 'Issue 7', phase: 'implement', status: 'in-flight', pr: null, notes: 'worker active' },
          '8': { title: 'Issue 8', phase: 'plan', status: 'blocked', pr: null, notes: 'awaiting-owner: clarify scope' },
        },
      },
      issues: [issue(7), issue(8)],
      prs: [peerPr7, peerPr8],
      localBranches: MAIN_ONLY,
    });
    expect(r.linked).toEqual([]);
    expect(r.queue.issues['7']).toMatchObject({ status: 'in-flight', phase: 'implement', pr: null, notes: 'worker active' });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', phase: 'plan', pr: null, notes: 'awaiting-owner: clarify scope' });
  });

  test('(g) closing the peer PR releases the open PR hold back to ready with notes: null', () => {
    const peerPr = pr(701, { headRefName: 'blackhole/issue-9', body: 'Closes #9' });
    const held = sync({
      issues: [issue(9)],
      prs: [peerPr],
      localBranches: MAIN_ONLY,
    });
    expect(held.queue.issues['9']).toMatchObject({ status: 'blocked', pr: null, notes: 'open PR: blackhole/issue-9' });

    const released = sync({
      queue: held.queue,
      issues: [issue(9)],
      prs: [pr(701, { headRefName: 'blackhole/issue-9', body: 'Closes #9', state: 'CLOSED' })],
      localBranches: MAIN_ONLY,
    });
    expect(released.queue.issues['9']).toMatchObject({ status: 'ready', pr: null, notes: null });
  });

  test('(h) a live adopted marker stays adopted even when its branch is absent from localBranches', () => {
    const adoptedPr = pr(801, { headRefName: 'blackhole/issue-12', body: 'Closes #12' });
    const r = sync({
      queue: {
        issues: {
          '12': {
            title: 'Issue 12',
            phase: 'plan',
            status: 'ready',
            pr: 801,
            notes: null,
            adopted: { pr: 801, head_ref: 'blackhole/issue-12', at: NOW, stage: 'plan' },
          },
        },
      },
      issues: [issue(12)],
      prs: [adoptedPr],
      localBranches: MAIN_ONLY,
    });
    expect(r.queue.issues['12']).toMatchObject({ status: 'ready', phase: 'plan', pr: 801, adopted: { pr: 801, stage: 'plan' } });
    expect(r.queue.issues['12'].notes ?? null).toBeNull();
  });

  test('(i) under a configured lane, an inactive same-lane peer PR still holds the entry without linking', () => {
    const stalePeerPr = pr(901, { headRefName: 'acct-a/issue-13', body: 'Closes #13', updatedAt: ago(48) });
    const r = sync({
      lane: 'acct-a',
      claimLeaseHours: 24,
      queue: {
        issues: {
          '13': { title: 'Issue 13', phase: 'handle', status: 'blocked', pr: null, notes: 'open PR: acct-a/issue-13' },
        },
      },
      issues: [issue(13, { labels: [{ name: 'in-progress:acct-a' }], updatedAt: ago(48) })],
      prs: [stalePeerPr],
      localBranches: MAIN_ONLY,
    });
    expect(r.linked).toEqual([]);
    expect(r.queue.issues['13']).toMatchObject({ status: 'blocked', phase: 'handle', pr: null, notes: 'open PR: acct-a/issue-13' });
  });

  test('(j) foreign-lane PR and same-clone peerClaims retain higher precedence than unowned same-lane PR hold', () => {
    const peerSameLane14 = pr(1000, { headRefName: 'blackhole/issue-14', body: 'Closes #14' });
    const foreignLane14 = pr(1005, { headRefName: 'cursor/issue-14', body: 'Closes #14' });
    const peerSameLane15 = pr(1001, { headRefName: 'blackhole/issue-15', body: 'Closes #15' });
    const r = sync({
      issues: [issue(14), issue(15)],
      prs: [peerSameLane14, foreignLane14, peerSameLane15],
      peerClaims: { '15': PEER },
      localBranches: MAIN_ONLY,
    });
    expect(r.linked).toEqual([]);
    expect(r.queue.issues['14']).toMatchObject({ status: 'blocked', pr: null, notes: 'another lane: cursor/issue-14' });
    expect(r.queue.issues['15']).toMatchObject({ status: 'blocked', pr: null, notes: `another session: ${PEER}` });
  });
});

describe('syncQueue — blocked-entry recheck', () => {
  const queueOf = (entries: Record<string, Record<string, unknown>>): QueueJson =>
    ({ issues: Object.fromEntries(Object.entries(entries).map(([n, e]) => [n, { title: `Issue ${n}`, status: 'blocked', phase: 'plan', pr: null, depends_on: [], ...e }])) }) as QueueJson;
  const recheck = (over: Partial<NonNullable<Parameters<typeof syncQueue>[0]['blockedRecheck']>> = {}) => ({
    ownerDecisions: { '78': { id: 'PD-5', at: '2026-11-17T11:00:00Z' } },
    pendingIds: new Set<string>(),
    pendingBlocks: new Set<string>(),
    readAt: NOW,
    read: new Set(['78']),
    ...over,
  });
  const parked = () => queueOf({ '78': { notes: 'awaiting-owner-on-return' } });

  test('an owner-gated entry whose Owner decision comment is no longer pending becomes ready', () => {
    const r = sync({ queue: parked(), issues: [issue(78)], blockedRecheck: recheck() });
    expect(r.queue.issues['78']).toMatchObject({ status: 'ready', notes: 'recheck-released owner-decision PD-5', recheck_decision: 'PD-5' });
    expect(r.rechecked).toEqual([{ issue: 78, reason: 'owner-decision', ref: 'PD-5' }]);
  });

  test.each(['', '; merge-order cycle with #9'])('exhausted CI fix rounds are released by neither an older decision nor a blocker that landed%s', (beside) => {
    const notes = `awaiting-user: CI fix rounds exhausted at 3/3 on PR #90${beside}`;
    const r = sync({ queue: queueOf({ '78': { notes, pr: 90, review_iteration: 3 } }), issues: [issue(78), issue(9, { state: 'CLOSED' })], blockedRecheck: recheck() });
    expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', notes, review_iteration: 3 });
    expect(r.rechecked).toEqual([]);
  });

  test('issue 2869: a released entry keeps its low-ROI marker', () => {
    const q = queueOf({ '78': { notes: 'awaiting-owner-on-return', low_roi_asked: true } });
    const r = sync({ queue: q, issues: [issue(78)], blockedRecheck: recheck() });
    expect(r.queue.issues['78']).toMatchObject({ status: 'ready', low_roi_asked: true });
  });

  test('a decision still pending keeps the entry blocked', () => {
    const r = sync({ queue: parked(), issues: [issue(78)], blockedRecheck: recheck({ pendingIds: new Set(['PD-5']) }) });
    expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', notes: 'awaiting-owner-on-return' });
    expect(r.rechecked).toEqual([]);
  });

  test('a decision already used to release the entry does not release it again', () => {
    const q = queueOf({ '78': { notes: 'awaiting-owner-on-return', recheck_decision: 'PD-5' } });
    expect(sync({ queue: q, issues: [issue(78)], blockedRecheck: recheck() }).rechecked).toEqual([]);
  });

  test('an entry a pending decision blocks stays blocked next to an answered older decision', () => {
    const r = sync({ queue: parked(), issues: [issue(78)], blockedRecheck: recheck({ pendingIds: new Set(['PD-90']), pendingBlocks: new Set(['78']) }) });
    expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', notes: 'awaiting-owner-on-return' });
    expect(r.rechecked).toEqual([]);
  });

  test('a read entry whose decision already released it records recheck_at so it is not read again', () => {
    const q = queueOf({ '78': { notes: 'awaiting-owner-on-return', recheck_decision: 'PD-5' } });
    const r = sync({ queue: q, issues: [issue(78)], blockedRecheck: recheck() });
    expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', recheck_at: NOW });
  });

  test('notes that cite an issue as context (tracker, sequence, duplicate) never release on its closure', () => {
    for (const notes of ['tracking issue for #40', 'phase 2 in sequence after #40', 'duplicate of #40']) {
      const r = sync({ queue: queueOf({ '8': { notes } }), issues: [issue(8), issue(40, { state: 'CLOSED' })] });
      expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes });
    }
  });

  test('a split parent worded as a tracking issue stays blocked once a child #N in its notes landed', () => {
    const notes = 'tracking issue: in-repo children #7-#9';
    const q = queueOf({ '8': { notes } });
    const r = sync({ queue: q, issues: [issue(8), issue(7, { state: 'CLOSED' })], prs: [pr(7, { state: 'MERGED', mergedAt: NOW })] });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes });
    expect(r.rechecked).toEqual([]);
  });

  test('a read entry with no decision comment records recheck_at and stays blocked', () => {
    const r = sync({ queue: parked(), issues: [issue(78)], blockedRecheck: recheck({ ownerDecisions: {} }) });
    expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', recheck_at: NOW });
  });

  describe('a decision older than the entry recheck_at is stale', () => {
    const reparked = (at: string | null) => {
      const q = queueOf({ '78': { notes: 'awaiting-owner-on-return', recheck_at: '2026-11-20T00:00:00Z' } });
      return sync({ queue: q, issues: [issue(78)], blockedRecheck: recheck({ ownerDecisions: { '78': { id: 'PD-5', at } } }) });
    };

    test('a comment older than recheck_at does not release and recheck_at advances', () => {
      const r = reparked('2026-11-17T11:00:00Z');
      expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', notes: 'awaiting-owner-on-return', recheck_at: NOW });
      expect(r.rechecked).toEqual([]);
    });

    test('a comment newer than recheck_at releases', () => {
      const r = reparked('2026-11-21T11:00:00Z');
      expect(r.queue.issues['78']).toMatchObject({ status: 'ready', recheck_decision: 'PD-5', recheck_at: NOW });
      expect(r.rechecked).toEqual([{ issue: 78, reason: 'owner-decision', ref: 'PD-5' }]);
    });

    test('a comment with no timestamp does not release', () => {
      const r = reparked(null);
      expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', recheck_at: NOW });
      expect(r.rechecked).toEqual([]);
    });

    test('an unparseable timestamp does not release', () => {
      const r = reparked('not-a-date');
      expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', recheck_at: NOW });
      expect(r.rechecked).toEqual([]);
    });

    test('an entry with no recheck_at still releases on any answered decision', () => {
      expect(sync({ queue: parked(), issues: [issue(78)], blockedRecheck: recheck({ ownerDecisions: { '78': { id: 'PD-5', at: null } } }) }).rechecked).toEqual([
        { issue: 78, reason: 'owner-decision', ref: 'PD-5' },
      ]);
    });
  });

  test('an entry that was not read keeps its recheck_at and stays blocked', () => {
    const q = queueOf({ '78': { notes: 'awaiting-owner-on-return', recheck_at: 'old' } });
    const r = sync({ queue: q, issues: [issue(78)], blockedRecheck: recheck({ ownerDecisions: {}, read: new Set() }) });
    expect(r.queue.issues['78']).toMatchObject({ status: 'blocked', recheck_at: 'old' });
  });

  test('a split parent stays blocked in phase done when its children land: it has no work of its own', () => {
    const r = sync({ queue: queueOf({ '8': { phase: 'done', depends_on: [7], notes: 'split' } }), issues: [issue(8), issue(7, { state: 'CLOSED' })] });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', phase: 'done' });
    expect(r.rechecked).toEqual([]);
  });

  test('a blocked entry whose depends_on blocker closed becomes ready; an open blocker keeps it blocked', () => {
    const q = queueOf({ '8': { depends_on: [7], notes: 'blocked' } });
    const done = sync({ queue: q, issues: [issue(8), issue(7, { state: 'CLOSED' })] });
    expect(done.queue.issues['8']).toMatchObject({ status: 'ready', notes: 'recheck-released blocker-landed #7' });
    expect(done.rechecked).toEqual([{ issue: 8, reason: 'blocker-landed', ref: '#7' }]);
    const open = sync({ queue: q, issues: [issue(8), issue(7)] });
    expect(open.queue.issues['8']).toMatchObject({ status: 'blocked', notes: 'blocked' });
  });

  test('a blocker named in notes releases once its PR merged, and every blocker must have landed', () => {
    const q = queueOf({ '8': { notes: 'blocked on #9 and #10' } });
    const merged = pr(9, { state: 'MERGED', mergedAt: '2026-11-17T10:00:00Z' });
    expect(sync({ queue: q, issues: [issue(8)], prs: [merged] }).queue.issues['8']).toMatchObject({ status: 'blocked' });
    const both = sync({ queue: q, issues: [issue(8), issue(10, { state: 'CLOSED' })], prs: [merged] });
    expect(both.queue.issues['8']).toMatchObject({ status: 'ready', notes: 'recheck-released blocker-landed #9,#10' });
  });

  test('a merge-order cycle releases when the other issue lands, and on an owner decision', () => {
    const q = queueOf({ '8': { notes: 'merge-order cycle with #9' } });
    const landed = sync({ queue: q, issues: [issue(8), issue(9, { state: 'CLOSED' })], blockedRecheck: recheck({ ownerDecisions: {}, read: new Set(['8']) }) });
    expect(landed.queue.issues['8']).toMatchObject({ status: 'ready', notes: 'recheck-released blocker-landed #9' });
    const answered = sync({ queue: q, issues: [issue(8), issue(9)], blockedRecheck: recheck({ ownerDecisions: { '8': { id: 'PD-5', at: '2026-11-17T10:00:00Z' } }, read: new Set(['8']) }) });
    expect(answered.queue.issues['8']).toMatchObject({ status: 'ready', notes: 'recheck-released owner-decision PD-5' });
    expect(sync({ queue: q, issues: [issue(8), issue(9)] }).queue.issues['8']).toMatchObject({ status: 'blocked' });
  });

  test.each(['awaiting-user: do not merge, was a merge-order cycle with #9', 'awaiting-design-approval (also on a merge-order cycle with #9)', 'blocked-escalated:Transient:merge-order cycle with #9'])('an owner gate that only mentions a cycle stays when the other issue lands: %s', (notes) => {
    const r = sync({ queue: queueOf({ '8': { notes } }), issues: [issue(8), issue(9, { state: 'CLOSED' })] });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes });
  });

  test('a merge-order cycle that also carries the owner label waits for the owner', () => {
    const q = queueOf({ '8': { notes: 'merge-order cycle with #9', labels: ['needs-owner'] } });
    const r = sync({ queue: q, issues: [issue(8, { labels: [{ name: 'needs-owner' }] }), issue(9, { state: 'CLOSED' })] });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked' });
  });

  describe('with a configured owner-gate label', () => {
    const config = { decisions: { owner_gate: { pending_label: 'gate:pending' } } } as never;
    const labelled = (number: number) => issue(number, { labels: [{ name: 'gate:pending' }] });
    const held = (extra: Record<string, unknown>) => queueOf({ '8': { labels: ['gate:pending'], ...extra } });

    test.each<[string, Record<string, unknown>]>([
      ['a blocker that landed', { depends_on: [7], notes: 'blocked' }],
      ['the other side of its merge-order cycle landing', { notes: 'merge-order cycle with #7' }],
    ])('the entry is not released by %s', (_case, extra) => {
      const r = sync({ queue: held(extra), issues: [labelled(8), issue(7, { state: 'CLOSED' })], config });
      expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes: extra.notes as string });
      expect(r.rechecked).toEqual([]);
    });

    test('an owner decision releases the entry', () => {
      const answered = recheck({ ownerDecisions: { '8': { id: 'PD-5', at: null } }, read: new Set(['8']) });
      const r = sync({ queue: held({ notes: null }), issues: [labelled(8)], config, blockedRecheck: answered });
      expect(r.rechecked).toEqual([{ issue: 8, reason: 'owner-decision', ref: 'PD-5' }]);
    });
  });

  test.each(['investigator-escalated', 'dispatch-refused'])('an entry noted %s keeps its note when a blocker lands', (notes) => {
    const r = sync({ queue: queueOf({ '8': { depends_on: [7], notes } }), issues: [issue(8), issue(7, { state: 'CLOSED' })] });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes });
  });

  test('a blocker already done in the queue and closed on the forge releases without a closed-list read', () => {
    const q = queueOf({ '8': { depends_on: [7], notes: 'blocked' }, '7': { status: 'merged' } });
    const r = sync({ queue: q, issues: [issue(8)] });
    expect(r.queue.issues['8']).toMatchObject({ status: 'ready', notes: 'recheck-released blocker-landed #7' });
  });

  test('a pending decision that blocks a non-owner-gated entry keeps it blocked despite a landed blocker', () => {
    const q = queueOf({ '8': { depends_on: [7], notes: 'blocked' } });
    const r = sync({ queue: q, issues: [issue(8), issue(7, { state: 'CLOSED' })], blockedRecheck: recheck({ ownerDecisions: {}, pendingBlocks: new Set(['8']), read: new Set() }) });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes: 'blocked' });
    expect(r.rechecked).toEqual([]);
  });

  test('a PR outside the window counts only through its landing read', () => {
    const q = queueOf({ '8': { notes: 'blocked on #9' } });
    const landing = { state: 'merged' as const, mergedAt: '2026-11-17T10:00:00Z', mergeCommitSha: null };
    expect(sync({ queue: q, issues: [issue(8)], landings: { 9: landing } }).queue.issues['8'].status).toBe('ready');
    expect(sync({ queue: q, issues: [issue(8)], landings: { 9: null } }).queue.issues['8'].status).toBe('blocked');
  });

  test('an unreadable blocker stays blocked', () => {
    const q = queueOf({ '8': { depends_on: [7] } });
    expect(sync({ queue: q, issues: [issue(8)] }).queue.issues['8'].status).toBe('blocked');
  });

  test('a blocker closed unmerged on the forge as a PR is not a landing', () => {
    const q = queueOf({ '8': { notes: 'blocked on #9' } });
    expect(sync({ queue: q, issues: [issue(8)], prs: [pr(9, { state: 'CLOSED' })] }).queue.issues['8'].status).toBe('blocked');
  });

  test.each([
    ['linked-pr-landed #7', { pr: 7 }],
    ['needs-chef', {}],
    ['needs-chef: github-workflows', {}],
    ['merge-conflict-semantic:a.ts,b.ts after #7', {}],
    ['waiting-on-trunk-fix #7', {}],
    ['ci-red #7', {}],
    ['restack #7', {}],
    ['blocked-escalated:Permanent:2 on #7', {}],
  ])('never releases the note %p', (notes, extra) => {
    const q = queueOf({ '8': { depends_on: [7], notes, ...extra } });
    const r = sync({ queue: q, issues: [issue(8), issue(7, { state: 'CLOSED' })], prs: [pr(7, { state: 'MERGED', mergedAt: NOW })] });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes });
    expect(r.rechecked).toEqual([]);
  });

  test('a lane hold and a peer hold are never released by a landed blocker', () => {
    const q = queueOf({ '8': { depends_on: [7], notes: 'another lane: in-progress:codex' }, '9': { depends_on: [7], notes: 'another session: s-1' } });
    const r = sync({
      queue: q,
      issues: [issue(8, { labels: [{ name: 'in-progress:codex' }] }), issue(9), issue(7, { state: 'CLOSED' })],
      peerClaims: { '9': 's-1' },
    });
    expect(r.queue.issues['8']).toMatchObject({ status: 'blocked', notes: 'another lane: in-progress:codex' });
    expect(r.queue.issues['9']).toMatchObject({ status: 'blocked', notes: 'another session: s-1' });
    expect(r.rechecked).toEqual([]);
  });

  test('an in-flight entry is never touched', () => {
    const q = queueOf({ '8': { status: 'in-flight', depends_on: [7], notes: 'blocked' } });
    const r = sync({ queue: q, issues: [issue(8), issue(7, { state: 'CLOSED' })] });
    expect(r.queue.issues['8']).toMatchObject({ status: 'in-flight', notes: 'blocked' });
    expect(r.rechecked).toEqual([]);
  });

  test('an owner-gated entry is released by a decision only, never by its dependencies', () => {
    const q = queueOf({ '8': { depends_on: [7], notes: 'awaiting-plan-approval' } });
    expect(sync({ queue: q, issues: [issue(8), issue(7, { state: 'CLOSED' })] }).queue.issues['8'].status).toBe('blocked');
  });

  test('applying the sync again to the released result changes nothing', () => {
    const first = sync({ queue: queueOf({ '8': { depends_on: [7] } }), issues: [issue(8), issue(7, { state: 'CLOSED' })] });
    const again = sync({ queue: first.queue, issues: [issue(8), issue(7, { state: 'CLOSED' })] });
    expect(again.rechecked).toEqual([]);
    expect(again.queue.issues['8']).toEqual(first.queue.issues['8']);
  });
});

describe('blockedEntriesToRead', () => {
  const entry = (extra: Record<string, unknown> = {}) => ({ title: 't', status: 'blocked', phase: 'plan', notes: 'awaiting-owner-on-return', ...extra });
  const q = (entries: Record<string, Record<string, unknown>>) => ({ issues: entries }) as QueueJson;

  test('picks owner-gated blocked entries on open issues, newest update first, capped', () => {
    const queue = q({ '1': entry(), '2': entry(), '3': entry(), '4': entry({ notes: 'blocked on #1' }), '5': entry({ status: 'ready' }), '6': entry({ notes: 'blocked-escalated:Permanent:3' }) });
    const issues = [1, 2, 3, 4, 5, 6].map((n) => issue(n, { updatedAt: `2026-11-1${n}T00:00:00Z` }));
    expect(blockedEntriesToRead(queue, issues, 2)).toEqual([3, 2]);
    expect(blockedEntriesToRead(queue, issues, BLOCKED_RECHECK_COMMENT_CAP)).toEqual([3, 2, 1]);
  });

  test('skips an issue not updated since the entry last read it, and one that is not open', () => {
    const queue = q({ '1': entry({ recheck_at: '2026-11-15T00:00:00Z' }), '2': entry({ recheck_at: '2026-11-10T00:00:00Z' }), '3': entry() });
    const issues = [issue(1, { updatedAt: '2026-11-14T00:00:00Z' }), issue(2, { updatedAt: '2026-11-14T00:00:00Z' }), issue(3, { state: 'CLOSED' })];
    expect(blockedEntriesToRead(queue, issues, 25)).toEqual([2]);
  });

  test('skips the keys a pending decision blocks', () => {
    const queue = q({ '1': entry(), '2': entry() });
    const issues = [issue(1, { updatedAt: '2026-11-11T00:00:00Z' }), issue(2, { updatedAt: '2026-11-12T00:00:00Z' })];
    expect(blockedEntriesToRead(queue, issues, 25, new Set(['2']))).toEqual([1]);
  });

  test('an entry that carries the configured owner-gate label is among them', () => {
    const queue = q({ '1': entry({ notes: null, labels: ['gate:pending'] }) });
    expect(blockedEntriesToRead(queue, [issue(1)], 25, new Set(), 'gate:pending')).toEqual([1]);
  });

  test('an entry that waits for acceptance is not among them', () => {
    const queue = q({ '1': entry(), '2': entry({ awaiting_acceptance: true, notes: OUTSIDE_AUTHOR }) });
    expect(blockedEntriesToRead(queue, [issue(1), outside(2)], 25)).toEqual([1]);
  });

  test('a null queue reads nothing', () => {
    expect(blockedEntriesToRead(null, [], 25)).toEqual([]);
  });
});

describe('acceptancesToRead', () => {
  const numbers = (issues: ForgeIssue[], entries: Record<string, Record<string, unknown>> = {}, scope = {}, cap = 25) =>
    acceptancesToRead({ issues: entries } as QueueJson, issues, scope, new Set(['helper[bot]']), cap).map((i) => i.number);

  test('behind the cap every issue can be drawn, whatever was updated after it', () => {
    const rows = Array.from({ length: 30 }, (_, i) => outside(i + 1, { updatedAt: `2026-11-12T00:00:${String(i + 1).padStart(2, '0')}Z` }));
    const read = (draw: number) => acceptancesToRead(null, rows, {}, new Set(), 25, () => draw).map((i) => i.number);
    const newest = Array.from({ length: 20 }, (_, i) => 30 - i);
    expect(read(0)).toEqual([...newest, 10, 9, 8, 7, 6]);
    expect(read(0.95)).toEqual([...newest, 1, 10, 9, 8, 7]);
  });

  test('picks the open issues of authors who are not trusted, queued or in scope, newest update first, capped', () => {
    const go = { labels: [{ name: 'go' }] };
    const rows = [issue(1, go), outside(2, { ...go, updatedAt: '2026-11-12T00:00:00Z' }), outside(3, { ...go, author: { login: 'helper[bot]' } }), outside(4, { ...go, state: 'CLOSED' }), outside(5), outside(6, { updatedAt: '2026-11-13T00:00:00Z' }), issue(7, { ...go, author: undefined, authorAssociation: undefined })];
    const queued = { '6': { status: 'blocked', awaiting_acceptance: true } };
    expect(numbers(rows, queued, { labels: ['go'] })).toEqual([6, 2, 7]);
    expect(numbers(rows, queued, { labels: ['go'] }, 1)).toEqual([6]);
  });

  test('leaves out a text the owner accepted and a finished entry, and picks an edited text', () => {
    const accepted = { status: 'ready', accepted_text: textDigest(outside(1)) };
    expect(numbers([outside(1)], { '1': accepted })).toEqual([]);
    expect(numbers([outside(1, { body: 'More' })], { '1': accepted })).toEqual([1]);
    expect(numbers([outside(1)], { '1': { status: 'merged' } })).toEqual([]);
  });

  test('an acceptance takes the mark off a finished entry whose issue is open, and leaves it finished', () => {
    const edited = outside(1, { body: 'More' });
    const merged = { issues: { '1': { title: 'Issue 1', status: 'merged', phase: 'done', pr: 7, accepted_text: textDigest(outside(1)) } } } as unknown as QueueJson;
    const marked = sync({ queue: merged, issues: [edited] }).queue;
    expect(marked.issues['1']).toMatchObject({ status: 'merged', awaiting_acceptance: true });
    expect(acceptancesToRead(marked, [edited], {}, new Set(), 25).map((i) => i.number)).toEqual([1]);
    const accepted = sync({ queue: marked, issues: [edited], ...ACCEPTED }).queue.issues['1'];
    expect(accepted).toMatchObject({ status: 'merged', accepted_text: textDigest(edited) });
    expect(accepted.awaiting_acceptance).toBeUndefined();
  });
});

describe('syncQueue — needs-chef PR label hold', () => {
  test('open own PR with needs-chef label sets notes to needs-chef even after clearing a prior lane hold, and drainStep/planWave hold it as owner-merge', () => {
    const queue = {
      issues: {
        '2550': {
          title: 'Workflow tweak',
          phase: 'handle',
          status: 'blocked',
          pr: null,
          touch_paths: ['.github/workflows/**'],
          notes: 'another lane: in-progress:antigravity',
        },
        '2551': {
          title: 'Sibling workflow issue',
          phase: 'handle',
          status: 'ready',
          pr: null,
          touch_paths: ['.github/workflows/**'],
          pareto: { gain: 7, effort: 2, priority: 63 },
          notes: null,
        },
      },
    } as unknown as QueueJson;
    const r = sync({
      queue,
      lane: 'antigravity',
      issues: [
        issue(2550, { labels: [{ name: 'in-progress:antigravity' }] }),
        issue(2551, { body: 'Pareto: gain=7 effort=2 priority=63' }),
      ],
      prs: [
        pr(2555, {
          headRefName: 'antigravity/issue-2550',
          body: 'Closes #2550',
          labels: ['ai-review:LGTM', 'needs-chef'],
        }),
      ],
    });
    expect(r.queue.issues['2550']).toMatchObject({
      status: 'ready',
      phase: 'review',
      pr: 2555,
      notes: 'needs-chef',
    });
    expect(drainStep(r.queue.issues['2550'])).toEqual({ kind: 'held', reason: 'owner-merge', weight: null });
    const plan = planWave({ campaigns: [{ repo: 'r', issues: r.queue.issues }], parallelMax: 4 });
    expect(plan.held).toContainEqual({ id: 'r#2550', issue: 2550, reason: 'owner-merge' });
    expect(plan.units.map((u) => u.issue)).toEqual([2551]);
    expect(plan.actions).toEqual([]);
  });

  test('preserves an existing detailed needs-chef note when the needs-chef label is present', () => {
    const queue = {
      issues: {
        '10': { title: 't', phase: 'review', status: 'in-flight', pr: 100, notes: 'needs-chef: github-workflows' },
      },
    } as unknown as QueueJson;
    const r = sync({
      queue,
      issues: [issue(10)],
      prs: [pr(100, { headRefName: 'blackhole/issue-10', body: 'Closes #10', labels: ['needs-chef'] })],
    });
    expect(r.queue.issues['10'].notes).toBe('needs-chef: github-workflows');
    expect(drainStep(r.queue.issues['10'])).toEqual({ kind: 'held', reason: 'owner-merge', weight: null });
  });

  test('never overwrites higher-precedence active hold notes even when the open PR carries needs-chef', () => {
    const holds = [
      'another lane: agent:cursor',
      'open PR: renovate/x',
      'another session: peer-1',
      'awaiting-owner-on-return',
      'awaiting-user-clarification',
      'waiting-on-trunk-fix #12',
      'delivered-at-LGTM',
      'needs-owner: clarify',
      'blocked-escalated:Permanent:2',
    ];
    for (const notes of holds) {
      const queue = {
        issues: {
          '10': { title: 't', phase: 'review', status: 'blocked', pr: 100, notes },
        },
      } as unknown as QueueJson;
      const r = sync({
        queue,
        issues: [issue(10)],
        prs: [pr(100, { headRefName: 'blackhole/issue-10', body: 'Closes #10', labels: ['needs-chef'] })],
        peersUnreadable: true,
        ...(notes === 'another lane: agent:cursor' ? { issues: [issue(10, { labels: [{ name: 'agent:cursor' }] })] } : {}),
        ...(notes === 'open PR: renovate/x' ? { prs: [pr(100, { headRefName: 'renovate/x', body: 'Closes #10', labels: ['needs-chef'] })] } : {}),
      });
      expect(r.queue.issues['10'].notes).toBe(notes);
    }
  });

  test('removing the needs-chef label on the forge clears a bare sync-written needs-chef note and resumes drainStep', () => {
    const queue = {
      issues: {
        '10': { title: 't', phase: 'review', status: 'ready', pr: 100, route: {}, notes: 'needs-chef' },
        '11': { title: 't', phase: 'review', status: 'in-flight', pr: 101, notes: 'needs-chef: github-workflows' },
        '12': { title: 't', phase: 'review', status: 'ready', pr: 102, notes: 'needs-chef' },
      },
    } as unknown as QueueJson;
    const r = sync({
      queue,
      issues: [issue(10), issue(11), issue(12)],
      prs: [
        pr(100, { headRefName: 'blackhole/issue-10', body: 'Closes #10', labels: ['ai-review:LGTM'] }),
        pr(101, { headRefName: 'blackhole/issue-11', body: 'Closes #11', labels: [] }),
        pr(102, { headRefName: 'blackhole/issue-12', body: 'Closes #12' }), // labels absent -> fail closed
      ],
    });
    expect(r.queue.issues['10'].notes).toBeNull();
    expect(drainStep(r.queue.issues['10'])).toEqual({ kind: 'action', action: 'merge-gate', weight: 'light' });
    // Detailed locally-written note is preserved even when labels omits needs-chef
    expect(r.queue.issues['11'].notes).toBe('needs-chef: github-workflows');
    // Unread labels (undefined) fail closed and keep the bare sync marker
    expect(r.queue.issues['12'].notes).toBe('needs-chef');
  });

  test('open PR without needs-chef label leaves unrelated notes and null untouched', () => {
    const queue = {
      issues: {
        '10': { title: 't', phase: 'review', status: 'ready', pr: 100, notes: null },
        '11': { title: 't', phase: 'review', status: 'in-flight', pr: 101, notes: 'worker on it' },
      },
    } as unknown as QueueJson;
    const r = sync({
      queue,
      issues: [issue(10), issue(11)],
      prs: [
        pr(100, { headRefName: 'blackhole/issue-10', body: 'Closes #10', labels: ['ai-review:LGTM'] }),
        pr(101, { headRefName: 'blackhole/issue-11', body: 'Closes #11', labels: [] }),
      ],
    });
    expect(r.queue.issues['10'].notes).toBeNull();
    expect(r.queue.issues['11'].notes).toBe('worker on it');
  });
});

describe('syncQueue — open_agent_prs (#3403)', () => {
  test('records all open agent PRs (including other lanes, custom lanes, and untracked agent PRs) and excludes human, fork, bot, and closed PRs', () => {
    const r = sync({
      lane: 'acct-a',
      issues: [issue(1, { labels: [{ name: 'in-progress:acct-a' }] }), issue(2, { labels: [{ name: 'in-progress:codex' }] })],
      prs: [
        pr(101, { headRefName: 'acct-a/issue-1', body: 'Closes #1', draft: false }),
        pr(102, { headRefName: 'codex/issue-2', body: 'Closes #2', draft: true }),
        pr(103, { headRefName: 'claude/issue-99', body: 'Closes #99' }), // untracked + draft unread
        pr(104, { headRefName: 'feat/human-work', body: 'Closes #3', draft: false }),
        pr(105, { headRefName: 'antigravity/issue-4', headRepoIsFork: true, draft: false }),
        pr(106, { headRefName: 'dependabot/npm/ts-6', draft: false }),
        pr(107, { headRefName: 'renovate/bun-1.x', draft: false }),
        pr(108, { headRefName: 'blackhole/issue-8', state: 'MERGED', mergedAt: NOW, draft: false }),
        pr(109, { headRefName: 'blackhole/issue-9', state: 'CLOSED', draft: false }),
      ],
    });
    expect(r.queue.issues['1'].pr).toBe(101);
    expect(r.queue.issues['2']).toMatchObject({ pr: null, notes: 'another lane: in-progress:codex' });
    expect(r.queue.open_agent_prs).toEqual([
      { number: 101, draft: false },
      { number: 102, draft: true },
      { number: 103 },
    ]);
    // Once those PRs close/merge, the next sync clears open_agent_prs to [].
    const next = sync({ queue: r.queue, lane: 'acct-a', issues: [issue(1), issue(2)], prs: [] });
    expect(next.queue.open_agent_prs).toEqual([]);
  });

  test('prefers openPrs over the merged-PR window when provided separately', () => {
    const r = sync({
      issues: [issue(1)],
      prs: [pr(200, { headRefName: 'blackhole/issue-1', body: 'Closes #1', draft: false })],
      openPrs: [
        pr(50, { headRefName: 'claude/issue-50', draft: false }),
        pr(200, { headRefName: 'blackhole/issue-1', body: 'Closes #1', draft: false }),
      ],
    });
    expect(r.queue.open_agent_prs).toEqual([
      { number: 50, draft: false },
      { number: 200, draft: false },
    ]);
  });

  test('an open list that was not read keeps the earlier entries the window does not show, and drops the ones it shows as landed', () => {
    const earlier: QueueJson = { issues: {}, open_agent_prs: [{ number: 50, draft: true }, { number: 60 }, { number: 200, draft: true }] };
    const prs = [
      pr(60, { headRefName: 'codex/issue-6', state: 'MERGED', mergedAt: NOW }),
      pr(200, { headRefName: 'blackhole/issue-1', body: 'Closes #1', draft: false }),
      pr(210, { headRefName: 'claude/issue-2', draft: false }),
    ];
    const r = sync({ queue: earlier, issues: [issue(1)], prs, openPrsUnread: true });
    expect(r.queue.open_agent_prs).toEqual([
      { number: 50, draft: true },
      { number: 200, draft: false },
      { number: 210, draft: false },
    ]);
  });

  test('an open list that was not read drops an earlier entry whose own read says it landed', () => {
    const landing = { mergedAt: null, mergeCommitSha: null };
    const landings = { 50: { ...landing, state: 'closed-unmerged' as const }, 51: { ...landing, state: 'merged' as const }, 52: { ...landing, state: 'open' as const }, 53: null };
    const earlier: QueueJson = { issues: {}, open_agent_prs: [50, 51, 52, 53, 54].map((number) => ({ number, draft: false })) };
    const r = sync({ queue: earlier, issues: [issue(1)], prs: [], landings, openPrsUnread: true });
    expect(r.queue.open_agent_prs?.map((p) => p.number)).toEqual([52, 53, 54]);
  });

  test('an open list that was not read and has no earlier one is left out, never written cut off', () => {
    const r = sync({ issues: [issue(1)], prs: [pr(200, { headRefName: 'blackhole/issue-1', body: 'Closes #1', draft: false })], openPrsUnread: true });
    expect(r.queue).not.toHaveProperty('open_agent_prs');
  });
});
