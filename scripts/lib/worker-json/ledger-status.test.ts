import { describe, expect, test } from 'bun:test';
import {
  isLegacyStatus,
  isLegacyVerificationMode,
  LEDGER_STATUSES,
  LEGACY_STATUS_ALIASES,
  LEGACY_VERIFICATION_MODE_ALIASES,
  normalizeStatus,
  normalizeVerificationMode,
  OUTCOME_STATUSES,
  VERIFICATION_MODES,
} from './constants.ts';

describe('ledger status SSOT', () => {
  test('outcome statuses and alias targets are members of the closed set', () => {
    expect(OUTCOME_STATUSES.every((s) => LEDGER_STATUSES.includes(s))).toBe(true);
    expect(Object.values(LEGACY_STATUS_ALIASES).every((v) => LEDGER_STATUSES.includes(v))).toBe(true);
    expect(LEDGER_STATUSES).toHaveLength(7);
  });

  test('normalizeStatus rewrites legacy values only', () => {
    expect(normalizeStatus('archived')).toBe('resolved');
    expect(normalizeStatus('superseded')).toBe('resolved');
    expect(normalizeStatus('accepted')).toBe('intentional');
    expect(normalizeStatus('noted')).toBe('not-worth');
    expect(normalizeStatus('deferred_to_issue')).toBe('deferred');
    expect(normalizeStatus('open')).toBe('open');
    expect(isLegacyStatus('toString')).toBe(false);
    expect(isLegacyStatus('fixed')).toBe(true);
    expect(isLegacyStatus('superseded')).toBe(true);
    expect(isLegacyStatus('accepted')).toBe(true);
    expect(isLegacyStatus('noted')).toBe(true);
    expect(isLegacyStatus('deferred_to_issue')).toBe(true);
  });
});

describe('verification_mode legacy aliases', () => {
  test('alias targets are members of VERIFICATION_MODES', () => {
    expect(Object.values(LEGACY_VERIFICATION_MODE_ALIASES).every((v) => VERIFICATION_MODES.includes(v))).toBe(true);
  });

  test('normalizeVerificationMode rewrites read/static to reasoned and leaves others untouched', () => {
    expect(normalizeVerificationMode('read')).toBe('reasoned');
    expect(normalizeVerificationMode('static')).toBe('reasoned');
    expect(normalizeVerificationMode('executed')).toBe('executed');
    expect(normalizeVerificationMode('reasoned')).toBe('reasoned');
    expect(normalizeVerificationMode('guessed')).toBe('guessed');
    expect(isLegacyVerificationMode('read')).toBe(true);
    expect(isLegacyVerificationMode('static')).toBe(true);
    expect(isLegacyVerificationMode('reasoned')).toBe(false);
    expect(isLegacyVerificationMode('toString')).toBe(false);
    expect(isLegacyVerificationMode(null)).toBe(false);
  });
});
