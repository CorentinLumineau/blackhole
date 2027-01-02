import { describe, expect, test } from 'bun:test';
import type { QueueIssue } from './campaign-status/types.ts';
import { notBeforeHold, parseNotBefore } from './not-before.ts';

const NOW = Date.parse('2027-01-01T08:00:00Z');

describe('parseNotBefore', () => {
  test.each([
    ['a time ahead', 'text\n\nNot before: 2027-01-01T09:00Z\n\nmore', '2027-01-01T09:00Z'],
    ['CRLF line endings', 'text\r\nNot before: 2027-01-01T09:00Z\r\nmore', '2027-01-01T09:00Z'],
    ['exactly 14 days ahead', 'Not before: 2027-01-15T08:00Z', '2027-01-15T08:00Z'],
    ['the latest of several lines, in any order', 'Not before: 2027-01-03T09:00Z\nNot before: 2027-01-02T09:00Z', '2027-01-03T09:00Z'],
    ['the latest within 14 days when a later line is too far ahead', 'Not before: 2027-01-02T09:00Z\nNot before: 2027-03-01T09:00Z', '2027-01-02T09:00Z'],
    ['a valid line beside a malformed one', 'Not before: tomorrow\nNot before: 2027-01-02T09:00Z', '2027-01-02T09:00Z'],
  ])('reads %s', (_name, body, expected) => {
    expect(parseNotBefore(body, NOW)).toBe(expected);
  });

  test.each([
    ['no line', 'Blocked by #5'],
    ['a time that has passed', 'Not before: 2027-01-01T07:59Z'],
    ['the present minute', 'Not before: 2027-01-01T08:00Z'],
    ['one minute more than 14 days', 'Not before: 2027-01-15T08:01Z'],
    ['an offset', 'Not before: 2027-01-01T10:00+01:00'],
    ['seconds', 'Not before: 2027-01-01T09:00:00Z'],
    ['no zone', 'Not before: 2027-01-01T09:00'],
    ['a line with other text', 'Not before: 2027-01-01T09:00Z at the earliest'],
    ['a line inside a sentence', 'It runs Not before: 2027-01-01T09:00Z'],
    ['an impossible month', 'Not before: 2027-13-01T09:00Z'],
    ['an impossible hour', 'Not before: 2027-01-02T25:00Z'],
    ['hour 24, which rolls over', 'Not before: 2027-01-02T24:00Z'],
  ])('ignores %s', (_name, body) => {
    expect(parseNotBefore(body, NOW)).toBeNull();
  });

  test('a day the month does not have is not rolled over to the next month', () => {
    expect(parseNotBefore('Not before: 2027-02-30T09:00Z', Date.parse('2027-02-25T08:00:00Z'))).toBeNull();
  });
});

describe('notBeforeHold', () => {
  const entry = (over: Partial<QueueIssue> = {}): QueueIssue => ({ status: 'ready', not_before: '2027-01-01T09:00Z', ...over });

  test('holds until the time and is free from that minute on, with the same entry', () => {
    expect(notBeforeHold(entry(), NOW)).toBe('2027-01-01T09:00Z');
    expect(notBeforeHold(entry(), Date.parse('2027-01-01T08:59:59Z'))).toBe('2027-01-01T09:00Z');
    expect(notBeforeHold(entry(), Date.parse('2027-01-01T09:00:00Z'))).toBeNull();
  });

  test('no time, or no entry, holds nothing', () => {
    expect(notBeforeHold(entry({ not_before: undefined }), NOW)).toBeNull();
    expect(notBeforeHold(undefined, NOW)).toBeNull();
  });

  test.each([
    ['in flight', { status: 'in-flight' }],
    ['with a live worker', { dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2027-01-01T07:00:00Z' } }],
    ['with a pull request', { pr: 9 }],
  ] as Array<[string, Partial<QueueIssue>]>)('an entry %s is not taken back', (_name, over) => {
    expect(notBeforeHold(entry(over), NOW)).toBeNull();
  });

  test('a merged pull request that left the issue open is not work under way', () => {
    const landed = entry({ status: 'blocked', notes: 'linked-pr-landed #9', pr: 9, pr_facts: { state: 'merged' } as QueueIssue['pr_facts'] });
    expect(notBeforeHold(landed, NOW)).toBe('2027-01-01T09:00Z');
    expect(notBeforeHold({ ...landed, status: 'in-flight' }, NOW)).toBeNull();
  });
});
