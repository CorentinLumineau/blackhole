import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import * as githubRest from '../forge-adapter/github-rest.ts';
import {
  fetchUntrackedIssue,
  installTriagedLedger,
  reconcileLedgerFromQueue,
  reconcileOpenFindings,
} from './reconcile.ts';
import type { LedgerFinding, QueueIssues } from './classify.ts';
import * as facade from '../../triage-deferred-findings.ts';

const finding = (overrides: Partial<LedgerFinding> = {}): LedgerFinding => ({
  id: 'F-00010',
  vcode: 'V-TEST-01',
  file: 'scripts/sample.ts',
  status: 'open',
  ...overrides,
});

describe('triage-deferred/reconcile', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  test('reconcileOpenFindings parks stale open rows, restores live targets, and resolves merged targets', () => {
    const now = '2026-04-02T00:00:00.000Z';
    const queue: QueueIssues = {
      '100': { status: 'closed', title: 'Done' },
      '200': { status: 'ready', title: 'Reopened target' },
      '300': { status: 'merged', title: 'Merged target' },
    };
    const rows = [
      finding({ id: 'F-00001', status: 'open', issue_ref: 100 }),
      finding({ id: 'F-00002', status: 'open', deferred_to_issue: 200, reconciled_at: '2026-03-01T00:00:00Z', reconciliation_rule: 'manual-triage' }),
      finding({ id: 'F-00003', status: 'open', deferred_to_issue: 300, reconciled_at: '2026-03-01T00:00:00Z', reconciliation_rule: 'manual-triage' }),
    ];

    const res = reconcileOpenFindings(rows, queue, now);
    expect(res.summary).toEqual({ examined: 3, resolved: 1, manualTriage: 1, restored: 1 });
    expect(res.findings[0].reconciliation_rule).toBe('manual-triage');
    expect(res.findings[1].status).toBe('deferred');
    expect(res.findings[1].reconciled_at).toBeUndefined();
    expect(res.findings[2].status).toBe('resolved');
    expect(res.findings[2].reconciliation_rule).toBe('merged-deferral-target');
  });

  test('reconcileLedgerFromQueue reconciles deferred and open rows offline without aborting on untracked', () => {
    const now = '2026-04-02T00:00:00.000Z';
    const queue: QueueIssues = {
      '10': { status: 'merged', title: 'Landed' },
      '11': { status: 'closed', title: 'Wontfix' },
      '20': { status: 'closed', title: 'Origin closed' },
    };
    const rows = [
      finding({ id: 'F-00001', status: 'deferred', deferred_to_issue: 10 }),
      finding({ id: 'F-00002', status: 'deferred', deferred_to_issue: 11 }),
      finding({ id: 'F-00003', status: 'deferred', deferred_to_issue: 999 }),
      finding({ id: 'F-00004', status: 'open', issue_ref: 20 }),
    ];

    const res = reconcileLedgerFromQueue(rows, queue, now);
    expect(res.summary).toEqual({
      deferredExamined: 2,
      deferredResolved: 1,
      deferredReopened: 1,
      deferredUntracked: 1,
      openExamined: 1,
      openResolved: 0,
      openManualTriage: 1,
      openRestored: 0,
      changed: 3,
    });
  });

  test('fetchUntrackedIssue returns null when repo is null or viewIssue throws', () => {
    expect(fetchUntrackedIssue(123, null)).toBeNull();
    const viewSpy = spyOn(githubRest, 'viewIssue').mockImplementation(() => {
      throw new Error('rate limited');
    });
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(fetchUntrackedIssue(123, 'owner/repo')).toBeNull();
      expect(errSpy).toHaveBeenCalled();
    } finally {
      viewSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  test('installTriagedLedger archives live ledger before installing updated contents', () => {
    const tmp = makeTempDir('triage-reconcile-');
    dirs.push(tmp);
    const ledgerPath = path.join(tmp, 'findings-ledger.json');
    const archiveDir = path.join(tmp, 'archive');
    fs.writeFileSync(ledgerPath, JSON.stringify({ findings: [finding({ id: 'F-00001' })] }, null, 2));

    const res = installTriagedLedger(ledgerPath, archiveDir, {
      findings: [finding({ id: 'F-00001', status: 'resolved' })],
    });
    expect(res).toEqual({ ok: true });
    expect(fs.readdirSync(archiveDir).length).toBeGreaterThan(0);
    const installed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    expect(installed.findings[0].status).toBe('resolved');
  });

  test('facade re-exports identical reconcile runtime references', () => {
    expect(facade.reconcileOpenFindings).toBe(reconcileOpenFindings);
    expect(facade.reconcileLedgerFromQueue).toBe(reconcileLedgerFromQueue);
    expect(facade.fetchUntrackedIssue).toBe(fetchUntrackedIssue);
    expect(facade.installTriagedLedger).toBe(installTriagedLedger);
  });
});
