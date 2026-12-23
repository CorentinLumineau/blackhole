import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import {
  checkDeferredReconciliation,
  findUnreconciledDeferrals,
  runChecks,
  runCli,
  type LedgerFinding,
  type QueueIssues,
} from './checks/deferred-reconciliation.check.ts';

// Issue #809 / #2263 — deferred-reconciliation.check.ts (V-DEFER-01): surfaces
// `findings-ledger.json` `deferred` rows whose `deferred_to_issue` target has closed on the
// forge (per `queue.json`, already forge-synced) with no recorded `reconciled_at`.
// Per owner ruling BR-2263 (#2263), an unreconciled `deferred` BLOCK finding pointing to a
// merged/closed issue in `queue.json` fails (`ok: false`); non-BLOCK and untracked deferrals
// stay advisory (`ok: true`, with detail).

const baseFinding = (overrides: Partial<LedgerFinding>): LedgerFinding => ({
  id: 'F-00001',
  vcode: 'V-DRY-01',
  severity: 'WARN',
  status: 'deferred',
  deferred_to_issue: 305,
  ...overrides,
});

describe('findUnreconciledDeferrals (pure, in-memory)', () => {
  test('a deferred finding whose target is still open in queueIssues is NOT flagged', () => {
    const findings = [baseFinding({ deferred_to_issue: 305 })];
    const queueIssues: QueueIssues = { '305': { status: 'ready' } };
    expect(findUnreconciledDeferrals(findings, queueIssues)).toEqual([]);
  });

  test('a deferred finding whose target is merged in queueIssues IS flagged', () => {
    const findings = [baseFinding({ id: 'F-00002', deferred_to_issue: 305 })];
    const queueIssues: QueueIssues = { '305': { status: 'merged' } };
    const warnings = findUnreconciledDeferrals(findings, queueIssues);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('F-00002');
    expect(warnings[0]).toContain('305');
  });

  test('a deferred finding whose target is closed in queueIssues IS flagged', () => {
    const findings = [baseFinding({ id: 'F-00003', deferred_to_issue: 545 })];
    const queueIssues: QueueIssues = { '545': { status: 'closed' } };
    const warnings = findUnreconciledDeferrals(findings, queueIssues);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('F-00003');
    expect(warnings[0]).toContain('545');
  });

  test('a deferred finding whose target is absent from queueIssues is flagged as untracked', () => {
    const findings = [baseFinding({ id: 'F-00004', deferred_to_issue: 624 })];
    const queueIssues: QueueIssues = {};
    const warnings = findUnreconciledDeferrals(findings, queueIssues);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('F-00004');
    expect(warnings[0]).toContain('624');
    expect(warnings[0]).toContain('untracked');
  });

  test('a deferred finding already carrying reconciled_at is NOT flagged even if target closed', () => {
    const findings = [baseFinding({ id: 'F-00005', deferred_to_issue: 305, reconciled_at: '2026-08-01T00:00:00.000Z' })];
    const queueIssues: QueueIssues = { '305': { status: 'merged' } };
    expect(findUnreconciledDeferrals(findings, queueIssues)).toEqual([]);
  });

  test('a non-deferred (open) finding is never flagged, even naming a target that is closed', () => {
    const findings = [baseFinding({ id: 'F-00006', status: 'open', deferred_to_issue: 305 })];
    const queueIssues: QueueIssues = { '305': { status: 'merged' } };
    expect(findUnreconciledDeferrals(findings, queueIssues)).toEqual([]);
  });

  test('a deferred finding with no deferred_to_issue is never flagged', () => {
    const findings = [baseFinding({ id: 'F-00007', deferred_to_issue: null })];
    const queueIssues: QueueIssues = {};
    expect(findUnreconciledDeferrals(findings, queueIssues)).toEqual([]);
  });

  // Direct AC3 requirement: the fixture pair above (open target not flagged / closed target
  // flagged) is not vacuously true — a stub `() => []` would pass the "not flagged" cases but
  // fail this one.
  test('is not vacuously true — a stub returning [] unconditionally would fail this assertion', () => {
    const findings = [baseFinding({ id: 'F-00008', deferred_to_issue: 545 })];
    const queueIssues: QueueIssues = { '545': { status: 'closed' } };
    expect(findUnreconciledDeferrals(findings, queueIssues).length).toBeGreaterThan(0);
  });
});

const writeFixture = (dir: string, findings: LedgerFinding[], issues: QueueIssues) => {
  const ledgerFile = path.join(dir, 'findings-ledger.json');
  const queueFile = path.join(dir, 'queue.json');
  fs.writeFileSync(ledgerFile, JSON.stringify({ refreshed_at: '2026-08-01T00:00:00.000Z', next_id: findings.length + 1, findings }));
  fs.writeFileSync(queueFile, JSON.stringify({ refreshed_at: '2026-08-01T00:00:00.000Z', issues }));
  return { ledgerFile, queueFile };
};

describe('checkDeferredReconciliation / runChecks (BLOCK on closed-target BLOCK, advisory otherwise)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('clean fixture: single V-DEFER-01 result, ok: true, no detail', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(dir, [baseFinding({ deferred_to_issue: 305 })], { '305': { status: 'ready' } });
    expect(checkDeferredReconciliation(ledgerFile, queueFile)).toEqual([{ id: 'V-DEFER-01', ok: true }]);
  });

  test('non-BLOCK (WARN) finding on merged target: advisory (ok: true), with detail', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(dir, [baseFinding({ severity: 'WARN', deferred_to_issue: 305 })], {
      '305': { status: 'merged' },
    });
    const results = checkDeferredReconciliation(ledgerFile, queueFile);
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('V-DEFER-01');
    expect(results[0].ok).toBe(true);
    expect(results[0].detail).toBeDefined();
  });

  test('non-BLOCK (INFO or omitted severity) finding on closed target: advisory (ok: true), with detail', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [
        baseFinding({ id: 'F-00010', severity: 'INFO', deferred_to_issue: 305 }),
        baseFinding({ id: 'F-00011', severity: undefined, deferred_to_issue: 306 }),
      ],
      { '305': { status: 'closed' }, '306': { status: 'merged' } },
    );
    const results = checkDeferredReconciliation(ledgerFile, queueFile);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(true);
    expect(results[0].detail).toContain('F-00010');
    expect(results[0].detail).toContain('F-00011');
  });

  test('BLOCK finding on untracked target (absent from queue.json): stays advisory (ok: true), with detail', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [baseFinding({ id: 'F-00012', severity: 'BLOCK', deferred_to_issue: 624 })],
      {},
    );
    const results = checkDeferredReconciliation(ledgerFile, queueFile);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(true);
    expect(results[0].detail).toContain('F-00012');
    expect(results[0].detail).toContain('untracked');
  });

  test('BLOCK finding on merged target: fails (ok: false) with detail', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [baseFinding({ id: 'F-00020', vcode: 'V-SEC-01', severity: 'BLOCK', deferred_to_issue: 305 })],
      { '305': { status: 'merged' } },
    );
    const results = checkDeferredReconciliation(ledgerFile, queueFile);
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('V-DEFER-01');
    expect(results[0].ok).toBe(false);
    expect(results[0].detail).toContain('F-00020');
    expect(results[0].detail).toContain('305');
  });

  test('BLOCK finding on closed target: fails (ok: false) with detail', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [baseFinding({ id: 'F-00021', vcode: 'V-INT-01', severity: 'BLOCK', deferred_to_issue: 545 })],
      { '545': { status: 'closed' } },
    );
    const results = checkDeferredReconciliation(ledgerFile, queueFile);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].detail).toContain('F-00021');
    expect(results[0].detail).toContain('545');
  });

  test('mixed fixture (WARN + BLOCK on closed targets): fails (ok: false) and includes both in detail', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [
        baseFinding({ id: 'F-00024', vcode: 'V-DRY-01', severity: 'WARN', deferred_to_issue: 305 }),
        baseFinding({ id: 'F-00025', vcode: 'V-SEC-01', severity: 'BLOCK', deferred_to_issue: 545 }),
      ],
      { '305': { status: 'merged' }, '545': { status: 'closed' } },
    );
    const results = checkDeferredReconciliation(ledgerFile, queueFile);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].detail).toContain('F-00024');
    expect(results[0].detail).toContain('F-00025');
  });

  test('legacy BLOCK-equivalent severity (CRITICAL / HIGH) on closed target fails (ok: false)', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [baseFinding({ id: 'F-00026', vcode: 'V-SEC-01', severity: 'CRITICAL', deferred_to_issue: 545 })],
      { '545': { status: 'closed' } },
    );
    const results = checkDeferredReconciliation(ledgerFile, queueFile);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].detail).toContain('F-00026');
  });

  test('BLOCK finding already reconciled or targeting an open issue passes (ok: true)', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [
        baseFinding({ id: 'F-00022', severity: 'BLOCK', deferred_to_issue: 305, reconciled_at: '2026-08-01T00:00:00.000Z' }),
        baseFinding({ id: 'F-00023', severity: 'BLOCK', deferred_to_issue: 306 }),
      ],
      { '305': { status: 'merged' }, '306': { status: 'in-flight' } },
    );
    expect(checkDeferredReconciliation(ledgerFile, queueFile)).toEqual([{ id: 'V-DEFER-01', ok: true }]);
  });

  test('missing ledger file is SKIPped — ok: true, never crashes', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const queueFile = path.join(dir, 'queue.json');
    fs.writeFileSync(queueFile, JSON.stringify({ issues: {} }));
    expect(checkDeferredReconciliation(path.join(dir, 'missing-ledger.json'), queueFile)).toEqual([{ id: 'V-DEFER-01', ok: true }]);
  });

  test('missing queue file is SKIPped — ok: true, never crashes', () => {
    const dir = makeTempDir('deferred-reconciliation-');
    tempDirs.push(dir);
    const ledgerFile = path.join(dir, 'findings-ledger.json');
    fs.writeFileSync(ledgerFile, JSON.stringify({ findings: [] }));
    expect(checkDeferredReconciliation(ledgerFile, path.join(dir, 'missing-queue.json'))).toEqual([{ id: 'V-DEFER-01', ok: true }]);
  });

  test('runChecks() against a worktree with no .blackhole/ directory SKIPs — ok: true', () => {
    const results = runChecks();
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('V-DEFER-01');
    expect(results[0].ok).toBe(true);
  });
});

describe('deferred-reconciliation.check.ts standalone CLI', () => {
  const tempDirs: string[] = [];
  const cliPath = path.join(import.meta.dirname, 'checks', 'deferred-reconciliation.check.ts');

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const runCli = (args: string[]) =>
    Bun.spawnSync(['bun', 'run', cliPath, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
    });

  test('exits 0 with ok: true JSON on clean fixture', () => {
    const dir = makeTempDir('deferred-reconciliation-cli-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(dir, [baseFinding({ severity: 'BLOCK', deferred_to_issue: 305 })], {
      '305': { status: 'ready' },
    });
    const proc = runCli(['--ledger', ledgerFile, '--queue', queueFile]);
    expect(proc.exitCode).toBe(0);
    expect(JSON.parse(proc.stdout.toString())).toEqual({ id: 'V-DEFER-01', ok: true });
  });

  test('exits 0 with ok: true and advisory detail on WARN closed target and BLOCK untracked target', () => {
    const dir = makeTempDir('deferred-reconciliation-cli-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [
        baseFinding({ id: 'F-00030', severity: 'WARN', deferred_to_issue: 305 }),
        baseFinding({ id: 'F-00031', severity: 'BLOCK', deferred_to_issue: 999 }),
      ],
      { '305': { status: 'closed' } },
    );
    const proc = runCli(['--ledger', ledgerFile, '--queue', queueFile]);
    expect(proc.exitCode).toBe(0);
    const parsed = JSON.parse(proc.stdout.toString());
    expect(parsed.id).toBe('V-DEFER-01');
    expect(parsed.ok).toBe(true);
    expect(parsed.detail).toContain('F-00030');
    expect(parsed.detail).toContain('F-00031');
  });

  test('exits 1 with ok: false JSON on unreconciled BLOCK deferral to merged/closed issue', () => {
    const dir = makeTempDir('deferred-reconciliation-cli-');
    tempDirs.push(dir);
    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [baseFinding({ id: 'F-00040', vcode: 'V-SEC-01', severity: 'BLOCK', deferred_to_issue: 305 })],
      { '305': { status: 'merged' } },
    );
    const proc = runCli(['--ledger', ledgerFile, '--queue', queueFile]);
    expect(proc.exitCode).toBe(1);
    const parsed = JSON.parse(proc.stdout.toString());
    expect(parsed.id).toBe('V-DEFER-01');
    expect(parsed.ok).toBe(false);
    expect(parsed.detail).toContain('F-00040');
  });

  test('exits 2 on unknown flag, positional/short arg, empty or missing flag value, missing input, or invalid JSON', () => {
    const dir = makeTempDir('deferred-reconciliation-cli-');
    tempDirs.push(dir);
    expect(runCli(['--bogus', 'value']).exitCode).toBe(2);
    expect(runCli(['positional.json']).exitCode).toBe(2);
    expect(runCli(['-h']).exitCode).toBe(2);
    expect(runCli(['--ledger']).exitCode).toBe(2);
    expect(runCli(['--ledger', '']).exitCode).toBe(2);
    expect(runCli(['--queue', '   ']).exitCode).toBe(2);

    const { ledgerFile, queueFile } = writeFixture(
      dir,
      [baseFinding({ id: 'F-00041', severity: 'BLOCK', deferred_to_issue: 305 })],
      { '305': { status: 'merged' } },
    );

    const missingLedger = runCli(['--ledger', path.join(dir, 'nope.json'), '--queue', queueFile]);
    expect(missingLedger.exitCode).toBe(2);
    expect(missingLedger.stderr.toString()).toContain('not found');

    const missingQueue = runCli(['--ledger', ledgerFile, '--queue', path.join(dir, 'nope-queue.json')]);
    expect(missingQueue.exitCode).toBe(2);
    expect(missingQueue.stderr.toString()).toContain('not found');

    // Passing only one of --ledger / --queue must fail loudly instead of silently skipping or pairing with a default file.
    const halfSpecified = runCli(['--ledger', ledgerFile]);
    expect(halfSpecified.exitCode).toBe(2);
    expect(halfSpecified.stderr.toString()).toContain('together');

    const badJson = path.join(dir, 'bad.json');
    fs.writeFileSync(badJson, '{not-json');
    const badProc = runCli(['--ledger', badJson, '--queue', queueFile]);
    expect(badProc.exitCode).toBe(2);
    expect(badProc.stderr.toString()).toContain('bad.json');
    expect(badProc.stderr.toString()).not.toContain('not found');
  });
});

describe('runCli (in process)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const files = (finding: LedgerFinding, status: string): { ledger: string; queue: string } => {
    const dir = makeTempDir('bh-deferred-cli');
    dirs.push(dir);
    const ledger = path.join(dir, 'ledger.json');
    const queue = path.join(dir, 'queue.json');
    fs.writeFileSync(ledger, JSON.stringify({ findings: [finding] }));
    fs.writeFileSync(queue, JSON.stringify({ issues: { '305': { status } } }));
    return { ledger, queue };
  };

  test('exits 0 with the advisory detail, 1 for an unreconciled BLOCK', () => {
    const warn = files(baseFinding({}), 'merged');
    const advisory = runCli(['--ledger', warn.ledger, '--queue', warn.queue]);
    expect(advisory.exitCode).toBe(0);
    expect(JSON.parse(advisory.stdout!)).toEqual({
      id: 'V-DEFER-01',
      ok: true,
      detail: 'F-00001 (V-DRY-01) deferred to #305 — target closed (status: merged), unreconciled',
    });

    const block = files(baseFinding({ severity: 'BLOCK' }), 'closed');
    const failing = runCli(['--ledger', block.ledger, '--queue', block.queue]);
    expect(failing.exitCode).toBe(1);
    expect(JSON.parse(failing.stdout!).ok).toBe(false);
  });

  test('omits the detail when nothing is unreconciled', () => {
    const open = files(baseFinding({}), 'ready');
    expect(runCli(['--ledger', open.ledger, '--queue', open.queue]).stdout).toBe('{"id":"V-DEFER-01","ok":true}');
  });

  test.each([
    [['stray'], 'unexpected argument(s): stray'],
    [['--nope'], 'unknown flag(s): --nope'],
    [['--ledger', ' ', '--queue', 'q'], '--ledger requires a non-empty path value'],
    [['--ledger', 'l', '--queue'], '--queue requires a non-empty path value'],
    [['--ledger', 'l'], '--ledger and --queue must be provided together'],
  ])('refuses %j with exit 2 and usage', (argv, message) => {
    const res = runCli(argv);
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toStartWith(`deferred-reconciliation: ${message}\nUsage: `);
  });

  test('exits 2 when an explicit file is missing or not JSON', () => {
    const { ledger, queue } = files(baseFinding({}), 'ready');
    const gone = `${ledger}.gone`;
    expect(runCli(['--ledger', gone, '--queue', queue]).stderr).toBe(`deferred-reconciliation: ledger file not found: ${gone}`);
    expect(runCli(['--ledger', ledger, '--queue', gone]).stderr).toBe(`deferred-reconciliation: queue file not found: ${gone}`);
    fs.writeFileSync(queue, '{');
    const res = runCli(['--ledger', ledger, '--queue', queue]);
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain(queue);
  });
});
