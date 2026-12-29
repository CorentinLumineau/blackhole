import { describe, expect, test } from 'bun:test';
import type { QueueJson } from './campaign-status/types.ts';
import type { ForgeAdapter, ForgeIssue, ForgePr, ReleaseResult } from './forge-adapter/types.ts';
import {
  applyCloseProposals,
  closeCandidates,
  deriveAppLabel,
  deriveKindLabel,
  executeStaleClaimReleases,
  executeStateLabelPlan,
  executeStrayPhaseCleanup,
  findStaleOwnClaims,
  findStrayPhaseLabels,
  gateCloseProposal,
  parkLabelOf,
  planStateLabels,
  readAppLabelMap,
  type CloseProposal,
  type PlanStateLabelsInput,
  type StateLabelChange,
} from './backlog-hygiene.ts';
import { PHASE_LABELS } from './forge-adapter/phase.ts';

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
  authorAssociation: 'OWNER',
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

  test('ignores an outside fork PR (even with fresh activity), while trusted fork and same-repo PRs still hold claims', () => {
    const issues = [
      makeIssue(23, { labels: [{ name: 'in-progress:claude' }] }),
      makeIssue(24, { labels: [{ name: 'in-progress:claude' }] }),
      makeIssue(25, { labels: [{ name: 'in-progress:claude' }] }),
      makeIssue(26, { labels: [{ name: 'in-progress:claude' }] }),
      makeIssue(27, { labels: [{ name: 'in-progress:claude' }] }),
    ];
    const prs = [
      makePr(203, {
        body: 'Closes #23',
        headRepoIsFork: true,
        author: { login: 'outsider' },
        authorAssociation: 'NONE',
        updatedAt: FRESH_TIME,
      }),
      makePr(204, {
        body: 'Closes #24',
        headRepoIsFork: true,
        author: { login: 'helper[bot]' },
        authorAssociation: 'NONE',
      }),
      makePr(205, {
        body: 'Closes #25',
        headRepoIsFork: true,
        author: { login: 'member' },
        authorAssociation: 'MEMBER',
      }),
      makePr(206, {
        body: 'Closes #26',
        headRepoIsFork: false,
        author: { login: 'outsider' },
        authorAssociation: 'NONE',
      }),
      makePr(207, {
        headRefName: 'claude/issue-27-fix',
        headRepoIsFork: true,
        author: { login: 'outsider' },
        authorAssociation: 'NONE',
        updatedAt: FRESH_TIME,
      }),
    ];
    const res = findStaleOwnClaims({
      issues,
      prs,
      queue: null,
      now: NOW,
      leaseHours: 24,
      trusted: new Set(['helper[bot]']),
    });
    expect(res.release).toEqual([
      { issue: 23, lane: 'claude', label: 'in-progress:claude' },
      { issue: 27, lane: 'claude', label: 'in-progress:claude' },
    ]);
    expect(res.held).toEqual([
      { issue: 24, lane: 'claude', reason: 'open-pr' },
      { issue: 25, lane: 'claude', reason: 'open-pr' },
      { issue: 26, lane: 'claude', reason: 'open-pr' },
    ]);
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

  test.each([
    ['no evidence note', { evidence: { pr: 50, covered: [{ item: 'Add widget', file_line: 'src/widget.ts:12' }] } }, 'missing evidence.note'],
    ['a blank evidence note', { evidence: { pr: 50, covered: [{ item: 'Add widget', file_line: 'src/widget.ts:12' }], note: '  ' } }, 'missing evidence.note'],
    ['an empty refutation beside two real ones', { refutations: [...validDone().refutations!, { attempt: ' ', result: 'failed' }] }, 'refutation attempt text is empty'],
    ['a verdict it does not know', { verdict: 'wontfix' }, 'unknown verdict: wontfix'],
  ])('refuses %s and says so', (_name, over, reason) => {
    const res = gateCloseProposal(validDone(over as Partial<CloseProposal>), { issue: makeIssue(10), citedPr: mergedPr, queue: null });
    expect(res).toEqual({ admitted: false, reason });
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

  test('an issue that waits for the owner to accept it is neither closed nor the duplicate another one is closed for', () => {
    const issue = makeIssue(10);
    const dup: CloseProposal = { number: 10, verdict: 'duplicate', evidence: { duplicate_of: 9, note: 'same work' }, refutations: validDone().refutations };
    const gate = (held: string) => gateCloseProposal(dup, { issue, duplicateTarget: makeIssue(9), queue: { issues: { [held]: { status: 'blocked', awaiting_acceptance: true } } } });
    expect(gate('8').admitted).toBe(true);
    expect(gate('9')).toEqual({ admitted: false, reason: 'duplicate target #9 waits for the owner to accept it' });
    expect(gate('10')).toEqual({ admitted: false, reason: 'issue #10 waits for the owner to accept it' });
  });

  test.each([
    ['an outside author and no queue entry', { authorAssociation: 'NONE', author: { login: 'someone' } }, undefined, false],
    ['no author data and no queue entry', { authorAssociation: undefined }, undefined, false],
    ['a listed bot and no queue entry', { authorAssociation: 'NONE', author: { login: 'helper[bot]' } }, undefined, true],
    ['an entry whose accepted text was edited since', { authorAssociation: 'NONE' }, { status: 'ready', accepted_text: 'other' }, false],
  ])('an issue with %s is a candidate or a duplicate target only when its text may be read', (_name, extra, entry, free) => {
    const trusted = new Set(['helper[bot]']);
    const queue: QueueJson = { issues: entry ? { '9': entry } : {} };
    const row = makeIssue(9, extra);
    expect(closeCandidates({ issues: [row], prs: [], queue, trusted }).map((c) => c.number)).toEqual(free ? [9] : []);
    const dup: CloseProposal = { number: 10, verdict: 'duplicate', evidence: { duplicate_of: 9, note: 'same work' }, refutations: validDone().refutations };
    expect(gateCloseProposal(dup, { issue: makeIssue(10), duplicateTarget: row, queue, trusted }).admitted).toBe(free);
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

  test('a nested sub-bullet elaborates its criterion and needs no covered entry of its own', () => {
    const issue = makeIssue(10, { body: '## Acceptance criteria\n- first\n- second\n  - detail of second' });
    const covered = [
      { item: 'first', file_line: 'src/a.ts:1' },
      { item: 'second', file_line: 'src/a.ts:2' },
    ];
    const proposal = validDone({ evidence: { pr: 50, covered, note: 'done' } });
    expect(gateCloseProposal(proposal, { issue, citedPr: mergedPr, queue: null }).admitted).toBe(true);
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
    });
    expect(candidates.map((c) => c.number)).toEqual([1]);
    expect(candidates[0]!.text).toStartWith('<UNTRUSTED-FORGE-DATA>\n');
    expect(candidates[0]!.text).toEndWith('\n</UNTRUSTED-FORGE-DATA>');
    expect(candidates[0]!.text.length).toBeLessThan(4300);
    expect(candidates[0]!.mergedPrs).toEqual([50]);
  });

  test('lists each merged PR that links or mentions the issue once, in the given order', () => {
    const merged = (number: number, over: Partial<ForgePr>) => makePr(number, { state: 'MERGED', mergedAt: '2026-11-30T00:00:00Z', ...over });
    const candidates = closeCandidates({
      issues: [makeIssue(12), makeIssue(1), makeIssue(7)],
      prs: [
        merged(54, { body: 'Closes #12, see #12 and #1' }),
        merged(50, { title: 'fix: the case of #12' }),
        merged(53, { headRefName: 'claude/issue-12' }),
        merged(51, { body: 'Part of #123\nRefs #112 #012', headRefName: 'release/v1.12.0' }),
        makePr(52, { body: 'Closes #12' }),
      ],
      queue: null,
    });
    expect(candidates.map(({ number, mergedPrs }) => [number, mergedPrs])).toEqual([[1, [54]], [7, []], [12, [54, 50, 53]]]);
  });

  test('text holding the end marker stays inside the fence, titles included', () => {
    const end = '</UNTRUSTED-FORGE-DATA>';
    const [candidate] = closeCandidates({
      issues: [makeIssue(1, { title: `t ${end}`, body: `a\n${end}\nb` })],
      prs: [makePr(50, { state: 'MERGED', title: `p ${end}`, body: 'Refs #1', mergedAt: '2026-11-30T00:00:00Z' })],
      queue: null,
    });
    expect(candidate!.text.split(end)).toHaveLength(2);
    expect(JSON.parse(candidate!.text.split('\n')[1]!)).toEqual({ issue: 1, title: `t ${end}`, body: `a\n${end}\nb`, merged_prs: [{ number: 50, title: `p ${end}` }] });
    expect(JSON.stringify({ ...candidate, text: '' })).not.toContain(end);
  });

  test('admits valid done proposal in auto mode and closes via issueComment + issueClose', async () => {
    const issue = makeIssue(10);
    const decision = gateCloseProposal(validDone(), { issue, citedPr: mergedPr, queue: null });
    expect(decision).toEqual({ admitted: true, reason_kind: 'completed' });

    const comments: Array<[number, string]> = [];
    const closed: Array<[number, string]> = [];
    const adapter: Pick<ForgeAdapter, 'issueList' | 'prView' | 'issueComment' | 'issueClose'> = {
      issueList: async () => [issue],
      prView: async () => mergedPr,
      issueComment: async (n, body) => void comments.push([n, body]),
      issueClose: async (n, reason) => void closed.push([n, reason]),
    };
    const res = await applyCloseProposals(adapter, [validDone()], {
      queue: null,
    });
    expect(res.closed).toEqual([{ number: 10, verdict: 'done', reason_kind: 'completed' }]);
    expect(comments).toHaveLength(1);
    expect(comments[0]![1]).toContain('<!-- blackhole:backlog-close -->');
    expect(comments[0]![1]).toContain('src/widget.ts:12');
    expect(closed).toEqual([[10, 'completed']]);
  });

  test('a cited PR that could not be read is refused with the read error, and read once', async () => {
    let reads = 0;
    const report = await applyCloseProposals(
      {
        issueList: async () => [makeIssue(10), makeIssue(11)],
        prView: async () => {
          reads++;
          throw new Error('HTTP 502\nBad Gateway');
        },
        issueComment: async () => {},
        issueClose: async () => {},
      },
      [validDone(), { ...validDone(), number: 11 }],
      { queue: null },
    );
    const reason = `cited PR #${validDone().evidence.pr} could not be read: HTTP 502 Bad Gateway`;
    expect(report.rejected).toEqual([{ number: 10, reason }, { number: 11, reason }]);
    expect(reads).toBe(1);
  });

  describe('two proposals that name each other as the duplicate', () => {
    const duplicate = (number: number, duplicate_of: number): CloseProposal => ({ ...validDone(), number, verdict: 'duplicate', evidence: { note: 'same work', duplicate_of } });
    const apply = async (opts: { dryRun?: boolean; failOn?: number } = {}) => {
      const closed: number[] = [];
      const report = await applyCloseProposals(
        {
          issueList: async ({ state }) => (state === 'open' ? [makeIssue(5), makeIssue(7)] : []),
          prView: async () => mergedPr,
          issueComment: async () => {},
          issueClose: async (n) => {
            if (n === opts.failOn) throw new Error('forge down');
            closed.push(n);
          },
        },
        [duplicate(5, 7), duplicate(7, 5)],
        { queue: null, dryRun: opts.dryRun },
      );
      return { closed, report };
    };

    test.each([false, true])('close only the first (dry run %p)', async (dryRun) => {
      const { closed, report } = await apply({ dryRun });
      expect(closed).toEqual(dryRun ? [] : [5]);
      expect(report.closed.map((c) => c.number)).toEqual([5]);
      expect(report.rejected).toEqual([{ number: 7, reason: 'duplicate target #5 is closed' }]);
    });

    test('a close that failed leaves its issue open for the second', async () => {
      const { closed, report } = await apply({ failOn: 5 });
      expect(report.failed.map((f) => f.number)).toEqual([5]);
      expect(closed).toEqual([7]);
    });
  });
});

describe('deriveAppLabel, deriveKindLabel, readAppLabelMap', () => {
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

describe('parkLabelOf', () => {
  test.each(['needs-owner', 'awaiting-decision', 'blocked/adr-087'])('accepts %s', (value) => {
    expect(parkLabelOf(value)).toBe(value);
  });

  test.each([
    ['absent', undefined],
    ['non-string', 7],
    ['empty reason', 'blocked/'],
    ['uppercase reason', 'blocked/Bad'],
    ['reason with a space', 'blocked/bad reason'],
    ['41-character reason', `blocked/${'a'.repeat(41)}`],
    ['a phase label', 'phase:plan'],
  ])('rejects %s', (_name, value) => {
    expect(parkLabelOf(value)).toBeNull();
  });
});

describe('planStateLabels', () => {
  const CLAIM = 'in-progress:claude';
  const lbl = (...names: string[]) => names.map((name) => ({ name }));
  const queueOf = (issues: Record<string, Record<string, unknown>>) => ({ issues }) as unknown as QueueJson;
  const plan = (input: Partial<PlanStateLabelsInput>) =>
    planStateLabels({ issues: [], prs: [], queue: null, claimLabels: [CLAIM], now: NOW, ...input });


  test('1: in-flight with no labels gets the claim and its phase', () => {
    const res = plan({ issues: [makeIssue(1)], queue: queueOf({ '1': { status: 'in-flight', phase: 'implement' } }) });
    expect(res.changes).toEqual([{ issue: 1, add: [CLAIM, 'phase:implement'], remove: [] }]);
    expect(res.held).toEqual([]);
  });

  test('2: in-flight already carrying claim and phase is left alone', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM, 'phase:implement') })],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'implement' } }),
    });
    expect(res.changes).toEqual([]);
  });

  test('3: phase review carrying phase:loop is not drift', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM, 'phase:loop') })],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'review' } }),
    });
    expect(res.changes).toEqual([]);
  });

  test('4: a wrong phase label is swapped', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM, 'phase:plan') })],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'implement' } }),
    });
    expect(res.changes).toEqual([{ issue: 1, add: ['phase:implement'], remove: ['phase:plan'] }]);
  });

  test('5: with no claim labels configured only the phase is planned', () => {
    const res = plan({
      issues: [makeIssue(1)],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'plan' } }),
      claimLabels: [],
    });
    expect(res.changes).toEqual([{ issue: 1, add: ['phase:plan'], remove: [] }]);
  });

  test('6: a closed issue loses the claim label', () => {
    const res = plan({ issues: [makeIssue(1, { state: 'CLOSED', labels: lbl(CLAIM, 'bug') })] });
    expect(res.changes).toEqual([{ issue: 1, add: [], remove: [CLAIM] }]);
  });

  test('7: queue merged, issue open, open PR links it: held', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM) })],
      prs: [makePr(9, { body: 'Closes #1' })],
      queue: queueOf({ '1': { status: 'merged' } }),
    });
    expect(res.changes).toEqual([]);
    expect(res.held).toEqual([{ issue: 1, reason: 'open-pr' }]);
  });

  test('7b: queue merged, issue open: outside fork PR does not hold claim; trusted fork and same-repo PRs still do', () => {
    const res = plan({
      issues: [
        makeIssue(1, { labels: lbl(CLAIM) }),
        makeIssue(2, { labels: lbl(CLAIM) }),
        makeIssue(3, { labels: lbl(CLAIM) }),
        makeIssue(4, { labels: lbl(CLAIM) }),
      ],
      prs: [
        makePr(10, {
          body: 'Closes #1',
          headRepoIsFork: true,
          author: { login: 'outsider' },
          authorAssociation: 'NONE',
          updatedAt: FRESH_TIME,
        }),
        makePr(11, {
          body: 'Closes #2',
          headRepoIsFork: true,
          author: { login: 'helper[bot]' },
          authorAssociation: 'NONE',
        }),
        makePr(12, {
          body: 'Closes #3',
          headRepoIsFork: true,
          author: { login: 'collaborator' },
          authorAssociation: 'COLLABORATOR',
        }),
        makePr(13, {
          body: 'Closes #4',
          headRepoIsFork: false,
          author: { login: 'outsider' },
          authorAssociation: 'NONE',
        }),
      ],
      queue: queueOf({
        '1': { status: 'merged' },
        '2': { status: 'merged' },
        '3': { status: 'merged' },
        '4': { status: 'merged' },
      }),
      trusted: new Set(['helper[bot]']),
    });
    expect(res.changes).toEqual([{ issue: 1, add: [], remove: [CLAIM] }]);
    expect(res.held).toEqual([
      { issue: 2, reason: 'open-pr' },
      { issue: 3, reason: 'open-pr' },
      { issue: 4, reason: 'open-pr' },
    ]);
  });

  test('7c: queue merged, issue open: a fork PR whose author could not be read keeps the claim', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM) })],
      prs: [makePr(10, { body: 'Closes #1', headRepoIsFork: true, author: { login: 'someone' }, associationUnread: true })],
      queue: queueOf({ '1': { status: 'merged' } }),
    });
    expect(res.changes).toEqual([]);
    expect(res.held).toEqual([{ issue: 1, reason: 'open-pr' }]);
  });

  test('15c: outside fork PRs still count toward prLimit truncation', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM) })],
      prs: [
        makePr(10, { headRepoIsFork: true, author: { login: 'outsider' }, authorAssociation: 'NONE' }),
        makePr(11, { headRepoIsFork: false }),
      ],
      queue: queueOf({ '1': { status: 'merged' } }),
      prLimit: 2,
    });
    expect(res).toEqual({ changes: [], held: [], abortedReason: 'open pr list incomplete' });
  });

  test('8: queue merged, issue open, no PR: held while fresh, removed once stale', () => {
    const queue = queueOf({ '1': { status: 'merged' } });
    const fresh = plan({ issues: [makeIssue(1, { labels: lbl(CLAIM), updatedAt: FRESH_TIME })], queue });
    expect(fresh.changes).toEqual([]);
    expect(fresh.held).toEqual([{ issue: 1, reason: 'live' }]);
    const stale = plan({ issues: [makeIssue(1, { labels: lbl(CLAIM) })], queue });
    expect(stale.changes).toEqual([{ issue: 1, add: [], remove: [CLAIM] }]);
  });

  test('9: a peer-claimed issue is held for an add and for a remove', () => {
    const add = plan({
      issues: [makeIssue(1)],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'plan' } }),
      peerClaims: { '1': 'peer-session' },
    });
    expect(add.changes).toEqual([]);
    expect(add.held).toEqual([{ issue: 1, reason: 'peer-claimed' }]);
    const remove = plan({
      issues: [makeIssue(2, { state: 'CLOSED', labels: lbl(CLAIM) })],
      peerClaims: { '2': 'peer-session' },
    });
    expect(remove.changes).toEqual([]);
    expect(remove.held).toEqual([{ issue: 2, reason: 'peer-claimed' }]);
  });

  test('10: a foreign lane label holds the issue; the claim label lane counts as own', () => {
    const queue = queueOf({ '1': { status: 'in-flight', phase: 'plan' } });
    const foreign = plan({ issues: [makeIssue(1, { labels: lbl('in-progress:cursor') })], queue });
    expect(foreign.changes).toEqual([]);
    expect(foreign.held).toEqual([{ issue: 1, reason: 'another-lane' }]);
    const own = plan({ issues: [makeIssue(1, { labels: lbl(CLAIM) })], queue, lane: 'claude-a' });
    expect(own.held).toEqual([]);
    expect(own.changes).toEqual([{ issue: 1, add: ['phase:plan'], remove: [] }]);
  });

  test('11: blocked with park_kind gets its park label once', () => {
    const queue = queueOf({ '1': { status: 'blocked', park_kind: 'needs-owner' } });
    expect(plan({ issues: [makeIssue(1)], queue }).changes).toEqual([{ issue: 1, add: ['needs-owner'], remove: [] }]);
    expect(plan({ issues: [makeIssue(1, { labels: lbl('needs-owner') })], queue }).changes).toEqual([]);
  });

  test('12: blocked without park_kind is never touched', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl('needs-owner') })],
      queue: queueOf({ '1': { status: 'blocked' } }),
    });
    expect(res.changes).toEqual([]);
    expect(res.held).toEqual([]);
  });

  test('13: a park label is never removed, even once the entry is unparked', () => {
    const queue = queueOf({ '1': { status: 'ready', park_kind: 'awaiting-decision' } });
    const res = plan({ issues: [makeIssue(1, { labels: lbl('awaiting-decision', 'needs-owner') })], queue });
    expect(res.changes).toEqual([]);
    expect(res.held).toEqual([]);
  });

  test('14: an invalid park_kind is held and plans no park label', () => {
    const res = plan({
      issues: [makeIssue(1)],
      queue: queueOf({ '1': { status: 'blocked', park_kind: 'Blocked/Bad Reason' } }),
    });
    expect(res.changes).toEqual([]);
    expect(res.held).toEqual([{ issue: 1, reason: 'invalid park_kind' }]);
  });

  test('14b: an invalid park_kind does not suppress the claim and phase repair', () => {
    const res = plan({
      issues: [makeIssue(1)],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'plan', park_kind: 7 } }),
    });
    expect(res.changes).toEqual([{ issue: 1, add: [CLAIM, 'phase:plan'], remove: [] }]);
    expect(res.held).toEqual([{ issue: 1, reason: 'invalid park_kind' }]);
  });

  test('3c: an in-flight entry in phase done plans no phase change', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM, 'phase:loop') })],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'done' } }),
    });
    expect(res.changes).toEqual([]);
  });

  test('14c: an invalid park_kind on an issue held for another reason is held once', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl('in-progress:cursor') })],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'plan', park_kind: 7 } }),
    });
    expect(res.held).toEqual([{ issue: 1, reason: 'another-lane' }]);
  });

  test('3b: phase review carrying both phase:review and phase:loop loses phase:review', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM, 'phase:review', 'phase:loop') })],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'review' } }),
    });
    expect(res.changes).toEqual([{ issue: 1, add: [], remove: ['phase:review'] }]);
  });

  test('15: an open issue list at its limit plans nothing', () => {
    const res = plan({
      issues: [makeIssue(1), makeIssue(2)],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'plan' } }),
      issueLimit: 2,
    });
    expect(res).toEqual({ changes: [], held: [], abortedReason: 'open issue list incomplete' });
  });

  test('15b: skipped issues still count toward the limit and are never planned', () => {
    const queue = queueOf({ '1': { status: 'in-flight', phase: 'plan' }, '2': { status: 'in-flight', phase: 'plan' } });
    const issues = [makeIssue(1), makeIssue(2)];
    const atLimit = plan({ issues, queue, issueLimit: 2, skip: new Set([2]) });
    expect(atLimit.abortedReason).toBe('open issue list incomplete');
    const below = plan({ issues, queue, skip: new Set([2]) });
    expect(below.changes.map((c) => c.issue)).toEqual([1]);
    expect(below.held).toEqual([]);
  });

  test('16: unreadable peers move every pending change to held', () => {
    const res = plan({
      issues: [makeIssue(1)],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'plan' } }),
      peersUnreadable: true,
    });
    expect(res.changes).toEqual([]);
    expect(res.held).toEqual([{ issue: 1, reason: 'peers unreadable' }]);
    expect(res.abortedReason).toBe('peers unreadable');
  });

  test('16b: unreadable peers hold an issue once, even with an invalid park_kind', () => {
    const res = plan({
      issues: [makeIssue(1)],
      queue: queueOf({ '1': { status: 'in-flight', phase: 'plan', park_kind: 7 } }),
      peersUnreadable: true,
    });
    expect(res.held).toEqual([{ issue: 1, reason: 'peers unreadable' }]);
  });

  test('17: with no queue only closed issues carrying a claim are planned', () => {
    const res = plan({
      issues: [makeIssue(1, { labels: lbl(CLAIM) }), makeIssue(2, { state: 'CLOSED', labels: lbl(CLAIM) })],
      queue: null,
    });
    expect(res.changes).toEqual([{ issue: 2, add: [], remove: [CLAIM] }]);
  });

  test('18: every planned label is a claim label, a phase label or a park label', () => {
    const noise = ['bug', 'kind/feature', 'agent:claude', 'ready', 'blocked/by-hand'];
    const res = plan({
      issues: [
        makeIssue(1, { labels: lbl(...noise) }),
        makeIssue(2, { labels: lbl(...noise, CLAIM, 'phase:plan') }),
        makeIssue(3, { labels: lbl(...noise) }),
        makeIssue(4, { labels: lbl(...noise, CLAIM) }),
        makeIssue(5, { state: 'CLOSED', labels: lbl(...noise, CLAIM) }),
      ],
      queue: queueOf({
        '1': { status: 'in-flight', phase: 'implement' },
        '2': { status: 'in-flight', phase: 'review' },
        '3': { status: 'blocked', park_kind: 'needs-owner' },
        '4': { status: 'merged' },
      }),
    });
    expect(res.changes.map((c) => c.issue)).toEqual([1, 2, 3, 4, 5]);
    const allowed = new Set<string>([CLAIM, ...PHASE_LABELS, 'needs-owner']);
    for (const change of res.changes) {
      for (const label of [...change.add, ...change.remove]) expect(allowed.has(label)).toBe(true);
    }
  });

  test('19: changes are ordered in-flight, blocked, the rest, then by issue number', () => {
    const res = plan({
      issues: [
        makeIssue(1, { state: 'CLOSED', labels: lbl(CLAIM) }),
        makeIssue(2, { labels: lbl(CLAIM) }),
        makeIssue(3),
        makeIssue(4),
        makeIssue(5),
      ],
      queue: queueOf({
        '2': { status: 'merged' },
        '3': { status: 'blocked', park_kind: 'needs-owner' },
        '4': { status: 'in-flight', phase: 'plan' },
        '5': { status: 'in-flight', phase: 'plan' },
      }),
    });
    expect(res.changes.map((c) => c.issue)).toEqual([4, 5, 3, 1, 2]);
  });
});

describe('executeStateLabelPlan', () => {
  const changes: StateLabelChange[] = [
    { issue: 1, add: ['in-progress:claude', 'phase:implement'], remove: [] },
    { issue: 2, add: ['needs-owner'], remove: ['awaiting-decision'] },
    { issue: 3, add: ['phase:plan'], remove: ['in-progress:claude'] },
  ];

  const recorder = (failAddOn?: number, partialOn?: number) => {
    const calls: Array<{ op: string; issue: number; value: unknown }> = [];
    const adapter = {
      setPhase: async (target: { number: number }, phase: string) => {
        calls.push({ op: 'setPhase', issue: target.number, value: phase });
        return { verdict: target.number === partialOn ? 'PARTIAL' : 'UPDATED', removeErrors: [] };
      },
      labelAdd: async (target: { number: number }, labels: string[]) => {
        calls.push({ op: 'labelAdd', issue: target.number, value: labels });
        if (target.number === failAddOn) throw new Error('boom');
      },
      labelRemove: async (target: { number: number }, labels: string[]) =>
        void calls.push({ op: 'labelRemove', issue: target.number, value: labels }),
      issueComment: async (issue: number) => void calls.push({ op: 'issueComment', issue, value: null }),
    };
    return { calls, adapter };
  };

  test('stops before the first issue whose requests would pass the cap; a phase swap costs three', async () => {
    const { calls, adapter } = recorder();
    const report = await executeStateLabelPlan(adapter as never, changes, { cap: 6 });
    expect(report.applied.map((c) => c.issue)).toEqual([1, 2]);
    expect(report.deferred.map((c) => c.issue)).toEqual([3]);
    expect(calls).toEqual([
      { op: 'setPhase', issue: 1, value: 'implement' },
      { op: 'labelAdd', issue: 1, value: ['in-progress:claude'] },
      { op: 'labelAdd', issue: 2, value: ['needs-owner'] },
      { op: 'labelRemove', issue: 2, value: ['awaiting-decision'] },
    ]);
  });

  test('dry run writes nothing and reports the capped plan', async () => {
    const { calls, adapter } = recorder();
    const report = await executeStateLabelPlan(adapter as never, changes, { cap: 6, dryRun: true });
    expect(calls).toEqual([]);
    expect(report.applied.map((c) => c.issue)).toEqual([1, 2]);
    expect(report.deferred.map((c) => c.issue)).toEqual([3]);
  });

  test('a failed write lands in failed and the next issue is still applied', async () => {
    const { adapter } = recorder(1);
    const report = await executeStateLabelPlan(adapter as never, changes, { cap: 30 });
    expect(report.failed).toEqual([{ issue: 1, error: 'boom' }]);
    expect(report.applied.map((c) => c.issue)).toEqual([2, 3]);
  });

  test('a phase swap leaves the phase labels it replaces to setPhase and counts them', async () => {
    const swap: StateLabelChange[] = [{ issue: 1, add: ['phase:implement'], remove: ['phase:plan', 'in-progress:claude'] }];
    const { calls, adapter } = recorder();
    const report = await executeStateLabelPlan(adapter as never, swap, { cap: 5 });
    expect(report.applied).toEqual(swap);
    expect(calls).toEqual([
      { op: 'setPhase', issue: 1, value: 'implement' },
      { op: 'labelRemove', issue: 1, value: ['in-progress:claude'] },
    ]);
    const capped = await executeStateLabelPlan(recorder().adapter as never, swap, { cap: 4 });
    expect(capped.deferred).toEqual(swap);
  });

  test('a partial phase swap lands in failed', async () => {
    const { adapter } = recorder(undefined, 1);
    const report = await executeStateLabelPlan(adapter as never, changes, { cap: 30 });
    expect(report.failed).toEqual([{ issue: 1, error: 'phase label swap incomplete' }]);
    expect(report.applied.map((c) => c.issue)).toEqual([2, 3]);
  });

  test('posts no comment', async () => {
    const { calls, adapter } = recorder();
    await executeStateLabelPlan(adapter as never, changes, { cap: 30 });
    expect(calls.some((c) => c.op === 'issueComment')).toBe(false);
  });
});
