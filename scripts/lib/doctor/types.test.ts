import { describe, expect, test } from 'bun:test';
import * as doctorFacade from '../../doctor.ts';
import {
  checkoutSkipNote,
  exitCodeFromChecks,
  formatCheckLine,
  formatDoctorSummary,
  resolveCheckStatus,
  type DoctorCheck,
} from './types.ts';

describe('doctor/types', () => {
  test('resolveCheckStatus honors explicit status before ok boolean', () => {
    expect(resolveCheckStatus({ id: 'A', severity: 'BLOCK', ok: true })).toBe('pass');
    expect(resolveCheckStatus({ id: 'B', severity: 'BLOCK', ok: false })).toBe('fail');
    expect(resolveCheckStatus({ id: 'C', severity: 'WARN', ok: true, status: 'skip' })).toBe('skip');
    expect(resolveCheckStatus({ id: 'D', severity: 'WARN', ok: true, status: 'fail' })).toBe('fail');
  });

  test('exitCodeFromChecks returns 1 only when a BLOCK check fails', () => {
    expect(exitCodeFromChecks([])).toBe(0);
    expect(
      exitCodeFromChecks([
        { id: 'A', severity: 'BLOCK', ok: true },
        { id: 'B', severity: 'WARN', ok: false },
        { id: 'C', severity: 'BLOCK', ok: false, status: 'skip' },
      ]),
    ).toBe(0);
    expect(
      exitCodeFromChecks([
        { id: 'A', severity: 'BLOCK', ok: true },
        { id: 'B', severity: 'BLOCK', ok: false },
      ]),
    ).toBe(1);
  });

  test('formatCheckLine renders status icons and optional detail', () => {
    expect(formatCheckLine({ id: 'D-1', severity: 'BLOCK', ok: true })).toBe('  ✓ D-1');
    expect(formatCheckLine({ id: 'D-2', severity: 'BLOCK', ok: false, detail: 'missing' })).toBe('  ✗ D-2 — missing');
    expect(formatCheckLine({ id: 'D-3', severity: 'WARN', ok: false, detail: 'advisory' })).toBe('  ⚠ D-3 — advisory');
    expect(formatCheckLine({ id: 'D-4', severity: 'WARN', ok: true, status: 'skip', detail: 'n/a' })).toBe('  - D-4 — n/a');
  });

  test('formatDoctorSummary counts block pass/fail, warn fail, and skipped', () => {
    const checks: DoctorCheck[] = [
      { id: 'B1', severity: 'BLOCK', ok: true },
      { id: 'B2', severity: 'BLOCK', ok: false },
      { id: 'W1', severity: 'WARN', ok: true },
      { id: 'W2', severity: 'WARN', ok: false },
      { id: 'S1', severity: 'WARN', ok: true, status: 'skip' },
    ];
    expect(formatDoctorSummary(checks)).toBe('1 BLOCK passed, 1 BLOCK failed, 1 WARN, 1 skipped');
  });

  test('checkoutSkipNote returns null inside checkout and note outside', () => {
    expect(checkoutSkipNote(true)).toBeNull();
    expect(checkoutSkipNote(false)).toContain('D-VERIFY-01, D-AGENTS-01');
  });

  test('scripts/doctor.ts re-exports all runtime symbols from types.ts', () => {
    expect(doctorFacade.resolveCheckStatus).toBe(resolveCheckStatus);
    expect(doctorFacade.exitCodeFromChecks).toBe(exitCodeFromChecks);
    expect(doctorFacade.formatCheckLine).toBe(formatCheckLine);
    expect(doctorFacade.formatDoctorSummary).toBe(formatDoctorSummary);
    expect(doctorFacade.checkoutSkipNote).toBe(checkoutSkipNote);
  });
});
