import { describe, expect, test } from 'bun:test';
import { answeredHolds, answeredPrHolds, applyAnsweredHolds, holdPaused, withAnsweredHolds } from './owner-hold.ts';
import { addDecision } from './campaign-status/record.ts';
import { launchPeerIssues } from './campaign-status/launch-peers.ts';
import { roadmapRow } from './campaign-status/roadmap-row.ts';
import type { OwnerDecision, QueueIssue } from './campaign-status/types.ts';
import { manifestOf } from './improvement-loop/fixture.ts';

const hold = (refs: number[], extra: Partial<OwnerDecision> = {}): OwnerDecision => ({
  date: '2026-12-18',
  text: 'PD-53 answered',
  id: 'PD-53',
  answer: 'Hold until the owner returns',
  refs,
  ...extra,
});
const ready = (extra: Partial<QueueIssue> = {}): QueueIssue => ({ status: 'ready', notes: 'auto-sync ingest', ...extra });

describe('answeredPrHolds', () => {
  test('a pull request is held through its own number or its issue, and an unlinked one through its own', () => {
    const isHeld = answeredPrHolds({ '7': ready({ pr: 50 }), '8': ready({ pr: 51 }) }, [hold([7, 60])]);
    expect([50, 51, 60].map(isHeld)).toEqual([true, false, true]);
  });

  test('a later answer naming the issue releases a hold that named the pull request', () => {
    expect(answeredPrHolds({ '7': ready({ pr: 50 }) }, [hold([50]), hold([7], { id: 'PD-60', answer: 'Proceed' })])(50)).toBe(false);
  });
});

describe('applyAnsweredHolds', () => {
  test('a hold ref matching an entry key appends the hold note', () => {
    const out = applyAnsweredHolds({ '2427': ready() }, [hold([2427])]);
    expect(out['2427'].notes).toBe('auto-sync ingest; awaiting-user: PD-53 hold');
  });

  test('a ref that is only an entry pr holds the entry keyed by another number', () => {
    const out = applyAnsweredHolds({ '2454': ready({ pr: 2470 }), '2469': ready({ pr: 2471 }) }, [hold([2470, 2471])]);
    expect(out['2454'].notes).toContain('awaiting-user: PD-53 hold');
    expect(out['2469'].notes).toContain('awaiting-user: PD-53 hold');
  });

  test('a later non-hold decision on the same ref releases it', () => {
    const issues = { '2427': ready() };
    const out = applyAnsweredHolds(issues, [hold([2427]), hold([2427], { id: 'PD-60', answer: 'Proceed' })]);
    expect(out['2427']).toBe(issues['2427']);
  });

  test('a later release naming the other ref, issue or PR, releases it', () => {
    const issues = { '7': ready({ pr: 50 }) };
    const release = (ref: number) => hold([ref], { id: 'PD-60', answer: 'Proceed' });
    expect(applyAnsweredHolds(issues, [hold([50]), release(7)])['7']).toBe(issues['7']);
    expect(applyAnsweredHolds(issues, [hold([7]), release(50)])['7']).toBe(issues['7']);
    expect(applyAnsweredHolds(issues, [release(7), hold([50])])['7'].notes).toContain('PD-53 hold');
  });

  test('a done entry is never overlaid', () => {
    const issues = { '2427': ready({ status: 'merged' }) };
    expect(applyAnsweredHolds(issues, [hold([2427])])['2427']).toBe(issues['2427']);
  });

  test('existing notes stay first so anchored patterns keep matching', () => {
    const out = applyAnsweredHolds({ '5': ready({ notes: 'another lane: bot' }) }, [hold([5])]);
    expect(out['5'].notes).toMatch(/^another lane: /);
    expect(out['5'].notes).toContain('awaiting-user: PD-53 hold');
  });

  test('empty notes yield only the hold note', () => {
    const out = applyAnsweredHolds({ '5': { status: 'ready' } }, [hold([5])]);
    expect(out['5'].notes).toBe('awaiting-user: PD-53 hold');
  });

  test('an answer not starting with hold, or no answer, creates nothing', () => {
    const issues = { '5': ready() };
    expect(applyAnsweredHolds(issues, [hold([5], { answer: 'Do not hold this' })])['5']).toBe(issues['5']);
    expect(applyAnsweredHolds(issues, [hold([5], { answer: undefined })])['5']).toBe(issues['5']);
    expect(applyAnsweredHolds(issues, [{ date: '2026-12-18', text: 'free text', refs: [5] }])['5']).toBe(issues['5']);
  });

  test('a ref matching no entry is ignored', () => {
    const issues = { '5': ready() };
    expect(applyAnsweredHolds(issues, [hold([999])])['5']).toBe(issues['5']);
  });

  test('inputs are not mutated and unheld entries are returned as-is', () => {
    const held = ready();
    const other = ready();
    const issues = { '1': held, '2': other };
    const out = applyAnsweredHolds(issues, [hold([1])]);
    expect(out).not.toBe(issues);
    expect(held.notes).toBe('auto-sync ingest');
    expect(out['1']).not.toBe(held);
    expect(out['2']).toBe(other);
  });
});

describe('withAnsweredHolds feeds every reader of the drain order', () => {
  const queue = {
    refreshed_at: '2026-12-22T09:00:00Z',
    user_queue_order: [7],
    issues: { '5': ready({ pr: 50 }), '7': ready(), '8': ready() },
  };
  const held = withAnsweredHolds(queue, [hold([50, 7])]);

  test('the Roadmap row lists a held PR and a held new issue as held, not next', () => {
    expect(roadmapRow(queue).value).toStartWith('#5 router · #7 unscored · #8 unscored');
    expect(roadmapRow(held).value).toStartWith('#8 unscored · held: #5 owner, #7 owner');
  });

  test('the Peers row spends no forge read on a held entry', () => {
    expect(launchPeerIssues(queue)).toEqual([5, 7, 8]);
    expect(launchPeerIssues(held)).toEqual([8]);
  });

  test('the other queue fields pass through and the input is not changed', () => {
    expect(held).toMatchObject({ refreshed_at: queue.refreshed_at, user_queue_order: [7] });
    expect(queue.issues['7'].notes).toBe('auto-sync ingest');
  });
});

describe('holdPaused', () => {
  const milestone = (issues: number[], extra: object = {}) => ({ id: 'M1', issues, status: 'pending', ...extra });
  const paused = { a: { topic: 't', status: 'paused', pause_reason: 'r', milestones: [milestone([1, 2], { dropped: [{ issue: 2, reason: 'moved', at: '2026-12-22T09:00:00Z' }] })] }, b: { topic: 't', status: 'active', milestones: [milestone([3])] } };

  test('holds the issues of the paused initiative only, not one that left its milestone', () => {
    const issues = { '1': ready(), '2': ready(), '3': ready(), '4': ready() };
    const out = holdPaused(issues, paused);
    expect(out['1'].notes).toBe('auto-sync ingest; awaiting-user: initiative a paused');
    for (const n of ['2', '3', '4'] as const) expect(out[n]).toBe(issues[n]);
    expect(issues['1'].notes).toBe('auto-sync ingest');
  });

  test('a reviewed pull request waiting for CI keeps its merge, as one whose CI is green does', () => {
    const waiting = { status: 'in-flight', pr: 5, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 't' }, ci_watch: { pr: 5, head: 'sha', state: 'awaiting-ci', awaiting_since: 't', settled_at: null } } as QueueIssue;
    expect(holdPaused({ '1': waiting }, paused)['1']).toBe(waiting);
  });

  test('an issue another lane holds is held with its initiative: the claim may be back before the owner answers', () => {
    const milestones = [milestone([1], { dropped: [{ issue: 1, reason: 'claimed-elsewhere', at: '2026-12-22T09:00:00Z' }] })];
    expect(holdPaused({ '1': ready() }, { a: { ...paused.a, milestones } })['1'].notes).toContain('initiative a paused');
  });

  test('the issue of its loop is held though no milestone lists it, the loop of another initiative is not', () => {
    const loops = [manifestOf({ id: 'debt', initiative: { id: 'a' } } as never), manifestOf({ id: 'size', initiative: { id: 'b' } } as never)].map((manifest) => ({ manifest, entries: [] }));
    const issues = { '7': ready({ title: '[Kaizen] loop debt' }), '8': ready({ title: '[Kaizen] loop size' }) };
    const out = holdPaused(issues, paused, loops);
    expect(out['7'].notes).toContain('initiative a paused');
    expect(out['8']).toBe(issues['8']);
  });

  test('a pull request that only waits for its merge still merges', () => {
    const lgtm = { status: 'in-flight', phase: 'merge', route: {}, pr: 9, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: '2026-12-22T09:00:00Z' } } as QueueIssue;
    expect(holdPaused({ '1': lgtm }, paused)['1']).toBe(lgtm);
  });

  test('withAnsweredHolds applies it, so status and roadmap show the issue as held', () => {
    const queue = { issues: { '1': ready(), '3': ready() }, initiatives: paused };
    expect(roadmapRow(withAnsweredHolds(queue, [])).value).toContain('held: #1 owner');
  });
});

describe('what a release row saw', () => {
  const ruling = (answer: string, extra: Partial<OwnerDecision> = {}): OwnerDecision => ({ date: '2026-12-18', text: answer, refs: [7], answer, ...extra });
  const held = (rows: OwnerDecision[]) => answeredHolds(rows)(7) !== undefined;

  test('a same-day stamped release leaves a hold it never saw, wherever the two sit in the file', () => {
    const release = addDecision([], ruling('go'));
    const [hold] = addDecision([], ruling('hold'));
    expect(held([hold!, ...release])).toBe(true);
    expect(held([...release, hold!])).toBe(true);
    expect(held([hold!, { ...release[0]!, date: '2026-12-19' }])).toBe(false);
    expect(held([hold!, { ...release[0]!, date: '2026-12-17' }])).toBe(true);
  });

  test('#2936 a same-day release by issue number releases a hold recorded on its PR number, and the reverse', () => {
    const issues = { '7': ready({ pr: 50 }) };
    for (const [heldRef, ref] of [[50, 7], [7, 50]] as const) {
      const rows = addDecision(addDecision([], ruling('hold', { refs: [heldRef] })), ruling('go', { refs: [ref] }));
      expect(applyAnsweredHolds(issues, rows)['7']).toBe(issues['7']);
      expect(answeredHolds(rows)(heldRef)).toBeDefined();
    }
  });

  test('a release still names its hold after the state merge renumbers that hold', () => {
    const rows = addDecision(addDecision([], ruling('hold', { id: 'PD-1' })), ruling('go'));
    expect(held([{ ...rows[0]!, id: 'PD-4', renumbered_from: ['PD-1'] } as OwnerDecision, rows[1]!])).toBe(false);
  });

  test('a ruling is recorded once while it stands, and again once it does not', () => {
    const once = addDecision([], ruling('hold'));
    expect(addDecision(once, ruling('hold'))).toBe(once);
    const released = addDecision(once, ruling('go'));
    expect(addDecision(released, ruling('go'))).toBe(released);
    const again = addDecision(released, ruling('hold'));
    expect(again).toHaveLength(3);
    expect(held(again)).toBe(true);
    expect(addDecision(again, ruling('go'))).toHaveLength(4);
  });

  describe('a Hold on a PR or BR card, recorded in the text only', () => {
    const card = (answer: string, extra: Partial<OwnerDecision> = {}): OwnerDecision => ({ date: '2026-12-18', text: `Approve owner-gated PR #9 (a → b)? → ${answer}`, refs: [7, 9], ...extra });
    const record = (...rows: OwnerDecision[]) => rows.reduce<OwnerDecision[]>(addDecision, []);

    test.each<[string, Partial<OwnerDecision>]>([
      ['the same day', {}],
      ['a later day', { date: '2026-12-19' }],
    ])('releases no hold on %s, but the approval of the card does', (_name, extra) => {
      expect(held(record(ruling('hold'), card('Hold', extra)))).toBe(true);
      expect(held(record(ruling('hold'), card('Hold until Monday', extra)))).toBe(true);
      expect(held(record(ruling('hold'), card('Hold', extra), card('Approve', extra)))).toBe(false);
    });

    test('does so also in a row an earlier version stamped as a release', () => {
      const [hold, release] = record(ruling('hold'), card('Approve'));
      expect(held([hold!, release!])).toBe(false);
      expect(held([hold!, { ...release!, text: card('Hold').text }])).toBe(true);
    });

    test('holds nothing of its own', () => {
      expect(answeredHolds(record(card('Hold')))(7, 9)).toBeUndefined();
    });

    test('is recorded once while it stands, and again after a ruling', () => {
      const once = record(card('Hold'));
      expect(addDecision(once, card('Hold'))).toBe(once);
      const approved = addDecision(once, card('Approve'));
      expect(approved).toHaveLength(2);
      expect(addDecision(approved, card('Approve'))).toBe(approved);
      const again = addDecision(approved, card('Hold'));
      expect(again).toHaveLength(3);
      expect(addDecision(again, card('Hold'))).toBe(again);
      expect(addDecision(again, card('Approve'))).toHaveLength(4);
    });

    test.each(['Hold lifted, go on', 'Which one? → hold b)? → Approve', 'Which one? → Holding pattern is over'])('is not %p, which releases', (text) => {
      expect(held(record(ruling('hold'), { date: '2026-12-18', text, refs: [7] }))).toBe(false);
    });
  });
});
