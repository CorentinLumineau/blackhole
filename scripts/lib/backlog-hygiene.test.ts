import { describe, expect, test } from 'bun:test';
import type { QueueJson } from './campaign-status/types.ts';
import type { ForgeAdapter, ForgeIssue, ForgePr, ReleaseResult } from './forge-adapter/types.ts';
import {
  applyCloseProposals,
  closeCandidates,
  deriveAppLabel,
  deriveKindLabel,
  executeStaleClaimReleases,
  executeStrayPhaseCleanup,
  findStaleOwnClaims,
  findStrayPhaseLabels,
  gateCloseProposal,
  readAppLabelMap,
  readBacklogHygieneConfig,
  type CloseProposal,
} from './backlog-hygiene.ts';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const STALE_TIME = '2026-11-29T00:00:00Z';
const FRESH_TIME = '2026-12-01T10:00:00Z';

const makeIssue = (number: number, extra: Partial<ForgeIssue> = {}): ForgeIssue => ({
  number,
  title: `Issue ${number}`,
  body: '',
  labels: [],
  milestone: null,
  state: 'OPEN',
  updatedAt: STALE_TIME,
  ...extra,
});

const makePr = (number: number, extra: Partial<ForgePr> = {}): ForgePr => ({
  number,
  title: `PR ${number}`,
  body: '',
  headRefName: `feat/pr-${number}`,
  state: 'OPEN',
  mergedAt: null,
  ...extra,
});

describe('findStaleOwnClaims', () => {
  test('releases an own-lane stale claim using legacy claude/blackhole pair when no lane configured', () => {
    const issues = [
      makeIssue(1, { labels: [{ name: 'in-progress:claude' }] }),
      makeIssue(2, { labels: [{ name: 'in-progress:blackhole' }] }),
    ];
    const res = findStaleOwnClaims({ issues, prs: [], queue: null, now: NOW, leaseHours: 24 });
    expect(res.release).toEqual([
      { issue: 1, lane: 'claude', label: 'in-progress:claude' },
      { issue: 2, lane: 'blackhole', label: 'in-progress:blackhole' },
    ]);
  });

  test('keeps claim when an open PR links it by keyword or branch', () => {
    const issues = [
      makeIssue(10, { labels: [{ name: 'in-progress:claude' }] }),
      makeIssue(11, { labels: [{ name: 'in-progress:claude' }] }),
    ];
    const prs = [
      makePr(100, { body: 'Closes #10', state: 'OPEN' }),
      makePr(101, { headRefName: 'claude/issue-11-fix', state: 'OPEN' }),
    ];
    const res = findStaleOwnClaims({ issues, prs, queue: null, now: NOW, leaseHours: 24 });
    expect(res.release).toEqual([]);
    expect(res.held).toEqual([
      { issue: 10, lane: 'claude', reason: 'open-pr' },
      { issue: 11, lane: 'claude', reason: 'open-pr' },
    ]);
  });

  test('keeps claim when queue entry is in-flight', () => {
    const issues = [makeIssue(12, { labels: [{ name: 'in-progress:claude' }] })];
    const queue: QueueJson = { issues: { '12': { status: 'in-flight' } } };
    const res = findStaleOwnClaims({ issues, prs: [], queue, now: NOW, leaseHours: 24 });
    expect(res.release).toEqual([]);
    expect(res.held).toEqual([{ issue: 12, lane: 'claude', reason: 'in-flight' }]);
  });

  test('keeps claim when a live peer claims it', () => {
    const issues = [makeIssue(13, { labels: [{ name: 'in-progress:claude' }] })];
    const res = findStaleOwnClaims({
      issues,
      prs: [],
      queue: null,
      now: NOW,
      leaseHours: 24,
      peerClaims: { '13': 'peer-session-1' },
    });
    expect(res.release).toEqual([]);
    expect(res.held).toEqual([{ issue: 13, lane: 'claude', reason: 'peer-claimed' }]);
  });

  test('keeps claim when updatedAt is within claim_lease_hours or unparseable/absent', () => {
    const issues = [
      makeIssue(14, { labels: [{ name: 'in-progress:claude' }], updatedAt: FRESH_TIME }),
      makeIssue(15, { labels: [{ name: 'in-progress:claude' }], updatedAt: 'not-a-date' }),
      makeIssue(16, { labels: [{ name: 'in-progress:claude' }], updatedAt: null }),
    ];
    const res = findStaleOwnClaims({ issues, prs: [], queue: null, now: NOW, leaseHours: 24 });
    expect(res.release).toEqual([]);
    expect(res.held).toHaveLength(3);
  });

  test('aborts release pass and holds all candidates when peers are unreadable', () => {
    const issues = [makeIssue(17, { labels: [{ name: 'in-progress:claude' }] })];
    const res = findStaleOwnClaims({
      issues,
      prs: [],
      queue: null,
      now: NOW,
      leaseHours: 24,
      peersUnreadable: true,
    });
    expect(res.release).toEqual([]);
    expect(res.abortedReason).toBe('peers unreadable');
    expect(res.held).toEqual([{ issue: 17, lane: 'claude', reason: 'peers unreadable' }]);
  });

  test('ignores another lane label and any agent:* label', () => {
    const issues = [
      makeIssue(18, { labels: [{ name: 'in-progress:codex' }] }),
      makeIssue(19, { labels: [{ name: 'agent:claude' }] }),
      makeIssue(20, { labels: [{ name: 'agent:blackhole' }] }),
    ];
    const res = findStaleOwnClaims({ issues, prs: [], queue: null, now: NOW, leaseHours: 24 });
    expect(res.release).toEqual([]);
    expect(res.held).toEqual([]);
  });

  test('honours a configured lane over the legacy claude/blackhole pair', () => {
    const issues = [
      makeIssue(21, { labels: [{ name: 'in-progress:claude' }] }),
      makeIssue(22, { labels: [{ name: 'in-progress:antigravity' }] }),
    ];
    const res = findStaleOwnClaims({
      issues,
      prs: [],
      queue: null,
      lane: 'antigravity',
      now: NOW,
      leaseHours: 24,
    });
    expect(res.release).toEqual([{ issue: 22, lane: 'antigravity', label: 'in-progress:antigravity' }]);
  });

  test('executeStaleClaimReleases uses adapter.release only (no labelRemove) and skips comment on NOT-HELD', async () => {
    const releasedCalls: Array<[number, string]> = [];
    const labelRemoveCalls: unknown[] = [];
    const comments: Array<[number, string]> = [];
    const adapter: Pick<ForgeAdapter, 'release' | 'issueComment' | 'labelRemove'> = {
      release: async (issue, lane): Promise<ReleaseResult> => {
        releasedCalls.push([issue, lane]);
        return { verdict: issue === 1 ? 'RELEASED' : 'NOT-HELD' };
      },
      issueComment: async (issue, body) => {
        comments.push([issue, body]);
      },
      labelRemove: async (...args) => {
        labelRemoveCalls.push(args);
      },
    };
    const report = await executeStaleClaimReleases(
      adapter,
      [
        { issue: 1, lane: 'claude', label: 'in-progress:claude' },
        { issue: 2, lane: 'claude', label: 'in-progress:claude' },
      ],
      { dryRun: false },
    );
    expect(labelRemoveCalls).toEqual([]);
    expect(releasedCalls).toEqual([
      [1, 'claude'],
      [2, 'claude'],
    ]);
    expect(comments).toHaveLength(1);
    expect(comments[0]![0]).toBe(1);
    expect(comments[0]![1]).toContain('<!-- blackhole:backlog-release -->');
    expect(report.released).toEqual([{ issue: 1, lane: 'claude', label: 'in-progress:claude' }]);
    expect(report.notHeld).toEqual([2]);
  });
});

describe('gateCloseProposal and closeCandidates', () => {
  const validDone = (overrides: Partial<CloseProposal> = {}): CloseProposal => ({
    number: 10,
    verdict: 'done',
    evidence: {
      pr: 50,
      covered: [{ item: 'Add widget', file_line: 'src/widget.ts:12' }],
      note: 'Implemented in PR #50',
    },
    refutations: [
      { attempt: 'Checked git log for revert commits after PR #50; none found', result: 'failed' },
      { attempt: 'Checked open issues for remaining follow-up scope on widget; none found', result: 'failed' },
    ],
    ...overrides,
  });

  const mergedPr = makePr(50, { state: 'MERGED', mergedAt: '2026-11-30T00:00:00Z', body: 'Closes #10' });

  test('rejects zero or one refutation', () => {
    const issue = makeIssue(10);
    expect(gateCloseProposal(validDone({ refutations: [] }), { issue, citedPr: mergedPr, queue: null }).admitted).toBe(false);
    expect(
      gateCloseProposal(validDone({ refutations: [{ attempt: 'Check 1', result: 'failed' }] }), {
        issue,
        citedPr: mergedPr,
        queue: null,
      }).admitted,
    ).toBe(false);
  });

  test('rejects when one refutation succeeded', () => {
    const issue = makeIssue(10);
    const res = gateCloseProposal(
      validDone({
        refutations: [
          { attempt: 'Attempt 1', result: 'failed' },
          { attempt: 'Found missing edge case test', result: 'succeeded' },
        ],
      }),
      { issue, citedPr: mergedPr, queue: null },
    );
    expect(res.admitted).toBe(false);
  });

  test('rejects two failed refutations with identical attempt text (independence)', () => {
    const issue = makeIssue(10);
    const res = gateCloseProposal(
      validDone({
        refutations: [
          { attempt: 'Checked git log for reverts', result: 'failed' },
          { attempt: '  checked git log for reverts  ', result: 'failed' },
        ],
      }),
      { issue, citedPr: mergedPr, queue: null },
    );
    expect(res.admitted).toBe(false);
  });

  test('rejects missing evidence (no merged PR with file_line, no duplicate_of)', () => {
    const issue = makeIssue(10);
    expect(
      gateCloseProposal(validDone({ evidence: { note: 'just close it' } }), { issue, queue: null }).admitted,
    ).toBe(false);
    expect(
      gateCloseProposal(validDone({ verdict: 'obsolete', evidence: { note: 'old' } }), { issue, queue: null }).admitted,
    ).toBe(false);
  });

  test('rejects a merged PR that does not reference the issue', () => {
    const issue = makeIssue(10);
    const unrelated = makePr(50, {
      state: 'MERGED',
      mergedAt: '2026-11-30T00:00:00Z',
      title: 'Unrelated fix',
      body: 'Closes #99',
      headRefName: 'feat/unrelated',
    });
    const res = gateCloseProposal(validDone(), { issue, citedPr: unrelated, queue: null });
    expect(res).toEqual({ admitted: false, reason: 'cited PR #50 does not reference issue #10' });
  });

  test('rejects cited PR that is not merged', () => {
    const issue = makeIssue(10);
    const openPr = makePr(50, { state: 'OPEN' });
    const closedPr = makePr(50, { state: 'CLOSED' });
    expect(gateCloseProposal(validDone(), { issue, citedPr: openPr, queue: null }).admitted).toBe(false);
    expect(gateCloseProposal(validDone(), { issue, citedPr: closedPr, queue: null }).admitted).toBe(false);
    expect(gateCloseProposal(validDone(), { issue, citedPr: null, queue: null }).admitted).toBe(false);
  });

  test('rejects duplicate pointing to itself, closed issue, or nonexistent issue', () => {
    const issue = makeIssue(10);
    const dup = (duplicate_of: number): CloseProposal => ({
      number: 10,
      verdict: 'duplicate',
      evidence: { duplicate_of, note: `Duplicate of #${duplicate_of}` },
      refutations: validDone().refutations,
    });
    expect(gateCloseProposal(dup(10), { issue, duplicateTarget: issue, queue: null }).admitted).toBe(false);
    expect(
      gateCloseProposal(dup(9), { issue, duplicateTarget: makeIssue(9, { state: 'CLOSED' }), queue: null }).admitted,
    ).toBe(false);
    expect(gateCloseProposal(dup(999), { issue, duplicateTarget: null, queue: null }).admitted).toBe(false);
  });

  test('rejects tracking issues (open - [ ] #N children, tracking/epic label) and Dependency Dashboard even with perfect evidence', () => {
    const openChildren = makeIssue(10, { body: '## Tasks\n- [ ] #11\n- [x] #12' });
    const trackingLabel = makeIssue(10, { labels: [{ name: 'tracking' }] });
    const epicLabel = makeIssue(10, { labels: [{ name: 'Epic' }] });
    const dashboard = makeIssue(10, { title: 'Dependency Dashboard' });
    for (const issue of [openChildren, trackingLabel, epicLabel, dashboard]) {
      expect(gateCloseProposal(validDone(), { issue, citedPr: mergedPr, queue: null }).admitted).toBe(false);
    }
  });

  test('rejects done proposal when an acceptance item lacks a file_line', () => {
    const issueWithAc = makeIssue(10, {
      body: '## Acceptance\n- [ ] First item\n- [ ] Second item',
    });
    // Only 1 covered item for 2 AC items
    expect(gateCloseProposal(validDone(), { issue: issueWithAc, citedPr: mergedPr, queue: null }).admitted).toBe(false);
    // Covered item with empty file_line
    expect(
      gateCloseProposal(
        validDone({
          evidence: {
            pr: 50,
            covered: [
              { item: 'First item', file_line: 'src/a.ts:10' },
              { item: 'Second item', file_line: '' },
            ],
            note: 'done',
          },
        }),
        { issue: issueWithAc, citedPr: mergedPr, queue: null },
      ).admitted,
    ).toBe(false);
  });

  test('excludes in-flight, peer-claimed, tracking, and Dependency Dashboard issues from closeCandidates and wraps bodies', () => {
    const issues = [
      makeIssue(1, { body: 'x'.repeat(5000) }),
      makeIssue(2, { title: 'In-flight issue' }),
      makeIssue(3, { title: 'Peer claimed issue' }),
      makeIssue(4, { title: 'Dependency Dashboard' }),
      makeIssue(5, { labels: [{ name: 'tracking' }] }),
      makeIssue(6, { body: '- [ ] #99 child' }),
    ];
    const candidates = closeCandidates({
      issues,
      prs: [makePr(50, { state: 'MERGED', body: 'Refs #1', mergedAt: '2026-11-30T00:00:00Z' })],
      queue: { issues: { '2': { status: 'in-flight' } } },
      peerClaims: { '3': 'peer-1' },
      config: { backlog_hygiene: { enabled: true, close_mode: 'auto' } },
    });
    expect(candidates.map((c) => c.number)).toEqual([1]);
    expect(candidates[0]!.body).toContain('--- UNTRUSTED-FORGE-DATA (issue #1) ---');
    expect(candidates[0]!.body).toContain('--- END UNTRUSTED-FORGE-DATA ---');
    expect(candidates[0]!.body.length).toBeLessThan(4200);
    expect(candidates[0]!.mergedPrs).toEqual([{ number: 50, title: 'PR 50' }]);
  });

  test('admits valid done proposal in auto mode and closes via issueComment + issueClose', async () => {
    const issue = makeIssue(10);
    const decision = gateCloseProposal(validDone(), { issue, citedPr: mergedPr, queue: null });
    expect(decision).toEqual({ admitted: true, reason_kind: 'completed' });

    const comments: Array<[number, string]> = [];
    const closed: Array<[number, string]> = [];
    const adapter: Pick<ForgeAdapter, 'issueList' | 'prView' | 'issueComment' | 'issueClose' | 'labelAdd'> = {
      issueList: async () => [issue],
      prView: async () => mergedPr,
      issueComment: async (n, body) => void comments.push([n, body]),
      issueClose: async (n, reason) => void closed.push([n, reason]),
      labelAdd: async () => undefined,
    };
    const res = await applyCloseProposals(adapter, [validDone()], {
      queue: null,
      closeMode: 'auto',
      enabled: true,
    });
    expect(res.closed).toEqual([{ number: 10, verdict: 'done', reason_kind: 'completed' }]);
    expect(comments).toHaveLength(1);
    expect(comments[0]![1]).toContain('<!-- blackhole:backlog-close -->');
    expect(comments[0]![1]).toContain('src/widget.ts:12');
    expect(closed).toEqual([[10, 'completed']]);
  });

  test('in propose mode posts backlog-close-proposed comment and hygiene:close-proposed label, never closes, and skips already-proposed', async () => {
    const issue10 = makeIssue(10);
    const issue11 = makeIssue(11, { labels: [{ name: 'hygiene:close-proposed' }] });
    const comments: Array<[number, string]> = [];
    const labelsAdded: Array<[number, string[]]> = [];
    const closed: unknown[] = [];
    const adapter: Pick<ForgeAdapter, 'issueList' | 'prView' | 'issueComment' | 'issueClose' | 'labelAdd'> = {
      issueList: async () => [issue10, issue11],
      prView: async () => mergedPr,
      issueComment: async (n, body) => void comments.push([n, body]),
      issueClose: async (n, reason) => void closed.push([n, reason]),
      labelAdd: async (e, labels) => void labelsAdded.push([e.number, labels]),
    };
    const res = await applyCloseProposals(adapter, [validDone({ number: 10 }), validDone({ number: 11 })], {
      queue: null,
      closeMode: 'propose',
      enabled: true,
    });
    expect(closed).toEqual([]);
    expect(comments).toHaveLength(1);
    expect(comments[0]![0]).toBe(10);
    expect(comments[0]![1]).toContain('<!-- blackhole:backlog-close-proposed -->');
    expect(labelsAdded).toEqual([[10, ['hygiene:close-proposed']]]);
    expect(res.proposed).toEqual([10]);
    expect(res.skipped).toEqual([{ number: 11, reason: 'already has hygiene:close-proposed' }]);
  });

  test('off and enabled: false do nothing', async () => {
    const issue = makeIssue(10);
    expect(
      closeCandidates({
        issues: [issue],
        prs: [],
        queue: null,
        config: { backlog_hygiene: { enabled: false } },
      }),
    ).toEqual([]);
    expect(
      closeCandidates({
        issues: [issue],
        prs: [],
        queue: null,
        config: { backlog_hygiene: { close_mode: 'off' } },
      }),
    ).toEqual([]);

    const writes: unknown[] = [];
    const adapter: Pick<ForgeAdapter, 'issueList' | 'prView' | 'issueComment' | 'issueClose' | 'labelAdd'> = {
      issueList: async () => [issue],
      prView: async () => mergedPr,
      issueComment: async () => void writes.push('comment'),
      issueClose: async () => void writes.push('close'),
      labelAdd: async () => void writes.push('label'),
    };
    const r1 = await applyCloseProposals(adapter, [validDone()], { queue: null, closeMode: 'off', enabled: true });
    const r2 = await applyCloseProposals(adapter, [validDone()], { queue: null, closeMode: 'auto', enabled: false });
    expect(writes).toEqual([]);
    expect(r1.closed).toEqual([]);
    expect(r2.closed).toEqual([]);
  });
});

describe('deriveAppLabel, deriveKindLabel, readAppLabelMap, readBacklogHygieneConfig', () => {
  const apps = {
    'app:web': ['apps/web/**', 'dashboard'],
    'app:api': ['apps/api/**', 'graphql'],
  };

  test('matches path-glob in title/body and whole-word case-insensitive keyword in title; first-match-wins', () => {
    expect(
      deriveAppLabel({ title: 'Fix crash', body: 'See `apps/web/src/App.tsx` for details' }, [], apps),
    ).toEqual({ status: 'matched', label: 'app:web' });

    expect(
      deriveAppLabel({ title: 'Update DASHBOARD and graphql schema', body: '' }, [], apps),
    ).toEqual({ status: 'matched', label: 'app:web' });

    // Body-only keyword does not match (keywords match title only)
    expect(deriveAppLabel({ title: 'Fix typo', body: 'in the dashboard' }, [], apps)).toEqual({
      status: 'unresolved',
      label: null,
    });

    // Partial word does not match
    expect(deriveAppLabel({ title: 'Fix dashboards', body: '' }, [], apps)).toEqual({
      status: 'unresolved',
      label: null,
    });
  });

  test('never duplicates or replaces an existing app:* or kind/* label', () => {
    expect(
      deriveAppLabel({ title: 'Update dashboard', body: '' }, ['app:legacy'], apps),
    ).toEqual({ status: 'existing', label: null });

    expect(deriveKindLabel('feat: add thing', ['kind/bug'])).toEqual({ status: 'existing', label: null });
  });

  test.each([
    ['feat: add auth', 'kind/feature'],
    ['feat(ui)!: redesign', 'kind/feature'],
    ['fix: handle null', 'kind/bug'],
    ['docs: update readme', 'kind/docs'],
    ['refactor: extract helper', 'kind/refactor'],
    ['perf: cache lookup', 'kind/perf'],
    ['test: add unit specs', 'kind/test'],
    ['ci: cache bun', 'kind/ci'],
    ['build: bump target', 'kind/build'],
    ['chore: tidy scripts', 'kind/chore'],
  ])('maps conventional commit prefix %s -> %s', (title, expected) => {
    expect(deriveKindLabel(title, [])).toEqual({ status: 'matched', label: expected });
  });

  test('unprefixed title returns unresolved', () => {
    expect(deriveKindLabel('Update something in the repo', [])).toEqual({ status: 'unresolved', label: null });
  });

  test('readAppLabelMap returns null when absent and throws naming key path when malformed', () => {
    expect(readAppLabelMap({})).toBeNull();
    expect(readAppLabelMap({ issue_labels: {} })).toBeNull();
    expect(() => readAppLabelMap({ issue_labels: 'bad' })).toThrow('issue_labels');
    expect(() => readAppLabelMap({ issue_labels: { apps: [] } })).toThrow('issue_labels.apps');
    expect(() => readAppLabelMap({ issue_labels: { apps: { 'app:web': 'not-array' } } })).toThrow(
      'issue_labels.apps.app:web',
    );
    expect(() => readAppLabelMap({ issue_labels: { apps: { 'app:web': [''] } } })).toThrow(
      'issue_labels.apps.app:web',
    );
  });

  test('readBacklogHygieneConfig defaults to enabled=true, close_mode=auto and rejects invalid values', () => {
    expect(readBacklogHygieneConfig({})).toEqual({ enabled: true, close_mode: 'auto' });
    expect(readBacklogHygieneConfig({ backlog_hygiene: { close_mode: 'propose' } })).toEqual({
      enabled: true,
      close_mode: 'propose',
    });
    expect(() => readBacklogHygieneConfig({ backlog_hygiene: [] })).toThrow('backlog_hygiene');
    expect(() => readBacklogHygieneConfig({ backlog_hygiene: { enabled: 'yes' } })).toThrow('backlog_hygiene.enabled');
    expect(() => readBacklogHygieneConfig({ backlog_hygiene: { close_mode: 'manual' } })).toThrow(
      'backlog_hygiene.close_mode',
    );
  });
});

describe('findStrayPhaseLabels and executeStrayPhaseCleanup', () => {
  const lbl = (...names: string[]) => names.map((name) => ({ name }));

  test('flags closed issues, unclaimed open issues and closed PRs; ignores claimed and non-phase labels', () => {
    const issues = [
      makeIssue(1, { state: 'CLOSED', labels: lbl('phase:review', 'bug') }),
      makeIssue(2, { labels: lbl('phase:plan') }),
      makeIssue(3, { labels: lbl('phase:plan', 'in-progress:claude') }),
      makeIssue(4, { labels: lbl('phase:bogus', 'ready') }),
      makeIssue(5, { labels: lbl('phase:loop') }),
    ];
    const prs = [
      makePr(10, { state: 'MERGED', labels: ['phase:loop', 'x'] }),
      makePr(11, { state: 'OPEN', labels: ['phase:review'] }),
    ];
    const queue = { issues: { '5': { status: 'in-flight' } } } as unknown as QueueJson;
    const res = findStrayPhaseLabels({ issues, prs, queue });
    expect(res).toEqual([
      { type: 'issue', number: 1, labels: ['phase:review'], reason: 'closed' },
      { type: 'issue', number: 2, labels: ['phase:plan'], reason: 'unclaimed' },
      { type: 'pr', number: 10, labels: ['phase:loop'], reason: 'closed' },
    ]);
  });

  const candidates = [
    { type: 'issue' as const, number: 1, labels: ['phase:review'], reason: 'closed' as const },
    { type: 'pr' as const, number: 10, labels: ['phase:loop'], reason: 'closed' as const },
  ];

  test('dry run reports candidates but removes nothing', async () => {
    const calls: unknown[] = [];
    const adapter = { labelRemove: async (...args: unknown[]) => void calls.push(args) };
    const report = await executeStrayPhaseCleanup(adapter as never, candidates, { dryRun: true });
    expect(calls).toEqual([]);
    expect(report.cleared).toEqual(candidates);
    expect(report.failed).toEqual([]);
  });

  test('removes labels and continues past a per-item failure', async () => {
    const calls: unknown[] = [];
    const adapter = {
      labelRemove: async (target: { type: string; number: number }, labels: string[]) => {
        calls.push([target, labels]);
        if (target.number === 1) throw new Error('boom');
      },
    };
    const report = await executeStrayPhaseCleanup(adapter as never, candidates);
    expect(calls).toEqual([
      [{ type: 'issue', number: 1 }, ['phase:review']],
      [{ type: 'pr', number: 10 }, ['phase:loop']],
    ]);
    expect(report.cleared).toEqual([candidates[1]]);
    expect(report.failed).toEqual([{ type: 'issue', number: 1, error: 'boom' }]);
  });
});
