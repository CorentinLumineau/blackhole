import { describe, expect, test } from 'bun:test';
import type { ForgeAdapter, ForgePr, IssueComment } from './forge-adapter/types.ts';
import * as openPrCap from './open-pr-cap.ts';
import {
  AGENT_BRANCH_PREFIXES,
  executeStaleAgentPrHygiene,
  isAgentPr,
  isStaleAgentPrCandidate,
  planStaleAgentPrAction,
  readOwnerApprovedLabels,
  STALE_AGENT_PR,
  withoutStaleNotices,
} from './stale-agent-pr.ts';

const DAY_MS = 86_400_000;
const NOW = Date.parse('2026-12-14T12:00:00Z');
const daysAgo = (days: number): string => new Date(NOW - days * DAY_MS).toISOString();

const makePr = (number: number, extra: Partial<ForgePr> = {}): ForgePr => ({
  number,
  title: `PR #${number}`,
  body: '',
  headRefName: `antigravity/issue-${number}`,
  state: 'OPEN',
  mergedAt: null,
  updatedAt: daysAgo(1),
  labels: [],
  ...extra,
});

describe('STALE_AGENT_PR templates & markers', () => {
  test('formats warn, close, and superseded bodies with expected markers', () => {
    expect(STALE_AGENT_PR.warnBody()).toContain(STALE_AGENT_PR.MARKER_STALE);
    expect(STALE_AGENT_PR.warnBody(10, 4)).toContain('10 days');
    expect(STALE_AGENT_PR.warnBody(10, 4)).toContain('4 days');
    expect(STALE_AGENT_PR.closeBody(5)).toContain('5 days');
    expect(STALE_AGENT_PR.closeBody()).toContain('branch has been kept');
    expect(STALE_AGENT_PR.supersededBody(42)).toContain(STALE_AGENT_PR.MARKER_SUPERSEDED);
    expect(STALE_AGENT_PR.supersededBody(42)).toContain('#42');
  });
});

describe('readOwnerApprovedLabels', () => {
  test('always includes owner-approved and merges configured label', () => {
    expect([...readOwnerApprovedLabels({})]).toEqual(['owner-approved']);
    expect([...readOwnerApprovedLabels({ decisions: { owner_gate: { approved_label: '  approved-by-me  ' } } })]).toEqual([
      'owner-approved',
      'approved-by-me',
    ]);
  });
});

describe('isStaleAgentPrCandidate & planStaleAgentPrAction', () => {
  const approved = new Set(['owner-approved']);

  test('detects warn after 7 days and close 3 days after unanswered warning', () => {
    const stalePr = makePr(1, { updatedAt: daysAgo(7) });
    expect(isStaleAgentPrCandidate(stalePr, { now: NOW, approvedLabels: approved })).toBe(true);
    expect(planStaleAgentPrAction(stalePr, [], { now: NOW, approvedLabels: approved })).toEqual({
      kind: 'warn',
      pr: 1,
      headRefName: 'antigravity/issue-1',
      inactiveDays: 7,
    });

    const warnAt = daysAgo(3);
    const warnedPr = makePr(2, { updatedAt: warnAt });
    const comments: IssueComment[] = [{ id: 1, body: STALE_AGENT_PR.warnBody(), createdAt: warnAt, authorAssociation: 'OWNER' }];
    expect(planStaleAgentPrAction(warnedPr, comments, { now: NOW, approvedLabels: approved })).toEqual({
      kind: 'close',
      pr: 2,
      headRefName: 'antigravity/issue-2',
      inactiveDays: 3,
      warnedDays: 3,
    });
  });

  test('skips closed, human, and owner-approved PRs', () => {
    expect(isStaleAgentPrCandidate(makePr(3, { state: 'CLOSED', updatedAt: daysAgo(20) }), { now: NOW, approvedLabels: approved })).toBe(false);
    expect(isStaleAgentPrCandidate(makePr(4, { headRefName: 'feat/human', updatedAt: daysAgo(20) }), { now: NOW, approvedLabels: approved })).toBe(false);
    expect(isStaleAgentPrCandidate(makePr(5, { labels: ['owner-approved'], updatedAt: daysAgo(20) }), { now: NOW, approvedLabels: approved })).toBe(false);
  });
});

describe('withoutStaleNotices', () => {
  const notice = (at: string): IssueComment => ({ id: 1, body: STALE_AGENT_PR.warnBody(), createdAt: at, authorAssociation: 'OWNER' });

  test('rewinds updatedAt to createdAt when the last activity is an unanswered stale notice', async () => {
    const pr = makePr(10, { createdAt: daysAgo(20), updatedAt: daysAgo(1) });
    const adapter = { forge: 'github', prComments: async () => [notice(daysAgo(1))] } as unknown as ForgeAdapter;
    expect(await withoutStaleNotices(adapter, [pr], { now: NOW, staleHours: 72 })).toEqual([{ ...pr, updatedAt: daysAgo(20) }]);
  });

  test('preserves updatedAt when activity occurred after the notice', async () => {
    const pr = makePr(11, { createdAt: daysAgo(20), updatedAt: daysAgo(0.5) });
    const adapter = {
      forge: 'github',
      prComments: async () => [notice(daysAgo(2)), { id: 2, body: 'rebased', createdAt: daysAgo(0.5), authorAssociation: 'OWNER' }],
    } as unknown as ForgeAdapter;
    expect(await withoutStaleNotices(adapter, [pr], { now: NOW, staleHours: 72 })).toEqual([pr]);
  });
});

describe('executeStaleAgentPrHygiene', () => {
  test('closes before commenting so a failed close never resets the stale clock', async () => {
    const order: string[] = [];
    const commentsByPr: Record<number, IssueComment[]> = {
      1: [],
      2: [{ id: 1, body: STALE_AGENT_PR.warnBody(), createdAt: daysAgo(3), authorAssociation: 'OWNER' }],
    };
    const adapter = {
      forge: 'github',
      prComments: async (pr: number) => commentsByPr[pr] ?? [],
      prClose: async (pr: number) => void order.push(`close:${pr}`),
      prComment: async (pr: number) => void order.push(`comment:${pr}`),
    } as unknown as ForgeAdapter;

    const report = await executeStaleAgentPrHygiene(
      adapter,
      [makePr(1, { updatedAt: daysAgo(8) }), makePr(2, { updatedAt: daysAgo(3) })],
      { now: NOW, approvedLabels: new Set(['owner-approved']) },
    );

    expect(report.failed).toEqual([]);
    expect(report.warned.map((w) => w.pr)).toEqual([1]);
    expect(report.closed.map((c) => c.pr)).toEqual([2]);
    expect(order).toEqual(['comment:1', 'close:2', 'comment:2']);
  });

  test('honors dryRun and keep predicate without mutating the forge', async () => {
    let writes = 0;
    const adapter = {
      forge: 'github',
      prComments: async (pr: number) =>
        pr === 2 ? [{ id: 1, body: STALE_AGENT_PR.warnBody(), createdAt: daysAgo(4), authorAssociation: 'OWNER' }] : [],
      prClose: async () => { writes += 1; },
      prComment: async () => { writes += 1; },
    } as unknown as ForgeAdapter;

    const report = await executeStaleAgentPrHygiene(
      adapter,
      [makePr(1, { updatedAt: daysAgo(9) }), makePr(2, { updatedAt: daysAgo(4) }), makePr(3, { updatedAt: daysAgo(12) })],
      { now: NOW, approvedLabels: new Set(['owner-approved']), dryRun: true, keep: (pr) => pr.number === 3 },
    );

    expect(report.warned.map((w) => w.pr)).toEqual([1]);
    expect(report.closed.map((c) => c.pr)).toEqual([2]);
    expect(report.failed).toEqual([]);
    expect(writes).toBe(0);
  });
});

describe('open-pr-cap barrel re-export parity', () => {
  test('re-exports every stale-agent-pr symbol and constant with exact identity', () => {
    expect(openPrCap.AGENT_BRANCH_PREFIXES).toBe(AGENT_BRANCH_PREFIXES);
    expect(openPrCap.isAgentPr).toBe(isAgentPr);
    expect(openPrCap.readOwnerApprovedLabels).toBe(readOwnerApprovedLabels);
    expect(openPrCap.isStaleAgentPrCandidate).toBe(isStaleAgentPrCandidate);
    expect(openPrCap.planStaleAgentPrAction).toBe(planStaleAgentPrAction);
    expect(openPrCap.withoutStaleNotices).toBe(withoutStaleNotices);
    expect(openPrCap.executeStaleAgentPrHygiene).toBe(executeStaleAgentPrHygiene);
    expect(openPrCap.STALE_AGENT_PR_WARN_DAYS).toBe(STALE_AGENT_PR.WARN_DAYS);
    expect(openPrCap.STALE_AGENT_PR_CLOSE_DAYS).toBe(STALE_AGENT_PR.CLOSE_DAYS);
    expect(openPrCap.MARKER_STALE_AGENT_PR).toBe(STALE_AGENT_PR.MARKER_STALE);
    expect(openPrCap.DEFAULT_OWNER_APPROVED_LABEL).toBe(STALE_AGENT_PR.DEFAULT_OWNER_APPROVED_LABEL);
    expect(openPrCap.MARKER_SUPERSEDED_PR).toBe(STALE_AGENT_PR.MARKER_SUPERSEDED);
    expect(openPrCap.staleAgentPrWarnBody).toBe(STALE_AGENT_PR.warnBody);
    expect(openPrCap.staleAgentPrCloseBody).toBe(STALE_AGENT_PR.closeBody);
    expect(openPrCap.supersededPrBody).toBe(STALE_AGENT_PR.supersededBody);
    // Verify all 20 legacy runtime exports remain present on open-pr-cap.ts
    expect(Object.keys(openPrCap).sort()).toEqual([
      'AGENT_BRANCH_PREFIXES',
      'DEFAULT_MAX_OPEN_AGENT_PRS',
      'DEFAULT_OWNER_APPROVED_LABEL',
      'MARKER_STALE_AGENT_PR',
      'MARKER_SUPERSEDED_PR',
      'OPEN_PR_CAP_EXEMPT_LABEL',
      'STALE_AGENT_PR_CLOSE_DAYS',
      'STALE_AGENT_PR_WARN_DAYS',
      'countOpenAgentPrs',
      'evaluateOpenPrCap',
      'executeStaleAgentPrHygiene',
      'isAgentPr',
      'isStaleAgentPrCandidate',
      'planStaleAgentPrAction',
      'readMaxOpenAgentPrs',
      'readOwnerApprovedLabels',
      'staleAgentPrCloseBody',
      'staleAgentPrWarnBody',
      'supersededPrBody',
      'withoutStaleNotices',
    ]);
  });
});
