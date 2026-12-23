import { describe, expect, test } from 'bun:test';
import type { ForgeAdapter, ForgePr, IssueComment } from './forge-adapter/types.ts';
import {
  countOpenAgentPrs,
  DEFAULT_MAX_OPEN_AGENT_PRS,
  evaluateOpenPrCap,
  executeStaleAgentPrHygiene,
  isAgentPr,
  isStaleAgentPrCandidate,
  MARKER_STALE_AGENT_PR,
  planStaleAgentPrAction,
  readMaxOpenAgentPrs,
  readOwnerApprovedLabels,
  staleAgentPrWarnBody,
  withoutStaleNotices,
} from './open-pr-cap.ts';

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

describe('readMaxOpenAgentPrs', () => {
  test('defaults to 6 when wave_scheduling or max_open_agent_prs is absent', () => {
    expect(readMaxOpenAgentPrs({})).toBe(DEFAULT_MAX_OPEN_AGENT_PRS);
    expect(readMaxOpenAgentPrs({ wave_scheduling: {} })).toBe(6);
  });

  test('reads a positive integer override', () => {
    expect(readMaxOpenAgentPrs({ wave_scheduling: { max_open_agent_prs: 15 } })).toBe(15);
    expect(readMaxOpenAgentPrs({ wave_scheduling: { max_open_agent_prs: 1 } })).toBe(1);
  });

  test.each([
    [{ wave_scheduling: 'bad' }, 'wave_scheduling: expected an object'],
    [{ wave_scheduling: { max_open_agent_prs: 0 } }, 'wave_scheduling.max_open_agent_prs'],
    [{ wave_scheduling: { max_open_agent_prs: -2 } }, 'wave_scheduling.max_open_agent_prs'],
    [{ wave_scheduling: { max_open_agent_prs: 2.5 } }, 'wave_scheduling.max_open_agent_prs'],
    [{ wave_scheduling: { max_open_agent_prs: '6' } }, 'wave_scheduling.max_open_agent_prs'],
  ])('rejects invalid config %p', (config, message) => {
    expect(() => readMaxOpenAgentPrs(config)).toThrow(message);
  });
});

describe('readOwnerApprovedLabels', () => {
  test('always includes owner-approved and merges configured decisions.owner_gate.approved_label', () => {
    expect([...readOwnerApprovedLabels({})]).toEqual(['owner-approved']);
    expect([...readOwnerApprovedLabels({ decisions: { owner_gate: { approved_label: 'human-ok' } } })]).toEqual([
      'owner-approved',
      'human-ok',
    ]);
  });
});

describe('isAgentPr & countOpenAgentPrs', () => {
  test('recognises known agent prefixes and configured lane, excludes human issue-N branches, forks, and dependency bots', () => {
    expect(isAgentPr({ headRefName: 'antigravity/issue-2339' })).toBe(true);
    expect(isAgentPr({ headRefName: 'claude/issue-12-slug' })).toBe(true);
    expect(isAgentPr({ headRefName: 'blackhole/issue-2251-fixtures' })).toBe(true);
    expect(isAgentPr({ headRefName: 'cursor/refactor-foo' })).toBe(true);
    expect(isAgentPr({ headRefName: 'grokbot/issue-9' })).toBe(true);
    expect(isAgentPr({ headRefName: 'stitch/some-branch' })).toBe(true);
    expect(isAgentPr({ headRefName: 'initiative/open-backlog-m7' })).toBe(true);
    expect(isAgentPr({ headRefName: 'acct-b/issue-42' }, { lane: 'acct-b' })).toBe(true);

    // Human branches (including common <prefix>/issue-N naming) and external forks are excluded
    expect(isAgentPr({ headRefName: 'acct-b/issue-42' })).toBe(false);
    expect(isAgentPr({ headRefName: 'feat/issue-42' })).toBe(false);
    expect(isAgentPr({ headRefName: 'fix/issue-123' })).toBe(false);
    expect(isAgentPr({ headRefName: 'docs/issue-9' })).toBe(false);
    expect(isAgentPr({ headRefName: 'alice/issue-7' })).toBe(false);
    expect(isAgentPr({ headRefName: 'feat/human-feature' })).toBe(false);
    expect(isAgentPr({ headRefName: 'antigravity/issue-1', headRepoIsFork: true })).toBe(false);
    expect(isAgentPr({ headRefName: 'dependabot/npm_and_yarn/ts-6' })).toBe(false);
    expect(isAgentPr({ headRefName: 'renovate/bun-1.x' })).toBe(false);
  });

  test('counts only OPEN agent PRs', () => {
    const prs = [
      makePr(1, { headRefName: 'antigravity/issue-1', state: 'OPEN' }),
      makePr(2, { headRefName: 'claude/issue-2', state: 'CLOSED' }),
      makePr(3, { headRefName: 'feat/human', state: 'OPEN' }),
      makePr(4, { headRefName: 'blackhole/issue-4', state: 'OPEN' }),
    ];
    expect(countOpenAgentPrs(prs)).toBe(2);
  });
});

describe('evaluateOpenPrCap', () => {
  const sixAgentPrs = Array.from({ length: 6 }, (_, i) => makePr(100 + i));

  test('allows below cap, refuses at or above cap and names the cap', () => {
    expect(
      evaluateOpenPrCap({
        openPrs: sixAgentPrs.slice(0, 5),
        issue: 99,
        cap: 6,
        isFixingExistingPr: false,
        isPriorityP0: false,
      }),
    ).toEqual({ allowed: true, openAgentPrs: 5, cap: 6 });

    const refused = evaluateOpenPrCap({
      openPrs: sixAgentPrs,
      issue: 99,
      cap: 6,
      isFixingExistingPr: false,
      isPriorityP0: false,
    });
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) {
      expect(refused.openAgentPrs).toBe(6);
      expect(refused.cap).toBe(6);
      expect(refused.reason).toContain('6/6');
      expect(refused.reason).toContain('priority:P0');
    }
  });

  test('allows fixing existing PRs and priority:P0 issues even at cap', () => {
    expect(
      evaluateOpenPrCap({
        openPrs: sixAgentPrs,
        issue: 99,
        cap: 6,
        isFixingExistingPr: true,
        isPriorityP0: false,
      }).allowed,
    ).toBe(true);

    expect(
      evaluateOpenPrCap({
        openPrs: sixAgentPrs,
        issue: 99,
        cap: 6,
        isFixingExistingPr: false,
        isPriorityP0: true,
      }).allowed,
    ).toBe(true);
  });
});

describe('planStaleAgentPrAction', () => {
  const approved = new Set(['owner-approved']);

  test('warns after 7 days of inactivity and ignores PRs active within 7 days', () => {
    expect(planStaleAgentPrAction(makePr(1, { updatedAt: daysAgo(6.9) }), [], { now: NOW, approvedLabels: approved })).toBeNull();
    expect(planStaleAgentPrAction(makePr(1, { updatedAt: daysAgo(7) }), [], { now: NOW, approvedLabels: approved })).toEqual({
      kind: 'warn',
      pr: 1,
      headRefName: 'antigravity/issue-1',
      inactiveDays: 7,
    });
  });

  test('closes 3 days after warning when there is no subsequent activity', () => {
    const warnAt = daysAgo(3);
    const pr = makePr(2, { updatedAt: warnAt });
    const comments: IssueComment[] = [{ id: 1, body: staleAgentPrWarnBody(), createdAt: warnAt, authorAssociation: 'OWNER' }];
    expect(planStaleAgentPrAction(pr, comments, { now: NOW, approvedLabels: approved })).toEqual({
      kind: 'close',
      pr: 2,
      headRefName: 'antigravity/issue-2',
      inactiveDays: 3,
      warnedDays: 3,
    });

    const tooSoon = daysAgo(2.5);
    expect(
      planStaleAgentPrAction(
        makePr(2, { updatedAt: tooSoon }),
        [{ id: 1, body: staleAgentPrWarnBody(), createdAt: tooSoon, authorAssociation: 'OWNER' }],
        { now: NOW, approvedLabels: approved },
      ),
    ).toBeNull();
  });

  test('does not close when activity occurred after the warning comment', () => {
    const warnAt = daysAgo(5);
    const comments: IssueComment[] = [
      { id: 1, body: `${MARKER_STALE_AGENT_PR}\nwarning`, createdAt: warnAt, authorAssociation: 'OWNER' },
      { id: 2, body: 'I am rebasing this now', createdAt: daysAgo(4), authorAssociation: 'OWNER' },
    ];
    expect(planStaleAgentPrAction(makePr(3, { updatedAt: daysAgo(4) }), comments, { now: NOW, approvedLabels: approved })).toBeNull();

    // Pushed commits after warning bump updatedAt past warnAt without adding a comment
    expect(
      planStaleAgentPrAction(
        makePr(4, { updatedAt: daysAgo(3.5) }),
        [{ id: 1, body: `${MARKER_STALE_AGENT_PR}\nwarning`, createdAt: daysAgo(6), authorAssociation: 'OWNER' }],
        { now: NOW, approvedLabels: approved },
      ),
    ).toBeNull();
  });

  test('excludes human PRs and owner-approved PRs', () => {
    expect(
      planStaleAgentPrAction(makePr(5, { headRefName: 'feat/human-work', updatedAt: daysAgo(20) }), [], {
        now: NOW,
        approvedLabels: approved,
      }),
    ).toBeNull();
    expect(
      planStaleAgentPrAction(makePr(6, { labels: ['owner-approved'], updatedAt: daysAgo(20) }), [], {
        now: NOW,
        approvedLabels: approved,
      }),
    ).toBeNull();
    expect(
      isStaleAgentPrCandidate(makePr(7, { labels: ['custom-approved'], updatedAt: daysAgo(20) }), {
        now: NOW,
        approvedLabels: new Set(['owner-approved', 'custom-approved']),
      }),
    ).toBe(false);
  });
});

describe('withoutStaleNotices', () => {
  const notice = (at: string): IssueComment => ({ id: 1, body: staleAgentPrWarnBody(), createdAt: at, authorAssociation: 'OWNER' });
  const old = (number: number, extra: Partial<ForgePr> = {}): ForgePr => makePr(number, { createdAt: daysAgo(30), ...extra });
  const read = async (prs: ForgePr[], comments: Record<number, IssueComment[] | Error>, lane?: string) => {
    const reads: number[] = [];
    const prComments = async (n: number) => {
      reads.push(n);
      const answer = comments[n] ?? [];
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const adapter = { forge: 'github', prComments } as unknown as ForgeAdapter;
    return { out: await withoutStaleNotices(adapter, prs, { now: NOW, staleHours: 72, lane }), reads };
  };

  test('an unanswered notice is no activity: the PR reads as idle since it was opened', async () => {
    const pr = old(1, { updatedAt: daysAgo(1) });
    expect((await read([pr], { 1: [notice(daysAgo(1))] })).out).toEqual([{ ...pr, updatedAt: daysAgo(30) }]);
  });

  test('a failed read counts against that PR alone', async () => {
    const [a, b] = [old(1), old(2)];
    expect((await read([a, b], { 1: new Error('HTTP 502') })).out).toEqual([{ ...a, updatedAt: daysAgo(30) }, b]);
  });

  test('a reply or a push after the notice is activity', async () => {
    const replied = old(1, { updatedAt: daysAgo(1) });
    const pushed = old(2, { updatedAt: daysAgo(0.5) });
    const comments = { 1: [notice(daysAgo(2)), { id: 2, body: 'on it', createdAt: daysAgo(1), authorAssociation: 'OWNER' }], 2: [notice(daysAgo(1))] };
    expect((await read([replied, pushed], comments)).out).toEqual([replied, pushed]);
  });

  test('reads the comments only of agent PRs old enough to have a notice and updated inside the limit', async () => {
    const prs = [old(1), old(2, { createdAt: daysAgo(6) }), old(3, { headRefName: 'feat/human' }), old(4, { headRefName: 'nightly/issue-4' }), old(5, { updatedAt: daysAgo(4) })];
    expect(await read(prs, {})).toEqual({ out: prs, reads: [1] });
    expect((await read(prs, {}, 'nightly')).reads).toEqual([1, 4]);
  });
});

describe('executeStaleAgentPrHygiene', () => {
  test('warns 7-day stale PRs, closes 3-day post-warning PRs keeping branches, skips human and owner-approved PRs', async () => {
    const calls: Array<{ op: string; pr: number; body?: string }> = [];
    const commentsByPr: Record<number, IssueComment[]> = {
      10: [],
      11: [{ id: 1, body: staleAgentPrWarnBody(), createdAt: daysAgo(3), authorAssociation: 'OWNER' }],
    };
    const adapter = {
      issueComments: async (pr: number) => commentsByPr[pr] ?? [],
      prComment: async (pr: number, body: string) => void calls.push({ op: 'prComment', pr, body }),
      prClose: async (pr: number) => void calls.push({ op: 'prClose', pr }),
    } as unknown as ForgeAdapter;

    const prs = [
      makePr(10, { updatedAt: daysAgo(8) }),
      makePr(11, { updatedAt: daysAgo(3) }),
      makePr(12, { headRefName: 'feat/human', updatedAt: daysAgo(30) }),
      makePr(13, { labels: ['owner-approved'], updatedAt: daysAgo(30) }),
    ];

    const report = await executeStaleAgentPrHygiene(adapter, prs, {
      now: NOW,
      approvedLabels: new Set(['owner-approved']),
    });

    expect(report.failed).toEqual([]);
    expect(report.warned.map((w) => w.pr)).toEqual([10]);
    expect(report.closed.map((c) => c.pr)).toEqual([11]);
    // Closes before commenting so a failed close never resets the stale clock
    expect(calls.map((c) => `${c.op}:${c.pr}`)).toEqual(['prComment:10', 'prClose:11', 'prComment:11']);
    expect(calls[0].body).toContain(MARKER_STALE_AGENT_PR);
    expect(calls[2].body).toContain('branch has been kept');
  });

  test('failed prClose does not post the close comment', async () => {
    const calls: string[] = [];
    const adapter = {
      forge: 'github',
      prComments: async () => [{ id: 1, body: staleAgentPrWarnBody(), createdAt: daysAgo(3), authorAssociation: 'OWNER' }],
      prComment: async (pr: number) => void calls.push(`prComment:${pr}`),
      prClose: async () => {
        throw new Error('503 service unavailable');
      },
    } as unknown as ForgeAdapter;

    const report = await executeStaleAgentPrHygiene(adapter, [makePr(30, { updatedAt: daysAgo(3) })], {
      now: NOW,
      approvedLabels: new Set(['owner-approved']),
    });
    expect(report.closed).toEqual([]);
    expect(report.failed).toEqual([{ pr: 30, kind: 'close', error: '503 service unavailable' }]);
    expect(calls).toEqual([]);
  });

  test('uses prComments on GitLab instead of issueComments', async () => {
    const calls: string[] = [];
    const adapter = {
      forge: 'gitlab',
      issueComments: async () => {
        throw new Error('must not call issueComments for a GitLab MR');
      },
      prComments: async (mr: number) => {
        calls.push(`prComments:${mr}`);
        return [];
      },
      prComment: async (mr: number) => void calls.push(`prComment:${mr}`),
    } as unknown as ForgeAdapter;

    const report = await executeStaleAgentPrHygiene(adapter, [makePr(40, { updatedAt: daysAgo(8) })], {
      now: NOW,
      approvedLabels: new Set(['owner-approved']),
    });
    expect(report.warned.map((w) => w.pr)).toEqual([40]);
    expect(calls).toEqual(['prComments:40', 'prComment:40']);
  });

  test('dryRun reports planned actions without writing to the forge', async () => {
    let writes = 0;
    const adapter = {
      issueComments: async () => [],
      prComment: async () => { writes += 1; },
      prClose: async () => { writes += 1; },
    } as unknown as ForgeAdapter;

    const report = await executeStaleAgentPrHygiene(adapter, [makePr(20, { updatedAt: daysAgo(9) })], {
      now: NOW,
      approvedLabels: new Set(['owner-approved']),
      dryRun: true,
    });
    expect(report.warned.map((w) => w.pr)).toEqual([20]);
    expect(writes).toBe(0);
  });
});

describe('stale hygiene refusals and fallbacks', () => {
  const stale = (number: number) => makePr(number, { updatedAt: daysAgo(30), createdAt: daysAgo(40) });
  const noticed = [{ id: 1, body: staleAgentPrWarnBody(), createdAt: daysAgo(10), authorAssociation: 'OWNER' }];
  const opts = { now: NOW, approvedLabels: new Set<string>() };

  test('reads through prComments when the adapter offers it', async () => {
    const read: number[] = [];
    const adapter = { prComments: async (n: number) => (read.push(n), []), prComment: async () => {} } as unknown as ForgeAdapter;
    const report = await executeStaleAgentPrHygiene(adapter, [stale(20)], opts);
    expect(read).toEqual([20]);
    expect(report.warned.map((a) => a.pr)).toEqual([20]);
  });

  test('a gitlab adapter without prComments acts on nothing', async () => {
    const adapter = { forge: 'gitlab', issueComments: async () => [] } as unknown as ForgeAdapter;
    expect(await executeStaleAgentPrHygiene(adapter, [stale(21)], opts)).toEqual({ warned: [], closed: [], failed: [] });
  });

  test('unreadable comments and a failed warning are reported per PR, and the pass continues', async () => {
    const adapter = {
      issueComments: async (n: number) => {
        if (n === 22) throw new Error('rate limited');
        return [];
      },
      prComment: async () => {
        throw 'forbidden';
      },
    } as unknown as ForgeAdapter;
    const report = await executeStaleAgentPrHygiene(adapter, [stale(22), stale(23)], opts);
    expect(report.failed).toEqual([
      { pr: 22, kind: 'read', error: 'rate limited' },
      { pr: 23, kind: 'warn', error: 'forbidden' },
    ]);
    expect(report.warned).toEqual([]);
  });

  test('a close is refused without prClose and reported when it throws, posting no comment', async () => {
    const posted: number[] = [];
    const base = { issueComments: async () => noticed, prComment: async (n: number) => void posted.push(n) };
    const unsupported = await executeStaleAgentPrHygiene(base as unknown as ForgeAdapter, [stale(24)], opts);
    expect(unsupported.failed).toEqual([{ pr: 24, kind: 'close', error: 'forge adapter does not support prClose' }]);
    const throwing = await executeStaleAgentPrHygiene(
      { ...base, prClose: async () => Promise.reject(new Error('merged already')) } as unknown as ForgeAdapter,
      [stale(25)],
      opts,
    );
    expect(throwing.failed).toEqual([{ pr: 25, kind: 'close', error: 'merged already' }]);
    expect(posted).toEqual([]);
  });

  test('a dry run plans warnings and closes without writing', async () => {
    const adapter = { issueComments: async (n: number) => (n === 27 ? noticed : []) } as unknown as ForgeAdapter;
    const report = await executeStaleAgentPrHygiene(adapter, [stale(26), stale(27)], { ...opts, dryRun: true });
    expect([report.warned.map((a) => a.pr), report.closed.map((a) => a.pr), report.failed]).toEqual([[26], [27], []]);
  });
});
