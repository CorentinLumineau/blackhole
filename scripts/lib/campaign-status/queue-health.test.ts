import { describe, expect, test } from 'bun:test';
import * as dashboard from './dashboard.ts';
import { computeQueueHealth, sortOpenFindings } from './queue-health.ts';
import type { LedgerFinding } from './types.ts';

describe('sortOpenFindings', () => {
  test('filters to open findings without mutating the input array', () => {
    const findings: LedgerFinding[] = [
      { id: 'F-1', vcode: 'V-X', severity: 'WARN', status: 'open', summary: 'open warn' },
      { id: 'F-2', vcode: 'V-X', severity: 'BLOCK', status: 'resolved', summary: 'resolved block' },
      { id: 'F-3', vcode: 'V-X', severity: 'BLOCK', status: 'deferred', summary: 'deferred block' },
      { id: 'F-4', vcode: 'V-X', severity: 'BLOCK', status: 'open', summary: 'open block' },
    ];
    const snapshot = [...findings];
    const sorted = sortOpenFindings(findings);
    expect(sorted.map((f) => f.id)).toEqual(['F-4', 'F-1']);
    expect(findings).toEqual(snapshot);
  });

  test('orders by severity rank (BLOCK > WARN > INFO/NOTE > unknown) then recency', () => {
    const findings: LedgerFinding[] = [
      { id: 'F-unknown', vcode: 'V-X', severity: 'ODD', status: 'open', summary: 'unknown', last_seen_at: '2026-09-01T00:00:00.000Z' },
      { id: 'F-note', vcode: 'V-X', severity: 'NOTE', status: 'open', summary: 'note', created_at: '2026-05-01T00:00:00.000Z' },
      { id: 'F-info', vcode: 'V-X', severity: 'INFO', status: 'open', summary: 'info', last_seen_at: '2026-06-01T00:00:00.000Z' },
      { id: 'F-warn-invalid', vcode: 'V-X', severity: 'WARN', status: 'open', summary: 'bad date', last_seen_at: 'not-a-date' },
      { id: 'F-warn-created', vcode: 'V-X', severity: 'WARN', status: 'open', summary: 'created', created_at: '2026-03-01T00:00:00.000Z' },
      { id: 'F-warn-seen', vcode: 'V-X', severity: 'WARN', status: 'open', summary: 'seen', created_at: '2026-01-01T00:00:00.000Z', last_seen_at: '2026-04-01T00:00:00.000Z' },
      { id: 'F-block-old', vcode: 'V-X', severity: 'BLOCK', status: 'open', summary: 'old block', created_at: '2026-01-01T00:00:00.000Z' },
      { id: 'F-block-new', vcode: 'V-X', severity: 'BLOCK', status: 'open', summary: 'new block', last_seen_at: '2026-02-01T00:00:00.000Z' },
    ];
    expect(sortOpenFindings(findings).map((f) => f.id)).toEqual([
      'F-block-new',
      'F-block-old',
      'F-warn-seen',
      'F-warn-created',
      'F-warn-invalid',
      'F-info',
      'F-note',
      'F-unknown',
    ]);
  });
});

describe('computeQueueHealth', () => {
  test('returns degraded whenever forge is unavailable', () => {
    expect(computeQueueHealth({ forgeOk: false, blockedCount: 0, inFlightCount: 0 })).toBe('degraded');
    expect(computeQueueHealth({ forgeOk: false, blockedCount: 3, inFlightCount: 2 })).toBe('degraded');
  });

  test('returns stalled when forge is ok, blocked > 0, and nothing is in flight', () => {
    expect(computeQueueHealth({ forgeOk: true, blockedCount: 1, inFlightCount: 0 })).toBe('stalled');
  });

  test('returns healthy when in-flight > 0 or nothing is blocked', () => {
    expect(computeQueueHealth({ forgeOk: true, blockedCount: 1, inFlightCount: 1 })).toBe('healthy');
    expect(computeQueueHealth({ forgeOk: true, blockedCount: 0, inFlightCount: 0 })).toBe('healthy');
    expect(computeQueueHealth({ forgeOk: true, blockedCount: 0, inFlightCount: 2 })).toBe('healthy');
  });
});

describe('dashboard.ts re-exports queue-health helpers', () => {
  test('keeps public exports identical for existing callers', () => {
    expect(dashboard.sortOpenFindings).toBe(sortOpenFindings);
    expect(dashboard.computeQueueHealth).toBe(computeQueueHealth);
  });
});
