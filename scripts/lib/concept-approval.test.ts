import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { conceptApprovalsFor, isAffirmativeAnswer, isDesignApproval, latestAnswers, parseConceptApproval } from './concept-approval.ts';

let dir: string;
beforeEach(() => { dir = makeTempDir('concept-approval'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const writeDecisions = (content: unknown) => {
  const file = path.join(dir, 'owner-decisions.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

describe('parseConceptApproval', () => {
  test('accepts positive integer issue and non-empty non-whitespace body_hash', () => {
    expect(parseConceptApproval({ issue: 7, body_hash: 'abc123' })).toEqual({ issue: 7, body_hash: 'abc123' });
  });

  test.each([
    [null],
    [undefined],
    ['yes'],
    [[]],
    [{}],
    [{ issue: 0, body_hash: 'abc' }],
    [{ issue: -1, body_hash: 'abc' }],
    [{ issue: '7', body_hash: 'abc' }],
    [{ issue: 7.5, body_hash: 'abc' }],
    [{ issue: 7, body_hash: '' }],
    [{ issue: 7, body_hash: 'abc def' }],
    [{ issue: 7, body_hash: 123 }],
    [{ issue: 7 }],
  ])('rejects malformed shape %p', (bad) => {
    expect(parseConceptApproval(bad)).toBeNull();
  });
});

describe('conceptApprovalsFor', () => {
  test('#2936 an approval does not count beside a refusal of the same id on its latest date', () => {
    const approve = { date: '2026-12-01', text: 'Design #7? → Approve', id: 'PD-1', answer: 'Approve', refs: [7], concept_approval: { issue: 7, body_hash: 'hash-7' } };
    const reject = { date: '2026-12-01', text: 'Design #7? → Reject', id: 'PD-1', answer: 'Reject', refs: [7] };
    writeDecisions({ decisions: [reject, { date: '2026-12-01', text: 'other', answer: 'hold' }, approve] });
    expect(conceptApprovalsFor(dir, 7)).toEqual([]);

    writeDecisions({ decisions: [reject, { ...approve, date: '2026-12-02' }] });
    expect(conceptApprovalsFor(dir, 7)).toHaveLength(1);
  });

  test.each([
    ['refused the same day', {}, 0],
    ['refused without refs', { refs: undefined }, 0],
    ['refused the day before', { date: '2026-11-30' }, 1],
    ['refused for another issue', { refs: [8] }, 1],
    ['refused as a separate question, not one a merge moved', { renumbered_from: undefined }, 1],
    ['another question', { text: 'Design #7 again? → Reject' }, 1],
    ['approved', { text: 'Design #7? → Approve', answer: 'Approve' }, 1],
  ])('an approval beside the id a merge moved the question to, %s', (_name, change, count) => {
    const approve = { date: '2026-12-01', text: 'Design #7? → Approve', answer: 'Approve', refs: [7], concept_approval: { issue: 7, body_hash: 'hash-7' } };
    const other = { date: '2026-12-01', text: 'Design #7? → Reject', answer: 'Reject', refs: [7], ...change };
    writeDecisions({ decisions: [{ ...approve, id: 'PD-1' }, { renumbered_from: ['PD-1'], ...other, id: 'PD-2' }] });
    expect(conceptApprovalsFor(dir, 7)).toHaveLength(count);
    // The same rule from the other side: the approval is the moved one.
    const from = 'renumbered_from' in change ? {} : { renumbered_from: ['PD-1'] };
    writeDecisions({ decisions: [{ ...other, id: 'PD-1' }, { ...from, ...approve, id: 'PD-2' }] });
    expect(conceptApprovalsFor(dir, 7)).toHaveLength(count);
  });

  test('a row whose recorded answer is not an approval does not count', () => {
    writeDecisions({ decisions: [{ date: '2026-12-01', text: 'Design #7? → Revise', id: 'PD-1', answer: 'Revise', concept_approval: { issue: 7, body_hash: 'hash-7' } }] });
    expect(conceptApprovalsFor(dir, 7)).toEqual([]);
  });

  test('returns empty list when owner-decisions.json is absent', () => {
    expect(conceptApprovalsFor(dir, 7)).toEqual([]);
  });

  test('a file that does not parse throws and names itself; non-array decisions hold no approval', () => {
    writeDecisions('{bad json');
    expect(() => conceptApprovalsFor(dir, 7)).toThrow(/owner-decisions\.json/);

    writeDecisions({ decisions: 'oops' });
    expect(conceptApprovalsFor(dir, 7)).toEqual([]);
  });

  test('filters by issue and drops malformed rows while keeping valid ones', () => {
    writeDecisions({
      decisions: [
        { date: '2026-12-01', text: 'Plain decision', refs: [7] },
        { date: '2026-12-01', text: 'Other issue', concept_approval: { issue: 8, body_hash: 'hash-8' } },
        { date: '2026-12-01', text: 'Malformed ca', concept_approval: { issue: '7', body_hash: 'hash-7' } },
        { date: 'bad-date', text: 'Bad date row', concept_approval: { issue: 7, body_hash: 'hash-bad-date' } },
        { date: '2026-12-01', text: '', concept_approval: { issue: 7, body_hash: 'hash-empty-text' } },
        'not-an-object',
        { date: '2026-12-01', text: 'Approve #7 → Approve', refs: [7], concept_approval: { issue: 7, body_hash: 'hash-7' } },
      ],
    });
    expect(conceptApprovalsFor(dir, 7)).toEqual([{ issue: 7, body_hash: 'hash-7' }]);
  });

  test.each([
    ['missing date', {}],
    ['null date', { date: null }],
    ['non-ISO date', { date: 'bad-date' }],
  ])('#3773 malformed row with %s does not shadow a dated refusal', (_label, badDate) => {
    writeDecisions({
      decisions: [
        { date: '2026-12-01', id: 'PD-1', text: 'Design #7? → Approve', answer: 'Approve', refs: [7], concept_approval: { issue: 7, body_hash: 'hash-7' } },
        { date: '2026-12-02', id: 'PD-1', text: 'Design #7? → Reject', answer: 'Reject', refs: [7] },
        { ...badDate, id: 'PD-1', text: 'malformed entry' },
      ],
    });
    expect(conceptApprovalsFor(dir, 7)).toEqual([]);
  });
});

describe('latestAnswers', () => {
  const approves = (row: { answer?: unknown }): boolean => typeof row.answer !== 'string' || isDesignApproval(row.answer);

  test.each([
    ['missing date', {}],
    ['undefined date', { date: undefined }],
    ['null date', { date: null }],
    ['non-ISO date', { date: 'bad-date' }],
  ])('#3773 ignores malformed row with %s so it cannot shadow a dated refusal', (_label, badDate) => {
    const approval = { date: '2026-12-01', id: 'PD-1', text: 'Design #7? → Approve', answer: 'Approve', refs: [7] };
    const refusal = { date: '2026-12-02', id: 'PD-1', text: 'Design #7? → Reject', answer: 'Reject', refs: [7] };
    const malformed = { ...badDate, id: 'PD-1', text: 'malformed entry' };
    expect(latestAnswers([approval, refusal, malformed], 'PD-1', 7, approves)).toEqual({ latest: refusal, refusal });
  });

  test('#3773 ignores malformed dates beside a dated twin refusal', () => {
    const approval = { date: '2026-12-01', id: 'PD-1', text: 'Design #7? → Approve', answer: 'Approve', refs: [7] };
    const twinRefusal = { date: '2026-12-02', id: 'PD-2', renumbered_from: ['PD-1'], text: 'Design #7? → Reject', answer: 'Reject', refs: [7] };
    const malformed = { date: 'bad-date', id: 'PD-1', text: 'malformed entry' };
    expect(latestAnswers([approval, twinRefusal, malformed], 'PD-1', 7, approves)).toEqual({ latest: twinRefusal, refusal: twinRefusal });
  });

  test('#3773 returns empty result when all matching rows have missing, null, or non-ISO dates', () => {
    const rows = [
      { id: 'PD-1', text: 'missing', answer: 'Approve' },
      { date: null, id: 'PD-1', text: 'null', answer: 'Approve' },
      { date: 'bad-date', id: 'PD-1', text: 'bad', answer: 'Approve' },
    ];
    expect(latestAnswers(rows, 'PD-1', 7, approves)).toEqual({ latest: undefined, refusal: undefined });
  });
});

describe('isAffirmativeAnswer', () => {
  test.each(['Approve', 'yes, go', 'ok', 'okay', 'LGTM', 'y', 'go', 'go ahead', 'ship it', 'Yes, ship it!', 'confirmed', 'accept', 'Approve option A', 'Approve (Recommended)'])('approves "%s"', (answer) => {
    expect(isAffirmativeAnswer(answer)).toBe(true);
  });

  test.each(['yes, but fix the migration first', 'ok only after #12 merges', 'go back to option A', 'ship nothing yet', 'confirm: reject', 'yes?', 'yes, no', 'approve option B instead', 'no', 'Hold', ''])('does not approve "%s"', (answer) => {
    expect(isAffirmativeAnswer(answer)).toBe(false);
  });
});

describe('isDesignApproval', () => {
  test.each([
    'approve', 'Approve', 'approved', 'yes', 'ok', 'OK.', 'lgtm!', 'oui', 'Approuvé', "d'accord", 'D’accord', 'validé',
    'Approve option B', 'approve option 2 (recommended)', 'Approve (recommended)', 'Approve (Recommended).', '**Approve**', '✅ Approve', '✔ **Approve option A** (recommended)',
  ])('approves "%s"', (answer) => {
    expect(isDesignApproval(answer)).toBe(true);
  });

  test.each([
    'Go back to the design', 'Go with option B instead', 'OK but change X', 'Ok, pas maintenant', 'Approved? No', 'Yes, but rework section 3 first',
    'Confirm: reject', 'Ship nothing yet', 'Approve-with-changes', 'y a-t-il une autre option ?', 'Approved?', 'Approve option B instead', 'Revise', 'Reject', 'Not yet', 'Later', 'go', 'y', '',
  ])('does not approve "%s"', (answer) => {
    expect(isDesignApproval(answer)).toBe(false);
  });
});
