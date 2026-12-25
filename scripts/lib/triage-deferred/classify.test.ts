import { describe, expect, test } from 'bun:test';
import {
  classifyDeferredFinding,
  isClosedQueueStatus,
  isDeferredTriageCandidate,
  isIssueNumber,
  isReconciled,
  manualTriageBatch,
  resolveClosureInfo,
  triageFindings,
  type LedgerFinding,
  type QueueIssues,
} from './classify.ts';
import * as facade from '../../triage-deferred-findings.ts';

const finding = (overrides: Partial<LedgerFinding> = {}): LedgerFinding => ({
  id: 'F-00010',
  vcode: 'V-CONTENTGATE-01',
  file: 'scripts/checks/plan-quality-gate.check.ts',
  status: 'deferred',
  deferred_to_issue: 545,
  ...overrides,
});

describe('triage-deferred/classify', () => {
  test('predicates identify issue numbers, closed statuses, reconciled rows, and triage candidates', () => {
    expect(isIssueNumber(42)).toBe(true);
    expect(isIssueNumber(0)).toBe(false);
    expect(isIssueNumber(1.5)).toBe(false);
    expect(isIssueNumber('42')).toBe(false);

    expect(isClosedQueueStatus('merged')).toBe(true);
    expect(isClosedQueueStatus('closed')).toBe(true);
    expect(isClosedQueueStatus('ready')).toBe(false);
    expect(isClosedQueueStatus(undefined)).toBe(false);

    expect(isReconciled(finding({ reconciled_at: '2026-01-01T00:00:00Z', reconciliation_rule: 'closed-pr-title-match' }))).toBe(true);
    expect(isReconciled(finding({ reconciled_at: '2026-01-01T00:00:00Z', reconciliation_rule: 'manual-triage' }))).toBe(false);
    expect(isReconciled(finding())).toBe(false);

    expect(isDeferredTriageCandidate(finding())).toBe(true);
    expect(isDeferredTriageCandidate(finding({ status: 'open' }))).toBe(false);
    expect(isDeferredTriageCandidate(finding({ deferred_to_issue: null }))).toBe(false);
  });

  test('resolveClosureInfo checks queueIssues first and falls back to fetchUntracked', () => {
    const queue: QueueIssues = { '545': { status: 'merged', title: 'Fix' } };
    expect(resolveClosureInfo(545, queue, () => null)).toEqual({
      kind: 'tracked',
      closed: true,
      merged: true,
      title: 'Fix',
    });
    expect(resolveClosureInfo(999, queue, () => ({ state: 'CLOSED', title: 'T', body: 'B' }))).toEqual({
      kind: 'untracked',
      closed: true,
      title: 'T',
      body: 'B',
    });
    expect(resolveClosureInfo(999, queue, () => null)).toEqual({ kind: 'unreachable' });
  });

  test('classifyDeferredFinding distinguishes title, body, merged-target, reopen, still-open, and unreachable', () => {
    const f = finding();
    expect(classifyDeferredFinding(f, { kind: 'unreachable' })).toEqual({ outcome: 'unreachable' });
    expect(classifyDeferredFinding(f, { kind: 'tracked', closed: false, merged: false })).toEqual({ outcome: 'still-open' });
    expect(classifyDeferredFinding(f, { kind: 'tracked', closed: true, merged: false, title: 'Fix V-CONTENTGATE-01' })).toEqual({
      outcome: 'resolved',
      rule: 'closed-pr-title-match',
    });
    expect(classifyDeferredFinding(f, { kind: 'untracked', closed: true, title: 'Other', body: 'Touches plan-quality-gate.check.ts' })).toEqual({
      outcome: 'resolved',
      rule: 'closed-pr-body-match',
    });
    expect(classifyDeferredFinding(f, { kind: 'tracked', closed: true, merged: true, title: 'Unrelated' })).toEqual({
      outcome: 'resolved',
      rule: 'merged-deferral-target',
    });
    expect(classifyDeferredFinding(f, { kind: 'tracked', closed: true, merged: false, title: 'Unrelated wontfix' })).toEqual({
      outcome: 'reopen',
      rule: 'manual-triage',
    });
  });

  test('triageFindings resolves, reopens, skips still-open, and aborts cleanly on unreachable targets', () => {
    const now = '2026-04-01T00:00:00.000Z';
    const queue: QueueIssues = {
      '10': { status: 'merged', title: 'Merged deferral' },
      '11': { status: 'closed', title: 'Unrelated' },
      '12': { status: 'ready', title: 'Open' },
    };
    const rows = [
      finding({ id: 'F-00001', deferred_to_issue: 10 }),
      finding({ id: 'F-00002', deferred_to_issue: 11 }),
      finding({ id: 'F-00003', deferred_to_issue: 12 }),
      finding({ id: 'F-00004', deferred_to_issue: 999 }),
      finding({ id: 'F-00005', deferred_to_issue: 10 }),
    ];

    const res = triageFindings(rows, queue, () => null, now);
    expect(res.summary).toEqual({
      examined: 4,
      resolved: 1,
      reopened: 1,
      untrackedOrUnreachable: 0,
      aborted: true,
      abortedAt: 999,
    });
    expect(res.findings[0].status).toBe('resolved');
    expect(res.findings[1].status).toBe('open');
    expect(res.findings[2].status).toBe('deferred');
    expect(res.findings[3].status).toBe('deferred');
    expect(res.findings[4].status).toBe('deferred');
  });

  test('manualTriageBatch orders parked rows BLOCK-first then oldest id', () => {
    const rows: LedgerFinding[] = [
      finding({ id: 'F-00020', status: 'open', severity: 'WARN', reconciliation_rule: 'manual-triage' }),
      finding({ id: 'F-00005', status: 'open', severity: 'BLOCK', reconciliation_rule: 'manual-triage' }),
      finding({ id: 'F-00002', status: 'open', severity: 'BLOCK', reconciliation_rule: 'manual-triage' }),
      finding({ id: 'F-00001', status: 'resolved', severity: 'BLOCK', reconciliation_rule: 'closed-pr-title-match' }),
    ];
    expect(manualTriageBatch(rows, 2).map((r) => r.id)).toEqual(['F-00002', 'F-00005']);
  });

  test('facade re-exports identical classify runtime references', () => {
    expect(facade.resolveClosureInfo).toBe(resolveClosureInfo);
    expect(facade.classifyDeferredFinding).toBe(classifyDeferredFinding);
    expect(facade.triageFindings).toBe(triageFindings);
    expect(facade.manualTriageBatch).toBe(manualTriageBatch);
  });
});
