import { describe, expect, test } from 'bun:test';
import type { OwnerDecision } from '../campaign-status/types.ts';
import { stampRuling } from '../hold-rulings.ts';
import { mergeQuestion, mergeRefusal, parseHeldVerdict } from './merge-approval.ts';
import { classifyMergeRisk } from './merge-risk.ts';

const HEAD = 'a'.repeat(40);
const classify = (paths: string[], headRef = 'claude/issue-5') =>
  classifyMergeRisk({ files: paths.map((path) => ({ path, status: 'M' })), headRef, headIsFork: false });
const ask = (paths: string[], { headRef, head = HEAD, pr = 9 }: { headRef?: string; head?: string; pr?: number } = {}) =>
  mergeQuestion(pr, head, parseHeldVerdict(classify(paths, headRef)));

const WORKFLOW = '.github/workflows/verify.yml';
const QUESTION = ask([WORKFLOW]);
const answered = (answer: string, over: Partial<OwnerDecision> = {}, question = QUESTION): OwnerDecision => ({
  date: '2026-12-25',
  text: `${question} → ${answer}`,
  refs: [5],
  id: 'PD-7',
  answer,
  ...over,
});
/** The rows as `resolve` stamps them, one after the other. */
const recorded = (...rows: OwnerDecision[]): OwnerDecision[] => rows.reduce<OwnerDecision[]>((all, row) => [...all, stampRuling(all, row)], []);
const refusal = (rows: OwnerDecision[], question = QUESTION) => mergeRefusal(rows, 'PD-7', 9, question);

describe('parseHeldVerdict', () => {
  test('takes what the classifier returns', () => {
    const verdict = classify([WORKFLOW, 'src/auth/login.ts'], 'feature/x');
    expect(parseHeldVerdict(verdict)).toEqual({ own_pr: false, reasons: verdict.reasons });
  });

  test.each<[string, unknown]>([
    ['no object', []],
    ['a missing flag', { ...classify([WORKFLOW]), own_pr: undefined }],
    ['no reasons', { ...classify([WORKFLOW]), reasons: undefined }],
    ['reasons that were emptied', { ...classify([WORKFLOW]), reasons: [] }],
    ['an automerge that does not follow', { ...classify([WORKFLOW]), automerge: true }],
    ['an unknown category', { ...classify([WORKFLOW]), reasons: [{ category: 'other', paths: ['a'] }] }],
    ['a reason without paths', { ...classify([WORKFLOW]), reasons: [{ category: 'github-workflows', paths: [] }] }],
    ['a path that is no text', { ...classify([WORKFLOW]), reasons: [{ category: 'github-workflows', paths: [WORKFLOW, 1] }] }],
    ['an empty path', { ...classify([WORKFLOW]), reasons: [{ category: 'github-workflows', paths: [''] }] }],
    ['a reason that is null', { ...classify([WORKFLOW]), reasons: [null] }],
  ])('refuses %s', (_name, raw) => {
    expect(() => parseHeldVerdict(raw)).toThrow();
  });
});

describe('mergeQuestion', () => {
  test('names the pull request, the head and everything it is held for, on one line', () => {
    expect(ask([WORKFLOW, '.env', 'config/a\nb.pem'], { headRef: 'feature/x' })).toBe(
      `Merge PR #9 at head ${HEAD}? Held for: not the campaign's own pull request; secrets-env (.env, config/a b.pem); github-workflows (${WORKFLOW})`,
    );
  });

  test('does not depend on the order of the files', () => {
    expect(ask(['b.pem', 'a.pem'])).toBe(ask(['a.pem', 'b.pem']));
  });
});

describe('mergeRefusal', () => {
  test.each(['Approve', 'approved.', 'Approve (recommended)', 'yes'])('the answer %p counts', (answer) => {
    expect(refusal([answered(answer)])).toBeNull();
  });

  test.each(['Hold', 'Approve after the release', 'Approve, but squash it', 'Do not approve', 'Approve?', 'Merge', ''])('the answer %p does not', (answer) => {
    expect(refusal([answered(answer)])).toContain('no bare approval');
  });

  test.each<[string, OwnerDecision[]]>([
    ['later', [answered('Approve'), answered('Hold', { date: '2026-12-26' })]],
    ['earlier', [answered('Hold', { date: '2026-12-24' }), answered('Approve')]],
  ])('a refusal of the same id counts, also a %s one', (_name, rows) => {
    expect(refusal(rows)).toContain('"Hold"');
  });

  test('a refusal of the same question under the id a state merge gave it counts', () => {
    const twin = answered('No, rework it', { id: 'PD-8', renumbered_from: ['PD-7'], date: '2026-12-24' });
    expect(refusal([answered('Approve'), twin])).toContain('PD-8');
    expect(refusal([answered('Approve'), { ...twin, renumbered_from: undefined }])).toBeNull();
    expect(refusal([answered('Approve'), { ...twin, refs: [6] }])).toBeNull();
    expect(refusal([answered('Approve'), { ...twin, answer: 'Approve', text: `${QUESTION} → Approve` }])).toBeNull();
  });

  test.each<[string, Partial<OwnerDecision>]>([
    ['its issue', { refs: [5] }],
    ['the pull request', { refs: [9] }],
  ])('a later hold on %s counts under any id', (_name, over) => {
    const hold = answered('Hold', { id: 'PD-8', ...over }, 'Go on with this one?');
    expect(refusal(recorded(answered('Approve'), hold))).toContain('PD-8');
  });

  test.each<[string, Partial<OwnerDecision>]>([
    ['of the same day', {}],
    ['of a later day', { date: '2026-12-26' }],
  ])('a later hold %s still counts when another ruling released it', (_name, over) => {
    const hold = answered('Hold', { id: 'PD-8', ...over }, 'Go on with this one?');
    const other: OwnerDecision = { date: '2026-12-27', text: 'It also needs a changelog line', refs: [5], ...over };
    expect(refusal(recorded(answered('Approve'), hold, other))).toContain('PD-8');
    expect(refusal(recorded(answered('Approve'), other))).toBeNull();
  });

  test.each(['PR-9: merge it? → Hold', 'Hold this one until the release'])('a later hold recorded as text only counts: %p', (text) => {
    const hold: OwnerDecision = { date: '2026-12-25', text, refs: [9] };
    expect(refusal(recorded(answered('Approve'), hold))).toContain('an owner decision of 2026-12-25');
    expect(refusal(recorded(answered('Approve'), { ...hold, refs: [6] }))).toBeNull();
    expect(refusal(recorded(hold, answered('Approve')))).toBeNull();
  });

  test('a hold of the same day that the yes did not see counts, also when a state merge lists it first', () => {
    const [hold] = recorded(answered('Hold', { id: 'PD-8' }, 'Go on with this one?'));
    const [card] = recorded({ date: '2026-12-25', text: 'Approve owner-gated PR #9? → Hold', refs: [9] });
    expect(refusal([hold!, ...recorded(answered('Approve'))])).toContain('PD-8');
    expect(refusal([card!, ...recorded(answered('Approve'))])).toContain('an owner decision of 2026-12-25');
  });

  test('the same question answered no later on, under a new id, counts; an earlier no does not', () => {
    const no = answered('No, rework it', { id: 'PD-8', refs: [] });
    expect(refusal(recorded(answered('Approve'), no))).toContain('PD-8');
    expect(refusal(recorded(no, answered('Approve')))).toBeNull();
    expect(refusal(recorded(answered('Approve'), { ...no, date: '2026-12-24' }))).toBeNull();
  });

  test('a yes that was given after a hold, or a hold on something else, is not refused', () => {
    const hold = answered('Hold', { id: 'PD-6' }, ask([WORKFLOW], { head: 'b'.repeat(40) }));
    const released: OwnerDecision = { date: '2026-12-25', text: 'Go on', refs: [5] };
    expect(refusal(recorded(hold, answered('Approve')))).toBeNull();
    expect(refusal(recorded({ ...hold, refs: [9] }, answered('Approve')))).toBeNull();
    expect(refusal(recorded(hold, released, answered('Approve')))).toBeNull();
    expect(refusal(recorded(answered('Approve'), { ...hold, refs: [6] }))).toBeNull();
  });

  test.each<[string, OwnerDecision]>([
    ['another id', answered('Approve', { id: 'PD-70' })],
    ['no id', answered('Approve', { id: undefined })],
  ])('a row with %s is no answer to the question', (_name, row) => {
    expect(refusal([row])).toContain('no recorded answer');
  });

  test('a row without an answer is no approval', () => {
    expect(refusal([answered('Approve', { answer: undefined })])).toContain('no bare approval');
  });

  test.each<[string, string]>([
    ['another pull request', ask([WORKFLOW], { pr: 10 })],
    ['another head', ask([WORKFLOW], { head: 'b'.repeat(40) })],
    ['a new category', ask([WORKFLOW, '.env'])],
    ['a new path in the same category', ask([WORKFLOW, '.github/workflows/z.yml'])],
    ['a pull request that is not the campaign\'s own', ask([WORKFLOW], { headRef: 'feature/x' })],
  ])('a yes does not cover %s', (_name, now) => {
    expect(refusal([answered('Approve')], now)).toContain('asked something else');
  });

  test('a yes to another question that quotes this one does not count', () => {
    expect(refusal([answered('Approve', {}, `Close it instead of this: ${QUESTION}`)])).toContain('asked something else');
  });

  test('every row of the id must have asked this question', () => {
    expect(refusal([answered('Approve'), answered('Approve', {}, 'Merge PR #9?')])).toContain('asked something else');
  });
});
