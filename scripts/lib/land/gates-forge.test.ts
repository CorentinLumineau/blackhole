import { describe, expect, test } from 'bun:test';
import type { ForgeCheck, ForgePr } from '../forge-adapter/types.ts';
import type { TargetHealthReader } from '../merge-gate/merge-train-target.ts';
import type { PrReadiness } from '../merge-gate/pr-readiness.ts';
import type { GitResult, OpenPrSnapshot, SnapshotPr } from '../open-pr-snapshot.ts';
import { evaluateLand } from './evaluate.ts';
import { forgeGates, type ForgeGateInput } from './gates-forge.ts';

const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const MAIN_HEAD = 'c'.repeat(40);

const prRow = (over: Partial<ForgePr> = {}): ForgePr => ({
  number: 20,
  title: 'fix: sample',
  body: 'Closes #7',
  state: 'OPEN',
  draft: false,
  headRefName: 'claude/issue-7',
  headRefOid: HEAD,
  baseRefName: 'main',
  headRepoIsFork: false,
  mergeable: true,
  labels: [],
  ...over,
});

const snapPr = (over: Partial<SnapshotPr> = {}): SnapshotPr => ({
  number: 20,
  headRefName: 'claude/issue-7',
  headSha: HEAD,
  baseRefName: 'main',
  isFork: false,
  draft: false,
  createdAt: '2026-12-28T00:00:00Z',
  files: ['src/a.ts'],
  ...over,
});

const okGit = (headByPr: Record<number, string> = { 20: HEAD, 10: OTHER_HEAD }, conflict = false): ((args: string[]) => GitResult) => (args) => {
  if (args[0] === 'rev-parse') {
    const ref = args[args.length - 1] ?? '';
    const match = ref.match(/refs\/blackhole\/pr\/(\d+)/);
    const sha = match ? headByPr[Number(match[1])] : undefined;
    return sha ? { code: 0, stdout: `${sha}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'missing ref' };
  }
  if (args[0] === 'merge-tree') {
    return conflict
      ? { code: 1, stdout: `${'f'.repeat(40)}\nsrc/a.ts\n\n`, stderr: '' }
      : { code: 0, stdout: `${'f'.repeat(40)}\n`, stderr: '' };
  }
  if (args[0] === 'merge-base') {
    return { code: 0, stdout: `${MAIN_HEAD}\n`, stderr: '' };
  }
  return { code: 0, stdout: '', stderr: '' };
};

const greenCheck = (name = 'verify'): ForgeCheck => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' });

const greenTargetReader = (over: Partial<TargetHealthReader> = {}): TargetHealthReader => ({
  viewBranchHeadSha: () => MAIN_HEAD,
  listCheckRunsSnapshot: () => ({ check_runs: [{ name: 'verify', status: 'completed', conclusion: 'success' }], truncated: false }),
  listWorkflowRunsForSha: () => [],
  viewCommitSummary: () => ({ sha: MAIN_HEAD, parentShas: [], files: ['src/x.ts'], filesTruncated: false }),
  ...over,
});

const makeInput = (over: Partial<ForgeGateInput> = {}): ForgeGateInput => ({
  pr: prRow(),
  head: HEAD,
  mode: 'immediate',
  targetBranch: 'main',
  stackedInto: null,
  repo: 'owner/repo',
  forge: 'github',
  repoRoot: '/repo',
  queuePath: '/repo/.blackhole/queue.json',
  buildOutput: false,
  stackApi: 'unknown',
  config: { merge_ready: { required_checks: ['verify'] } },
  queue: () => ({ issues: { '7': { status: 'in-flight', pr: 20 } } }),
  snapshot: () => ({ status: 'ok', prs: [snapPr()], filesSource: 'refs' }),
  git: okGit(),
  mergeSettings: () => ({ allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true }),
  readChecks: () => [greenCheck()],
  recheckPrHead: () => HEAD,
  readiness: null,
  targetHealthReader: greenTargetReader(),
  ...over,
});

const evalForge = (over: Partial<ForgeGateInput> = {}) => {
  const input = makeInput(over);
  return evaluateLand({
    pr: input.pr.number,
    mode: input.mode,
    issues: [7],
    readPr: () => input.pr,
    gatesOf: () => forgeGates(input),
  });
};

describe('forgeGates (gates 4 to 9)', () => {
  test('all gates pass in immediate mode and gate 9 (target) is absent', async () => {
    const res = await evalForge();
    expect(res.answer).toBe('merge');
    expect(res.gates.map((g) => g.gate)).toEqual(['stack', 'mergeable', 'children', 'base', 'ci']);
  });

  test('gate 4 (stack): pickParent unstackable (fork parent) -> hold', async () => {
    const forkParent = snapPr({ number: 10, headRefName: 'fork-branch', headSha: OTHER_HEAD, isFork: true, files: ['src/a.ts'] });
    const res = await evalForge({
      snapshot: () => ({ status: 'ok', prs: [forkParent, snapPr()], filesSource: 'refs' }),
      git: okGit({ 10: OTHER_HEAD, 20: HEAD }, true),
    });
    expect(res).toMatchObject({ answer: 'hold', gate: 'stack' });
    expect(res.gates.find((g) => g.gate === 'stack')).toMatchObject({ answer: 'hold', code: 'unstackable' });
  });

  test('gate 4 (stack): overlapping older own PR -> delegate with restack command carrying --queue, omitted when unqueued', async () => {
    const older = snapPr({ number: 10, headRefName: 'claude/issue-5', headSha: OTHER_HEAD, files: ['src/a.ts'] });
    const res = await evalForge({
      snapshot: () => ({ status: 'ok', prs: [older, snapPr()], filesSource: 'refs' }),
      git: okGit({ 10: OTHER_HEAD, 20: HEAD }, true),
    });
    expect(res).toMatchObject({ answer: 'delegate', gate: 'stack' });
    expect(res.command).toContain(
      'stack-repair.ts restack --apply --child-issue 7 --parent-branch claude/issue-5 --parent-pr 10 --repo-slug owner/repo --repo-root /repo --forge github --queue /repo/.blackhole/queue.json',
    );

    const noMember = await evalForge({
      queue: () => ({ issues: {} }),
      snapshot: () => ({ status: 'ok', prs: [older, snapPr()], filesSource: 'refs' }),
      git: okGit({ 10: OTHER_HEAD, 20: HEAD }, true),
    });
    expect(noMember).toMatchObject({ answer: 'delegate', gate: 'stack' });
    expect(noMember.command).toBeUndefined();
  });

  test('gate 4 (stack): keep (already stacked on open parent, overlaps another chain) -> pass', async () => {
    const parent = snapPr({ number: 10, headRefName: 'claude/issue-5', headSha: OTHER_HEAD, baseRefName: 'main', files: ['src/p.ts'] });
    const otherChain = snapPr({ number: 11, headRefName: 'claude/issue-6', headSha: 'd'.repeat(40), baseRefName: 'main', files: ['src/a.ts'] });
    const me = snapPr({ number: 20, baseRefName: 'claude/issue-5', files: ['src/a.ts'] });
    const res = await evalForge({
      pr: prRow({ baseRefName: 'claude/issue-5' }),
      stackedInto: 'claude/issue-5',
      snapshot: () => ({ status: 'ok', prs: [parent, otherChain, me], filesSource: 'refs' }),
      git: okGit({ 10: OTHER_HEAD, 11: 'd'.repeat(40), 20: HEAD }, true),
    });
    expect(res.gates.find((g) => g.gate === 'stack')).toEqual({ gate: 'stack', answer: 'pass' });
  });

  test('gate 4 (stack): defer (depth cap) -> wait', async () => {
    const p1 = snapPr({ number: 1, headRefName: 'b1', headSha: '1'.repeat(40), baseRefName: 'main', files: ['src/z.ts'] });
    const p2 = snapPr({ number: 2, headRefName: 'b2', headSha: '2'.repeat(40), baseRefName: 'b1', files: ['src/z.ts'] });
    const p3 = snapPr({ number: 3, headRefName: 'b3', headSha: '3'.repeat(40), baseRefName: 'b2', files: ['src/z.ts'] });
    const p4 = snapPr({ number: 4, headRefName: 'b4', headSha: '4'.repeat(40), baseRefName: 'b3', files: ['src/a.ts'] });
    const res = await evalForge({
      snapshot: () => ({ status: 'ok', prs: [p1, p2, p3, p4, snapPr()], filesSource: 'refs' }),
      git: okGit({ 1: '1'.repeat(40), 2: '2'.repeat(40), 3: '3'.repeat(40), 4: '4'.repeat(40), 20: HEAD }, true),
    });
    expect(res).toMatchObject({ answer: 'wait', gate: 'stack' });
    expect(res.gates.find((g) => g.gate === 'stack')).toMatchObject({ answer: 'wait', code: 'defer' });
  });

  test('gate 4 (stack): adapter prFiles unreadable (files: null) -> wait', async () => {
    const res = await evalForge({
      snapshot: () => ({ status: 'ok', prs: [snapPr({ files: null })], filesSource: 'rest' }),
    });
    expect(res).toMatchObject({ answer: 'wait', gate: 'stack' });
    expect(res.gates.find((g) => g.gate === 'stack')).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });

  test('gate 4 (stack): PR ref differing from snapshot head -> wait', async () => {
    const older = snapPr({ number: 10, headRefName: 'claude/issue-5', headSha: OTHER_HEAD, files: ['src/a.ts'] });
    const res = await evalForge({
      snapshot: () => ({ status: 'ok', prs: [older, snapPr()], filesSource: 'refs' }),
      git: okGit({ 10: OTHER_HEAD, 20: 'd'.repeat(40) }, false),
    });
    expect(res).toMatchObject({ answer: 'wait', gate: 'stack' });
    expect(res.gates.find((g) => g.gate === 'stack')).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });

  test('gate 4 (stack): snapshot head moved -> wait with code head-moved', async () => {
    const res = await evalForge({
      snapshot: () => ({ status: 'ok', prs: [snapPr({ headSha: OTHER_HEAD })], filesSource: 'refs' }),
    });
    expect(res).toMatchObject({ answer: 'wait', gate: 'stack' });
    expect(res.gates.find((g) => g.gate === 'stack')).toMatchObject({ answer: 'wait', code: 'head-moved' });
  });

  test('gate 5 (mergeable): false -> delegate, null -> wait', async () => {
    expect(await evalForge({ pr: prRow({ mergeable: false }) })).toMatchObject({ answer: 'delegate', gate: 'mergeable' });
    expect(await evalForge({ pr: prRow({ mergeable: null }) })).toMatchObject({ answer: 'wait', gate: 'mergeable' });
  });

  test('gate 6 (children): missing child tip / unreadable merge settings -> wait; valid child with readable settings -> merge', async () => {
    const withChild = {
      queue: () => ({
        issues: {
          '7': { status: 'in-flight', pr: 20 },
          '8': { status: 'in-flight', pr: 21, stacked_on: 7, parent_tip_sha: null },
        },
      }),
    };
    const noTip = await evalForge({ ...withChild, fetchPrRow: () => null });
    expect(noTip).toMatchObject({ answer: 'wait', gate: 'children' });

    const noSettings = await evalForge({ ...withChild, mergeSettings: () => null });
    expect(noSettings).toMatchObject({ answer: 'wait', gate: 'children' });

    const ok = await evalForge(withChild);
    expect(ok.answer).toBe('merge');

    // Folded issue's stacked child is also checked by gate 6.
    const foldedChildNoTip = await evalForge({
      queue: () => ({
        issues: {
          '7': { status: 'in-flight', pr: 20 },
          '9': { status: 'in-flight', pr: null, folded_into: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: 9, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
    });
    expect(foldedChildNoTip).toMatchObject({ answer: 'wait', gate: 'children' });
  });

  test('gate 6 (children): catches open stacked_on_pr children when effectiveParent misses open members', async () => {
    // Closed lower-numbered sibling shadows open member for effectiveParent -> must still catch child #10.
    const shadowedByClosed = await evalForge({
      queue: () => ({
        issues: {
          '7': { status: 'closed', pr: 20 },
          '8': { status: 'in-flight', pr: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: null, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
    });
    expect(shadowedByClosed).toMatchObject({ answer: 'wait', gate: 'children' });
    expect(shadowedByClosed.gates.find((g) => g.gate === 'children')).toMatchObject({
      answer: 'wait',
      code: 'child-tip-missing',
    });

    // Folded-only parent (pr: null, folded_into: 20) -> effectiveParent returns null, must still catch child #10.
    const foldedOnlyParent = await evalForge({
      queue: () => ({
        issues: {
          '7': { status: 'in-flight', pr: null, folded_into: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: null, stacked_on_pr: 20, parent_tip_sha: 'abc' },
        },
      }),
      mergeSettings: () => null,
    });
    expect(foldedOnlyParent).toMatchObject({ answer: 'wait', gate: 'children' });
    expect(foldedOnlyParent.gates.find((g) => g.gate === 'children')).toMatchObject({
      answer: 'wait',
      code: 'merge-settings-unreadable',
    });

    // Child whose stacked_on points to a closed issue of PR 20 and stacked_on_pr === 20 is still caught.
    const closedStackedOn = await evalForge({
      queue: () => ({
        issues: {
          '7': { status: 'closed', pr: 20 },
          '8': { status: 'in-flight', pr: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: 7, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
    });
    expect(closedStackedOn.gates.find((g) => g.gate === 'children')).toMatchObject({
      answer: 'wait',
      code: 'child-tip-missing',
    });

    // Child whose stacked_on points to a DIFFERENT open parent PR is not pulled into PR 20.
    const differentOpenParent = await evalForge({
      queue: () => ({
        issues: {
          '5': { status: 'in-flight', pr: 99 },
          '7': { status: 'in-flight', pr: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: 5, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
    });
    expect(differentOpenParent.answer).toBe('merge');

    // Deduplication: a child found by BOTH findStackedChildren and stacked_on_pr === 20 is processed once.
    let fetchCalls = 0;
    const dedup = await evalForge({
      queue: () => ({
        issues: {
          '7': { status: 'in-flight', pr: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: 7, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => {
        fetchCalls += 1;
        return { head: { sha: HEAD, ref: 'claude/issue-7' } };
      },
    });
    expect(dedup.answer).toBe('merge');
    expect(fetchCalls).toBe(1);

    // Closed/merged children with stacked_on_pr === 20 are ignored (PASS).
    const doneChildren = await evalForge({
      queue: () => ({
        issues: {
          '7': { status: 'in-flight', pr: 20 },
          '10': { status: 'closed', pr: 22, stacked_on: null, stacked_on_pr: 20, parent_tip_sha: null },
          '11': { status: 'merged', pr: 23, stacked_on: null, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
      mergeSettings: () => null,
    });
    expect(doneChildren.answer).toBe('merge');
  });

  test('gate 6 (children): second pass derives parent tip via default fetcher for shadowed closed-sibling child', async () => {
    const res = await evalForge({
      queue: () => ({
        issues: {
          '7': { status: 'closed', pr: 20 },
          '8': { status: 'in-flight', pr: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: null, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
    });
    expect(res.answer).toBe('merge');
    expect(res.gates.find((g) => g.gate === 'children')).toEqual({ gate: 'children', answer: 'pass' });
  });

  test('gate 6 (children): second pass ignores cross-repo key with stacked_on_pr matching PR', async () => {
    const res = await evalForge({
      queue: () => ({
        issues: {
          '7': { status: 'closed', pr: 20 },
          '8': { status: 'in-flight', pr: 20 },
          'other/repo#10': { status: 'in-flight', pr: 22, stacked_on: null, stacked_on_pr: 20, parent_tip_sha: 'abc' },
        },
      }),
      mergeSettings: () => null,
    });
    expect(res.answer).toBe('merge');
    expect(res.gates.find((g) => g.gate === 'children')).toEqual({ gate: 'children', answer: 'pass' });
  });

  test('gate 6 (children): second pass skips folded landed issue even when stacked_on_pr matches PR with no open member', async () => {
    const res = await evalForge({
      queue: () => ({
        issues: {
          '9': { status: 'in-flight', pr: null, folded_into: 20, stacked_on: null, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
      mergeSettings: () => null,
    });
    expect(res.answer).toBe('merge');
    expect(res.gates.find((g) => g.gate === 'children')).toEqual({ gate: 'children', answer: 'pass' });
  });

  test('gate 6 (children): second pass catches child whose stacked_on names a done issue on another PR', async () => {
    const res = await evalForge({
      queue: () => ({
        issues: {
          '5': { status: 'merged', pr: 99 },
          '7': { status: 'in-flight', pr: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: 5, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
    });
    expect(res).toMatchObject({ answer: 'wait', gate: 'children' });
    expect(res.gates.find((g) => g.gate === 'children')).toMatchObject({
      answer: 'wait',
      code: 'child-tip-missing',
    });
  });

  test('gate 6 (children): second pass skips child whose stacked_on names an open issue folded into another PR', async () => {
    const res = await evalForge({
      queue: () => ({
        issues: {
          '5': { status: 'in-flight', pr: null, folded_into: 99 },
          '7': { status: 'in-flight', pr: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: 5, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
      mergeSettings: () => null,
    });
    expect(res.answer).toBe('merge');
    expect(res.gates.find((g) => g.gate === 'children')).toEqual({ gate: 'children', answer: 'pass' });
  });

  test('gate 6 (children): second pass catches child whose stacked_on names an open issue with neither pr nor folded_into', async () => {
    const res = await evalForge({
      queue: () => ({
        issues: {
          '5': { status: 'in-flight', pr: null },
          '7': { status: 'in-flight', pr: 20 },
          '10': { status: 'in-flight', pr: 22, stacked_on: 5, stacked_on_pr: 20, parent_tip_sha: null },
        },
      }),
      fetchPrRow: () => null,
    });
    expect(res).toMatchObject({ answer: 'wait', gate: 'children' });
    expect(res.gates.find((g) => g.gate === 'children')).toMatchObject({
      answer: 'wait',
      code: 'child-tip-missing',
    });
  });

  test('gate 7 (base): wrong base -> refuse; stackedInto matching base -> pass; non-bottom native stack -> refuse; unknown snapshot -> wait', async () => {
    const wrongBase = await evalForge({ pr: prRow({ baseRefName: 'claude/issue-5' }) });
    expect(wrongBase).toMatchObject({ answer: 'refuse', gate: 'base' });

    const stackedOk = await evalForge({ pr: prRow({ baseRefName: 'claude/issue-5' }), stackedInto: 'claude/issue-5' });
    expect(stackedOk.answer).toBe('merge');

    const nonBottom: OpenPrSnapshot = {
      status: 'ok',
      prs: [snapPr({ nativeStack: { number: 99, position: 2, size: 2, bottom: 10 } })],
      filesSource: 'refs',
    };
    const refused = await evalForge({ stackApi: 'available', snapshot: () => nonBottom });
    expect(refused).toMatchObject({ answer: 'refuse', gate: 'base' });

    const unreadable = await evalForge({
      stackApi: 'available',
      snapshot: () => ({ status: 'unknown', reason: 'api down' }),
    });
    expect(unreadable.gates.find((g) => g.gate === 'base')).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });

  test('gate 8 (ci): red -> delegate, no check ran -> wait, push during checks -> head-moved, stale owner approval with gate_workflow -> wait', async () => {
    expect(await evalForge({ readChecks: () => [{ name: 'verify', status: 'COMPLETED', conclusion: 'FAILURE' }] })).toMatchObject({
      answer: 'delegate',
      gate: 'ci',
    });

    expect(await evalForge({ readChecks: () => [] })).toMatchObject({ answer: 'wait', gate: 'ci' });

    const moved = await evalForge({ recheckPrHead: () => OTHER_HEAD });
    expect(moved).toMatchObject({ answer: 'wait', gate: 'ci' });
    expect(moved.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'head-moved' });

    const gateConfig = {
      merge_ready: { required_checks: ['verify'] },
      decisions: { owner_gate: { gate_workflow: 'owner-gate.yml', pending_label: 'needs-owner', approved_label: 'owner-approved' } },
    };
    const staleApproval: PrReadiness = {
      pr: 20,
      head_sha: HEAD,
      base_ref: 'main',
      gate_run: { status: 'completed', conclusion: 'success' },
      labels: ['needs-owner', 'owner-approved'],
      mergeable: true,
      owner_approved_fresh: false,
      blocking_reasons: ['owner-approval-stale'],
    };
    const stale = await evalForge({ config: gateConfig, readiness: () => staleApproval });
    expect(stale).toMatchObject({ answer: 'wait', gate: 'ci' });

    // Non-GitHub forge with gate_workflow set (readiness null) -> wait.
    const unsupported = await evalForge({ forge: 'gitea', config: gateConfig, readiness: null });
    expect(unsupported).toMatchObject({ answer: 'wait', gate: 'ci' });

    // Pending (in-progress) check -> wait (ci-pending).
    const pending = await evalForge({ readChecks: () => [{ name: 'verify', status: 'IN_PROGRESS', conclusion: null }] });
    expect(pending.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'ci-pending' });

    // Required check listed in merge_ready.required_checks did not run -> wait (ci-pending).
    const missingRequired = await evalForge({
      config: { merge_ready: { required_checks: ['verify', 'pr-lint'] } },
      readChecks: () => [{ name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    });
    expect(missingRequired.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'ci-pending' });

    // Readiness head_sha disagrees with pinned head even when recheckPrHead returns pinned head -> wait (head-moved).
    const readinessMoved = await evalForge({
      config: gateConfig,
      readiness: () => ({ ...staleApproval, head_sha: OTHER_HEAD, blocking_reasons: [] }),
      recheckPrHead: () => HEAD,
    });
    expect(readinessMoved.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'head-moved' });

    // Throwing readChecks or readiness -> wait (unreadable).
    const checksThrow = await evalForge({ readChecks: () => { throw new Error('network down'); } });
    expect(checksThrow.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'unreadable' });
    const readinessThrow = await evalForge({ config: gateConfig, readiness: () => { throw new Error('rate limit'); } });
    expect(readinessThrow.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });

  test('gate 9 (target): runs only in gated-batch; green passes, red/pending/no-reader wait', async () => {
    const okBatch = await evalForge({ mode: 'gated-batch' });
    expect(okBatch.answer).toBe('merge');
    expect(okBatch.gates.map((g) => g.gate)).toEqual(['stack', 'mergeable', 'children', 'base', 'ci', 'target']);

    const redBatch = await evalForge({
      mode: 'gated-batch',
      targetHealthReader: greenTargetReader({
        listCheckRunsSnapshot: () => ({ check_runs: [{ name: 'verify', status: 'completed', conclusion: 'failure' }], truncated: false }),
      }),
    });
    expect(redBatch).toMatchObject({ answer: 'wait', gate: 'target' });

    const noReader = await evalForge({ mode: 'gated-batch', forge: 'gitea', targetHealthReader: null });
    expect(noReader).toMatchObject({ answer: 'wait', gate: 'target' });
  });

  test('gate 4 (stack): quotes branch names and paths containing shell metacharacters in restack command', async () => {
    const older = snapPr({
      number: 10,
      headRefName: 'feat/issue-10;touch$x',
      headSha: OTHER_HEAD,
      files: ['src/a.ts'],
    });
    const res = await evalForge({
      repoRoot: '/repo with space',
      queuePath: '/repo with space/.blackhole/queue.json',
      snapshot: () => ({ status: 'ok', prs: [older, snapPr()], filesSource: 'refs' }),
      git: okGit({ 10: OTHER_HEAD, 20: HEAD }, true),
    });
    const gate = res.gates.find((g) => g.gate === 'stack');
    expect(gate).toMatchObject({ answer: 'delegate', code: 'restack' });
    expect(gate?.command).toContain("--parent-branch 'feat/issue-10;touch$x'");
    expect(gate?.command).toContain("--repo-root '/repo with space'");
    expect(gate?.command).toContain("--queue '/repo with space/.blackhole/queue.json'");
  });
});
