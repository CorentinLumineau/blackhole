import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { parseParkJson, parseResolveJson, readJsonIn } from './record-json.ts';

const FIXTURE = path.resolve(import.meta.dir, '../../../fixtures/decision-parking/park-input.example.json');
const opts = [{ label: 'A', consequence: 'do a' }, { label: 'B' }];
const park = (over: Record<string, unknown> = {}) => ({ question: 'Q?', options: opts, recommended: 'A', ...over });

describe('parseParkJson', () => {
  test('maps the fields, recommended label to index, refs to blocks', () => {
    expect(parseParkJson(park({ recommended: 'B', refs: [3, 3, 5], evidence: 'e', gate: 'ruling' }))).toEqual({
      question: 'Q?',
      options: [{ label: 'A', consequence: 'do a' }, { label: 'B' }],
      recommended: 1,
      blocks: [3, 5],
      evidence: 'e',
      gate: 'ruling',
    });
  });
  test('the documented example parses', () => {
    const parsed = parseParkJson(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
    expect(parsed.recommended).toBe(0);
    expect(parsed.blocks).toEqual([12, 14]);
  });
  test.each([
    ['missing options', { options: undefined }, /"options" must be an array/],
    ['one option', { options: [{ label: 'A' }] }, /needs 2 to 4 entries, got 1/],
    ['five options', { options: ['A', 'B', 'C', 'D', 'E'].map((label) => ({ label })) }, /needs 2 to 4 entries, got 5/],
    ['empty label', { options: [{ label: ' ' }, { label: 'B' }] }, /options\[0\]\.label/],
    ['duplicate labels', { options: [{ label: 'A' }, { label: 'A' }] }, /duplicate labels/],
    ['recommended not a label', { recommended: 'Z' }, /must name one of the options \(A, B\)/],
    ['missing question', { question: undefined }, /"question" must be a non-empty string/],
    ['non-array refs', { refs: 12 }, /"refs" must be an array/],
    ['bad ref entry', { refs: [0] }, /"refs" must be an array/],
    ['unknown key', { extra: 1 }, /Unknown field "extra"/],
    ['unknown option key', { options: [{ label: 'A', why: 'x' }, { label: 'B' }] }, /Unknown field "why"/],
  ])('refuses %s', (_name, over, message) => {
    expect(() => parseParkJson(park(over))).toThrow(message);
  });
});

describe('parseResolveJson', () => {
  test('parses id, answer and date', () => {
    expect(parseResolveJson({ id: 'PD-2', answer: 'A', date: '2026-11-17' })).toEqual({ id: 'PD-2', answer: 'A', date: '2026-11-17' });
    expect(parseResolveJson({ id: 'PD-2', answer: 'A' })).toEqual({ id: 'PD-2', answer: 'A' });
  });
  test.each([
    ['missing id', { answer: 'A' }, /"id" must be a non-empty string/],
    ['id not PD-n', { id: 'X-1', answer: 'A' }, /"id" must be "PD-<n>"/],
    ['missing answer', { id: 'PD-1' }, /"answer" must be a non-empty string/],
    ['bad date', { id: 'PD-1', answer: 'A', date: '17/11/2026' }, /"date" must be YYYY-MM-DD/],
    ['unknown key', { id: 'PD-1', answer: 'A', extra: 1 }, /Unknown field "extra"/],
  ])('refuses %s', (_name, input, message) => {
    expect(() => parseResolveJson(input)).toThrow(message);
  });
});

describe('readJsonIn', () => {
  test('reads through the injected reader, including stdin', () => {
    let seen = '';
    const obj = readJsonIn('-', (src) => {
      seen = src;
      return '{"id":"PD-1","answer":"A"}';
    });
    expect(seen).toBe('-');
    expect(parseResolveJson(obj).id).toBe('PD-1');
  });
  test.each([
    ['empty input', '  ', /is empty/],
    ['invalid JSON', '{nope', /is not valid JSON/],
    ['an array root', '[1]', /must be a JSON object/],
    ['a scalar root', '3', /must be a JSON object/],
  ])('refuses %s, naming the source', (_name, text, message) => {
    expect(() => readJsonIn('-', () => text)).toThrow(message);
    expect(() => readJsonIn('-', () => text)).toThrow(/stdin/);
  });
  test('a missing file names the path', () => {
    expect(() => readJsonIn('/nonexistent/in.json')).toThrow(/\/nonexistent\/in\.json could not be read/);
  });
});
