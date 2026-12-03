import { describe, expect, test } from 'bun:test';
import type { ForgePr } from '../forge-adapter/types.ts';
import { prReadiness, type ReadinessGate, type ReadinessReader } from './pr-readiness.ts';

const GATE: ReadinessGate = { pending_label: 'owner-pending', approved_label: 'owner-approved', gate_workflow: 'pr-fast-gate' };
const REPO = 'o/r';

const pr = (extra: Partial<ForgePr> = {}): ForgePr =>
  ({ number: 7, title: 't', body: '', headRefName: 'b', headRefOid: 'sha7', state: 'OPEN', mergedAt: null, draft: false, labels: [], mergeable: true, ...extra }) as ForgePr;

const run = (name: string, status = 'completed', conclusion: string | null = 'success') => ({ name, status, conclusion });
const snapshot = (rows: ReturnType<typeof run>[], total = rows.length) => ({ check_runs: rows, check_runs_total_count: total });

type Calls = { workflowRuns: number; events: number };
const reader = (over: Partial<ReadinessReader> = {}, calls: Calls = { workflowRuns: 0, events: 0 }): ReadinessReader => ({
  viewPr: () => pr(),
  listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate')]),
  listWorkflowRunsForSha: () => {
    calls.workflowRuns++;
    return [];
  },
  listLabelEvents: () => {
    calls.events++;
    return [];
  },
  viewCommitDate: () => '2026-12-01T10:00:00Z',
  ...over,
});

const check = (over: Partial<ReadinessReader>) => prReadiness({ repo: REPO, pr: 7, gate: GATE }, reader(over));

describe('prReadiness', () => {
  test('no gate run is absent and gate-absent, never gate-pending', () => {
    const out = check({ listCheckRunsSnapshot: () => snapshot([run('lint')]) });
    expect(out.gate_run).toBe('absent');
    expect(out.blocking_reasons).toEqual(['gate-absent']);
  });

  test('a skipped gate run is gate-pending, matching ci-verdict, never ready', () => {
    const out = check({ listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate', 'completed', 'skipped')]) });
    expect(out.blocking_reasons).toEqual(['gate-pending']);
  });

  test('a truncated check-runs snapshot is checks-truncated, not gate-absent', () => {
    const out = check({ listCheckRunsSnapshot: () => snapshot([run('lint')], 130) });
    expect(out.blocking_reasons).toEqual(['checks-truncated']);
  });

  test('approval labeled before the head commit date is stale', () => {
    const out = check({
      viewPr: () => pr({ labels: ['owner-approved'] }),
      listLabelEvents: () => [{ label: 'owner-approved', created_at: '2026-12-01T09:00:00Z' }],
    });
    expect(out.owner_approved_fresh).toBe(false);
    expect(out.blocking_reasons).toEqual(['owner-approval-stale']);
  });

  test('a 403 on check runs falls back to workflow runs and takes gate_run from them', () => {
    const calls: Calls = { workflowRuns: 0, events: 0 };
    const out = prReadiness(
      { repo: REPO, pr: 7, gate: GATE },
      reader(
        {
          listCheckRunsSnapshot: () => {
            throw new Error('gh: Resource not accessible (HTTP 403)');
          },
          listWorkflowRunsForSha: () => {
            calls.workflowRuns++;
            return [run('other'), run('pr-fast-gate', 'in_progress', null)];
          },
        },
        calls,
      ),
    );
    expect(calls.workflowRuns).toBe(1);
    expect(out.gate_run).toEqual({ status: 'in_progress', conclusion: null });
    expect(out.blocking_reasons).toEqual(['gate-pending']);
  });

  test('green gate, fresh approval and mergeable PR has no blocking reasons', () => {
    const out = check({
      viewPr: () => pr({ labels: ['owner-approved', 'x'] }),
      listLabelEvents: () => [
        { label: 'owner-approved', created_at: '2026-12-01T08:00:00Z' },
        { label: 'owner-approved', created_at: '2026-12-01T11:00:00Z' },
      ],
    });
    expect(out).toEqual({
      pr: 7,
      head_sha: 'sha7',
      gate_run: { status: 'completed', conclusion: 'success' },
      labels: ['owner-approved', 'x'],
      mergeable: true,
      owner_approved_fresh: true,
      blocking_reasons: [],
    });
  });

  test('a non-403 check-runs error is checks-unreadable and does not use the fallback', () => {
    const calls: Calls = { workflowRuns: 0, events: 0 };
    const out = prReadiness(
      { repo: REPO, pr: 7, gate: GATE },
      reader({ listCheckRunsSnapshot: () => { throw new Error('gh: HTTP 502'); } }, calls),
    );
    expect(out.blocking_reasons).toEqual(['checks-unreadable']);
    expect(calls.workflowRuns).toBe(0);
  });

  test('a failed gate names its conclusion; draft, closed, conflicting and unknown mergeability each add a reason', () => {
    const failedGate = check({ listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate', 'completed', 'failure')]) });
    expect(failedGate.blocking_reasons).toEqual(['gate-failed:failure']);
    const state = check({ viewPr: () => pr({ state: 'CLOSED', draft: true, mergeable: false }) });
    expect(state.blocking_reasons).toEqual(['pr-not-open', 'draft', 'not-mergeable']);
    expect(check({ viewPr: () => pr({ mergeable: null }) }).blocking_reasons).toEqual(['mergeable-unknown']);
  });

  test('pending label without the approved one is owner-approval-missing; no gate label is null', () => {
    const waiting = check({ viewPr: () => pr({ labels: ['owner-pending'] }) });
    expect(waiting.owner_approved_fresh).toBe(false);
    expect(waiting.blocking_reasons).toEqual(['owner-approval-missing']);
    expect(check({}).owner_approved_fresh).toBeNull();
  });

  test('an unreadable PR is pr-not-open and an unreadable label history fails closed as stale', () => {
    const gone = check({ viewPr: () => { throw new Error('HTTP 404'); } });
    expect(gone).toEqual({ pr: 7, head_sha: '', gate_run: 'absent', labels: [], mergeable: null, owner_approved_fresh: null, blocking_reasons: ['pr-not-open'] });
    const noHistory = check({ viewPr: () => pr({ labels: ['owner-approved'] }), listLabelEvents: () => { throw new Error('HTTP 500'); } });
    expect(noHistory.blocking_reasons).toEqual(['owner-approval-stale']);
  });
});
