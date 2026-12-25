import { describe, expect, test } from 'bun:test';
import type { OwnerDecision } from '../campaign-status/types.ts';
import { holdSummary, isFullSha, mergeRefusal, parseHeldVerdict } from './merge-approval.ts';
import { classifyMergeRisk } from './merge-risk.ts';

const HEAD = 'a'.repeat(40);
const classify = (paths: string[], headRef = 'claude/issue-5') =>
  classifyMergeRisk({ files: paths.map((path) => ({ path, status: 'M' })), headRef, headIsFork: false });
const summaryOf = (paths: string[], headRef?: string, head = HEAD) => holdSummary(head, parseHeldVerdict(classify(paths, headRef)));

const WORKFLOW = '.github/workflows/verify.yml';
const SUMMARY = summaryOf([WORKFLOW]);
const answered = (answer: string, over: Partial<OwnerDecision> = {}, question = `Merge PR #9? ${SUMMARY}`): OwnerDecision => ({
  date: '2026-12-25',
  text: `${question} → ${answer}`,
  refs: [5],
  id: 'PD-7',
  answer,
  ...over,
});

describe('parseHeldVerdict', () => {
  test('takes what the classifier returns', () => {
    const verdict = classify([WORKFLOW, 'src/auth/login.ts'], 'feature/x');
    expect(parseHeldVerdict(verdict)).toEqual({ own_pr: false, reasons: verdict.reasons });
  });

  test.each<[string, unknown]>([
    ['no object', []],
    ['a missing flag', { ...classify([WORKFLOW]), own_pr: undefined }],
    ['no reasons', { ...classify([WORKFLOW]), reasons: undefined }],
    ['a reason that was cut out', { ...classify([WORKFLOW]), reasons: [] }],
    ['an automerge that does not follow', { ...classify([WORKFLOW]), automerge: true }],
    ['an unknown category', { ...classify([WORKFLOW]), reasons: [{ category: 'other', paths: ['a'] }] }],
    ['a reason without paths', { ...classify([WORKFLOW]), reasons: [{ category: 'github-workflows', paths: [] }] }],
    ['a reason that is null', { ...classify([WORKFLOW]), reasons: [null] }],
  ])('refuses %s', (_name, raw) => {
    expect(() => parseHeldVerdict(raw)).toThrow();
  });
});

describe('holdSummary', () => {
  test('names the head, a foreign pull request and every category with its paths, on one line', () => {
    expect(summaryOf([WORKFLOW, '.env', 'config/a\nb.pem'], 'feature/x')).toBe(
      `[head ${HEAD}; own_pr: false; secrets-env: .env, config/a b.pem; github-workflows: ${WORKFLOW}]`,
    );
  });
});

test.each([
  [HEAD, true],
  ['b'.repeat(64), true],
  ['a'.repeat(7), false],
  ['A'.repeat(40), false],
  [`${HEAD}a`, false],
])('isFullSha(%s) is %p', (value, expected) => {
  expect(isFullSha(value)).toBe(expected);
});

describe('mergeRefusal', () => {
  test.each(['Approve', 'approved.', 'Approve (recommended)', 'yes'])('the answer %p counts', (answer) => {
    expect(mergeRefusal([answered(answer)], 'PD-7', SUMMARY)).toBeNull();
  });

  test.each(['Hold', 'Approve after the release', 'Approve, but squash it', 'Do not approve', 'Approve?', 'Merge', ''])('the answer %p does not', (answer) => {
    expect(mergeRefusal([answered(answer)], 'PD-7', SUMMARY)).toContain('no bare approval');
  });

  test.each<[string, OwnerDecision[]]>([
    ['later', [answered('Approve'), answered('Hold', { date: '2026-12-26' })]],
    ['earlier', [answered('Hold', { date: '2026-12-24' }), answered('Approve')]],
  ])('a refusal of the same id counts, also a %s one', (_name, rows) => {
    expect(mergeRefusal(rows, 'PD-7', SUMMARY)).toContain('"Hold"');
  });

  test('a refusal of the same question under the id a state merge gave it counts', () => {
    const twin = answered('Hold', { id: 'PD-8', renumbered_from: ['PD-7'] });
    expect(mergeRefusal([answered('Approve'), twin], 'PD-7', SUMMARY)).toContain('PD-8');
    expect(mergeRefusal([answered('Approve'), { ...twin, renumbered_from: undefined }], 'PD-7', SUMMARY)).toBeNull();
  });

  test.each<[string, OwnerDecision]>([
    ['another id', answered('Approve', { id: 'PD-70' })],
    ['no id', answered('Approve', { id: undefined })],
  ])('a row with %s is no answer to the question', (_name, row) => {
    expect(mergeRefusal([row], 'PD-7', SUMMARY)).toContain('no recorded answer');
  });

  test('a row without an answer is no approval', () => {
    expect(mergeRefusal([answered('Approve', { answer: undefined })], 'PD-7', SUMMARY)).toContain('no bare approval');
  });

  test.each<[string, string]>([
    ['another head', summaryOf([WORKFLOW], undefined, 'b'.repeat(40))],
    ['a new category', summaryOf([WORKFLOW, '.env'])],
    ['a new path in the same category', summaryOf([WORKFLOW, '.github/workflows/z.yml'])],
    ['a path the asked one only starts with', summaryOf(['.github/workflows/verify.y'])],
    ['a pull request that is not the campaign\'s own', summaryOf([WORKFLOW], 'feature/x')],
  ])('a yes does not cover %s', (_name, now) => {
    expect(mergeRefusal([answered('Approve')], 'PD-7', now)).toContain('does not name');
  });

  test('every row of the id must name the head and the verdict', () => {
    expect(mergeRefusal([answered('Approve'), answered('Approve', {}, 'Merge PR #9?')], 'PD-7', SUMMARY)).toContain('does not name');
  });
});
