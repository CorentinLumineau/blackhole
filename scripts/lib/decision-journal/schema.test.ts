import { describe, expect, test } from 'bun:test';
import { BUNDLED_DOC_CONTRACT, type DecisionRecordSection } from '../doc-contract.ts';
import * as barrel from '../decision-journal.ts';
import {
  ROUTE_KIND,
  checkRecord,
  dateOf,
  isRecord,
  isSecuritySensitive,
  namesSecurityCode,
  num,
  posInts,
  str,
  type DecisionRecord,
} from './schema.ts';
import { DECISION_LOG_RELATIVE } from './impl-log.ts';

const SECTION = BUNDLED_DOC_CONTRACT.decision_record;

const validRecord = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'owner:PD-1',
  kind: 'owner',
  at: '2026-12-01',
  actor: 'owner',
  repo: 'o/r',
  refs: { issues: [1], prs: [] },
  text: 'Approved approach',
  reason: null,
  outcome: null,
  pareto: null,
  source: { store: 'owner-decisions.json', locator: 'decisions[0]' },
  ...patch,
});

describe('decision-journal/schema primitives', () => {
  test('isRecord accepts plain objects and rejects null, primitives, and arrays', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('str')).toBe(false);
  });

  test('str trims non-empty strings and returns null otherwise', () => {
    expect(str('  hello  ')).toBe('hello');
    expect(str('   ')).toBeNull();
    expect(str('')).toBeNull();
    expect(str(42)).toBeNull();
  });

  test('num accepts finite numbers only', () => {
    expect(num(0)).toBe(true);
    expect(num(3.5)).toBe(true);
    expect(num(Number.NaN)).toBe(false);
    expect(num(Number.POSITIVE_INFINITY)).toBe(false);
    expect(num('5')).toBe(false);
  });

  test('posInts filters to positive integers', () => {
    expect(posInts([1, 0, -2, 3.5, '4', 7])).toEqual([1, 7]);
    expect(posInts('not-array')).toEqual([]);
  });

  test('dateOf returns first ISO-like candidate or 1970-01-01 fallback', () => {
    expect(dateOf(null, 'bad', '2026-12-01T10:00:00Z', '2026-11-01')).toBe('2026-12-01T10:00:00Z');
    expect(dateOf(undefined, 'not-a-date')).toBe('1970-01-01');
  });
});

describe('decision-journal/schema security predicates', () => {
  test('namesSecurityCode matches V-SEC-<n> case-insensitively in title or labels', () => {
    expect(namesSecurityCode({ title: 'Patch token check (V-SEC-03)' })).toBe(true);
    expect(namesSecurityCode({ title: 'Lowercase v-sec-12' })).toBe(true);
    expect(namesSecurityCode({ title: 'Plain', labels: ['bug', 'V-SEC-04'] })).toBe(true);
    expect(namesSecurityCode({ title: 'Plain', labels: ['V-QUAL-01', 123] })).toBe(false);
    expect(namesSecurityCode({})).toBe(false);
  });

  test('isSecuritySensitive checks route, issue.route, and V-SEC codes', () => {
    expect(isSecuritySensitive(null, { security_review_required: true })).toBe(true);
    expect(isSecuritySensitive({ route: { security_review_required: true } }, null)).toBe(true);
    expect(isSecuritySensitive({ title: 'Harden auth V-SEC-01' }, { security_review_required: false })).toBe(true);
    expect(isSecuritySensitive({ title: 'Refactor helper', route: { security_review_required: false } }, null)).toBe(false);
    expect(isSecuritySensitive(undefined, undefined)).toBe(false);
  });
});

describe('decision-journal/schema checkRecord', () => {
  test('accepts a valid record', () => {
    expect(checkRecord(validRecord() as DecisionRecord, SECTION)).toEqual([]);
  });

  test('rejects non-objects', () => {
    expect(checkRecord(null, SECTION)).toEqual(['record is not an object']);
    expect(checkRecord([], SECTION)).toEqual(['record is not an object']);
  });

  test.each([
    ['empty string field', { id: '' }, 'id must be a non-empty string'],
    ['non-string reason', { reason: 42 }, 'reason must be a string or null'],
    ['unknown kind', { kind: 'bogus' }, 'kind must be one of'],
    ['invalid date', { at: '2026-99-99' }, 'at must be an ISO date or datetime'],
    ['invalid refs', { refs: { issues: [0], prs: [] } }, 'refs must be {issues: number[], prs: number[]}'],
    ['invalid pareto', { pareto: { gain: 5, effort: 'x', priority: 30 } }, 'pareto must be {gain, effort, priority} or null'],
    ['invalid source', { source: { store: 'x', locator: '' } }, 'source must be {store, locator}'],
    ['invalid outcome for kind', { kind: 'pareto', outcome: 'invalid' }, 'outcome must be one of'],
  ])('rejects %s', (_label, patch, expected) => {
    expect(checkRecord(validRecord(patch), SECTION).join(';')).toContain(expected);
  });

  test('handles optional missing fields and unknown field types', () => {
    const customSection: DecisionRecordSection = {
      ...SECTION,
      fields: [
        { name: 'opt', type: 'string', required: false },
        { name: 'weird', type: 'custom-type', required: true },
      ],
      outcomes: {},
    };
    expect(checkRecord({ weird: 'v' }, customSection)).toEqual(['weird has unknown field type custom-type']);
  });
});

describe('decision-journal barrel re-export parity', () => {
  test('decision-journal.ts re-exports schema and projector constants and functions identically', () => {
    expect(barrel.ROUTE_KIND).toBe(ROUTE_KIND);
    expect(barrel.DECISION_LOG_RELATIVE).toBe(DECISION_LOG_RELATIVE);
    expect(barrel.namesSecurityCode).toBe(namesSecurityCode);
    expect(barrel.isSecuritySensitive).toBe(isSecuritySensitive);
    expect(barrel.checkRecord).toBe(checkRecord);
    expect(typeof barrel.ownerIndex).toBe('function');
    expect(typeof barrel.buildDecisionJournal).toBe('function');
    expect(typeof barrel.filterRecords).toBe('function');
  });
});
