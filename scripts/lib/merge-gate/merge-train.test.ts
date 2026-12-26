import { describe, expect, test } from 'bun:test';
import {
  allPathsIgnored,
  applyMergeExit,
  classifyPr,
  evaluateTargetHealth,
  markMerged,
  parseQueue,
  substituteMergeArgv,
  targetHealthBlock,
  withClassification,
  type TargetHealthReader,
  type TrainPr,
} from './merge-train.ts';
import type { PrReadiness } from './pr-readiness.ts';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const minutesAgo = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();
const SHA = 'a'.repeat(40);

const readiness = (over: Partial<PrReadiness> = {}): PrReadiness => ({
  pr: 7,
  head_sha: SHA,
  base_ref: 'main',
  gate_run: { status: 'completed', conclusion: 'success' },
  labels: [],
  mergeable: true,
  owner_approved_fresh: null,
  blocking_reasons: [],
  ...over,
});
const ctx = { gated: false, now: NOW, stuckAfterMinutes: 20, targetBranch: 'main' };
const none = { gate_absent_since: null };

const entry = (over: Partial<TrainPr> = {}): TrainPr => ({
  pr: 7,
  status: 'merging',
  first_seen_at: minutesAgo(60),
  gate_absent_since: null,
  gate_timeout_reruns: 0,
  rebases: 0,
  transient_reruns: 0,
  last_class: null,
  last_reason: null,
  merging_head: SHA,
  merged_at: null,
  ...over,
});

describe('classifyPr', () => {
  const cases: [string, PrReadiness, Partial<typeof ctx>, { gate_absent_since: string | null }, string, string | null][] = [
    ['gate success, mergeable, not gated', readiness(), {}, none, 'ready', null],
    ['gated with a fresh approval', readiness({ labels: ['gate'], owner_approved_fresh: true }), { gated: true }, none, 'ready', null],
    ['gate in_progress', readiness({ gate_run: { status: 'in_progress', conclusion: null } }), {}, none, 'waiting', null],
    ['gate queued', readiness({ gate_run: { status: 'queued', conclusion: null } }), {}, none, 'waiting', null],
    ['gate absent, first sight', readiness({ gate_run: 'absent' }), {}, none, 'waiting', NOW.toISOString()],
    ['gate absent under the threshold', readiness({ gate_run: 'absent' }), {}, { gate_absent_since: minutesAgo(19) }, 'waiting', minutesAgo(19)],
    ['gate absent past the threshold', readiness({ gate_run: 'absent' }), {}, { gate_absent_since: minutesAgo(21) }, 'stuck', minutesAgo(21)],
    ['gate failure', readiness({ gate_run: { status: 'completed', conclusion: 'failure' } }), {}, none, 'blocked', null],
    ['gated, approval not fresh', readiness({ labels: ['gate'], owner_approved_fresh: false }), { gated: true }, none, 'blocked', null],
    ['merge conflict', readiness({ mergeable: false }), {}, none, 'blocked', null],
    ['mergeability unknown', readiness({ mergeable: null }), {}, none, 'waiting', null],
    ['PR no longer open', readiness({ blocking_reasons: ['pr-not-open'], head_sha: '' }), {}, none, 'blocked', null],
    ['head sha unreadable', readiness({ head_sha: '' }), {}, none, 'blocked', null],
    ['non-ignored check still pending, first sight', readiness({ blocking_reasons: ['checks-pending'] }), {}, none, 'waiting', NOW.toISOString()],
    ['non-ignored check still pending under threshold', readiness({ blocking_reasons: ['checks-pending'] }), {}, { gate_absent_since: minutesAgo(19) }, 'waiting', minutesAgo(19)],
    ['non-ignored check still pending past threshold', readiness({ blocking_reasons: ['checks-pending'] }), {}, { gate_absent_since: minutesAgo(21) }, 'stuck', minutesAgo(21)],
    ['check snapshot truncated, first sight', readiness({ gate_run: 'absent', blocking_reasons: ['checks-truncated'] }), {}, none, 'waiting', NOW.toISOString()],
    ['check snapshot truncated under threshold', readiness({ gate_run: 'absent', blocking_reasons: ['checks-truncated'] }), {}, { gate_absent_since: minutesAgo(19) }, 'waiting', minutesAgo(19)],
    ['check snapshot truncated past threshold', readiness({ gate_run: 'absent', blocking_reasons: ['checks-truncated'] }), {}, { gate_absent_since: minutesAgo(21) }, 'stuck', minutesAgo(21)],
    ['check snapshot unreadable, first sight', readiness({ gate_run: 'absent', blocking_reasons: ['checks-unreadable'] }), {}, none, 'waiting', NOW.toISOString()],
    ['check snapshot unreadable under threshold', readiness({ gate_run: 'absent', blocking_reasons: ['checks-unreadable'] }), {}, { gate_absent_since: minutesAgo(19) }, 'waiting', minutesAgo(19)],
    ['check snapshot unreadable past threshold', readiness({ gate_run: 'absent', blocking_reasons: ['checks-unreadable'] }), {}, { gate_absent_since: minutesAgo(21) }, 'stuck', minutesAgo(21)],
  ];
  for (const [name, r, over, e, cls, since] of cases) {
    test(name, () => {
      const verdict = classifyPr(r, e, { ...ctx, ...over });
      expect(verdict.class).toBe(cls);
      expect(verdict.gate_absent_since).toBe(since);
    });
  }

  test('#2872 failed non-gate checks block, naming them', () => {
    const verdict = classifyPr(readiness({ blocking_reasons: ['checks-failed:tests'] }), none, ctx);
    expect(verdict).toMatchObject({ class: 'blocked', reason: 'checks-failed:tests' });
  });

  test('#2872 the needs-chef label blocks, whatever its case and even while the gate runs', () => {
    const verdict = classifyPr(readiness({ labels: ['Needs-Chef'], gate_run: { status: 'queued', conclusion: null } }), none, ctx);
    expect(verdict).toMatchObject({ class: 'blocked', reason: 'needs-chef' });
  });

  test('#2872 a base other than the target blocks unless the entry names that base', () => {
    const stacked = readiness({ base_ref: 'parent' });
    expect(classifyPr(stacked, none, ctx).class).toBe('blocked');
    expect(classifyPr(stacked, { ...none, stacked_into: 'other' }, ctx).class).toBe('blocked');
    expect(classifyPr(stacked, { ...none, stacked_into: 'parent' }, ctx).class).toBe('ready');
    expect(classifyPr(readiness({ base_ref: '' }), { ...none, stacked_into: 'parent' }, ctx).class).toBe('blocked');
  });

  test('#2872 parseQueue keeps stacked_into and rejects a non-string one', () => {
    const q = (extra: Record<string, unknown>) => ({ version: 1, repo: 'o/n', merge_command: ['m'], prs: [{ pr: 1, ...extra }] });
    expect(parseQueue(q({ stacked_into: 'parent' }), NOW.toISOString()).prs[0].stacked_into).toBe('parent');
    expect(() => parseQueue(q({ stacked_into: true }), NOW.toISOString())).toThrow('stacked_into');
  });

  test('a gate run that appears clears gate_absent_since', () => {
    const verdict = classifyPr(readiness(), { gate_absent_since: minutesAgo(30) }, ctx);
    expect(verdict.gate_absent_since).toBeNull();
    expect(withClassification(entry({ gate_absent_since: minutesAgo(30) }), verdict).gate_absent_since).toBeNull();
  });
});

describe('classifyPr skipped gate (#2941)', () => {
  test('#2941 a skipped gate run never merges', () => {
    const verdict = classifyPr(readiness({ gate_run: { status: 'completed', conclusion: 'skipped' } }), none, ctx);
    expect(verdict).toMatchObject({ class: 'blocked', reason: 'gate-skipped' });
  });
});

describe('substituteMergeArgv', () => {
  test('replaces {pr} and {head}', () => {
    expect(substituteMergeArgv(['bash', 'merge.sh', '{pr}', '--head={head}'], 12, SHA)).toEqual(['bash', 'merge.sh', '12', `--head=${SHA}`]);
  });
  test('refuses a head that is not 40-hex and a non-positive PR', () => {
    expect(() => substituteMergeArgv(['x', '{head}'], 1, 'abc; rm -rf /')).toThrow('not a 40-hex sha');
    expect(() => substituteMergeArgv(['x', '{pr}'], 0, SHA)).toThrow('refusing to substitute PR');
  });
});

describe('applyMergeExit', () => {
  const rebaseOk = () => ({ ok: true, detail: 'UPDATED' });
  const base = { driftExitCode: 3, gated: false, nowIso: NOW.toISOString(), rebase: rebaseOk };

  test('first gate timeout re-queues, the second blocks', () => {
    const first = applyMergeExit(entry(), { status: 124, stderr: '' }, base);
    expect(first.action).toBe('rerun');
    expect(first.entry).toMatchObject({ status: 'queued', gate_timeout_reruns: 1, merging_head: null });
    const second = applyMergeExit({ ...first.entry, status: 'merging' }, { status: 124, stderr: '' }, base);
    expect(second.entry.status).toBe('blocked');
  });

  test('drift on a non-gated PR rebases once with the merging head, then blocks', () => {
    const calls: string[] = [];
    const rebase = (head: string) => (calls.push(head), { ok: true, detail: 'UPDATED' });
    const first = applyMergeExit(entry(), { status: 3, stderr: '' }, { ...base, rebase });
    expect(calls).toEqual([SHA]);
    expect(first.action).toBe('rebased');
    expect(first.entry).toMatchObject({ status: 'queued', rebases: 1 });
    const second = applyMergeExit({ ...first.entry, status: 'merging', merging_head: SHA }, { status: 3, stderr: '' }, { ...base, rebase });
    expect(calls).toHaveLength(1);
    expect(second.entry.status).toBe('blocked');
  });

  test('drift on a gated PR never rebases', () => {
    let called = false;
    const out = applyMergeExit(entry(), { status: 3, stderr: '' }, { ...base, gated: true, rebase: () => ((called = true), rebaseOk()) });
    expect(called).toBe(false);
    expect(out.entry.status).toBe('blocked');
  });

  test('a failed rebase blocks with its detail', () => {
    const out = applyMergeExit(entry(), { status: 3, stderr: '' }, { ...base, rebase: () => ({ ok: false, detail: 'CONFLICT' }) });
    expect(out.entry).toMatchObject({ status: 'blocked' });
    expect(out.entry.last_reason).toContain('CONFLICT');
  });

  test('exit 4 blocks by default when transientExitCode is not opted in', () => {
    const out = applyMergeExit(entry(), { status: 4, stderr: 'permanent refusal' }, base);
    expect(out.action).toBe('none');
    expect(out.entry.status).toBe('blocked');
    expect(out.entry.last_reason).toContain('merge command exit 4');
  });

  test('opt-in transientExitCode re-queues up to MAX_TRANSIENT_RERUNS without burning other counters, then blocks', () => {
    let cur = entry();
    for (let i = 1; i <= 3; i++) {
      const out = applyMergeExit({ ...cur, status: 'merging' }, { status: 4, stderr: 'pending secret-scan' }, { ...base, transientExitCode: 4 });
      expect(out.action).toBe('rerun');
      expect(out.entry).toMatchObject({ status: 'queued', merging_head: null, rebases: 0, gate_timeout_reruns: 0, transient_reruns: i });
      expect(out.entry.last_reason).toContain('transient refusal (exit 4)');
      expect(out.entry.last_reason).toContain('pending secret-scan');
      cur = out.entry;
    }
    const capped = applyMergeExit({ ...cur, status: 'merging' }, { status: 4, stderr: 'still pending' }, { ...base, transientExitCode: 4 });
    expect(capped.action).toBe('none');
    expect(capped.entry.status).toBe('blocked');
    expect(capped.entry.last_reason).toContain('persisted after 3 reruns');

    const custom = applyMergeExit(entry(), { status: 7, stderr: '' }, { ...base, transientExitCode: 7 });
    expect(custom.action).toBe('rerun');
    expect(custom.entry).toMatchObject({ status: 'queued', transient_reruns: 1 });
    expect(custom.entry.last_reason).toContain('exit 7');
  });

  test('any other exit blocks and keeps only the stderr tail', () => {
    const out = applyMergeExit(entry(), { status: 1, stderr: `${'x'.repeat(2000)}boom` }, base);
    expect(out.entry.status).toBe('blocked');
    expect(out.entry.last_reason?.endsWith('boom')).toBe(true);
    expect((out.entry.last_reason ?? '').length).toBeLessThan(500);
  });
});

describe('markMerged', () => {
  test('sets merged status and time and clears the head', () => {
    expect(markMerged(entry(), '2026-12-03T12:01:00.000Z')).toMatchObject({ status: 'merged', merged_at: '2026-12-03T12:01:00.000Z', merging_head: null });
  });
});

describe('parseQueue', () => {
  const valid = { version: 1, repo: 'o/n', merge_command: ['bash', 'm.sh', '{pr}'], prs: [{ pr: 5 }] };
  test('defaults every optional field', () => {
    const q = parseQueue(valid, NOW.toISOString());
    expect(q.stuck_after_minutes).toBe(20);
    expect(q.drift_exit_code).toBe(3);
    expect(q.transient_exit_code).toBeNull();
    expect(q.prs[0]).toMatchObject({ pr: 5, status: 'queued', gate_absent_since: null, rebases: 0, gate_timeout_reruns: 0, transient_reruns: 0 });
  });
  test('accepts an opt-in transient_exit_code and rejects invalid values or collisions with drift/timeout', () => {
    expect(parseQueue({ ...valid, transient_exit_code: null }, 'x').transient_exit_code).toBeNull();
    expect(parseQueue({ ...valid, transient_exit_code: 75 }, 'x').transient_exit_code).toBe(75);
    expect(() => parseQueue({ ...valid, transient_exit_code: 0 }, 'x')).toThrow('transient_exit_code');
    expect(() => parseQueue({ ...valid, transient_exit_code: 256 }, 'x')).toThrow('transient_exit_code');
    expect(() => parseQueue({ ...valid, transient_exit_code: '4' }, 'x')).toThrow('transient_exit_code');
    expect(() => parseQueue({ ...valid, transient_exit_code: 3 }, 'x')).toThrow('collide');
    expect(() => parseQueue({ ...valid, drift_exit_code: 9, transient_exit_code: 9 }, 'x')).toThrow('collide');
    expect(() => parseQueue({ ...valid, transient_exit_code: 124 }, 'x')).toThrow('collide');
    expect(() => parseQueue({ ...valid, prs: [{ pr: 5, transient_reruns: -1 }] }, 'x')).toThrow('transient_reruns');
  });
  test('rejects drift_exit_code colliding with GATE_TIMEOUT_EXIT_CODE (124) while accepting valid values', () => {
    expect(parseQueue({ ...valid, drift_exit_code: 9 }, 'x').drift_exit_code).toBe(9);
    expect(parseQueue({ ...valid, drift_exit_code: 9, transient_exit_code: 75 }, 'x')).toMatchObject({
      drift_exit_code: 9,
      transient_exit_code: 75,
    });
    expect(() => parseQueue({ ...valid, drift_exit_code: 124 }, 'x')).toThrow('drift_exit_code (124) must not collide with gate timeout (124)');
    expect(() => parseQueue({ ...valid, drift_exit_code: 124, transient_exit_code: null }, 'x')).toThrow('collide');
    expect(() => parseQueue({ ...valid, drift_exit_code: 124, transient_exit_code: 75 }, 'x')).toThrow('collide');
    expect(() => parseQueue({ ...valid, drift_exit_code: 0 }, 'x')).toThrow('drift_exit_code');
    expect(() => parseQueue({ ...valid, drift_exit_code: 256 }, 'x')).toThrow('drift_exit_code');
  });
  test('rejects invalid files with a reason', () => {
    expect(() => parseQueue({ ...valid, version: 2 }, 'x')).toThrow('version');
    expect(() => parseQueue({ ...valid, repo: 'nope' }, 'x')).toThrow('repo');
    expect(() => parseQueue({ ...valid, merge_command: [] }, 'x')).toThrow('merge_command');
    expect(() => parseQueue({ ...valid, prs: [{ pr: 5 }, { pr: 5 }] }, 'x')).toThrow('repeat');
    expect(() => parseQueue({ ...valid, prs: [{ pr: 5, status: 'weird' }] }, 'x')).toThrow('status');
    expect(() => parseQueue({ ...valid, prs: [{ pr: -1 }] }, 'x')).toThrow('positive integer');
  });
});

describe('parseQueue target_branch', () => {
  const valid = { version: 1, repo: 'o/n', merge_command: ['bash', 'm.sh', '{pr}'], prs: [{ pr: 5 }] };
  test('defaults to main and keeps a declared branch', () => {
    expect(parseQueue(valid, 'x').target_branch).toBe('main');
    expect(parseQueue({ ...valid, target_branch: 'release/1' }, 'x').target_branch).toBe('release/1');
  });
  test('rejects a non-string or empty branch', () => {
    expect(() => parseQueue({ ...valid, target_branch: 7 }, 'x')).toThrow('target_branch');
    expect(() => parseQueue({ ...valid, target_branch: '' }, 'x')).toThrow('target_branch');
  });
});

describe('targetHealthBlock', () => {
  const verdict = (v: 'green' | 'red' | 'pending', over: Record<string, string[]> = {}) => ({ verdict: v, failing: [], pending: [], ignored: [], ...over });
  test('only a green verdict passes', () => {
    expect(targetHealthBlock('main', verdict('green'))).toBeNull();
  });
  test('red names the branch and the failing checks', () => {
    const block = targetHealthBlock('main', verdict('red', { failing: ['verify', 'lint'] }));
    expect(block?.state).toBe('red');
    expect(block?.reason).toContain('main');
    expect(block?.reason).toContain('verify, lint');
  });
  test('pending names the pending checks', () => {
    const block = targetHealthBlock('main', verdict('pending', { pending: ['verify'] }));
    expect(block?.state).toBe('pending');
    expect(block?.reason).toContain('verify');
  });
  test('a pending verdict from missing config names the config key', () => {
    const block = targetHealthBlock('main', { ...verdict('pending', { pending: ['Release Notes Gate'] }), missing_config: 'merge_ready.required_checks' });
    expect(block?.reason).toContain('Release Notes Gate');
    expect(block?.reason).toContain('missing_config merge_ready.required_checks');
  });
  test('a failed read blocks with its message', () => {
    const block = targetHealthBlock('main', new Error('rate limited'));
    expect(block?.state).toBe('unreadable');
    expect(block?.reason).toContain('rate limited');
  });
  test('red_only policy allows pending while still blocking red and unreadable', () => {
    expect(targetHealthBlock('main', verdict('pending', { pending: ['verify main'] }), 'red_only')).toBeNull();
    expect(targetHealthBlock('main', verdict('green'), 'red_only')).toBeNull();
    expect(targetHealthBlock('main', verdict('red', { failing: ['verify main'] }), 'red_only')?.state).toBe('red');
    expect(targetHealthBlock('main', new Error('timeout'), 'red_only')?.state).toBe('unreadable');
  });
  test('red_only policy still blocks a pending verdict whose required check never ran (missing_config)', () => {
    const neverRan = { ...verdict('pending', { pending: ['verfy main'] }), missing_config: 'merge_ready.required_checks' };
    const block = targetHealthBlock('main', neverRan, 'red_only');
    expect(block?.state).toBe('pending');
    expect(block?.reason).toContain('missing_config merge_ready.required_checks');
  });
});

describe('evaluateTargetHealth walkback', () => {
  const tip = '1'.repeat(40);
  const mid = '2'.repeat(40);
  const base = '3'.repeat(40);
  const snap = (rows: { name: string; status: string; conclusion: string | null }[]) => ({ check_runs: rows, check_runs_total_count: rows.length });

  test('allPathsIgnored matches nested ignored globs and rejects empty or mixed lists', () => {
    expect(allPathsIgnored(['memory/AGENTS.md', 'memory/sub/notes.md'], ['memory/**'])).toBe(true);
    expect(allPathsIgnored(['memory/AGENTS.md', 'apps/invest/a.ts'], ['memory/**'])).toBe(false);
    expect(allPathsIgnored([], ['memory/**'])).toBe(false);
    expect(allPathsIgnored(['memory/AGENTS.md'], [])).toBe(false);
  });

  test('walks back over memory/**-only commits to judge the last non-ignored commit', () => {
    const reader: TargetHealthReader = {
      viewBranchHeadSha: () => tip,
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: (_repo, sha) =>
        sha === base ? snap([{ name: 'verify main', status: 'completed', conclusion: 'success' }]) : snap([]),
      viewCommitSummary: (_repo, sha) =>
        sha === tip
          ? { sha: tip, files: ['memory/AGENTS.md'], parentShas: [mid], filesTruncated: false }
          : { sha: mid, files: ['memory/log.md'], parentShas: [base], filesTruncated: false },
    };
    const verdict = evaluateTargetHealth(
      { repo: 'o/n', branch: 'main', required: ['verify main'], ignored: [], ignoredPaths: ['memory/**'] },
      reader,
    );
    expect(verdict.verdict).toBe('green');
  });

  test('walks back over memory/**-only commits and returns red if the prior commit failed', () => {
    const reader: TargetHealthReader = {
      viewBranchHeadSha: () => tip,
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: (_repo, sha) =>
        sha === base ? snap([{ name: 'verify main', status: 'completed', conclusion: 'failure' }]) : snap([]),
      viewCommitSummary: () => ({ sha: tip, files: ['memory/AGENTS.md'], parentShas: [base], filesTruncated: false }),
    };
    const verdict = evaluateTargetHealth(
      { repo: 'o/n', branch: 'main', required: ['verify main'], ignored: [], ignoredPaths: ['memory/**'] },
      reader,
    );
    expect(verdict).toMatchObject({ verdict: 'red', failing: ['verify main'] });
  });

  test('stops walking and fails closed when a commit touches non-ignored paths or is truncated', () => {
    const mixed: TargetHealthReader = {
      viewBranchHeadSha: () => tip,
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: (_repo, sha) =>
        sha === base ? snap([{ name: 'verify main', status: 'completed', conclusion: 'success' }]) : snap([]),
      viewCommitSummary: () => ({ sha: tip, files: ['memory/AGENTS.md', 'apps/invest/page.tsx'], parentShas: [base], filesTruncated: false }),
    };
    expect(
      evaluateTargetHealth({ repo: 'o/n', branch: 'main', required: ['verify main'], ignored: [], ignoredPaths: ['memory/**'] }, mixed),
    ).toMatchObject({ verdict: 'pending', missing_config: 'merge_ready.required_checks' });

    const truncated: TargetHealthReader = {
      ...mixed,
      viewCommitSummary: () => ({ sha: tip, files: ['memory/AGENTS.md'], parentShas: [base], filesTruncated: true }),
    };
    expect(
      evaluateTargetHealth({ repo: 'o/n', branch: 'main', required: ['verify main'], ignored: [], ignoredPaths: ['memory/**'] }, truncated),
    ).toMatchObject({ verdict: 'pending', missing_config: 'merge_ready.required_checks' });
  });

  test('stops at a red check on a commit it walks back over, even when the commit below is green', () => {
    const reader: TargetHealthReader = {
      viewBranchHeadSha: () => tip,
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: (_repo, sha) =>
        snap(sha === tip ? [] : [{ name: sha === mid ? 'secret-scan' : 'verify main', status: 'completed', conclusion: sha === mid ? 'failure' : 'success' }]),
      viewCommitSummary: (_repo, sha) => ({ sha, files: ['memory/AGENTS.md'], parentShas: [sha === tip ? mid : base], filesTruncated: false }),
    };
    expect(
      evaluateTargetHealth({ repo: 'o/n', branch: 'main', required: ['verify main'], ignored: [], ignoredPaths: ['memory/**'] }, reader),
    ).toMatchObject({ verdict: 'red', failing: ['secret-scan'] });
  });

  test('never walks past a red check on the tip commit itself', () => {
    let summaryCalls = 0;
    const reader: TargetHealthReader = {
      viewBranchHeadSha: () => tip,
      listWorkflowRunsForSha: () => [],
      listCheckRunsSnapshot: () => snap([{ name: 'secret-scan', status: 'completed', conclusion: 'failure' }]),
      viewCommitSummary: () => {
        summaryCalls++;
        return { sha: tip, files: ['memory/AGENTS.md'], parentShas: [base], filesTruncated: false };
      },
    };
    expect(
      evaluateTargetHealth({ repo: 'o/n', branch: 'main', required: ['verify main'], ignored: [], ignoredPaths: ['memory/**'] }, reader),
    ).toMatchObject({ verdict: 'red', failing: ['secret-scan'] });
    expect(summaryCalls).toBe(0);
  });
});

describe('evaluateTargetHealth cancelled runs (#2937)', () => {
  const row = (id: number, conclusion: string, suite: number) => ({ id, name: 'verify', status: 'completed', conclusion, check_suite: { id: suite } });
  const run = (suite: number, conclusion: string, event = 'push') =>
    ({ name: 'ci', status: 'completed', conclusion, check_suite_id: suite, workflow_id: 5, event, head_branch: 'main', pull_requests: [] });
  const judge = (rows: ReturnType<typeof row>[], runs: ReturnType<typeof run>[]) => {
    let runReads = 0;
    const reader = {
      viewBranchHeadSha: () => SHA,
      listCheckRunsSnapshot: () => ({ check_runs: rows, check_runs_total_count: rows.length }),
      listWorkflowRunsForSha: () => {
        runReads++;
        return runs;
      },
      viewCommitSummary: () => ({ sha: SHA, files: [], parentShas: [], filesTruncated: false }),
    };
    const health = evaluateTargetHealth({ repo: 'o/n', branch: 'main', required: ['verify'], ignored: [] }, reader);
    return { health, runReads };
  };

  test('#2937 a cancelled push run beside a successful run of its workflow does not hold the target', () => {
    for (const [first, second] of [['cancelled', 'success'], ['success', 'cancelled']]) {
      expect(judge([row(1, first, 11), row(2, second, 12)], [run(11, first), run(12, second)]).health).toMatchObject({ verdict: 'green', failing: [] });
    }
  });

  test('#2937 a failure, a lone cancelled run and an unproved producer stay red', () => {
    expect(judge([row(1, 'failure', 11), row(2, 'success', 12)], [run(11, 'failure'), run(12, 'success')]).health.verdict).toBe('red');
    expect(judge([row(1, 'cancelled', 11)], [run(11, 'cancelled')]).health.verdict).toBe('red');
    const dispatch = [run(11, 'cancelled', 'workflow_dispatch'), run(12, 'success', 'workflow_dispatch')];
    expect(judge([row(1, 'cancelled', 11), row(2, 'success', 12)], dispatch).health.verdict).toBe('red');
  });

  test('#2937 an unreadable runs read judges without producers, and an ignored check reads none', () => {
    let runReads = 0;
    const health = (rows: ReturnType<typeof row>[], ignored: string[]) =>
      evaluateTargetHealth(
        { repo: 'o/n', branch: 'main', required: [], ignored },
        {
          viewBranchHeadSha: () => SHA,
          listCheckRunsSnapshot: () => ({ check_runs: rows, check_runs_total_count: rows.length }),
          listWorkflowRunsForSha: () => {
            runReads++;
            throw new Error('HTTP 403');
          },
          viewCommitSummary: () => ({ sha: SHA, files: [], parentShas: [], filesTruncated: false }),
        },
      );
    const preview = { ...row(2, 'failure', 12), name: 'Vercel' };
    expect(health([row(1, 'success', 11), preview], ['^Vercel']).verdict).toBe('green');
    expect(runReads).toBe(0);
    expect(health([row(1, 'failure', 11)], [])).toMatchObject({ verdict: 'red', failing: ['verify'] });
    expect(runReads).toBe(1);
  });

  test('#2937 the workflow runs are read only when a check did not pass', () => {
    expect(judge([row(1, 'success', 11)], []).runReads).toBe(0);
    expect(judge([row(1, 'cancelled', 11)], []).runReads).toBe(1);
  });
});

describe('classifyPr draft (#2937)', () => {
  test('#2937 a draft PR waits instead of being ready', () => {
    expect(classifyPr(readiness({ blocking_reasons: ['draft'] }), none, ctx)).toEqual({ class: 'waiting', reason: 'draft', gate_absent_since: null });
  });
});
