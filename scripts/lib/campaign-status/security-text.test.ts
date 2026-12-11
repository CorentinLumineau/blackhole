import { describe, expect, test } from 'bun:test';
import { buildSecurityLookup, redactFindingSummary, redactItemNotes, redactNote, SECURITY_WITHHELD } from './security-text.ts';

const queue = {
  issues: {
    '1': { title: 'Fix V-SEC-03 token leak', status: 'blocked' },
    '2': { title: 'Tidy docs', labels: ['V-SEC-07'], status: 'blocked' },
    '3': { title: 'Harden login', status: 'blocked' },
    '4': { title: 'Harden logout', status: 'blocked', route: { security_review_required: true } },
    '5': { title: 'Plain chore', status: 'blocked' },
  },
};
const ledger = {
  findings: [],
  routing_decisions: [
    { id: 'R-1', issue_ref: 3, route: { security_review_required: true } },
    { id: 'R-1', issue_ref: 5, route: { security_review_required: true } },
    { id: 'R-2', issue_ref: 5, route: { security_review_required: false } },
  ],
} as never;

describe('buildSecurityLookup', () => {
  const lookup = buildSecurityLookup(queue as never, ledger);
  test('flags a V-SEC code in the title or a label', () => {
    expect(lookup(1)).toBe(true);
    expect(lookup(2)).toBe(true);
  });
  test('flags security_review_required from the ledger route and from issue.route, with no V-SEC code', () => {
    expect(lookup(3)).toBe(true);
    expect(lookup(4)).toBe(true);
  });
  test('uses the newest route per issue_ref', () => {
    expect(lookup(5)).toBe(false);
  });
  test('treats an unknown or absent issue as not sensitive', () => {
    expect(lookup(99)).toBe(false);
    expect(lookup(null)).toBe(false);
    expect(lookup(undefined)).toBe(false);
  });
});

describe('redactNote', () => {
  test('keeps a leading gate token and withholds the rest', () => {
    expect(redactNote('awaiting-plan-approval: exploit via /admin')).toBe(`awaiting-plan-approval: ${SECURITY_WITHHELD}`);
    expect(redactNote('blocked-escalated: CVE details')).toBe(`blocked-escalated: ${SECURITY_WITHHELD}`);
  });
  test('withholds a free-form note entirely', () => {
    expect(redactNote('exploit via /admin')).toBe(SECURITY_WITHHELD);
  });
  test('leaves a bare gate token, an empty note and null unchanged', () => {
    expect(redactNote('awaiting-plan-approval')).toBe('awaiting-plan-approval');
    expect(redactNote('')).toBe('');
    expect(redactNote(null)).toBeNull();
  });
});

describe('redactItemNotes', () => {
  const lookup = buildSecurityLookup(queue as never, ledger);
  test('redacts a sensitive item and returns a clean one unchanged', () => {
    expect(redactItemNotes({ issue: 1, notes: 'secret' }, lookup).notes).toBe(SECURITY_WITHHELD);
    const clean = { issue: 5, notes: 'secret' };
    expect(redactItemNotes(clean, lookup)).toBe(clean);
  });
  test('a null lookup (text included) keeps the note', () => {
    expect(redactItemNotes({ issue: 1, notes: 'secret' }, null).notes).toBe('secret');
  });
});

describe('redactFindingSummary', () => {
  const lookup = buildSecurityLookup(queue as never, ledger);
  test('withholds a V-SEC finding and a finding on a sensitive issue', () => {
    expect(redactFindingSummary({ vcode: 'V-SEC-03', issue_ref: 5, summary: 'leak' }, lookup)).toBe(SECURITY_WITHHELD);
    expect(redactFindingSummary({ vcode: 'V-DRY-02', issue_ref: 4, summary: 'dup' }, lookup)).toBe(SECURITY_WITHHELD);
  });
  test('keeps a clean finding and any finding when text is included', () => {
    expect(redactFindingSummary({ vcode: 'V-DRY-02', issue_ref: 5, summary: 'dup' }, lookup)).toBe('dup');
    expect(redactFindingSummary({ vcode: 'V-SEC-03', issue_ref: 5, summary: 'leak' }, null)).toBe('leak');
  });
});
