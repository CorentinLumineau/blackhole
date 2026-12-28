import { describe, expect, test } from 'bun:test';
import type { QueueIssue } from './campaign-status/types.ts';
import type { ForgePr } from './forge-adapter/types.ts';
import { statesOf } from './lifecycle.ts';
import { isSupersededAndQuiet, issuesOfPr, liveEntriesOf, PR_STATES, prStateOf, supersededBy, type PrView } from './pr-state.ts';

const NOW = Date.parse('2026-12-22T10:00:00Z');
const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const pr = (over: Partial<ForgePr> = {}): ForgePr => ({ number: 40, title: 't', body: 'Closes #7', headRefName: 'blackhole/issue-7', state: 'OPEN', mergedAt: null, updatedAt: ago(1), ...over }) as ForgePr;
const entry = (over: Partial<QueueIssue> = {}): QueueIssue => ({ title: 't', phase: 'review', status: 'ready', pr: 40, depends_on: [], ...over }) as QueueIssue;
const view = (issue: QueueIssue | null, over: Partial<PrView> = {}): PrView => ({ issues: issue ? { '7': issue } : {}, held: new Set(), now: NOW, ...over });
const reviewed = (status: string) => ({ last_review: { status } }) as unknown as Partial<QueueIssue>;

test('the states are the ones the lifecycle declares', () => {
  expect([...PR_STATES].sort()).toEqual([...statesOf('pull_request')].sort());
});

describe('prStateOf', () => {
  test.each([
    ['merged', pr({ state: 'MERGED' }), view(entry()), 'merged'],
    ['closed', pr({ state: 'CLOSED' }), view(entry()), 'closed'],
    ['no verdict', pr(), view(entry()), 'open'],
    ['a reviewer at work', pr(), view(entry({ dispatch: { receipt_id: 'r', role: 'reviewer', step: 'review', at: ago(0) } })), 'in-review'],
    ['approved', pr(), view(entry(reviewed('approved'))), 'mergeable'],
    ['approved with a conflict', pr({ mergeable: false }), view(entry(reviewed('approved'))), 'checks-failing'],
    ['a fix asked for', pr(), view(entry(reviewed('changes_requested'))), 'changes-requested'],
    ['idle', pr({ updatedAt: ago(100) }), view(entry()), 'stale'],
    ['idle, with a worker on it', pr({ updatedAt: ago(100) }), view(entry({ dispatch: { receipt_id: 'r', role: 'implementer', step: 'fix-round', at: ago(0) } })), 'open'],
    ['idle, waiting on a person', pr({ updatedAt: ago(100) }), view(entry(), { held: new Set([40]) }), 'held'],
    ['its issue finished elsewhere', pr(), view(entry({ status: 'merged', pr: 41 })), 'superseded'],
    ['its issue finished elsewhere, but a person holds it', pr(), view(entry({ status: 'merged', pr: 41 }), { held: new Set([40]) }), 'held'],
  ])('%s', (_name, p, v, expected) => {
    expect(prStateOf(p, v)).toBe(expected as never);
  });

  test('reads ci-red, dispatch, and review verdicts across all live entries of a multi-issue PR', () => {
    const groupPr = pr({ body: 'Closes #7\nCloses #8' });
    const baseView = (issues: Record<string, QueueIssue>): PrView => ({ issues, held: new Set(), now: NOW });
    expect(
      prStateOf(
        groupPr,
        baseView({
          '7': entry(reviewed('approved')),
          '8': entry({ ...reviewed('approved'), notes: 'ci-red' }),
        }),
      ),
    ).toBe('checks-failing');
    expect(
      prStateOf(
        pr({ body: 'Closes #7\nCloses #8', updatedAt: ago(100) }),
        baseView({
          '7': entry(),
          '8': entry({ dispatch: { receipt_id: 'r', role: 'reviewer', step: 'review', at: ago(0) } }),
        }),
      ),
    ).toBe('in-review');
    expect(
      prStateOf(
        pr({ body: 'Closes #7\nCloses #8', updatedAt: ago(100) }),
        baseView({
          '7': entry(),
          '8': entry({ dispatch: { receipt_id: 'r', role: 'implementer', step: 'fix-round', at: ago(0) } }),
        }),
      ),
    ).toBe('open');
    expect(
      prStateOf(
        groupPr,
        baseView({
          '7': entry(reviewed('approved')),
          '8': entry(reviewed('changes_requested')),
        }),
      ),
    ).toBe('changes-requested');
    expect(
      prStateOf(
        groupPr,
        baseView({
          '7': entry({ last_review: { status: 'changes_requested', at: ago(2), head_sha: 'a' } } as Partial<QueueIssue>),
          '8': entry({ last_review: { status: 'approved', at: ago(1), head_sha: 'a' } } as Partial<QueueIssue>),
        }),
      ),
    ).toBe('mergeable');
    expect(
      prStateOf(
        groupPr,
        baseView({
          '7': entry(),
          '8': entry(reviewed('approved')),
        }),
      ),
    ).toBe('mergeable');
    expect(
      prStateOf(
        groupPr,
        baseView({
          '7': entry({ pr_facts: { state: 'open', verdict: 'LGTM' } } as Partial<QueueIssue>),
          '8': entry({ pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES' } } as Partial<QueueIssue>),
        }),
      ),
    ).toBe('changes-requested');
  });
});

describe('supersededBy', () => {
  const issues = { '7': entry({ status: 'merged', pr: 41 }), '8': entry({ pr: 40 }) };
  test('names the merged pull request', () => expect(supersededBy(pr(), issues)).toBe(41));
  test('a link to another issue does not make it a part of its own', () => expect(supersededBy(pr({ body: 'Part of #3' }), issues)).toBe(41));
  test('reads the worker branch when the body names no issue', () => expect(supersededBy(pr({ body: '' }), issues)).toBe(41));
  test.each([
    ['it was opened after the merged one', pr({ number: 60 })],
    ['it was opened after the merged one and only follows the issue', pr({ number: 61, body: 'Follows #7', headRefName: 'blackhole/issue-7-part2' })],
    ['it is a part of the issue', pr({ body: 'Part of #7' })],
    ['it follows the issue', pr({ body: 'Follows #7' })],
    ['one of its issues is still to do', pr({ body: 'Closes #7\nCloses #8' })],
    ['it finished the issue itself', pr({ number: 41 })],
    ['a person wrote it', pr({ headRefName: 'fix/login' })],
    ['it names no issue', pr({ body: '', headRefName: 'claude/refactor' })],
    ['its issue is not in the queue', pr({ body: 'Closes #99' })],
  ])('not when %s', (_name, p) => expect(supersededBy(p, issues)).toBeNull());
  test('an issue closed with no pull request supersedes nothing', () => expect(supersededBy(pr(), { '7': entry({ status: 'closed', pr: null }) })).toBeNull());
});

test('a superseded pull request is only ready to close after a quiet day', () => {
  const v = view(entry({ status: 'merged', pr: 41 }));
  expect(isSupersededAndQuiet(pr({ updatedAt: ago(2) }), v)).toBe(false);
  expect(isSupersededAndQuiet(pr({ updatedAt: ago(30) }), v)).toBe(true);
});

test('issuesOfPr reads the keywords first and the worker branch without them', () => {
  expect(issuesOfPr(pr({ body: 'Fixes #3' }))).toEqual([3]);
  expect(issuesOfPr(pr({ body: 'Part of #3' }))).toEqual([7]);
  expect(liveEntriesOf(pr({ body: '' }), { '7': entry({ status: 'merged' }), '9': entry() })).toHaveLength(1);
});
