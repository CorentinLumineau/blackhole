import { describe, expect, test } from 'bun:test';
import {
  KNOWN_VCODE_PARITY_DIVERGENCES,
  checkVcodeParityContract,
  checkVcodeParitySeverity,
  checkVcodeParityStaleness,
  findSnapshotStaleness,
  findVcodeParityMismatches,
  mapMercureSeverityToBlackholeAction,
  runChecks,
} from './checks/vcode-parity.check.ts';
import { computeSemanticHash } from './lib/vcode-parity.ts';

describe('mapMercureSeverityToBlackholeAction', () => {
  test('CRITICAL and HIGH collapse to BLOCK', () => {
    expect(mapMercureSeverityToBlackholeAction('CRITICAL')).toBe('BLOCK');
    expect(mapMercureSeverityToBlackholeAction('HIGH')).toBe('BLOCK');
  });

  test('MEDIUM and LOW collapse to WARN (blackhole has no INFO tier)', () => {
    expect(mapMercureSeverityToBlackholeAction('MEDIUM')).toBe('WARN');
    expect(mapMercureSeverityToBlackholeAction('LOW')).toBe('WARN');
  });

  test('an inherited Object.prototype key falls back to WARN', () => {
    expect(mapMercureSeverityToBlackholeAction('toString')).toBe('WARN');
  });
});

describe('findVcodeParityMismatches', () => {
  test('a shared, non-allowlisted id with mercure HIGH vs blackhole WARN is reported', () => {
    const mercureMap = new Map([['V-FAKE-01', 'HIGH']]);
    const blackholeSevMap = new Map([['V-FAKE-01', 'WARN']]);
    const mismatches = findVcodeParityMismatches(mercureMap, blackholeSevMap, []);
    expect(mismatches).toEqual([{ code: 'V-FAKE-01', mercureSeverity: 'HIGH', mappedAction: 'BLOCK', blackholeAction: 'WARN' }]);
  });

  test('the same pair with the id present in the allowlist is not reported', () => {
    const mercureMap = new Map([['V-FAKE-01', 'HIGH']]);
    const blackholeSevMap = new Map([['V-FAKE-01', 'WARN']]);
    const mismatches = findVcodeParityMismatches(mercureMap, blackholeSevMap, [{ code: 'V-FAKE-01', reason: 'documented divergence' }]);
    expect(mismatches).toEqual([]);
  });

  test('a shared id with mercure LOW vs blackhole WARN is never reported, even with an empty allowlist', () => {
    const mercureMap = new Map([['V-FAKE-02', 'LOW']]);
    const blackholeSevMap = new Map([['V-FAKE-02', 'WARN']]);
    expect(findVcodeParityMismatches(mercureMap, blackholeSevMap, [])).toEqual([]);
  });

  test('an id that is not shared (present in only one map) is never reported', () => {
    const mercureMap = new Map([['V-FAKE-03', 'HIGH']]);
    const blackholeSevMap = new Map([['V-OTHER-01', 'WARN']]);
    expect(findVcodeParityMismatches(mercureMap, blackholeSevMap, [])).toEqual([]);
  });
});

describe('findSnapshotStaleness', () => {
  const now = new Date('2026-09-07T00:00:00.000Z');

  test('a syncedAt more than thresholdDays before now is stale', () => {
    const syncedAt = new Date('2026-06-01T00:00:00.000Z').toISOString();
    expect(findSnapshotStaleness(syncedAt, 90, now)).toBe(true);
  });

  test('a syncedAt less than thresholdDays before now is not stale', () => {
    const syncedAt = new Date('2026-08-20T00:00:00.000Z').toISOString();
    expect(findSnapshotStaleness(syncedAt, 90, now)).toBe(false);
  });

  test('a syncedAt exactly thresholdDays before now (boundary-equal) is not stale', () => {
    const syncedAt = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
    expect(findSnapshotStaleness(syncedAt, 90, now)).toBe(false);
  });
});

describe('KNOWN_VCODE_PARITY_DIVERGENCES', () => {
  test('holds all 13 documented divergences with kind, reason, and ADR reference', () => {
    expect(KNOWN_VCODE_PARITY_DIVERGENCES.map((d) => d.code).sort()).toEqual([
      'V-ADA-05',
      'V-BRANCH-03',
      'V-DOC-GOV-01',
      'V-DRY-03',
      'V-INT-04',
      'V-KISS-02',
      'V-PARETO-02',
      'V-PARETO-03',
      'V-SEC-08',
      'V-TEST-05',
      'V-UX-04',
      'V-UX-05',
      'V-YAGNI-02',
    ]);
    for (const d of KNOWN_VCODE_PARITY_DIVERGENCES) {
      expect(['severity', 'semantic', 'collision']).toContain(d.kind);
      expect(d.reason).toBeTruthy();
      expect(d.adr).toBeTruthy();
    }
  });
});

describe('blocking local-contract (V-MPARITY-01) vs advisory staleness (V-MPARITY-02)', () => {
  test('checkVcodeParitySeverity fails (ok:false) on undocumented severity mismatch', () => {
    const mercureMap = new Map([['V-FAKE-01', 'HIGH']]);
    const blackholeSevMap = new Map([['V-FAKE-01', 'WARN']]);
    const result = checkVcodeParitySeverity(mercureMap, blackholeSevMap, []);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('V-FAKE-01');
  });

  test('checkVcodeParityContract fails (ok:false) when a shared V-code meaning drifts locally', () => {
    const mercureCodes = {
      'V-DRY-01': {
        severity: 'HIGH',
        description: 'Significant code duplication (>10 lines identical)',
        summary: 'Significant code duplication (>10 lines identical)',
        semantic_hash: computeSemanticHash('Significant code duplication (>10 lines identical)'),
        local_semantic_hash: computeSemanticHash('No >10-line duplication'),
      },
    };
    const blackholeMap = new Map([
      ['V-DRY-01', { severity: 'BLOCK', rule: 'No unused local variables in helper modules' }],
    ]);
    const result = checkVcodeParityContract(mercureCodes, blackholeMap, []);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('V-DRY-01 [semantic]');
    expect(result.detail).toContain('No unused local variables');
    expect(result.detail).toContain('Significant code duplication');
  });

  test('checkVcodeParityContract fails (ok:false) when a newly added V-code collides with a sibling ID', () => {
    const mercureCodes = {
      'V-SEC-05': {
        severity: 'MEDIUM',
        description: 'Security misconfiguration — missing headers, unsafe eval, insecure defaults',
        summary: 'Security misconfiguration - missing headers, unsafe eval, insecure defaults',
        semantic_hash: computeSemanticHash('Security misconfiguration - missing headers, unsafe eval, insecure defaults'),
      },
    };
    const blackholeMap = new Map([
      ['V-SEC-05', { severity: 'WARN', rule: 'Commit message missing issue number prefix' }],
    ]);
    const result = checkVcodeParityContract(mercureCodes, blackholeMap, []);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('V-SEC-05 [collision]');
    expect(result.detail).toContain('pick a fresh ID');
  });

  test('checkVcodeParityContract passes when adopting a sibling-only V-code with aligned meaning and severity', () => {
    const mercureCodes = {
      'V-SEC-05': {
        severity: 'MEDIUM',
        description: 'Security misconfiguration — missing headers, unsafe eval, insecure defaults',
        summary: 'Security misconfiguration - missing headers, unsafe eval, insecure defaults',
        semantic_hash: computeSemanticHash('Security misconfiguration - missing headers, unsafe eval, insecure defaults'),
      },
    };
    const blackholeMap = new Map([
      ['V-SEC-05', { severity: 'WARN', rule: 'Security misconfiguration — missing headers, unsafe eval, insecure defaults' }],
    ]);
    const result = checkVcodeParityContract(mercureCodes, blackholeMap, []);
    expect(result).toEqual({ id: 'V-MPARITY-01', ok: true });
  });

  test('checkVcodeParityContract suppresses documented divergence entries by kind', () => {
    const mercureCodes = {
      'V-KISS-02': {
        severity: 'MEDIUM',
        description: 'Over-engineered abstraction for simple problem',
        summary: 'Over-engineered abstraction for simple problem',
        semantic_hash: computeSemanticHash('Over-engineered abstraction for simple problem'),
      },
    };
    const blackholeMap = new Map([
      ['V-KISS-02', { severity: 'WARN', rule: 'Deep nesting (>4 levels) in changed functions' }],
    ]);
    const result = checkVcodeParityContract(mercureCodes, blackholeMap, KNOWN_VCODE_PARITY_DIVERGENCES);
    expect(result).toEqual({ id: 'V-MPARITY-01', ok: true });
  });

  test('checkVcodeParityStaleness stays advisory (ok:true) even when snapshot is stale', () => {
    const now = new Date('2026-09-07T00:00:00.000Z');
    const staleSyncedAt = new Date('2026-06-01T00:00:00.000Z').toISOString();
    const result = checkVcodeParityStaleness(staleSyncedAt, now);
    expect(result.ok).toBe(true);
    expect(result.detail).toContain('synced_at');
  });
});

describe('runChecks — real repo state', () => {
  test('V-MPARITY-01 and V-MPARITY-02 both pass cleanly on the committed snapshot', () => {
    const results = runChecks();
    expect(results).toHaveLength(2);
    const byId = new Map(results.map((r) => [r.id, r]));
    expect(byId.get('V-MPARITY-01')).toEqual({ id: 'V-MPARITY-01', ok: true });
    expect(byId.get('V-MPARITY-02')).toEqual({ id: 'V-MPARITY-02', ok: true });
  });
});
