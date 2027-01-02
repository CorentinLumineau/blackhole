import { describe, expect, test } from 'bun:test';
import type { ForgePr } from '../forge-adapter/types.ts';
import { approvalGap, evaluateOwnerApproval, prReadiness, type ApprovalGap, type ReadinessGate, type ReadinessReader } from './pr-readiness.ts';

const GATE: ReadinessGate = { pending_label: 'owner-pending', approved_label: 'owner-approved', gate_workflow: 'pr-fast-gate' };
const REPO = 'o/r';

const pr = (extra: Partial<ForgePr> = {}): ForgePr =>
  ({ number: 7, title: 't', body: '', headRefName: 'b', headRepo: 'o/r', headRefOid: 'sha7', state: 'OPEN', mergedAt: null, draft: false, labels: [], mergeable: true, ...extra }) as ForgePr;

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
  listRunJobs: () => [],
  viewHeadArrivalTime: () => '2026-12-01T10:00:00Z',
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

  test('approval labeled before the head commit reached the branch is stale', () => {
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
      base_ref: '',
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
    expect(gone).toEqual({ pr: 7, head_sha: '', base_ref: '', gate_run: 'absent', labels: [], mergeable: null, owner_approved_fresh: null, blocking_reasons: ['pr-not-open'] });
    const noHistory = check({ viewPr: () => pr({ labels: ['owner-approved'] }), listLabelEvents: () => { throw new Error('HTTP 500'); } });
    expect(noHistory.blocking_reasons).toEqual(['owner-approval-stale']);
  });

  test('a green pr-fast-gate with another non-ignored check queued or in_progress reports checks-pending', () => {
    const queued = check({
      listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate'), run('secret-scan', 'queued', null)]),
    });
    expect(queued.gate_run).toEqual({ status: 'completed', conclusion: 'success' });
    expect(queued.blocking_reasons).toEqual(['checks-pending']);

    const inProgress = check({
      listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate'), run('pr-full-gate', 'in_progress', null)]),
    });
    expect(inProgress.blocking_reasons).toEqual(['checks-pending']);
  });

  test('an ignored check that is in_progress does not block readiness', () => {
    const out = prReadiness(
      { repo: REPO, pr: 7, gate: { ...GATE, ignored_checks: ['^Vercel'] } },
      reader({ listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate'), run('Vercel', 'in_progress', null)]) }),
    );
    expect(out.blocking_reasons).toEqual([]);
  });

  test('configured gate_workflows require every listed workflow to pass (absent, pending, or failed blocks)', () => {
    const multiGate: ReadinessGate = { ...GATE, gate_workflows: ['pr-fast-gate', 'secret-scan'] };
    const missingSecond = prReadiness(
      { repo: REPO, pr: 7, gate: multiGate },
      reader({ listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate')]) }),
    );
    expect(missingSecond.gate_run).toBe('absent');
    expect(missingSecond.blocking_reasons).toEqual(['gate-absent']);

    const pendingSecond = prReadiness(
      { repo: REPO, pr: 7, gate: multiGate },
      reader({ listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate'), run('secret-scan', 'in_progress', null)]) }),
    );
    expect(pendingSecond.gate_run).toEqual({ status: 'in_progress', conclusion: null });
    expect(pendingSecond.blocking_reasons).toEqual(['gate-pending']);

    const failedSecond = prReadiness(
      { repo: REPO, pr: 7, gate: multiGate },
      reader({ listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate'), run('secret-scan', 'completed', 'failure')]) }),
    );
    expect(failedSecond.gate_run).toEqual({ status: 'completed', conclusion: 'failure' });
    expect(failedSecond.blocking_reasons).toEqual(['gate-failed:failure']);

    const allGreen = prReadiness(
      { repo: REPO, pr: 7, gate: multiGate },
      reader({ listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate'), run('secret-scan', 'completed', 'success')]) }),
    );
    expect(allGreen.blocking_reasons).toEqual([]);
  });

  test('403 workflow-runs fallback also detects non-ignored pending runs and honours ignored_checks', () => {
    const out = prReadiness(
      { repo: REPO, pr: 7, gate: { ...GATE, ignored_checks: ['^Vercel'] } },
      reader({
        listCheckRunsSnapshot: () => { throw new Error('gh: HTTP 403'); },
        listWorkflowRunsForSha: () => [run('pr-fast-gate'), run('secret-scan', 'queued', null), run('Vercel', 'in_progress', null)],
      }),
    );
    expect(out.blocking_reasons).toEqual(['checks-pending']);
  });

  test('default gate config (no ignored_checks) reports checks-pending for any pending non-gate check or workflow run', () => {
    const fromChecks = prReadiness(
      { repo: REPO, pr: 7, gate: GATE },
      reader({ listCheckRunsSnapshot: () => snapshot([run('pr-fast-gate / gate'), run('deploy-preview', 'queued', null)]) }),
    );
    expect(fromChecks.blocking_reasons).toEqual(['checks-pending']);

    const fromRuns = prReadiness(
      { repo: REPO, pr: 7, gate: GATE },
      reader({
        listCheckRunsSnapshot: () => { throw new Error('gh: HTTP 403'); },
        listWorkflowRunsForSha: () => [run('pr-fast-gate'), run('deploy-preview', 'in_progress', null)],
      }),
    );
    expect(fromRuns.blocking_reasons).toEqual(['checks-pending']);
  });
});

describe('prReadiness non-gate check failures (#2872)', () => {
  const forbidden = () => { throw new Error('gh: HTTP 403'); };
  const suiteRun = (id: number, suite: number, conclusion: string | null, name = 'tests', workflow = 5, over: object = {}) => ({
    id, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, check_suite_id: suite, workflow_id: workflow,
    event: 'pull_request', head_branch: 'b', pull_requests: [{ number: 7, base: { ref: 'main' } }], ...over,
  });
  const checkRun = (id: number, suite: number, conclusion: string | null, name = 'tests') => ({
    id, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, check_suite: { id: suite },
  });
  const gateRow = run('pr-fast-gate / gate');

  test('#2872 failed non-gate check runs are checks-failed, naming them', () => {
    const out = check({
      listCheckRunsSnapshot: () => snapshot([gateRow, run('secret-scan', 'completed', 'failure'), run('tests', 'completed', 'timed_out'), run('docs', 'completed', 'skipped'), run('lint', 'completed', 'neutral')]),
    });
    expect(out.blocking_reasons).toEqual(['checks-failed:secret-scan,tests']);
  });

  test('#2872 failed non-gate workflow runs are checks-failed in the 403 fallback', () => {
    const out = check({
      listCheckRunsSnapshot: forbidden,
      listWorkflowRunsForSha: () => [run('pr-fast-gate'), run('tests', 'completed', 'failure'), run('old', 'completed', 'cancelled')],
    });
    expect(out.blocking_reasons).toEqual(['checks-failed:tests,old']);
  });

  test('#2872 an ignored failed check does not block', () => {
    const out = prReadiness(
      { repo: REPO, pr: 7, gate: { ...GATE, ignored_checks: ['^Vercel'] } },
      reader({ listCheckRunsSnapshot: () => snapshot([gateRow, run('Vercel', 'completed', 'failure')]) }),
    );
    expect(out.blocking_reasons).toEqual([]);
  });

  test('#2872 a failure replaced by a newer run of the same producer does not block', () => {
    const out = check({
      listCheckRunsSnapshot: () => ({ check_runs: [gateRow, checkRun(1, 10, 'cancelled'), checkRun(2, 11, 'success')], check_runs_total_count: 3 }),
      listWorkflowRunsForSha: () => [suiteRun(101, 10, 'cancelled'), suiteRun(102, 11, 'success')],
    });
    expect(out.blocking_reasons).toEqual([]);
    const fallback = check({
      listCheckRunsSnapshot: forbidden,
      listWorkflowRunsForSha: () => [run('pr-fast-gate'), suiteRun(102, 11, 'success'), suiteRun(101, 10, 'failure')],
    });
    expect(fallback.blocking_reasons).toEqual([]);
  });

  test('#2872 a same-named run of another workflow or unreadable producers keep the failure', () => {
    const rows = () => ({ check_runs: [gateRow, checkRun(1, 10, 'failure'), checkRun(2, 11, 'success')], check_runs_total_count: 3 });
    const other = check({ listCheckRunsSnapshot: rows, listWorkflowRunsForSha: () => [suiteRun(101, 10, 'failure'), suiteRun(102, 11, 'success', 'tests', 6)] });
    expect(other.blocking_reasons).toEqual(['checks-failed:tests']);
    const unreadable = check({ listCheckRunsSnapshot: rows, listWorkflowRunsForSha: () => { throw new Error('HTTP 502'); } });
    expect(unreadable.blocking_reasons).toEqual(['checks-failed:tests']);
  });

  test('#2872 the PR base branch is carried, empty when unreadable', () => {
    expect(check({ viewPr: () => pr({ baseRefName: 'main' }) }).base_ref).toBe('main');
    expect(check({ viewPr: () => pr({ baseRefName: undefined }) }).base_ref).toBe('');
  });

  const dup = (conclusions: [string, string], names: [string, string] = ['tests', 'tests']) => {
    const [first, second] = conclusions;
    return {
      listCheckRunsSnapshot: () => ({ check_runs: [gateRow, checkRun(1, 10, first, names[0]), checkRun(2, 11, second, names[1])], check_runs_total_count: 3 }),
      listWorkflowRunsForSha: () => [suiteRun(101, 10, first), suiteRun(102, 11, second)],
    };
  };

  test('#2872 a cancelled duplicate does not block when another run of its producer succeeded, whatever the order', () => {
    expect(check(dup(['success', 'cancelled'])).blocking_reasons).toEqual([]);
    expect(check(dup(['success', 'cancelled'], ['tests', "github.event_name && 'tests'"])).blocking_reasons).toEqual([]);
    const fallback = check({ listCheckRunsSnapshot: forbidden, listWorkflowRunsForSha: () => [run('pr-fast-gate'), suiteRun(102, 11, 'cancelled'), suiteRun(101, 10, 'success')] });
    expect(fallback.blocking_reasons).toEqual([]);
  });

  test('#2872 a cancelled run without a successful sibling, or a failure or timeout after a success, still blocks', () => {
    expect(check(dup(['failure', 'cancelled'])).blocking_reasons).toEqual(['checks-failed:tests']);
    expect(check(dup(['success', 'failure'])).blocking_reasons).toEqual(['checks-failed:tests']);
    expect(check(dup(['success', 'timed_out'])).blocking_reasons).toEqual(['checks-failed:tests']);
    const otherProducer = { ...dup(['success', 'cancelled']), listWorkflowRunsForSha: () => [suiteRun(101, 10, 'success', 'tests', 6), suiteRun(102, 11, 'cancelled')] };
    expect(check(otherProducer).blocking_reasons).toEqual(['checks-failed:tests']);
  });

  test('#2872 a cancelled job that the successful run only skipped still blocks', () => {
    const rows = (e2eInFirstRun: string) => ({
      listCheckRunsSnapshot: () => ({
        check_runs: [gateRow, checkRun(1, 10, 'success', 'unit'), checkRun(2, 10, e2eInFirstRun, 'e2e'), checkRun(3, 11, 'cancelled', 'e2e')],
        check_runs_total_count: 4,
      }),
      listWorkflowRunsForSha: () => [suiteRun(101, 10, 'success'), suiteRun(102, 11, 'cancelled')],
    });
    expect(check(rows('skipped')).blocking_reasons).toEqual(['checks-failed:e2e']);
    expect(check(rows('success')).blocking_reasons).toEqual([]);
  });

  const jobs = (rows: [number, string, string][]) => ({
    listCheckRunsSnapshot: () => ({ check_runs: [gateRow, ...rows.map(([suite, conclusion, name], i) => checkRun(i + 1, suite, conclusion, name))], check_runs_total_count: rows.length + 1 }),
    listWorkflowRunsForSha: () => [suiteRun(101, 10, 'success'), suiteRun(102, 11, 'cancelled')],
  });

  test('#2937 a cancelled job no successful run has stays red', () => {
    expect(check(jobs([[10, 'success', 'test (a)'], [11, 'cancelled', 'test (b)']])).blocking_reasons).toEqual(['checks-failed:test (b)']);
    expect(check(jobs([[10, 'skipped', 'e2e'], [11, 'cancelled', 'e2e (chrome)']])).blocking_reasons).toEqual(['checks-failed:e2e (chrome)']);
    expect(check(jobs([[10, 'success', 'unit'], [11, 'cancelled', "github.event_name && 'e2e'"]])).blocking_reasons).toEqual(["checks-failed:github.event_name && 'e2e'"]);
  });

  test('#2937 a cancelled placeholder of a job the successful run expanded does not block', () => {
    for (const [ran, placeholder] of [['test (a)', 'test'], ['call / build', 'call'], ['test (a)', 'test (${{ matrix.x }})']]) {
      expect(check(jobs([[10, 'success', ran], [11, 'cancelled', placeholder]])).blocking_reasons, placeholder).toEqual([]);
    }
  });

  test('#2937 the unexpanded name of the gate job itself does not block', () => {
    const out = check({
      listCheckRunsSnapshot: () => ({ check_runs: [checkRun(1, 10, 'success', 'pr-fast-gate'), checkRun(2, 11, 'cancelled', "github.event_name && 'pr-fast-gate'")], check_runs_total_count: 2 }),
      listWorkflowRunsForSha: () => [suiteRun(101, 10, 'success', 'pr-fast-gate'), suiteRun(102, 11, 'cancelled', 'pr-fast-gate')],
    });
    expect(out.blocking_reasons).toEqual([]);
  });

  const GATE_JOB = 'pr-fast-gate / gate';
  const dupGate = (conclusions: [string | null, string | null]) => ({
    listCheckRunsSnapshot: () => ({ check_runs: [checkRun(1, 10, conclusions[0], GATE_JOB), checkRun(2, 11, conclusions[1], GATE_JOB)], check_runs_total_count: 2 }),
    listWorkflowRunsForSha: () => [suiteRun(101, 10, conclusions[0], 'pr-fast-gate'), suiteRun(102, 11, conclusions[1], 'pr-fast-gate')],
  });
  const viaRuns = (conclusions: [string | null, string | null]) => ({
    ...dupGate(conclusions),
    listCheckRunsSnapshot: forbidden,
    listRunJobs: (_repo: string, id: number) => [run('gate', conclusions[id - 101] === null ? 'in_progress' : 'completed', conclusions[id - 101])],
  });

  test('#2893 a cancelled gate run does not hide a success of its producer, from checks or from runs, in either order', () => {
    for (const read of [dupGate, viaRuns]) {
      for (const conclusions of [['success', 'cancelled'], ['cancelled', 'success']] as [string, string][]) {
        const out = check(read(conclusions));
        expect([out.gate_run, out.blocking_reasons]).toEqual([{ status: 'completed', conclusion: 'success' }, []]);
      }
    }
  });

  test('#2893 a cancelled gate without a success, a failed one beside a success and one of another producer still block', () => {
    for (const read of [dupGate, viaRuns]) {
      expect(check(read(['cancelled', 'cancelled'])).blocking_reasons).toEqual(['gate-failed:cancelled']);
      expect(check(read(['success', 'failure'])).blocking_reasons).toEqual(['gate-failed:failure']);
    }
    const otherProducer = { ...dupGate(['success', 'cancelled']), listWorkflowRunsForSha: () => [suiteRun(101, 10, 'success', 'pr-fast-gate', 6), suiteRun(102, 11, 'cancelled', 'pr-fast-gate')] };
    expect(check(otherProducer).blocking_reasons).toEqual(['gate-failed:cancelled']);
    const unreadable = { ...dupGate(['success', 'cancelled']), listWorkflowRunsForSha: () => { throw new Error('HTTP 502'); } };
    expect(check(unreadable).blocking_reasons).toEqual(['gate-failed:cancelled']);
  });

  test('a newer passing or in-progress gate re-run from the same proved producer supersedes an older failed gate run', () => {
    for (const read of [dupGate, viaRuns]) {
      for (const failed of ['failure', 'timed_out']) {
        const passed = check(read([failed, 'success']));
        expect([passed.gate_run, passed.blocking_reasons]).toEqual([{ status: 'completed', conclusion: 'success' }, []]);
      }
      const running = check(read(['failure', null]));
      expect([running.gate_run, running.blocking_reasons]).toEqual([{ status: 'in_progress', conclusion: null }, ['gate-pending']]);
      expect(check(read(['failure', 'skipped'])).blocking_reasons).toEqual(['gate-failed:failure']);
      const diffProducer = { ...read(['failure', 'success']), listWorkflowRunsForSha: () => [suiteRun(101, 10, 'failure', 'pr-fast-gate', 5), suiteRun(102, 11, 'success', 'pr-fast-gate', 6)] };
      expect(check(diffProducer).blocking_reasons).toEqual(['gate-failed:failure']);
      const unproved = { event: 'workflow_dispatch', pull_requests: [] };
      const unprovedRuns = { ...read(['failure', 'success']), listWorkflowRunsForSha: () => [suiteRun(101, 10, 'failure', 'pr-fast-gate', 5, unproved), suiteRun(102, 11, 'success', 'pr-fast-gate', 5, unproved)] };
      expect(check(unprovedRuns).blocking_reasons).toEqual(['gate-failed:failure']);
    }
    const unreadable = { ...dupGate(['failure', 'success']), listWorkflowRunsForSha: () => { throw new Error('HTTP 502'); } };
    expect(check(unreadable).blocking_reasons).toEqual(['gate-failed:failure']);

    // A newer successful workflow run whose gate job was skipped must not supersede an older failed gate job.
    const skippedGateCheckRuns = check({
      listCheckRunsSnapshot: () => ({
        check_runs: [
          checkRun(1, 10, 'failure', GATE_JOB),
          checkRun(2, 10, 'success', 'pr-fast-gate / labels'),
          checkRun(3, 11, 'skipped', GATE_JOB),
          checkRun(4, 11, 'success', 'pr-fast-gate / labels'),
        ],
        check_runs_total_count: 4,
      }),
      listWorkflowRunsForSha: () => [suiteRun(101, 10, 'failure', 'pr-fast-gate'), suiteRun(102, 11, 'success', 'pr-fast-gate')],
    });
    expect(skippedGateCheckRuns.blocking_reasons).toEqual(['gate-failed:failure']);

    const skippedGateFallback = check({
      ...viaRuns(['failure', 'success']),
      listRunJobs: (_repo, id) =>
        id === 101
          ? [run('gate', 'completed', 'failure'), run('labels', 'completed', 'success')]
          : [run('gate', 'completed', 'skipped'), run('labels', 'completed', 'success')],
    });
    expect(skippedGateFallback.blocking_reasons).toEqual(['gate-failed:failure']);

    const passedGateFallback = check({
      ...viaRuns(['failure', 'success']),
      listRunJobs: (_repo, id) =>
        id === 101
          ? [run('gate', 'completed', 'failure'), run('labels', 'completed', 'success')]
          : [run('gate', 'completed', 'success'), run('labels', 'completed', 'success')],
    });
    expect([passedGateFallback.gate_run, passedGateFallback.blocking_reasons]).toEqual([{ status: 'completed', conclusion: 'success' }, []]);

    // Unreadable or truncated jobs on either the older failed run or the newer run fail closed in the 403 fallback.
    const { listRunJobs: okJobs, ...baseFallback } = viaRuns(['failure', 'success']);
    for (const badId of [101, 102]) {
      expect(
        check({
          ...baseFallback,
          listRunJobs: (repo, id) => {
            if (id === badId) throw new Error('HTTP 502');
            return okJobs(repo, id);
          },
        }).blocking_reasons,
        `unreadable jobs for run ${badId}`,
      ).toEqual(['gate-failed:failure']);
    }
  });

  test('#2893 a cancelled gate run that held a job the successful one did not run still blocks', () => {
    const rows = (first: ReturnType<typeof checkRun>[]) => ({
      ...dupGate(['success', 'cancelled']),
      listCheckRunsSnapshot: () => ({ check_runs: [...first, checkRun(3, 11, 'cancelled', 'pr-fast-gate / e2e')], check_runs_total_count: first.length + 1 }),
    });
    expect(check(rows([checkRun(1, 10, 'success', GATE_JOB)])).blocking_reasons).toEqual(['gate-failed:cancelled']);
    expect(check(rows([checkRun(1, 10, 'success', GATE_JOB), checkRun(2, 10, 'success', 'pr-fast-gate / e2e')])).blocking_reasons).toEqual([]);

    for (const [conclusions, successId] of [[['success', 'cancelled'], 101], [['cancelled', 'success'], 102]] as [[string, string], number][]) {
      const withJobs = (success: string[][], cancelled: string[]) =>
        check({
          ...viaRuns(conclusions),
          listRunJobs: (_repo, id) =>
            (id === successId ? success.map(([name, conclusion]) => run(name, 'completed', conclusion)) : cancelled.map((name) => run(name, 'completed', 'cancelled'))),
        }).blocking_reasons;
      expect(withJobs([['labels', 'success'], ['gate', 'skipped']], []), conclusions.join(',')).toEqual(['gate-failed:cancelled']);
      expect(withJobs([['gate', 'success']], ['gate', 'e2e']), conclusions.join(',')).toEqual(['gate-failed:cancelled']);
      expect(withJobs([], []), conclusions.join(',')).toEqual(['gate-failed:cancelled']);
      expect(withJobs([['gate', 'success']], []), `${conclusions.join(',')}: cancelled before it had a job`).toEqual([]);
      expect(withJobs([['gate', 'success'], ['e2e', 'neutral']], ['e2e']), conclusions.join(',')).toEqual([]);
      const unread = check({ ...viaRuns(conclusions), listRunJobs: () => { throw new Error('HTTP 403'); } });
      expect(unread.blocking_reasons, conclusions.join(',')).toEqual(['gate-failed:cancelled']);
    }

    const nonSuccessSuite = {
      ...dupGate(['cancelled', 'success']),
      listWorkflowRunsForSha: () => [suiteRun(101, 10, 'cancelled', 'pr-fast-gate'), suiteRun(102, 11, 'cancelled', 'pr-fast-gate')],
    };
    expect(check(nonSuccessSuite).blocking_reasons).toEqual(['gate-failed:cancelled']);
  });

  test('in the fallback a success covers a cancelled gate run only when both have the same proved producer', () => {
    const beside = (success: object, cancelled: object = {}) =>
      check({
        ...viaRuns(['success', 'cancelled']),
        listWorkflowRunsForSha: () => [{ ...suiteRun(101, 10, 'success', 'pr-fast-gate'), ...success }, { ...suiteRun(102, 11, 'cancelled', 'pr-fast-gate'), ...cancelled }],
      }).blocking_reasons;
    expect(beside({})).toEqual([]);
    expect(beside({ workflow_id: 6 }), 'another workflow').toEqual(['gate-failed:cancelled']);
    expect(beside({ event: 'push', pull_requests: [] }), 'another event').toEqual(['gate-failed:cancelled']);
    const unproved = { event: 'workflow_dispatch', pull_requests: [] };
    expect(beside(unproved, unproved), 'neither producer is proved').toEqual(['gate-failed:cancelled']);
  });

  test('in the fallback a cancelled gate run whose own jobs cannot be read still blocks', () => {
    const { listRunJobs, ...runs } = viaRuns(['success', 'cancelled']);
    const unread = (failing: number) =>
      check({ ...runs, listRunJobs: (repo, id) => { if (id === failing) throw new Error('HTTP 502'); return listRunJobs(repo, id); } }).blocking_reasons;
    expect(unread(102)).toEqual(['gate-failed:cancelled']);
    expect(unread(101)).toEqual(['gate-failed:cancelled']);
  });

  test('#2893 in the fallback a workflow whose name only starts like the gate is not the gate', () => {
    const beside = (...runs: ReturnType<typeof run>[]) => check({ listCheckRunsSnapshot: forbidden, listWorkflowRunsForSha: () => runs }).blocking_reasons;
    expect(beside(run('pr-fast-gate / docs'))).toEqual(['gate-absent']);
    expect(beside(run('pr-fast-gate'), run('pr-fast-gate / docs', 'queued', null))).toEqual(['checks-pending']);
    expect(beside(run('pr-fast-gate'), run('pr-fast-gate / docs', 'completed', 'failure'))).toEqual(['checks-failed:pr-fast-gate / docs']);
  });

  const fallbackJobs = (listRunJobs: ReadinessReader['listRunJobs']) =>
    prReadiness(
      { repo: REPO, pr: 7, gate: { ...GATE, ignored_checks: ['^full-gate$'] } },
      reader({ listCheckRunsSnapshot: forbidden, listWorkflowRunsForSha: () => [run('pr-fast-gate'), suiteRun(101, 10, 'failure', 'CI')], listRunJobs }),
    ).blocking_reasons;

  test('#2872 in the fallback a run whose only failed jobs are ignored does not block', () => {
    const reads: number[] = [];
    expect(fallbackJobs((_repo, id) => (reads.push(id), [run('full-gate', 'completed', 'failure'), run('lint')]))).toEqual([]);
    expect(reads).toEqual([101]);
  });

  test('#2872 in the fallback a non-ignored failed job, no failed job or unreadable jobs block', () => {
    expect(fallbackJobs(() => [run('full-gate', 'completed', 'failure'), run('unit', 'completed', 'failure')])).toEqual(['checks-failed:CI']);
    expect(fallbackJobs(() => [run('lint')])).toEqual(['checks-failed:CI']);
    expect(fallbackJobs(() => { throw new Error('HTTP 403'); })).toEqual(['checks-failed:CI']);
  });
});

describe('owner approval binds to the head commit (#2873)', () => {
  const approvedAt = (created_at: string) => ({
    viewPr: () => pr({ labels: ['owner-approved'], headRepo: 'o/r' }),
    listLabelEvents: () => [{ label: 'owner-approved', created_at }],
  });
  test('#2873 a head that reached the branch after the approval is stale', () => {
    const out = check(approvedAt('2026-12-01T09:00:00Z'));
    expect(out.blocking_reasons).toEqual(['owner-approval-stale']);
  });

  test('#2873 the arrival is read for the head branch of the head repository', () => {
    const reads: string[][] = [];
    const out = check({
      ...approvedAt('2026-12-01T11:00:00Z'),
      viewPr: () => pr({ labels: ['owner-approved'], headRepo: 'fork/r' }),
      viewHeadArrivalTime: (...args: string[]) => (reads.push(args), '2026-12-01T10:00:00Z'),
    });
    expect(out.owner_approved_fresh).toBe(true);
    expect(reads).toEqual([['fork/r', 'b', 'sha7']]);
  });

  test('#2873 an approval in the same second as the arrival, an unreadable arrival or an unknown head repository is stale', () => {
    expect(check(approvedAt('2026-12-01T10:00:00Z')).owner_approved_fresh).toBe(false);
    const unreadable = check({ ...approvedAt('2026-12-01T11:00:00Z'), viewHeadArrivalTime: () => { throw new Error('HTTP 403'); } });
    expect(unreadable.blocking_reasons).toEqual(['owner-approval-stale']);
    const gone = check({ ...approvedAt('2026-12-01T11:00:00Z'), viewPr: () => pr({ labels: ['owner-approved'], headRepo: undefined }) });
    expect(gone.blocking_reasons).toEqual(['owner-approval-stale']);
  });

  test('#2894 the decide round judges an approval as the merge train does', () => {
    const cases: [Partial<ReadinessReader>, Partial<ForgePr>, ApprovalGap | null][] = [
      [approvedAt('2026-12-01T11:00:00Z'), {}, null],
      [approvedAt('2026-12-01T09:00:00Z'), {}, 'stale'],
      [{ listLabelEvents: () => [{ label: 'other', created_at: '2026-12-01T11:00:00Z' }] }, {}, 'stale'],
      [{ listLabelEvents: () => { throw new Error('HTTP 502'); } }, {}, 'undated'],
      [approvedAt('2026-12-01T11:00:00Z'), { headRepo: undefined }, 'undated'],
    ];
    for (const [over, row, gap] of cases) {
      const row_ = pr({ labels: ['owner-approved'], ...row });
      expect(approvalGap(REPO, row_, 'owner-approved', reader(over))).toBe(gap);
      expect(check({ ...over, viewPr: () => row_ }).owner_approved_fresh).toBe(gap === null);
    }
  });
});

describe('evaluateOwnerApproval', () => {
  const head = '2026-12-01T10:00:00Z';

  test('covers approved fresh, approved stale/failed, pending-only, both labels, and unlabelled PRs', () => {
    expect(evaluateOwnerApproval(['owner-approved'], GATE, { labeledAt: '2026-12-01T11:00:00Z', headArrivedAt: head })).toEqual({
      owner_approved_fresh: true,
      reasons: [],
    });
    expect(evaluateOwnerApproval(['owner-approved', 'owner-pending'], GATE, { labeledAt: '2026-12-01T11:00:00Z', headArrivedAt: head })).toEqual({
      owner_approved_fresh: true,
      reasons: [],
    });
    expect(evaluateOwnerApproval(['owner-approved'], GATE, { labeledAt: '2026-12-01T09:00:00Z', headArrivedAt: head })).toEqual({
      owner_approved_fresh: false,
      reasons: ['owner-approval-stale'],
    });
    expect(evaluateOwnerApproval(['owner-approved'], GATE, { error: 'HTTP 500' })).toEqual({
      owner_approved_fresh: false,
      reasons: ['owner-approval-stale'],
    });
    expect(evaluateOwnerApproval(['owner-pending'], GATE, { labeledAt: null, headArrivedAt: '' })).toEqual({
      owner_approved_fresh: false,
      reasons: ['owner-approval-missing'],
    });
    expect(evaluateOwnerApproval(['other'], GATE, { labeledAt: null, headArrivedAt: '' })).toEqual({
      owner_approved_fresh: null,
      reasons: [],
    });
  });
});
