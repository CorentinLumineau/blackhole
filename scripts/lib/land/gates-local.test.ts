import { describe, expect, test } from 'bun:test';
import { prRow } from '../campaign-status/forge-fake.ts';
import type { OwnerDecision, QueueIssue } from '../campaign-status/types.ts';
import { CLAIM_GRACE_MS, CLAIM_LEASE_MS, type ClaimHolder } from '../claim-ref.ts';
import { claimRecord, memoryStore } from '../claim-ref-fake.ts';
import type { ForgePr } from '../forge-adapter/types.ts';
import { mergeQuestion } from '../merge-gate/merge-approval.ts';
import { classifyMergeRisk } from '../merge-gate/merge-risk.ts';
import type { SweepInput } from '../staged-promotion-sweep.ts';
import type { GateName, GateResult } from './evaluate.ts';
import { evaluateLand } from './evaluate.ts';
import { localGates, type LocalGateInput } from './gates-local.ts';

const NOW = Date.parse('2026-12-28T12:00:00.000Z');
const HEAD = 'a'.repeat(40);
const OLD_HEAD = 'b'.repeat(40);
const ME: ClaimHolder = { lane: 'claude', holder: '0123456789ab' };
const OTHER: ClaimHolder = { lane: 'cursor', holder: 'ba9876543210' };

const row = (number: number, over: Partial<ForgePr> = {}): ForgePr =>
  prRow(number, { headRefName: `claude/issue-${number / 10}`, headRefOid: HEAD, baseRefName: 'main', headRepoIsFork: false, labels: [], body: 'Closes #7', ...over });
const approved = { status: 'approved', head_sha: HEAD, at: '2026-12-28T10:00:00.000Z' } as const;
const entry = (over: Partial<QueueIssue> = {}): QueueIssue => ({ status: 'in-flight', pr: 70, route: {}, last_review: approved, ...over });
const patch = (path: string, added = 'x'): string => `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${added}\n`;
const diffOf = (...paths: string[]) => ({ nameStatus: paths.map((p) => `M\t${p}\n`).join(''), patches: paths.map((p) => patch(p)).join('') });
const unread = (): never => {
  throw new Error('cannot read');
};
const noSweep: SweepInput = { manifests: [], queue: {}, targetExists: () => false, stagedPathExists: () => true };

type Over = Partial<Omit<LocalGateInput, 'queue' | 'pr'>> & { issues?: Record<string, QueueIssue>; pr?: Partial<ForgePr>; queue?: LocalGateInput['queue'] };
const inputOf = ({ issues = { '7': entry() }, pr = {}, ...over }: Over = {}): LocalGateInput => ({
  pr: row(70, pr),
  head: HEAD,
  mode: 'immediate',
  lane: 'claude',
  now: NOW,
  config: {},
  queue: () => ({ issues }),
  decisions: () => [],
  loops: () => [],
  ledger: () => ({ findings: [] }),
  open: () => [row(70, pr)],
  diff: () => diffOf('src/a.ts'),
  headGap: () => 'src/a.ts changed',
  staged: () => noSweep,
  claims: () => null,
  me: ME,
  ...over,
});
/** Every gate of one run, as the engine reports it. */
const run = async (over: Over = {}): Promise<GateResult[]> => {
  const input = inputOf(over);
  return (await evaluateLand({ pr: 70, mode: input.mode, issues: [7], readPr: () => input.pr, gatesOf: () => localGates(input) })).gates;
};
const gate = async (name: GateName, over: Over = {}): Promise<GateResult> => (await run(over)).find((g) => g.gate === name)!;
const pass = (name: GateName): GateResult => ({ gate: name, answer: 'pass' });

test('a plain low-risk pull request passes every local gate, in ADR order', async () => {
  expect(await run()).toEqual((['hold', 'review', 'external-review', 'staged', 'link', 'claim', 'risk'] as const).map(pass));
});

describe('gate 1, hold', () => {
  const hold = (over: Over): Promise<GateResult> => gate('hold', over);

  test('one held entry of two that share the pull request holds it', async () => {
    expect(await hold({ issues: { '7': entry(), '8': entry({ merge_hold: true }) } })).toMatchObject({ answer: 'hold', code: 'held' });
  });

  test('a needs-chef label that only the forge has holds', async () => {
    expect(await hold({ pr: { labels: ['needs-chef'] } })).toMatchObject({ answer: 'hold', code: 'held' });
  });

  test('a running worker waits', async () => {
    const dispatch = { receipt_id: 'r', role: 'implementer', step: 'fix-round', at: '2026-12-28T11:00:00.000Z' };
    expect(await hold({ issues: { '7': entry({ dispatch }) } })).toMatchObject({ answer: 'wait', code: 'running' });
  });

  test('a merge_after predecessor with an open pull request that can move waits, and one that merged passes', async () => {
    const issues = (status: string) => ({ '7': entry({ merge_after: [8] }), '8': entry({ pr: 80, status }) });
    const open = () => [row(70), row(80)];
    expect(await hold({ issues: issues('in-flight'), open })).toMatchObject({ answer: 'wait', code: 'order', reason: 'waits on #8 (merges after)' });
    expect(await hold({ issues: issues('merged'), open })).toEqual(pass('hold'));
  });

  test('a dependency outside the queue is met once the forge sync read it as landed', async () => {
    expect(await hold({ issues: { '7': entry({ depends_on: [3], landed_deps: [3] }) } })).toEqual(pass('hold'));
    expect(await hold({ issues: { '7': entry({ depends_on: [3] }) } })).toMatchObject({ answer: 'wait', code: 'order', reason: expect.stringContaining('#3') });
  });

  describe('with an issue folded into the pull request', () => {
    const folded = (over: Partial<QueueIssue>, others: Record<string, QueueIssue> = {}, extra: Over = {}): Promise<GateResult> =>
      hold({ ...extra, issues: { '5': entry({ pr: 50, folded_into: 70, ...over }), '7': entry(), ...others } });
    const holdDecision: OwnerDecision = { id: 'PD-9', date: '2026-12-28', refs: [5], answer: 'Hold', text: 'hold #5' };
    const releaseDecision: OwnerDecision = { id: 'PD-10', date: '2026-12-29', refs: [5], answer: 'Proceed', text: 'release #5' };
    const pausedQueue = (status: 'paused' | 'active'): LocalGateInput['queue'] => () => ({
      issues: { '5': entry({ pr: null, folded_into: 70, initiative: 'ini', milestone_id: 'M1' }), '7': entry() },
      initiatives: { ini: { topic: 'T', status, milestones: [{ id: 'M1', issues: [5], status: 'in-flight' }] } },
    });

    test.each<[string, Partial<QueueIssue>, Over?]>([
      ['a merge_hold', { merge_hold: true }],
      ['a question to the owner', { notes: 'awaiting-user: PD-9' }],
      ['a question to the owner with pr: null', { pr: null, notes: 'awaiting-user: PD-9' }],
      ['a needs-chef note with pr: null', { pr: null, notes: 'needs-chef: security' }],
      ['a standing owner Hold decision with pr: null', { pr: null, notes: null }, { decisions: () => [holdDecision] }],
      ['a standing owner Hold decision with a foreign note and pr: null', { pr: null, notes: 'another lane: cursor' }, { decisions: () => [holdDecision] }],
      ['a blocked owner escalation with pr: null', { pr: null, status: 'blocked', notes: 'blocked-escalated:Permanent:x' }],
      ['a blocked awaiting_acceptance hold with pr: null', { pr: null, status: 'blocked', awaiting_acceptance: true }],
      ['a blocked merge-order cycle with pr: null', { pr: null, status: 'blocked', notes: 'merge-order cycle with #8' }],
      ['a paused initiative with pr: null', {}, { queue: pausedQueue('paused') }],
    ])('%s of that issue holds', async (_name, over, extra) => {
      expect(await folded(over, {}, extra)).toMatchObject({ answer: 'hold', code: 'held', reason: expect.stringContaining('#5') });
    });

    test.each<[string, Partial<QueueIssue>, Over?]>([
      ['no owner hold', { pr: null }],
      ['a released owner Hold decision', { pr: null, notes: null }, { decisions: () => [holdDecision, releaseDecision] }],
      ['a non-owner blocked state', { pr: null, status: 'blocked', notes: 'merge-conflict-semantic' }],
      ['a stale cycle note after unblock', { pr: null, status: 'in-flight', notes: 'merge-order cycle with #8' }],
      ['an active initiative', {}, { queue: pausedQueue('active') }],
    ])('a pr: null folded issue with %s passes', async (_name, over, extra) => {
      expect(await folded(over, {}, extra)).toEqual(pass('hold'));
    });

    test.each<[string, string, string]>([
      ['another lane', 'another lane: cursor', 'foreign'],
      ['another session', 'another session: abc', 'foreign'],
      ['an open PR note', 'open PR: #50', 'foreign'],
      ['a trunk-fix note for another issue', 'waiting-on-trunk-fix #99', 'trunk-fix'],
    ])('a pr: null folded issue with %s waits', async (_name, notes, code) => {
      expect(await folded({ pr: null, notes })).toMatchObject({ answer: 'wait', code, reason: expect.stringContaining('#5') });
    });

    test('a pr: null folded issue with a trunk-fix note passes when this pull request brings that fix', async () => {
      expect(await folded({ pr: null, notes: 'waiting-on-trunk-fix #7' })).toEqual(pass('hold'));
      expect(await folded({ pr: null, notes: 'waiting-on-trunk-fix #6' }, { '6': entry({ pr: null, folded_into: 70 }) })).toEqual(pass('hold'));
    });

    test('a pr: null folded issue with no foreign or trunk-fix note passes', async () => {
      expect(await folded({ pr: null, notes: null })).toEqual(pass('hold'));
    });

    test('a merge_after of that issue waits until it landed, unless it lands with this pull request', async () => {
      expect(await folded({ merge_after: [9] }, { '9': entry({ pr: 90 }) })).toMatchObject({ answer: 'wait', code: 'order', reason: expect.stringContaining('#9') });
      expect(await folded({ merge_after: [9] })).toMatchObject({ answer: 'wait', code: 'order' });
      expect(await folded({ merge_after: [9] }, { '9': entry({ pr: 90, status: 'merged' }) })).toEqual(pass('hold'));
      expect(await folded({ merge_after: [6, 7] }, { '6': entry({ pr: 60, folded_into: 70 }) })).toEqual(pass('hold'));
    });

    test('a depends_on of that issue waits until it landed, unless it lands with this pull request', async () => {
      expect(await folded({ depends_on: [9] }, { '9': entry({ pr: 90 }) })).toMatchObject({ answer: 'wait', code: 'order', reason: expect.stringContaining('#9') });
      expect(await folded({ depends_on: [9] })).toMatchObject({ answer: 'wait', code: 'order' });
      expect(await folded({ depends_on: [9], landed_deps: [9] })).toEqual(pass('hold'));
      expect(await folded({ depends_on: [9] }, { '9': entry({ pr: 90, status: 'merged' }) })).toEqual(pass('hold'));
      expect(await folded({ depends_on: [6, 7] }, { '6': entry({ pr: 60, folded_into: 70 }) })).toEqual(pass('hold'));
    });

    test('an issue named by both lists is named once', async () => {
      expect(await folded({ merge_after: [9], depends_on: [9] })).toMatchObject({ reason: 'an issue folded into this pull request merges after #9' });
    });

    test('a finished one, and one folded into another pull request, hold nothing', async () => {
      expect(await folded({ merge_hold: true, status: 'merged' })).toEqual(pass('hold'));
      expect(await folded({ merge_hold: true, folded_into: 80 })).toEqual(pass('hold'));
    });
  });

  test('two pull requests that wait on each other wait, for a member that does not lead its group too', async () => {
    const issues = { '6': entry(), '7': entry({ merge_after: [8] }), '8': entry({ pr: 80, merge_after: [7] }) };
    expect(await hold({ issues, open: () => [row(70), row(80)] })).toMatchObject({ answer: 'wait', code: 'cycle' });
  });

  test('the CI fix itself passes, and another pull request waits for it', async () => {
    const parked = entry({ pr: 80, notes: 'waiting-on-trunk-fix #7' });
    const open = () => [row(70), row(80), row(90)];
    expect(await hold({ issues: { '7': entry(), '8': parked }, open })).toEqual(pass('hold'));
    expect(await hold({ issues: { '7': entry(), '8': parked, '9': entry({ pr: 90 }) }, open })).toEqual(pass('hold'));
    const behind = { '7': entry(), '8': { ...parked, notes: 'waiting-on-trunk-fix #9' }, '9': entry({ pr: 90 }) };
    expect(await hold({ issues: behind, open })).toMatchObject({ answer: 'wait', code: 'order', reason: 'after CI fix #9' });
  });

  test.each<[string, string, string]>([
    ['a trunk fix that has no pull request', 'waiting-on-trunk-fix #9', 'trunk-fix'],
    ['another session', 'another session: abc', 'foreign'],
    ['another lane', 'another lane: cursor', 'foreign'],
  ])('a note that names %s waits', async (_name, notes, code) => {
    expect(await hold({ issues: { '7': entry({ notes }) } })).toMatchObject({ answer: 'wait', code, reason: expect.stringContaining('#7') });
    expect(await hold({ issues: { '7': entry(), '5': entry({ pr: 50, folded_into: 70, notes }) } })).toMatchObject({ answer: 'wait', code });
  });

  test('a trunk note that names an issue of the same pull request passes', async () => {
    expect(await hold({ issues: { '7': entry(), '8': entry({ notes: 'waiting-on-trunk-fix #7' }) } })).toEqual(pass('hold'));
  });

  test.each<[string, Partial<QueueIssue>, string]>([
    ['with no route', { route: undefined }, 'unrouted'],
    ['whose adoption plan is not made', { adopted: { pr: 70, head_ref: 'x', at: '2026-12-28T10:00:00.000Z', stage: 'plan' } }, 'adopting'],
    ['whose adoption plan is not carried', { adopted: { pr: 70, head_ref: 'x', at: '2026-12-28T10:00:00.000Z', stage: 'carry' } }, 'adopting'],
  ])('an entry %s waits', async (_name, over, code) => {
    expect(await hold({ issues: { '7': entry(over) } })).toMatchObject({ answer: 'wait', code, reason: expect.stringContaining('#7') });
  });

  test('a finished adoption passes', async () => {
    const adopted = { pr: 70, head_ref: 'x', at: '2026-12-28T10:00:00.000Z', stage: 'done' as const };
    expect(await hold({ issues: { '7': entry({ adopted }) } })).toEqual(pass('hold'));
  });

  test.each<[string, object]>([
    ['merge_after holds text', { merge_after: ['8'] }],
    ['depends_on holds text', { depends_on: ['8'] }],
    ['merge_after is no list', { merge_after: 8 }],
  ])('an order where %s waits', async (_name, over) => {
    const wrong = over as Partial<QueueIssue>;
    expect(await hold({ issues: { '7': entry(wrong), '8': entry({ pr: 80 }) } })).toMatchObject({ answer: 'wait', code: 'unreadable' });
    expect(await hold({ issues: { '7': entry(), '5': entry({ pr: 50, folded_into: 70, ...wrong }) } })).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });

  describe('in a gated batch', () => {
    const batch = (sibling: Partial<QueueIssue>, own: Partial<QueueIssue> = {}, config: LocalGateInput['config'] = {}): Promise<GateResult> =>
      hold({
        mode: 'gated-batch',
        config: { merge_mode: 'gated-batch', ...config },
        issues: { '7': entry(own), '8': entry({ pr: 80, last_review: null, ...sibling }) },
        open: () => [row(70), row(80)],
      });

    test('an unapproved sibling is a wait, not a hold', async () => {
      expect(await batch({})).toMatchObject({ answer: 'wait', code: 'batch', reason: expect.stringContaining('#8') });
    });

    test('it waits too while this pull request is awaiting CI', async () => {
      const ci_watch = { pr: 70, head: HEAD, state: 'awaiting-ci', awaiting_since: '2026-12-28T11:00:00.000Z', settled_at: null } as const;
      expect(await batch({}, { ci_watch })).toMatchObject({ answer: 'wait', code: 'batch' });
    });

    test('a sibling with no pull request yet is waited for', async () => {
      expect(await batch({ pr: null, status: 'ready' })).toMatchObject({ answer: 'wait', code: 'batch' });
    });

    test.each<[string, Partial<QueueIssue>, LocalGateInput['config']]>([
      ['approved', { last_review: approved }, {}],
      ['merged', { status: 'merged' }, {}],
      ['closed', { status: 'closed' }, {}],
      ['outside the scope', { milestone: 'v2' }, { scope_milestone: 'v1' }],
      ['one the owner has not accepted', { pr: null, status: 'blocked', awaiting_acceptance: true }, {}],
    ])('a sibling that is %s is not', async (_name, sibling, config) => {
      expect(await batch(sibling, { milestone: 'v1' }, config)).toEqual(pass('hold'));
    });

    test('a sibling of another repository is waited for by its own name', async () => {
      const issues = { '7': entry(), 'other#12': entry({ pr: null, last_review: null }) };
      expect(await hold({ mode: 'gated-batch', issues })).toMatchObject({ answer: 'wait', code: 'batch', reason: 'the batch waits for the review of other#12' });
    });

    test('a group is approved once one of its issues is', async () => {
      const issues = { '7': entry(), '8': entry({ pr: 80 }), '9': entry({ pr: 80, last_review: null }) };
      expect(await hold({ mode: 'gated-batch', issues, open: () => [row(70), row(80)] })).toEqual(pass('hold'));
    });

    test('labels scope the batch too', async () => {
      const config = { scope_labels: ['core'] };
      expect(await batch({ labels: ['core'] }, { labels: ['core'] }, config)).toMatchObject({ answer: 'wait', code: 'batch' });
      expect(await batch({ labels: ['docs'] }, { labels: ['core'] }, config)).toEqual(pass('hold'));
    });

    test('an issue the owner has not accepted counts once it has a pull request', async () => {
      expect(await batch({ awaiting_acceptance: true })).toMatchObject({ answer: 'wait', code: 'batch' });
    });

    const external = (verdict: string): Partial<QueueIssue> => ({ pr_facts: { state: 'open', verdict, mergeable: true, read_at: '2026-12-28T11:00:00.000Z' } });

    test.each<[string, Partial<QueueIssue>]>([
      ['no review of the campaign', { ...external('LGTM'), last_review: null }],
      ['changes requested by the campaign', { ...external('LGTM'), last_review: { ...approved, status: 'changes_requested' } }],
      ['an external refusal', { ...external('NEEDS_CHANGES'), last_review: approved }],
    ])('an external verdict does not approve or stand aside: %s', async (_name, sibling) => {
      expect(await batch(sibling)).toMatchObject({ answer: 'wait', code: 'batch' });
    });

    test('an approved sibling with an open BLOCK row is waited for', async () => {
      const ledger = () => ({ findings: [{ id: 'F-1', severity: 'BLOCK', status: 'open', pr_ref: 80, issue_ref: 8 }] });
      const issues = { '7': entry(), '8': entry({ pr: 80 }) };
      expect(await hold({ mode: 'gated-batch', issues, ledger, open: () => [row(70), row(80)] })).toMatchObject({ answer: 'wait', code: 'batch' });
      expect(await hold({ mode: 'gated-batch', issues, ledger: unread, open: () => [row(70), row(80)] })).toMatchObject({ answer: 'wait', code: 'unreadable' });
    });

    test('an approval in another repository does not cover the pull request with the same number here', async () => {
      const issues = { '7': entry(), '8': entry({ pr: 80, last_review: null }), 'other#11': entry({ pr: 80 }) };
      expect(await hold({ mode: 'gated-batch', issues, open: () => [row(70), row(80)] })).toMatchObject({ answer: 'wait', code: 'batch', reason: 'the batch waits for the review of #8' });
    });

    test('immediate does not wait for a sibling', async () => {
      expect(await hold({ issues: { '7': entry(), '8': entry({ pr: 80, last_review: null }) }, open: () => [row(70), row(80)] })).toEqual(pass('hold'));
    });
  });

  test('leave-open has no hold gate', async () => {
    expect((await run({ mode: 'leave-open', issues: { '7': entry({ merge_hold: true }) } })).map((g) => g.gate)).not.toContain('hold');
  });

  test('a pull request with no open queue entry waits', async () => {
    expect(await hold({ issues: { '7': entry({ status: 'closed' }) } })).toMatchObject({ answer: 'wait', code: 'not-queued' });
  });

  test.each<[string, Over]>([
    ['the queue', { queue: unread }],
    ['the decisions', { decisions: unread }],
    ['the open pull requests', { open: () => Promise.reject(new Error('cannot read')) }],
    ['a list without this pull request', { open: () => [row(80)] }],
    ['a row without its labels', { open: () => [row(70, { labels: undefined })] }],
  ])('unreadable: %s', async (_name, over) => {
    expect(await hold(over)).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });
});

describe('gate 2, review', () => {
  const review = (over: Over): Promise<GateResult> => gate('review', over);
  const reviewed = (last_review: QueueIssue['last_review'], over: Over = {}): Promise<GateResult> => review({ issues: { '7': entry({ last_review }) }, ...over });
  const finding = (over: object = {}) => ({ id: 'F-1', severity: 'BLOCK', status: 'open', pr_ref: 70, issue_ref: 7, ...over });
  const ledger = (...findings: object[]) => () => ({ findings });

  test('changes requested delegates', async () => {
    expect(await reviewed({ ...approved, status: 'changes_requested' })).toMatchObject({ answer: 'delegate', code: 'changes-requested' });
  });

  test('a rethink holds', async () => {
    expect(await reviewed({ ...approved, status: 'rethink' })).toMatchObject({ answer: 'hold', code: 'rethink' });
  });

  test('the newest verdict of the group counts', async () => {
    const newer = { ...approved, status: 'changes_requested', at: '2026-12-28T11:00:00.000Z' } as const;
    expect(await review({ issues: { '7': entry(), '8': entry({ last_review: newer }) } })).toMatchObject({ answer: 'delegate' });
  });

  test.each<[string, object]>([
    ['naming the pull request', { issue_ref: 99 }],
    ['naming only one of its issues', { pr_ref: null }],
    ['with a legacy severity', { severity: 'CRITICAL' }],
    ['with no status', { status: undefined }],
    ['a recheck found not fixed', { status: 'fixed-in-pr', recheck: [{ verdict: 'not_fixed' }] }],
  ])('an open BLOCK row %s delegates', async (_name, over) => {
    expect(await review({ ledger: ledger(finding(over)) })).toMatchObject({ answer: 'delegate', code: 'open-block', reason: expect.stringContaining('F-1') });
  });

  test.each<[string, object]>([
    ['of another pull request and issue', { pr_ref: 80, issue_ref: 8 }],
    ['that is fixed', { status: 'fixed-in-pr' }],
    ['that is deferred', { status: 'deferred' }],
    ['that is closed under an unknown severity', { status: 'resolved', severity: 'block' }],
    ['that is only a warning', { severity: 'WARN' }],
  ])('a row %s does not', async (_name, over) => {
    expect(await review({ ledger: ledger(finding(over)) })).toEqual(pass('review'));
  });

  test('a live row whose severity names no tier waits', async () => {
    expect(await review({ ledger: ledger(finding({ severity: 'block' })) })).toMatchObject({ answer: 'wait', code: 'unreadable', reason: expect.stringContaining('F-1') });
  });

  test('an issue folded into the pull request needs its own approval and no BLOCK row, and its review does not stand in for this one', async () => {
    const issues = (over: Partial<QueueIssue>, own: Partial<QueueIssue> = {}) => ({ '5': entry({ pr: 50, folded_into: 70, ...over }), '7': entry(own) });
    expect(await review({ issues: issues({}) })).toEqual(pass('review'));
    expect(await review({ issues: issues({ last_review: null }) })).toMatchObject({ answer: 'wait', code: 'no-review', reason: expect.stringContaining('#5') });
    expect(await review({ issues: issues({}), ledger: ledger(finding({ pr_ref: 50, issue_ref: 5 })) })).toMatchObject({ answer: 'delegate', code: 'open-block' });
    expect(await review({ issues: issues({}, { last_review: null }) })).toMatchObject({ answer: 'wait', code: 'no-review' });
  });

  test('no review waits', async () => {
    expect(await reviewed(null)).toMatchObject({ answer: 'wait', code: 'no-review' });
  });

  test('a review that names no head waits', async () => {
    expect(await reviewed({ ...approved, head_sha: null })).toMatchObject({ answer: 'wait', code: 'stale-review' });
  });

  test('a review of another head waits when more than carried documents changed since, and passes otherwise', async () => {
    const older = { ...approved, head_sha: OLD_HEAD };
    expect(await reviewed(older)).toMatchObject({ answer: 'wait', code: 'stale-review', reason: expect.stringContaining('src/a.ts changed') });
    expect(await reviewed(older, { headGap: () => null })).toEqual(pass('review'));
  });

  test('a row the author closed waits until an independent reviewer rechecked it at the reviewed head', async () => {
    const recheck = (head: string) => ledger(finding({ status: 'wrong', recheck: [{ head, reviewer_agent: 'reviewer', verdict: 'fixed' }] }));
    expect(await review({ ledger: ledger(finding({ status: 'wrong' })) })).toMatchObject({ answer: 'wait', code: 'recheck-missing', reason: expect.stringContaining('F-1') });
    expect(await review({ ledger: recheck(OLD_HEAD) })).toMatchObject({ answer: 'wait', code: 'recheck-missing' });
    expect(await review({ ledger: recheck(HEAD) })).toEqual(pass('review'));
    expect(await reviewed({ ...approved, head_sha: OLD_HEAD }, { ledger: recheck(OLD_HEAD), headGap: () => null })).toEqual(pass('review'));
  });

  test.each(['wrong', 'intentional', 'not-worth'])(
    '#4162 an author-closed (%s) row with pr_ref: null or on a folded issue waits until independently rechecked',
    async (status) => {
      const okRecheck = [{ head: HEAD, reviewer_agent: 'reviewer', verdict: 'fixed' }];

      expect(await review({ ledger: ledger(finding({ status, pr_ref: null, issue_ref: 7 })) })).toMatchObject({
        answer: 'wait',
        code: 'recheck-missing',
        reason: expect.stringContaining('F-1'),
      });
      expect(await review({ ledger: ledger(finding({ status, pr_ref: null, issue_ref: 7, recheck: okRecheck })) })).toEqual(pass('review'));

      const withFolded = { '5': entry({ pr: 50, folded_into: 70 }), '7': entry() };
      expect(await review({ issues: withFolded, ledger: ledger(finding({ severity: 'WARN', status, pr_ref: 50, issue_ref: 5 })) })).toMatchObject({
        answer: 'wait',
        code: 'recheck-missing',
        reason: expect.stringContaining('F-1'),
      });
      expect(
        await review({ issues: withFolded, ledger: ledger(finding({ severity: 'WARN', status, pr_ref: 50, issue_ref: 5, recheck: okRecheck })) }),
      ).toEqual(pass('review'));

      expect(
        await review({
          issues: withFolded,
          ledger: ledger(finding({ status, pr_ref: null, issue_ref: 99 }), finding({ id: 'F-2', status, pr_ref: 990, issue_ref: 99 })),
        }),
      ).toEqual(pass('review'));
    },
  );

  test.each(['retracted', 'wontfix', 'accepted', 'noted'])(
    'a row closed with legacy author-ruling status %s waits until independently rechecked',
    async (status) => {
      expect(await review({ ledger: ledger(finding({ status })) })).toMatchObject({
        answer: 'wait',
        code: 'recheck-missing',
        reason: expect.stringContaining('F-1'),
      });
      expect(
        await review({
          ledger: ledger(finding({ status, recheck: [{ head: HEAD, reviewer_agent: 'reviewer', verdict: 'fixed' }] })),
        }),
      ).toEqual(pass('review'));
    },
  );

  test.each<[string, LocalGateInput['ledger']]>([
    ['does not parse', () => JSON.parse('{ not json')],
    ['has no findings list', () => ({})],
  ])('a ledger that %s waits', async (_name, read) => {
    expect(await review({ ledger: read })).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });

  test('a git check that fails waits', async () => {
    expect(await reviewed({ ...approved, head_sha: OLD_HEAD }, { headGap: unread })).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });
});

describe('gate 3, external review', () => {
  const facts = (verdict: string | null, head?: string, current = true): QueueIssue['pr_facts'] => ({
    state: 'open',
    verdict,
    mergeable: true,
    read_at: '2026-12-28T11:00:00.000Z',
    ...(head ? { verdict_read: { label: 'NEEDS_CHANGES', head, current, updated_at: null } } : {}),
  });
  const external = (pr_facts: QueueIssue['pr_facts'], labels: string[] | undefined): Promise<GateResult> => gate('external-review', { issues: { '7': entry({ pr_facts }) }, pr: { labels } });

  test.each<[string, QueueIssue['pr_facts']]>([
    ['dated for this head', facts('NEEDS_CHANGES', HEAD)],
    ['critical', facts('CRITICAL_ISSUES', HEAD)],
    ['on a forge that dates no label', facts('NEEDS_CHANGES')],
  ])('a refusal %s delegates', async (_name, pr_facts) => {
    expect(await external(pr_facts, ['ai-review:NEEDS_CHANGES'])).toMatchObject({ answer: 'delegate', code: 'external-refusal' });
  });

  test.each<[string, QueueIssue['pr_facts']]>([
    ['the sync has not read', undefined],
    ['dated for another head', facts('NEEDS_CHANGES', OLD_HEAD)],
    ['older than this head', facts(null, HEAD, false)],
  ])('a refusal label %s waits', async (_name, pr_facts) => {
    expect(await external(pr_facts, ['ai-review:LGTM', 'ai-review:NEEDS_CHANGES'])).toMatchObject({ answer: 'wait', code: 'external-undated' });
  });

  test('an approval label, or no label, passes', async () => {
    expect(await external(facts('LGTM', HEAD), ['ai-review:LGTM'])).toEqual(pass('external-review'));
    expect(await external(facts('NEEDS_CHANGES', OLD_HEAD), [])).toEqual(pass('external-review'));
  });

  test('unread labels wait', async () => {
    expect(await external(undefined, undefined)).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });
});

describe('gate 10, staged files', () => {
  const target = 'documentation/plans/p.md';
  const uncarried: SweepInput = { ...noSweep, manifests: [{ issue: 7, manifest: { entries: [{ staged_path: '.blackhole/staged/7/p.md', target_path: target }] } }] };

  test('a staged file the head does not carry delegates, and one it carries passes', async () => {
    expect(await gate('staged', { staged: () => uncarried })).toMatchObject({ answer: 'delegate', code: 'uncarried', reason: expect.stringContaining(target) });
    expect(await gate('staged', { staged: () => ({ ...uncarried, targetExists: () => true }) })).toEqual(pass('staged'));
  });

  test('every issue of the pull request is swept', async () => {
    const swept: number[] = [];
    const staged = (issue: number) => (swept.push(issue), noSweep);
    await run({ issues: { '5': entry({ pr: 50, folded_into: 70 }), '7': entry(), '8': entry(), '9': entry({ pr: 90 }) }, staged });
    expect(swept).toEqual([7, 8, 5]);
  });

  test('with docs_governance off nothing is read', async () => {
    expect(await gate('staged', { config: { docs_governance: { enabled: false } }, staged: unread })).toEqual(pass('staged'));
    expect(await gate('staged', { staged: unread })).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });
});

describe('gate 11, issue link', () => {
  const issues = { '7': entry(), '8': entry(), '9': entry({ pr: 90 }) };

  test('a member the body does not link delegates', async () => {
    expect(await gate('link', { issues, pr: { body: 'Closes #7, see #8' } })).toMatchObject({ answer: 'delegate', code: 'unlinked', reason: expect.stringContaining('#8') });
  });

  test.each(['Part of #8', 'Follows #8'])('a closing keyword or "%s" per member passes', async (line) => {
    expect(await gate('link', { issues, pr: { body: `Closes #7\n${line}` } })).toEqual(pass('link'));
  });

  test('a body that closes an issue the queue does not link to this pull request waits', async () => {
    const body = 'Closes #7\nCloses #9';
    const link = (nine?: QueueIssue): Promise<GateResult> => gate('link', { issues: { '7': entry(), ...(nine && { '9': nine }) }, pr: { body } });
    expect(await link(entry({ pr: null, merge_hold: true }))).toMatchObject({ answer: 'wait', code: 'unlinked-entry', reason: expect.stringContaining('#9') });
    expect(await link(entry({ pr: 90 }))).toMatchObject({ answer: 'wait', code: 'unlinked-entry' });
    expect(await link(entry({ pr: 90, status: 'closed' }))).toEqual(pass('link'));
    expect(await link(entry({ pr: 90, folded_into: 70 }))).toEqual(pass('link'));
    expect(await link()).toEqual(pass('link'));
  });
});

describe('gate 12, claim', () => {
  const claim = async (...records: Array<[number, ClaimHolder, number]>) => {
    const { store, refs } = memoryStore();
    for (const [issue, who, age] of records) refs.set(issue, { oid: `o${issue}`, record: claimRecord(who, NOW - age) });
    let writes = 0;
    const watched = { ...store, write: () => (writes++, { landed: [] }) };
    const result = await gate('claim', { issues: { '7': entry(), '8': entry() }, claims: () => watched });
    return { result, writes };
  };
  const EXPIRED = CLAIM_LEASE_MS + CLAIM_GRACE_MS + 1;

  test('the own claim passes with no write to the store', async () => {
    expect(await claim([7, ME, 0], [8, ME, EXPIRED])).toEqual({ result: pass('claim'), writes: 0 });
  });

  test('an expired claim waits with no write to the store', async () => {
    expect(await claim([8, OTHER, EXPIRED])).toEqual({ result: { gate: 'claim', answer: 'wait', code: 'claim-expired', reason: expect.stringContaining('#8') }, writes: 0 });
  });

  test('a claim another one holds refuses, ahead of an expired one', async () => {
    expect((await claim([7, OTHER, EXPIRED], [8, OTHER, 0])).result).toMatchObject({ answer: 'refuse', code: 'claim-held', reason: expect.stringContaining('#8') });
  });

  test('no claim, and no store to keep one in, pass', async () => {
    expect((await claim()).result).toEqual(pass('claim'));
    expect(await gate('claim', { claims: () => null })).toEqual(pass('claim'));
  });

  test('a failed read waits', async () => {
    expect(await gate('claim', { claims: () => ({ read: unread }) })).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });
});

describe('gate 13, merge risk', () => {
  const WORKFLOW = '.github/workflows/verify.yml';
  const diff = () => diffOf(WORKFLOW);
  const risk = (over: Over): Promise<GateResult> => gate('risk', over);
  const answered = (answer: string, head = HEAD, over: Partial<OwnerDecision> = {}): OwnerDecision => {
    const verdict = classifyMergeRisk({ files: [{ path: WORKFLOW, status: 'M' }], headRef: 'claude/issue-7', headIsFork: false });
    return { id: 'PD-7', date: '2026-12-28', text: `${mergeQuestion(70, head, verdict)} → ${answer}`, refs: [7], answer, ...over };
  };

  test('a risky change with no recorded yes holds and names the categories', async () => {
    expect(await risk({ diff })).toMatchObject({ answer: 'hold', code: 'risk', reason: expect.stringContaining('github-workflows') });
  });

  test('the owner\'s yes for this head passes', async () => {
    expect(await risk({ diff, decisions: () => [answered('Approve')] })).toEqual(pass('risk'));
  });

  test.each<[string, () => OwnerDecision[]]>([
    ['a yes for another head', () => [answered('Approve', OLD_HEAD)]],
    ['a Hold', () => [answered('Hold')]],
    ['a yes followed by a later Hold under a new id', () => [answered('Approve'), answered('Hold', HEAD, { id: 'PD-8' })]],
    ['a yes to another question about the same pull request', () => [{ id: 'PD-7', date: '2026-12-28', text: 'Merge PR #70? → Approve', refs: [7, 70], answer: 'Approve' }]],
  ])('%s holds', async (_name, decisions) => {
    expect(await risk({ diff, decisions })).toMatchObject({ answer: 'hold', code: 'risk' });
  });

  describe('and the needs-chef hold of gate 1', () => {
    const flagged = (notes: string, decisions: OwnerDecision[], over: Over = {}): Promise<GateResult> =>
      gate('hold', { diff, issues: { '7': entry({ notes }) }, pr: { labels: ['needs-chef'] }, decisions: () => decisions, ...over });

    test('a yes for this head lifts the label and the note', async () => {
      expect(await flagged('needs-chef: github-workflows', [answered('Approve')])).toEqual(pass('hold'));
    });

    test.each<[string, string, OwnerDecision[], Over]>([
      ['a yes for another head', 'needs-chef: github-workflows', [answered('Approve', OLD_HEAD)], {}],
      ['a diff that cannot be read', 'needs-chef: github-workflows', [answered('Approve')], { diff: unread }],
      ['a low-risk diff, which needed no yes', 'needs-chef: github-workflows', [answered('Approve')], { diff: () => diffOf('src/a.ts') }],
      ['another question in the note', 'needs-chef: github-workflows; awaiting-user: PD-9', [answered('Approve')], {}],
      ['another question in the same part of the note', 'needs-chef: github-workflows awaiting-user: PD-9', [answered('Approve')], {}],
    ])('%s does not', async (_name, notes, decisions, over) => {
      expect(await flagged(notes, decisions, over)).toMatchObject({ answer: 'hold', code: 'held' });
    });

    test('the needs-chef hold of a parent still counts', async () => {
      const held = (notes: string | null, labels: string[]): Promise<GateResult> =>
        gate('hold', {
          diff,
          issues: { '7': entry({ stacked_on_pr: 80 }), '8': entry({ pr: 80, notes }) },
          open: () => [row(70, { labels: ['needs-chef'] }), row(80, { labels })],
          decisions: () => [answered('Approve')],
        });
      expect(await held(null, ['needs-chef'])).toMatchObject({ answer: 'hold', code: 'held' });
      expect(await held('needs-chef: migrations', [])).toMatchObject({ answer: 'hold', code: 'held' });
    });
  });

  test('a file under release.hold_paths holds, and a version change only where the cut bumps it', async () => {
    expect(await risk({ config: { release: { hold_paths: ['src/'] } } as LocalGateInput['config'] })).toMatchObject({ answer: 'hold', reason: expect.stringContaining('release-tag (src/a.ts)') });
    const bump = () => ({ nameStatus: 'M\tpackage.json\n', patches: patch('package.json', '"version": "2.0.0"').replace('-old', '-"version": "1.0.0"') });
    expect(await risk({ diff: bump })).toMatchObject({ answer: 'hold' });
    expect(await risk({ diff: bump, config: { release: { version_bump: 'per-pr' } } as LocalGateInput['config'] })).toEqual(pass('risk'));
  });

  test('a head branch that is not the campaign\'s, or is in a fork, holds', async () => {
    expect(await risk({ pr: { headRefName: 'feature/x' } })).toMatchObject({ answer: 'hold', code: 'risk' });
    expect(await risk({ pr: { headRefName: 'dependabot/npm_and_yarn/zod-4.0.0' } })).toMatchObject({ answer: 'hold', code: 'risk' });
    expect(await risk({ pr: { headRepoIsFork: true } })).toMatchObject({ answer: 'hold', code: 'risk' });
  });

  test.each<[string, Over]>([
    ['an empty diff', { diff: () => ({ nameStatus: '', patches: '' }) }],
    ['a diff that cannot be read', { diff: unread }],
    ['a malformed list', { diff: () => ({ nameStatus: 'src/a.ts\n', patches: patch('src/a.ts') }) }],
    ['a file with no patch', { diff: () => ({ ...diffOf('src/a.ts', 'src/b.ts'), patches: patch('src/a.ts') }) }],
    ['a cut patch', { diff: () => ({ ...diffOf('src/a.ts'), patches: patch('src/a.ts').replace('+x\n', '') }) }],
    ['an unnamed head branch', { pr: { headRefName: '' } }],
    ['a head that may be in a fork', { pr: { headRepoIsFork: undefined } }],
    ['an invalid release config', { config: { release: { hold_paths: 'src/' } } as unknown as LocalGateInput['config'] }],
    ['decisions that cannot be read', { diff, decisions: unread }],
  ])('%s waits', async (_name, over) => {
    expect(await risk(over)).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });
});

describe('gate 1, --stacked-into parent order scoping', () => {
  const hold = (over: Over): Promise<GateResult> => gate('hold', over);
  const parentPr = row(50, { headRefName: 'claude/issue-5', body: 'Closes #5' });
  const otherPr = row(90, { headRefName: 'claude/issue-9', body: 'Closes #9' });
  const childPr = { baseRefName: 'claude/issue-5', body: 'Closes #7' };

  test('drops stacked_on, stacked_on_pr and depends_on only for the matched non-fork parent branch', async () => {
    const res = await hold({
      pr: childPr,
      stackedInto: 'claude/issue-5',
      issues: { '5': entry({ pr: 50 }), '7': entry({ stacked_on: 5, stacked_on_pr: 50, depends_on: [5] }) },
      open: () => [parentPr, row(70, childPr)],
    });
    expect(res).toEqual(pass('hold'));
  });

  test('keeps unrelated depends_on when --stacked-into strips the parent dependency', async () => {
    const res = await hold({
      pr: childPr,
      stackedInto: 'claude/issue-5',
      issues: { '5': entry({ pr: 50 }), '9': entry({ pr: 90 }), '7': entry({ stacked_on: 5, stacked_on_pr: 50, depends_on: [5, 9] }) },
      open: () => [parentPr, otherPr, row(70, childPr)],
    });
    expect(res).toMatchObject({ answer: 'wait', code: 'order', reason: expect.stringContaining('#9') });
  });

  test('keeps stacked_on naming another open issue', async () => {
    const res = await hold({
      pr: childPr,
      stackedInto: 'claude/issue-5',
      issues: { '5': entry({ pr: 50 }), '9': entry({ pr: 90 }), '7': entry({ stacked_on: 9, stacked_on_pr: null }) },
      open: () => [parentPr, otherPr, row(70, childPr)],
    });
    expect(res).toMatchObject({ answer: 'wait', code: 'order', reason: expect.stringContaining('#9') });
  });

  test('keeps stacked_on_pr naming another open pull request', async () => {
    const res = await hold({
      pr: childPr,
      stackedInto: 'claude/issue-5',
      issues: { '5': entry({ pr: 50 }), '9': entry({ pr: 90 }), '7': entry({ stacked_on: null, stacked_on_pr: 90 }) },
      open: () => [parentPr, otherPr, row(70, childPr)],
    });
    expect(res).toMatchObject({ answer: 'wait', code: 'order', reason: expect.stringContaining('#9') });
  });

  test('does not match an open pull request whose headRefName differs from --stacked-into', async () => {
    const mismatchedParent = row(50, { headRefName: 'claude/other-branch', body: 'Closes #5' });
    const res = await hold({
      pr: childPr,
      stackedInto: 'claude/issue-5',
      issues: { '5': entry({ pr: 50 }), '7': entry({ stacked_on: 5, stacked_on_pr: 50 }) },
      open: () => [mismatchedParent, row(70, childPr)],
    });
    expect(res).toMatchObject({ answer: 'wait', code: 'order' });
  });

  test('does not match a fork parent PR or a PR whose baseRefName differs from --stacked-into', async () => {
    const forkParent = row(50, { headRefName: 'claude/issue-5', headRepoIsFork: true, body: 'Closes #5' });
    expect(
      await hold({
        pr: childPr,
        stackedInto: 'claude/issue-5',
        issues: { '5': entry({ pr: 50 }), '7': entry({ stacked_on: 5, stacked_on_pr: 50 }) },
        open: () => [forkParent, row(70, childPr)],
      }),
    ).toMatchObject({ answer: 'wait', code: 'order' });

    const wrongBase = { baseRefName: 'main', body: 'Closes #7' };
    expect(
      await hold({
        pr: wrongBase,
        stackedInto: 'claude/issue-5',
        issues: { '5': entry({ pr: 50 }), '7': entry({ stacked_on: 5, stacked_on_pr: 50 }) },
        open: () => [parentPr, row(70, wrongBase)],
      }),
    ).toMatchObject({ answer: 'wait', code: 'order' });
  });
});
