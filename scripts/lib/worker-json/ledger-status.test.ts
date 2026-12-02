import { describe, expect, test } from 'bun:test';
import {
  isLegacyStatus,
  LEDGER_STATUSES,
  LEGACY_STATUS_ALIASES,
  normalizeStatus,
  OUTCOME_STATUSES,
} from './constants.ts';

describe('ledger status SSOT', () => {
  test('outcome statuses and alias targets are members of the closed set', () => {
    expect(OUTCOME_STATUSES.every((s) => LEDGER_STATUSES.includes(s))).toBe(true);
    expect(Object.values(LEGACY_STATUS_ALIASES).every((v) => LEDGER_STATUSES.includes(v))).toBe(true);
    expect(LEDGER_STATUSES).toHaveLength(7);
  });

  test('normalizeStatus rewrites legacy values only', () => {
    expect(normalizeStatus('archived')).toBe('resolved');
    expect(normalizeStatus('open')).toBe('open');
    expect(isLegacyStatus('toString')).toBe(false);
    expect(isLegacyStatus('fixed')).toBe(true);
  });
});
