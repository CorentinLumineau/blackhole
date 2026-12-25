import { describe, expect, test } from 'bun:test';
import { aggregateReview } from '../review-aggregate.ts';
import { drainStep, planWave } from './pareto-order.ts';
import { findAuthorClosedWithoutRecheck } from './merge-gate/review-independence.ts';
import { planRecordReview } from './record-review.ts';

const HEAD = 'a'.repeat(40);
const now = '2026-12-20T10:00:00.000Z';
const finding = (over: Record<string, unknown> = {}) => ({
  vcode: 'V-DRY-01', severity: 'WARN', file: 'scripts/a.ts', line: 10, summary: 'dup', issue_ref: 7, pr_ref: 12, ...over,
});
const aggregate = (over: Record<string, unknown> = {}) => ({
  status: 'approved', findings: [], blockers_count: 0, lgtm: true, pareto_candidates: [], unresolved_recheck: [], ...over,
});
const queue = (entry: Record<string, unknown> = {}) => ({
  refreshed_at: 'x',
  issues: { '7': { status: 'in-flight', phase: 'review', pr: 12, route: { plan_mode: 'quick' }, review_iteration: 0, ...entry } },
});
const ledger = (findings: Record<string, unknown>[] = [], nextId = 5) => ({ refreshed_at: 'x', next_id: nextId, findings });
const plan = (over: Record<string, unknown> = {}) =>
  planRecordReview({ aggregate: aggregate(), reviewer: null, ledger: ledger(), queue: queue(), issue: 7, pr: 12, head: HEAD, reviewerAgent: 'reviewer', now, ...over } as any);
const recorded = (over: Record<string, unknown> = {}) => {
  const p = plan(over);
  if (!p.ok || !p.recorded) throw new Error(`expected a recorded plan: ${JSON.stringify(p)}`);
  return p;
};

describe('planRecordReview queue', () => {
  test('approved writes last_review with the passed head and keeps review_iteration', () => {
    const p = recorded({ queue: queue({ review_iteration: 1 }) });
    expect(p.queue.issues['7'].last_review).toEqual({ status: 'approved', head_sha: HEAD, at: now });
    expect(p.queue.issues['7'].review_iteration).toBe(1);
    expect(p.queue.refreshed_at).toBe(now);
  });

  test('changes_requested increments review_iteration', () => {
    const p = recorded({ aggregate: aggregate({ status: 'changes_requested', lgtm: false }), queue: queue({ review_iteration: 1 }) });
    expect(p.queue.issues['7'].last_review.status).toBe('changes_requested');
    expect(p.queue.issues['7'].review_iteration).toBe(2);
  });

  test('changes_requested counts from an absent review_iteration', () => {
    const q = queue();
    delete (q.issues['7'] as any).review_iteration;
    expect(recorded({ aggregate: aggregate({ status: 'changes_requested' }), queue: q }).queue.issues['7'].review_iteration).toBe(1);
  });

  // One pull request (12) that closes #7, #8 and #9; #6 is on another one.
  const several = (over: Record<string, Record<string, unknown>> = {}) => {
    const base = queue().issues['7'];
    return { refreshed_at: 'x', issues: Object.fromEntries(['6', '7', '8', '9'].map((n) => [n, { ...base, ...(n === '6' ? { pr: 11 } : {}), ...over[n] }])) };
  };

  test('a verdict is written on every open issue of the pull request and on no other', () => {
    const q = several({ '9': { status: 'merged' } });
    const p = recorded({ queue: q, issue: 8 });
    for (const n of ['7', '8']) {
      expect(p.queue.issues[n].last_review).toEqual({ status: 'approved', head_sha: HEAD, at: now });
      expect(drainStep(p.queue.issues[n])).toEqual({ kind: 'action', action: 'merge-gate', weight: 'light' });
    }
    expect(p.queue.issues['6']).toEqual(q.issues['6']);
    expect(p.queue.issues['9']).toEqual(q.issues['9']);
  });

  test('an approved pull request of several issues is planned as one merge, with no second review', () => {
    const { actions, units } = planWave({ campaigns: [{ repo: 'r', issues: recorded({ queue: several() }).queue.issues }], parallelMax: 4 });
    expect(actions.map((a) => [a.issue, a.action])).toEqual([[7, 'merge-gate']]);
    expect(units.map((u) => [u.issue, u.step])).toEqual([[6, 'review']]);
  });

  test('the rounds of an issue still linked to an earlier pull request are not counted', () => {
    const p = recorded({ aggregate: aggregate({ status: 'changes_requested' }), queue: several({ '6': { review_iteration: 3 } }), issue: 6 });
    expect(['6', '7', '8', '9'].map((n) => p.queue.issues[n].review_iteration)).toEqual([1, 1, 1, 1]);
  });

  test('the round count is one per pull request: the highest of its issues, plus one', () => {
    const p = recorded({ aggregate: aggregate({ status: 'changes_requested' }), queue: several({ '8': { review_iteration: 2 } }) });
    expect(['7', '8', '9'].map((n) => p.queue.issues[n].review_iteration)).toEqual([3, 3, 3]);
    expect(p.queue.issues['6'].review_iteration).toBe(0);
  });

  test('the verdict of one head recorded again through another issue of the pull request counts once', () => {
    const cr = aggregate({ status: 'changes_requested', findings: [finding()] });
    const first = recorded({ aggregate: cr, queue: several() });
    expect(plan({ aggregate: cr, queue: first.queue, ledger: first.ledger, issue: 9 })).toEqual({ ok: true, recorded: false });
    // A queue from before the verdict was shared has it on one issue only.
    const old = several({ '7': { last_review: { status: 'changes_requested', head_sha: HEAD, at: now }, review_iteration: 1 } });
    expect(plan({ aggregate: cr, queue: old, issue: 9 })).toEqual({ ok: true, recorded: false });
  });

  test('a verdict leaves the notes and the status of the other issues alone', () => {
    const own = { status: 'blocked', phase: 'implement', notes: 'awaiting-user: scope' };
    expect(recorded({ queue: several({ '8': own }) }).queue.issues['8']).toMatchObject(own);
  });

  test('an issue whose entry does not carry the pull request yet is recorded', () => {
    expect(recorded({ queue: several({ '7': { pr: null } }) }).queue.issues['7'].last_review.status).toBe('approved');
  });

  test('rethink writes last_review and leaves review_iteration', () => {
    const p = recorded({ aggregate: aggregate({ status: 'rethink', lgtm: false }), queue: queue({ review_iteration: 3 }) });
    expect(p.queue.issues['7'].last_review).toEqual({ status: 'rethink', head_sha: HEAD, at: now });
    expect(p.queue.issues['7'].review_iteration).toBe(3);
  });

  test.each([
    ['an error aggregate', aggregate({ status: 'error', error: 'boom' })],
    ['a missing aggregate', null],
    ['an unknown status', aggregate({ status: 'maybe' })],
    ['no findings array', { status: 'approved' }],
  ])('%s is refused with no plan', (_n, bad) => {
    const p = plan({ aggregate: bad });
    expect(p.ok).toBe(false);
    expect('ledger' in p).toBe(false);
  });

  test('an unknown issue is refused', () => {
    expect(plan({ issue: 99 })).toEqual({ ok: false, reason: 'issue #99 is not in queue.json' });
  });

  test('the same verdict on the same head records nothing', () => {
    const first = recorded({ aggregate: aggregate({ status: 'changes_requested', findings: [finding()] }) });
    const again = plan({ aggregate: aggregate({ status: 'changes_requested', findings: [finding()] }), queue: first.queue, ledger: first.ledger });
    expect(again).toEqual({ ok: true, recorded: false });
  });

  test('an approved verdict moves drainStep from review to the merge gate', () => {
    const before = queue().issues['7'];
    expect(drainStep(before)).toMatchObject({ kind: 'worker', step: 'review' });
    expect(drainStep(recorded().queue.issues['7'])).toEqual({ kind: 'action', action: 'merge-gate', weight: 'light' });
  });
});

describe('planRecordReview ledger', () => {
  test('appends findings from next_id as open review rows and advances next_id', () => {
    const p = recorded({ aggregate: aggregate({ status: 'changes_requested', findings: [finding(), finding({ file: 'b.ts', id: 'tmp-1' })] }) });
    expect(p.ledger.findings.map((r: any) => r.id)).toEqual(['F-00005', 'F-00006']);
    expect(p.ledger.findings[0]).toMatchObject({ vcode: 'V-DRY-01', phase: 'review', status: 'open', issue_ref: 7, pr_ref: 12, created_at: now });
    expect(p.ledger.next_id).toBe(7);
    expect(p.ledger.refreshed_at).toBe(now);
  });

  test('a key already open is skipped, a resolved one is not', () => {
    const l = ledger([
      { id: 'F-00001', ...finding(), status: 'open' },
      { id: 'F-00002', ...finding({ file: 'r.ts' }), status: 'resolved' },
    ]);
    const p = recorded({ aggregate: aggregate({ status: 'changes_requested', findings: [finding(), finding({ file: 'r.ts' })] }), ledger: l });
    expect(p.ledger.findings).toHaveLength(3);
    expect(p.ledger.findings[2]).toMatchObject({ file: 'r.ts', id: 'F-00005', status: 'open' });
  });

  test('V-ADA-01 dedups on vcode and file under any issue_ref', () => {
    const l = ledger([{ id: 'F-00001', ...finding({ vcode: 'V-ADA-01', file: 'ARCHITECTURE.md', issue_ref: 3 }), status: 'deferred' }]);
    const p = recorded({ aggregate: aggregate({ status: 'changes_requested', findings: [finding({ vcode: 'V-ADA-01', file: 'ARCHITECTURE.md', line: 1 })] }), ledger: l });
    expect(p.ledger.findings).toHaveLength(1);
  });

  test('a recheck fixed resolves the prior row with reviewer_agent and head before the append', () => {
    const l = ledger([{ id: 'F-00003', ...finding(), status: 'open' }]);
    const reviewer = { status: 'complete', findings: [], recheck: [{ finding_id: 'F-00003', verdict: 'fixed', evidence: 'moved in abc' }] };
    const p = recorded({ aggregate: aggregate({ findings: [finding()] }), reviewer, ledger: l });
    expect(p.ledger.findings[0].status).toBe('resolved');
    expect(p.ledger.findings[0].recheck).toEqual([{ verdict: 'fixed', evidence: 'moved in abc', at: now, reviewer_agent: 'reviewer', head: HEAD }]);
    expect(p.ledger.findings[1]).toMatchObject({ id: 'F-00005', status: 'open' });
  });

  test('a recheck fixed under an id a merge gave to another finding resolves the renumbered row', () => {
    const l = ledger([
      { id: 'F-00003', ...finding({ file: 'scripts/other.ts', issue_ref: 99, pr_ref: 98 }), status: 'open' },
      { id: 'F-00004', ...finding(), status: 'open', renumbered_from: ['F-00003'] },
    ]);
    const reviewer = { status: 'complete', findings: [], recheck: [{ finding_id: 'F-00003', verdict: 'fixed', evidence: 'moved in abc' }] };
    expect(recorded({ reviewer, ledger: l }).ledger.findings.map((f: { status: string }) => f.status)).toEqual(['open', 'resolved']);
  });

  test('a recheck fixed under an id that two findings of the PR answer to is refused, whatever their status', () => {
    const renumbered = (id: string, file: string) => ({ id, ...finding({ file }), status: 'open', renumbered_from: ['F-00003'] });
    const reviewer = { status: 'complete', findings: [], recheck: [{ finding_id: 'F-00003', verdict: 'fixed', evidence: 'moved in abc' }] };
    for (const rows of [
      [{ id: 'F-00003', ...finding(), status: 'open' }, renumbered('F-00004', 'scripts/b.ts')],
      [{ id: 'F-00003', ...finding(), status: 'resolved' }, renumbered('F-00004', 'scripts/b.ts')],
      [{ id: 'F-00003', ...finding({ issue_ref: 99 }), status: 'open' }, renumbered('F-00004', 'scripts/b.ts')],
      [{ id: 'F-00003', ...finding({ issue_ref: 99, pr_ref: 98 }), status: 'open' }, renumbered('F-00004', 'scripts/b.ts'), renumbered('F-00005', 'scripts/c.ts')],
    ]) {
      expect(plan({ reviewer, ledger: ledger(rows, 9) })).toMatchObject({ ok: false, reason: expect.stringContaining('recheck F-00003: a state merge renumbered findings') });
    }
  });

  test('rechecks that cite both findings by their present ids resolve both, in any order', () => {
    const rows = [{ id: 'F-00003', ...finding(), status: 'open' }, { id: 'F-00004', ...finding({ file: 'scripts/b.ts' }), status: 'open', renumbered_from: ['F-00002', 'F-00003'] }];
    const checks = ['F-00003', 'F-00004'].map((finding_id) => ({ finding_id, verdict: 'fixed', evidence: 'moved in abc' }));
    for (const recheck of [checks, checks.toReversed()]) {
      const p = recorded({ reviewer: { status: 'complete', findings: [], recheck }, ledger: ledger(rows) });
      expect(p.ledger.findings.map((f: { status: string }) => f.status)).toEqual(['resolved', 'resolved']);
    }
  });

  test('a recheck not_fixed or naming an unknown id leaves the ledger rows alone', () => {
    const l = ledger([{ id: 'F-00003', ...finding(), status: 'open' }]);
    const reviewer = { status: 'complete', findings: [], recheck: [{ finding_id: 'F-00003', verdict: 'not_fixed', evidence: 'x' }, { finding_id: 'F-09999', verdict: 'fixed', evidence: 'x' }] };
    expect(recorded({ reviewer, ledger: l }).ledger.findings).toEqual(l.findings);
  });

  test.each(['wrong', 'intentional', 'not-worth'])('a recheck fixed on a %s row appends the recheck and keeps the terminal status', (status) => {
    const l = ledger([{ id: 'F-00003', ...finding(), severity: 'BLOCK', status }]);
    const reviewer = { status: 'complete', findings: [], recheck: [{ finding_id: 'F-00003', verdict: 'fixed', evidence: 'ruling holds' }] };
    const p = recorded({ reviewer, ledger: l });
    expect(p.ledger.findings[0].status).toBe(status);
    expect(p.ledger.findings[0].recheck).toEqual([{ verdict: 'fixed', evidence: 'ruling holds', at: now, reviewer_agent: 'reviewer', head: HEAD }]);
    expect(p.resolved).toBe(0);
    expect(findAuthorClosedWithoutRecheck(p.ledger.findings as any, 12, HEAD)).toEqual([]);
  });

  test('a finding without issue_ref dedups against the open row the append would have written', () => {
    const l = ledger([{ id: 'F-00001', ...finding({ issue_ref: 7 }), status: 'open' }]);
    const { issue_ref: _omit, ...bare } = finding();
    const p = recorded({ aggregate: aggregate({ status: 'changes_requested', findings: [bare] }), ledger: l });
    expect(p.appended).toBe(0);
    expect(p.ledger.findings).toHaveLength(1);
  });

  test('a finding without issue_ref does not dedup against a row of another issue', () => {
    const l = ledger([{ id: 'F-00001', ...finding({ issue_ref: 9 }), status: 'open' }]);
    const { issue_ref: _omit, ...bare } = finding();
    const p = recorded({ aggregate: aggregate({ status: 'changes_requested', findings: [bare] }), ledger: l });
    expect(p.appended).toBe(1);
  });

  test('a null ledger starts a fresh one', () => {
    const p = recorded({ ledger: null, aggregate: aggregate({ findings: [finding()] }) });
    expect(p.ledger.findings[0].id).toBe('F-00001');
    expect(p.ledger.next_id).toBe(2);
  });

  const closed = (status: string, severity: string) => ({ id: 'F-00001', ...finding({ severity }), status, reason: 'because' });
  const aggregated = (prior: Record<string, unknown>, fresh: Record<string, unknown>[] = []) =>
    aggregateReview({ reviewer: { status: 'complete', findings: fresh as any }, issueRef: 7, prRef: 12, priorFindings: [prior as any] });

  test.each(['wrong', 'intentional', 'not-worth'].flatMap((s) => [[s, 'WARN'], [s, 'BLOCK']]))('#2939 the echo of a %s %s row is not appended again', (status, severity) => {
    const row = closed(status, severity);
    const p = recorded({ aggregate: aggregated(row), ledger: ledger([row]) });
    expect(p.appended).toBe(0);
    expect(p.ledger.findings).toEqual([row]);
  });

  test('#2939 a new finding is appended although its reviewer id and file match a closed row', () => {
    const row = closed('intentional', 'WARN');
    const fresh = finding({ id: 'F-00001', line: 40, summary: 'another' });
    const p = recorded({ aggregate: aggregated(row, [fresh]), ledger: ledger([row]) });
    expect(p.appended).toBe(1);
    expect(p.ledger.findings[1]).toMatchObject({ id: 'F-00005', line: 40, status: 'open' });
  });

  test.each(['wrong', 'intentional', 'not-worth'].flatMap((s) => [[s, 'WARN'], [s, 'BLOCK']]))('#2939 another defect at the key of a %s %s row is kept and appended', (status, severity) => {
    const row = closed(status, severity);
    const agg = aggregated(row, [finding({ severity, summary: 'a different new defect' })]);
    expect(agg.findings.map((f) => f.summary).sort()).toEqual(['a different new defect', 'dup']);
    const p = recorded({ aggregate: agg, ledger: ledger([row]) });
    expect(p.appended).toBe(1);
    expect(p.ledger.findings[1]).toMatchObject({ summary: 'a different new defect', status: 'open', severity });
  });

  test('#2939 a repeat of a closed row at its key stays one echo', () => {
    const row = closed('intentional', 'BLOCK');
    const agg = aggregated(row, [finding({ severity: 'BLOCK' })]);
    expect(agg.findings).toHaveLength(1);
    expect(recorded({ aggregate: agg, ledger: ledger([row]) }).appended).toBe(0);
  });

  test.each(['wrong', 'intentional', 'not-worth'])('#2939 a not_fixed recheck reopens a %s row, so the fix round has work', (status) => {
    const row = closed(status, 'BLOCK');
    const reviewer = { status: 'complete', findings: [], recheck: [{ finding_id: 'F-00001', verdict: 'not_fixed', evidence: 'still there' }] };
    const agg = aggregateReview({ reviewer: reviewer as any, issueRef: 7, prRef: 12, priorFindings: [row as any] });
    const p = recorded({ aggregate: agg, reviewer, ledger: ledger([row]) });
    expect(p.appended).toBe(0);
    expect(p.ledger.findings).toHaveLength(1);
    expect(p.ledger.findings[0]).toMatchObject({ id: 'F-00001', status: 'open', recheck: [{ verdict: 'not_fixed', evidence: 'still there', head: HEAD }] });
    expect(p.ledger.findings[0]).not.toHaveProperty('reason');
  });

  test.each<[string, Record<string, unknown>]>([
    ['intentional', {}],
    ['resolved', {}],
    ['fixed-in-pr', {}],
    ['open', { recheck: [{ verdict: 'fixed', evidence: 'old' }] }],
  ])('#2959 a not_fixed recheck of a %s row records no approval and leaves it open', (status, over) => {
    const row = { ...closed(status, 'BLOCK'), ...over };
    const reviewer = { status: 'complete', findings: [], recheck: [{ finding_id: 'F-00001', verdict: 'not_fixed', evidence: 'still there' }] };
    const agg = aggregateReview({ reviewer: reviewer as any, issueRef: 7, prRef: 12, priorFindings: [row as any] });
    const p = recorded({ aggregate: agg, reviewer, ledger: ledger([row]) });
    expect(p.queue.issues['7'].last_review.status).not.toBe('approved');
    expect(p.appended).toBe(0);
    expect(p.ledger.findings[0].status).toBe('open');
    expect(p.ledger.findings[0].recheck.at(-1)).toMatchObject({ verdict: 'not_fixed', head: HEAD });
  });

  test('#2939 a reviewer temporary id that reads like a ledger id is no echo of that row', () => {
    const row = closed('intentional', 'WARN');
    const agg = aggregated(row, [finding({ id: 'F-001', status: 'open', summary: 'a different new defect' })]);
    expect(recorded({ aggregate: agg, ledger: ledger([row]) }).appended).toBe(1);
  });
});
