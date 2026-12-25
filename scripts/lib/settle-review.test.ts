import { describe, expect, test } from 'bun:test';
import { MAX_REVIEW_ITERATIONS } from '../review-aggregate.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { drainStep } from './pareto-order.ts';
import { planRecordCiFix } from './record-ci-fix.ts';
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

  test('more rounds also settles a limit that stands beside another question', () => {
    const p = planRecordCiFix({ diagnosis: { classification: 'genuine' }, ledger: null, queue: queueOf({ '7': entry({ ...verdict('approved'), status: 'blocked', notes: 'awaiting-user: scope', review_iteration: MAX_REVIEW_ITERATIONS }) }), issue: 7, pr: 12, head: HEAD, now });
    if (!p.ok || !p.recorded) throw new Error('expected a recorded round');
    const after = settled(p.queue.issues, 'more-rounds')['7'];
    expect(stepOf(after)).toBe('ci-fix');
    expect(after).toMatchObject({ status: 'ready', review_iteration: 0 });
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
    expect(reason({}, 'accept')).toContain('no open issue of PR #12');
    expect(reason({ '7': entry() }, 'body-fixed')).toContain('has none');
    expect(reason({ '7': entry(verdict('approved')) }, 'body-fixed')).toContain('has approved');
    expect(reason({ '7': entry(verdict('rethink')) }, 'body-fixed')).toContain('has rethink');
    expect(reason({ '7': entry(verdict('changes_requested')) }, 'accept')).toContain('has changes_requested');
    expect(reason({ '7': entry(verdict('approved')) }, 'more-rounds')).toContain('not exhausted');
    const labelled = entry({ ...verdict('changes_requested'), pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true, read_at: now } as QueueIssue['pr_facts'] });
    expect(reason({ '7': labelled }, 'body-fixed')).toContain('ai-review label');
  });
});
