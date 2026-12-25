import { describe, expect, test } from 'bun:test';
import { MAX_REVIEW_ITERATIONS } from '../review-aggregate.ts';
import { asHeld, TEXT_CHANGED, withoutHold } from './author-trust.ts';
import { blockedReturnDecisions } from './campaign-status/owner-gate.ts';
import { drainStep } from './pareto-order.ts';
import { exhaustedNote, planRecordCiFix } from './record-ci-fix.ts';

const HEAD = 'a'.repeat(40);
const now = '2026-12-24T10:00:00.000Z';
const diagnosis = (over: Record<string, unknown> = {}) => ({
  classification: 'genuine',
  failing_jobs: [{ id: 1, name: 'Protocol Conformance', conclusion: 'failure', workflowName: 'CI', runId: 9 }],
  step_logs: [{ jobId: 1, jobName: 'Protocol Conformance', stepName: 'bun test', log: 'boom' }],
  run_ids: [9],
  failing_checks: [{ check: 'Protocol Conformance', fingerprint: 'f', failingPaths: ['scripts/a.test.ts'] }],
  ...over,
});
const queue = (entry: Record<string, unknown> = {}) => ({
  refreshed_at: 'x',
  issues: { '7': { status: 'in-flight', phase: 'review', pr: 12, review_iteration: 0, ...entry } },
});
const ledger = (findings: Record<string, unknown>[] = [], nextId = 5) => ({ refreshed_at: 'x', next_id: nextId, findings });
const plan = (over: Record<string, unknown> = {}) =>
  planRecordCiFix({ diagnosis: diagnosis(), ledger: ledger(), queue: queue(), issue: 7, pr: 12, head: HEAD, now, ...over } as any);
const recorded = (over: Record<string, unknown> = {}) => {
  const p = plan(over);
  if (!p.ok || !p.recorded) throw new Error(`expected a recorded plan: ${JSON.stringify(p)}`);
  return p;
};

describe('planRecordCiFix', () => {
  test('a genuine diagnosis appends the V-CI-01 row and routes the entry back to implement', () => {
    const p = recorded();
    expect(p.round).toBe('started');
    const entry = p.queue.issues['7'];
    expect(entry).toMatchObject({ phase: 'implement', status: 'ready', notes: 'ci-red', review_iteration: 1 });
    expect(entry.last_ci_fix).toEqual({ pr: 12, head_sha: HEAD, at: now });
    expect(p.ledger.findings).toHaveLength(1);
    expect(p.ledger.findings[0]).toMatchObject({ id: 'F-00005', vcode: 'V-CI-01', severity: 'BLOCK', phase: 'review', issue_ref: 7, pr_ref: 12, status: 'open', file: 'scripts/a.test.ts' });
    expect(p.ledger.findings[0].summary).toContain('Protocol Conformance');
    expect(p.ledger.next_id).toBe(6);
  });

  test('the routed entry leaves the review step for the implement step', () => {
    const p = recorded({ queue: queue({ review_iteration: 1 }) });
    expect(p.queue.issues['7'].review_iteration).toBe(2);
    expect(drainStep(p.queue.issues['7'])).not.toBe('merge-gate');
  });

  test('the same pull request and head recorded twice counts once', () => {
    const first = recorded();
    expect(plan({ queue: first.queue, ledger: first.ledger })).toEqual({ ok: true, recorded: false });
  });

  test('a new head on the same pull request is a new round', () => {
    const first = recorded();
    const second = recorded({ queue: first.queue, ledger: first.ledger, head: 'b'.repeat(40) });
    expect(second.queue.issues['7'].review_iteration).toBe(2);
    expect(second.ledger.findings).toHaveLength(2);
  });

  test('at the round limit it starts no round: the row is kept and the entry waits for the owner', () => {
    const p = recorded({ queue: queue({ review_iteration: MAX_REVIEW_ITERATIONS, phase: 'review', status: 'in-flight' }) });
    expect(p.round).toBe('exhausted');
    const entry = p.queue.issues['7'];
    expect(entry.review_iteration).toBe(MAX_REVIEW_ITERATIONS);
    expect(entry.phase).toBe('review');
    expect(entry.notes).toBe(exhaustedNote(12, MAX_REVIEW_ITERATIONS));
    expect(entry.notes).toMatch(/^awaiting-user:/);
    expect(p.ledger.findings).toHaveLength(1);
  });

  test('at the round limit an entry that waits for acceptance keeps that wait, and the limit shows once it is accepted', () => {
    const waiting = asHeld({ status: 'blocked', phase: 'review', pr: 12, review_iteration: MAX_REVIEW_ITERATIONS, notes: 'awaiting-user: scope' }, TEXT_CHANGED);
    const entry = recorded({ queue: { refreshed_at: 'x', issues: { '7': waiting } } }).queue.issues['7'];
    expect(entry).toMatchObject({ status: 'blocked', notes: TEXT_CHANGED, awaiting_acceptance: true });
    expect(blockedReturnDecisions({ '7': entry }, [], now)[0].options[0].label).toBe('Leave it waiting');
    expect(withoutHold(entry)).toMatchObject({ status: 'blocked', notes: `${exhaustedNote(12, MAX_REVIEW_ITERATIONS)}; awaiting-user: scope` });
    expect(plan({ queue: { refreshed_at: 'x', issues: { '7': { ...waiting, review_iteration: 0 } } } })).toMatchObject({ ok: false });
  });

  test('exhausted rounds are a question on the list of the owner', () => {
    const p = recorded({ queue: queue({ review_iteration: MAX_REVIEW_ITERATIONS, status: 'in-flight' }) });
    const [card] = blockedReturnDecisions(p.queue.issues, [], now);
    expect(card).toMatchObject({ id: 'BR-7', question: expect.stringContaining('CI fix rounds exhausted') });
    expect(card!.options.map((o) => o.label)).toEqual(['More rounds', 'Hold']);
    expect(card!.options[0]!.consequence).toMatch(/settle-review\.ts --answer more-rounds.* PR #12 .*starts again at 0$/);
  });

  // One pull request (12) that closes #7 and #8; #6 is on another one.
  const several = (over: Record<string, Record<string, unknown>> = {}) => {
    const base = queue().issues['7'];
    return { refreshed_at: 'x', issues: Object.fromEntries(['6', '7', '8'].map((n) => [n, { ...base, ...(n === '6' ? { pr: 11 } : {}), ...over[n] }])) };
  };

  test('a round takes the hand-over note off an issue that waits for acceptance too, so that its acceptance does not hold the fix', () => {
    const waiting = asHeld({ status: 'ready', phase: 'review', pr: 12, notes: 'delivered-at-LGTM (leave-open)' }, TEXT_CHANGED) as Record<string, unknown>;
    const { '7': fixed, '8': held } = recorded({ queue: several({ '8': waiting }) }).queue.issues;
    expect(fixed).toMatchObject({ status: 'ready', notes: 'ci-red' });
    expect(held).toMatchObject({ status: 'blocked', notes: TEXT_CHANGED, awaiting_acceptance: true });
    expect(withoutHold(held)).toMatchObject({ status: 'ready', notes: null });
  });

  test('a round counts for every open issue of the pull request, from the highest count, and once per head', () => {
    const q = several({ '8': { review_iteration: 1 } });
    const p = recorded({ queue: q });
    expect(p.reviewIteration).toBe(2);
    for (const n of ['7', '8']) expect(p.queue.issues[n]).toMatchObject({ review_iteration: 2, last_ci_fix: { pr: 12, head_sha: HEAD, at: now } });
    expect(p.queue.issues['6']).toEqual(q.issues['6']);
    expect(plan({ queue: p.queue, ledger: p.ledger, issue: 8 })).toEqual({ ok: true, recorded: false });
  });

  test('the token and the routing go on the named issue only, so the holds of the others stay', () => {
    const own = { status: 'blocked', phase: 'review', notes: 'awaiting-user: scope' };
    const p = recorded({ queue: several({ '8': own }) });
    expect(p.queue.issues['7']).toMatchObject({ phase: 'implement', status: 'ready', notes: 'ci-red' });
    expect(p.queue.issues['8']).toMatchObject(own);
  });

  test.each([
    ['an open question', { status: 'blocked', notes: 'awaiting-user: scope' }],
    ['a file the owner has to approve', { notes: 'needs-owner: workflow file' }],
  ])('a round is refused on an issue that waits for the owner, so its note stays: %s', (_name, own) => {
    const p = plan({ queue: several({ '8': own }), issue: 8 });
    expect(p).toMatchObject({ ok: false, reason: expect.stringContaining('waits for the owner') });
  });

  test.each(['awaiting-user: scope', 'merge-order cycle with #6', 'awaiting-owner-on-return'])('at the round limit a red head is recorded, and the owner is asked about both: %s', (notes) => {
    const own = { status: 'blocked', notes, review_iteration: MAX_REVIEW_ITERATIONS };
    const p = recorded({ queue: several({ '8': own }), issue: 8 });
    expect(p.round).toBe('exhausted');
    expect(p.queue.issues['8']).toMatchObject({ status: 'blocked', notes: `${exhaustedNote(12, MAX_REVIEW_ITERATIONS)}; ${notes}` });
    expect(p.ledger.findings).toHaveLength(1);
    const cards = blockedReturnDecisions(p.queue.issues, [], now);
    expect(cards.map((c) => [c.id, c.options.map((o) => o.label)])).toEqual([['BR-8', ['More rounds', 'Hold']]]);
    expect(cards[0]!.question).toContain('CI fix rounds exhausted');
    expect(cards[0]!.question).toContain(notes);
    expect(cards[0]!.options[0]!.consequence).toMatch(/settle-review\.ts.* more-rounds.* PR #12.*other question/);
  });

  test.each<[string, Record<string, unknown>]>([
    ['a drain token on a rethink', { notes: 'ci-red', last_review: { status: 'rethink', head_sha: HEAD, at: now } }],
    ['a drain token', { notes: 'restack' }],
  ])('at the round limit only what somebody still has to answer stays beside the question: not %s', (_name, own) => {
    const p = recorded({ queue: queue({ ...own, review_iteration: MAX_REVIEW_ITERATIONS }) });
    expect(p.queue.issues['7'].notes).toBe(exhaustedNote(12, MAX_REVIEW_ITERATIONS));
    expect(blockedReturnDecisions(p.queue.issues, [], now)[0]!.options[0]!.consequence).not.toContain('other question');
  });

  test('a file the owner has to approve and a trunk wait stay beside the limit', () => {
    for (const notes of ['needs-owner: workflow file', 'waiting-on-trunk-fix #6']) {
      const p = recorded({ queue: queue({ notes, review_iteration: MAX_REVIEW_ITERATIONS }) });
      expect(p.queue.issues['7'].notes).toBe(`${exhaustedNote(12, MAX_REVIEW_ITERATIONS)}; ${notes}`);
    }
  });

  test.each<[string, string | undefined]>([
    ['awaiting-user: scope', 'stays open and is asked next'],
    ['waiting-on-trunk-fix #6', '#7 then still waits: waiting-on-trunk-fix #6'],
    ['needs-owner: workflow file', '#7 then still waits: needs-owner: workflow file'],
  ])('the card says what follows the answer when the note also says "%s"', (notes, says) => {
    const [card] = blockedReturnDecisions(recorded({ queue: queue({ notes, review_iteration: MAX_REVIEW_ITERATIONS }) }).queue.issues, [], now);
    expect(card!.options[0]!.consequence).toContain(says!);
    expect(card!.options[0]!.consequence.includes('asked next')).toBe(notes.startsWith('awaiting-'));
  });

  test('an entry whose limit was noted without a block is blocked by the next red head', () => {
    const p = recorded({ queue: queue({ status: 'in-flight', notes: exhaustedNote(12, MAX_REVIEW_ITERATIONS), review_iteration: MAX_REVIEW_ITERATIONS }) });
    expect(blockedReturnDecisions(p.queue.issues, [], now).map((c) => c.id)).toEqual(['BR-7']);
  });

  test('a question on an issue that is not linked yet does not free the pull request: the linked issue is held too', () => {
    const first = recorded({ queue: several({ '8': { pr: null, review_iteration: MAX_REVIEW_ITERATIONS } }), issue: 8 });
    first.queue.issues['7'].review_iteration = MAX_REVIEW_ITERATIONS;
    const second = recorded({ queue: first.queue, ledger: first.ledger, issue: 7, head: 'b'.repeat(40) });
    expect(drainStep(second.queue.issues['7'])).toMatchObject({ kind: 'held', reason: 'owner' });
    expect(blockedReturnDecisions(second.queue.issues, [], now).map((c) => c.id)).toEqual(['BR-7', 'BR-8']);
  });

  test('a red head recorded through another issue at the limit is no second question about one pull request', () => {
    const first = recorded({ queue: several({ '7': { review_iteration: MAX_REVIEW_ITERATIONS } }) });
    const second = recorded({ queue: first.queue, ledger: first.ledger, issue: 8, head: 'b'.repeat(40) });
    expect(second.round).toBe('exhausted');
    expect(second.ledger.findings).toHaveLength(2);
    expect(second.queue.issues['8'].notes ?? null).toBe(first.queue.issues['8'].notes ?? null);
    expect(blockedReturnDecisions(second.queue.issues, [], now).map((c) => c.id)).toEqual(['BR-7']);
  });

  test('the limit stands once in the note, however many red heads follow', () => {
    for (const notes of [null, 'awaiting-user: scope']) {
      const first = recorded({ queue: queue({ status: 'blocked', notes, review_iteration: MAX_REVIEW_ITERATIONS }) });
      const second = recorded({ queue: first.queue, ledger: first.ledger, head: 'b'.repeat(40) });
      expect(second.queue.issues['7'].notes).toBe(first.queue.issues['7'].notes);
      expect(second.ledger.findings).toHaveLength(2);
    }
  });

  test('an issue linked to another pull request is refused: its rounds are of that one', () => {
    expect(plan({ queue: several({ '6': { review_iteration: MAX_REVIEW_ITERATIONS } }), issue: 6 })).toEqual({ ok: false, reason: expect.stringMatching(/linked to PR #11, not #12: .*PR #12 with `record-adoption\.ts adopt`/) });
  });

  test('before the sync has linked the issue, its rounds count and its open question stays', () => {
    let q = queue({ pr: null });
    const rounds = ['a', 'b', 'c', 'd'].map((sha) => {
      const p = recorded({ queue: q, head: sha.repeat(40) });
      q = p.queue as typeof q;
      return p.round;
    });
    expect(rounds).toEqual(['started', 'started', 'started', 'exhausted']);
    expect(plan({ queue: queue({ pr: null, status: 'blocked', notes: 'awaiting-user: scope' }) })).toMatchObject({ ok: false });
  });

  const handOvers = ['delivered-at-LGTM (leave-open) — awaiting human merge', 'needs-chef: ci'];
  test.each(handOvers.flatMap((note) => [
    [note, 'gets a fix round below the limit', 0, 'ci-red'] as const,
    [note, 'asks the owner about the limit, not for the merge', MAX_REVIEW_ITERATIONS, exhaustedNote(12, MAX_REVIEW_ITERATIONS)] as const,
  ]))('a pull request handed over with "%s" that turns red %s', (note, _name, review_iteration, notes) => {
    const delivered = { status: 'in-flight', phase: 'review', notes: note };
    expect(recorded({ queue: queue({ ...delivered, review_iteration }) }).queue.issues['7'].notes).toBe(notes);
    // Recorded through #7, the note of #8 goes too: it would hold the pull request.
    const p = recorded({ queue: several({ '7': { review_iteration }, '8': { ...delivered, review_iteration } }) });
    expect(p.queue.issues['7'].notes).toBe(notes);
    expect(p.queue.issues['8']).toMatchObject({ status: 'in-flight', phase: 'review', notes: null });
  });

  test('a limit another issue of the pull request reached starts no round', () => {
    const p = recorded({ queue: several({ '8': { review_iteration: MAX_REVIEW_ITERATIONS } }) });
    expect(p.round).toBe('exhausted');
    expect(p.queue.issues['7']).toMatchObject({ review_iteration: MAX_REVIEW_ITERATIONS, notes: exhaustedNote(12, MAX_REVIEW_ITERATIONS) });
  });

  test('one round below the limit still starts a round, and the next one stops', () => {
    const last = recorded({ queue: queue({ review_iteration: MAX_REVIEW_ITERATIONS - 1 }) });
    expect(last.round).toBe('started');
    expect(last.queue.issues['7'].review_iteration).toBe(MAX_REVIEW_ITERATIONS);
    const stopped = recorded({ queue: last.queue, ledger: last.ledger, head: 'c'.repeat(40) });
    expect(stopped.round).toBe('exhausted');
  });

  test.each([
    ['undiagnosed', diagnosis({ classification: 'undiagnosed' })],
    ['environment without the rerun', diagnosis({ classification: 'environment' })],
    ['an unknown classification', diagnosis({ classification: 'maybe' })],
    ['a missing diagnosis', null],
  ])('%s is refused with no plan', (_n, bad) => {
    const p = plan({ diagnosis: bad });
    expect(p.ok).toBe(false);
    expect('ledger' in p).toBe(false);
    expect('queue' in p).toBe(false);
  });

  test('an environment diagnosis is accepted once the caller says the rerun was used', () => {
    expect(recorded({ diagnosis: diagnosis({ classification: 'environment' }), environmentRerunUsed: true }).round).toBe('started');
  });

  test('an issue absent from queue.json is refused', () => {
    expect(plan({ issue: 99 })).toEqual({ ok: false, reason: 'issue #99 is not in queue.json' });
  });

  test('a missing ledger starts one, and an absent review_iteration counts from 0', () => {
    const q = queue();
    delete (q.issues['7'] as any).review_iteration;
    const p = recorded({ ledger: null, queue: q });
    expect(p.ledger.findings[0].id).toBe('F-00001');
    expect(p.queue.issues['7'].review_iteration).toBe(1);
  });

  test('the inputs are not mutated', () => {
    const q = queue();
    const l = ledger();
    const before = JSON.stringify([q, l]);
    recorded({ queue: q, ledger: l });
    expect(JSON.stringify([q, l])).toBe(before);
  });
});
