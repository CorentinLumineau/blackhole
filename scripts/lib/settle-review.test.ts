import { describe, expect, test } from 'bun:test';
import { MAX_REVIEW_ITERATIONS } from '../review-aggregate.ts';
import { asHeld, TEXT_CHANGED, withoutHold } from './author-trust.ts';
import { withoutPrReview } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { drainStep } from './pareto-order.ts';
import { exhaustedNote, planRecordCiFix } from './record-ci-fix.ts';
import { planRecordReview } from './record-review.ts';
import { planSettleReview, type SettleAnswer } from './settle-review.ts';

const HEAD = 'a'.repeat(40);
const now = '2026-12-24T10:00:00.000Z';
const entry = (over: QueueIssue = {}): QueueIssue => ({ status: 'in-flight', phase: 'review', pr: 12, route: { plan_mode: 'quick' } as QueueIssue['route'], review_iteration: 0, ...over });
const verdict = (status: 'approved' | 'changes_requested' | 'rethink'): QueueIssue => ({ last_review: { status, head_sha: HEAD, at: '2026-12-24T09:00:00.000Z' } });
const queueOf = (issues: Record<string, QueueIssue>) => ({ refreshed_at: 'x', issues });
const plan = (issues: Record<string, QueueIssue>, answer: SettleAnswer) => planSettleReview({ queue: queueOf(issues), pr: 12, answer, now });
const settled = (issues: Record<string, QueueIssue>, answer: SettleAnswer): Record<string, QueueIssue> => {
  const p = plan(issues, answer);
  if (!p.ok) throw new Error(p.reason);
  return p.queue.issues;
};
const stepOf = (issue: QueueIssue): string | undefined => {
  const step = drainStep(issue);
  return step?.kind === 'worker' ? step.step : step?.kind === 'held' ? `held ${step.reason}` : step?.action;
};
const review = (issues: Record<string, QueueIssue>, status: string) => {
  const aggregate = { status, findings: [], blockers_count: 1, lgtm: status === 'approved', pareto_candidates: [], unresolved_recheck: [] };
  const p = planRecordReview({ aggregate, reviewer: null, ledger: null, queue: queueOf(issues), issue: 7, pr: 12, head: HEAD, now });
  if (!p.ok) throw new Error(p.reason);
  return p;
};

describe('planSettleReview', () => {
  test('after a fix in the pull request body the next step is a review, and the round stays counted', () => {
    const before = entry({ ...verdict('changes_requested'), review_iteration: 1 });
    expect(stepOf(before)).toBe('fix-round');
    const after = settled({ '7': before }, 'body-fixed')['7'];
    expect(stepOf(after)).toBe('review');
    expect(after.review_iteration).toBe(1);
  });

  test('the review after a body fix counts its own round on the same head, and only once', () => {
    const after = settled({ '7': entry({ ...verdict('changes_requested'), review_iteration: 1 }) }, 'body-fixed');
    const second = review(after, 'changes_requested');
    expect(second.recorded && second.queue.issues['7'].review_iteration).toBe(2);
    expect(second.recorded && review(second.queue.issues, 'changes_requested').recorded).toBe(false);
  });

  test.each<[SettleAnswer, string]>([
    ['accept', 'review'],
    ['manual-fix', 'review'],
    ['replan', 'fix-round'],
  ])('the owner answers a rethink with %s: the next step on the same head is %s, with a new round count', (answer, step) => {
    const before = entry({ ...verdict('rethink'), review_iteration: MAX_REVIEW_ITERATIONS });
    expect(stepOf(before)).toBe('held owner');
    const after = settled({ '7': before }, answer)['7'];
    expect(stepOf(after)).toBe(step);
    expect(after.review_iteration).toBe(0);
  });

  test('more rounds after exhausted CI fixes: the next step is a CI fix, and the next red head starts a round', () => {
    const failed = { classification: 'genuine', failing_jobs: [], step_logs: [], failing_checks: [] };
    const fix = (issues: Record<string, QueueIssue>, head: string) => {
      const p = planRecordCiFix({ diagnosis: failed, ledger: null, queue: queueOf(issues), issue: 7, pr: 12, head, now });
      if (!p.ok || !p.recorded) throw new Error('expected a recorded round');
      return p;
    };
    const stopped = fix({ '7': entry({ ...verdict('approved'), review_iteration: MAX_REVIEW_ITERATIONS }) }, HEAD);
    expect(stepOf(stopped.queue.issues['7'])).toBe('held owner');
    const after = settled(stopped.queue.issues, 'more-rounds');
    expect(stepOf(after['7'])).toBe('ci-fix');
    expect(after['7']).toMatchObject({ status: 'ready', phase: 'implement', review_iteration: 0 });
    expect(fix(after, 'b'.repeat(40)).round).toBe('started');
  });

  test('more rounds answers only the limit: another question on the issue stays asked, and the red head counts after its answer', () => {
    const ciFix = (queue: Record<string, unknown>) => {
      const p = planRecordCiFix({ diagnosis: { classification: 'genuine' }, ledger: null, queue, issue: 7, pr: 12, head: HEAD, now });
      if (!p.ok || !p.recorded) throw new Error('expected a recorded round');
      return p;
    };
    const p = ciFix(queueOf({ '7': entry({ ...verdict('approved'), status: 'blocked', notes: 'awaiting-user: scope', review_iteration: MAX_REVIEW_ITERATIONS }), '8': entry({ review_iteration: MAX_REVIEW_ITERATIONS }) }));
    const after = settled(p.queue.issues, 'more-rounds');
    expect(after['7']).toMatchObject({ status: 'blocked', notes: 'awaiting-user: scope', review_iteration: 0 });
    expect(after['8']!.review_iteration).toBe(0);
    expect(stepOf(after['7']!)).toBe('held owner');
    const answered = { ...after, '7': { ...after['7'], status: 'ready', notes: null } };
    expect(ciFix(queueOf(answered)).round).toBe('started');
  });

  test('more rounds on an entry that waits for acceptance answers the limit and leaves the wait', () => {
    const waiting = asHeld(entry({ status: 'blocked', notes: exhaustedNote(12, 3), review_iteration: 3, last_ci_fix: { pr: 12, head_sha: HEAD, at: now } }), TEXT_CHANGED);
    const after = settled({ '7': waiting }, 'more-rounds')['7'];
    expect(after).toMatchObject({ status: 'blocked', notes: TEXT_CHANGED, awaiting_acceptance: true, review_iteration: 0 });
    expect(after).not.toHaveProperty('last_ci_fix');
    expect(withoutHold(after)).toMatchObject({ status: 'ready', notes: 'ci-red' });
  });

  test('a pull request that was closed and opened again can be answered, also when it dropped one of its issues', () => {
    const rounds = { review_iteration: MAX_REVIEW_ITERATIONS, last_ci_fix: { pr: 12, head_sha: HEAD, at: now } };
    const dropped = withoutPrReview(entry({ ...rounds, ...verdict('approved') }));
    expect(dropped.last_ci_fix).toBeUndefined();
    expect(plan({ '7': entry(verdict('rethink')), '8': { ...dropped, pr: null } }, 'accept').ok).toBe(true);
  });

  test.each([' ', '\n', '; '])('a diagnosis line behind the limit is no other question (joined by %j)', (join) => {
    const notes = `${exhaustedNote(12, MAX_REVIEW_ITERATIONS)}${join}ci-diagnosis: genuine pr=12 jobs=test`;
    const after = settled({ '7': entry({ ...verdict('approved'), status: 'blocked', notes, review_iteration: MAX_REVIEW_ITERATIONS }) }, 'more-rounds');
    expect(after['7']).toMatchObject({ status: 'ready', notes: 'ci-red' });
  });

  test.each([' ', '\n', '; '])('another question behind the limit stays, also without the usual separator (joined by %j)', (join) => {
    const notes = `${exhaustedNote(12, MAX_REVIEW_ITERATIONS)}${join}awaiting-user: scope`;
    const after = settled({ '7': entry({ ...verdict('approved'), status: 'blocked', notes, review_iteration: MAX_REVIEW_ITERATIONS }) }, 'more-rounds');
    expect(after['7']).toMatchObject({ status: 'blocked', notes: 'awaiting-user: scope' });
  });

  test('a limit of another pull request is not the one the answer is about', () => {
    const p = plan({ '7': entry({ status: 'blocked', notes: exhaustedNote(11, MAX_REVIEW_ITERATIONS) }) }, 'more-rounds');
    expect(p.ok ? 'settled' : p.reason).toContain('not exhausted');
  });

  test.each<[string, QueueIssue]>([
    ['the same verdict', { ...verdict('rethink'), review_iteration: MAX_REVIEW_ITERATIONS }],
    ['a CI fix round', { last_ci_fix: { pr: 12, head_sha: HEAD, at: now } }],
    ['the limit', { status: 'blocked', notes: exhaustedNote(12, MAX_REVIEW_ITERATIONS) }],
  ])('an issue that holds %s of the pull request without a link to it is named, since the sync would bring it back', (_name, own) => {
    const p = plan({ '7': entry({ ...verdict('rethink'), review_iteration: MAX_REVIEW_ITERATIONS }), '8': entry({ ...own, pr: null }) }, 'accept');
    expect(p.ok ? 'settled' : p.reason).toMatch(/#8 .*run the forge sync first.*record-adoption\.ts adopt/);
    expect(plan({ '7': entry(verdict('rethink')), '8': entry({ pr: null }) }, 'accept').ok).toBe(true);
  });

  test('an answer is written on every open issue of the pull request, and a note about one issue stays', () => {
    const rethink = { ...verdict('rethink'), review_iteration: MAX_REVIEW_ITERATIONS };
    const other = entry({ pr: 11, ...rethink });
    const after = settled({ '6': other, '7': entry(rethink), '8': entry({ ...rethink, status: 'blocked', notes: 'awaiting-user: scope' }) }, 'accept');
    for (const n of ['7', '8']) {
      expect(after[n].last_review).toBeUndefined();
      expect(after[n].review_iteration).toBe(0);
    }
    expect(after['8']).toMatchObject({ status: 'blocked', notes: 'awaiting-user: scope' });
    expect(after['6']).toEqual(other);
  });

  test('an answer that does not fit the state is refused', () => {
    const reason = (issues: Record<string, QueueIssue>, answer: SettleAnswer) => {
      const p = plan(issues, answer);
      return p.ok ? 'settled' : p.reason;
    };
    expect(reason({}, 'accept')).toMatch(/no open issue of PR #12.*run the forge sync first/);
    expect(reason({ '7': entry() }, 'body-fixed')).toContain('has none');
    expect(reason({ '7': entry(verdict('approved')) }, 'body-fixed')).toContain('has approved');
    expect(reason({ '7': entry(verdict('rethink')) }, 'body-fixed')).toContain('has rethink');
    expect(reason({ '7': entry(verdict('changes_requested')) }, 'accept')).toContain('has changes_requested');
    expect(reason({ '7': entry(verdict('approved')) }, 'more-rounds')).toContain('not exhausted');
    const labelled = entry({ ...verdict('changes_requested'), pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true, read_at: now } as QueueIssue['pr_facts'] });
    expect(reason({ '7': labelled }, 'body-fixed')).toContain('ai-review label');
  });
});
