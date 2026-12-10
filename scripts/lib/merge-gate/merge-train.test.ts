import { describe, expect, test } from 'bun:test';
import {
  applyMergeExit,
  classifyPr,
  markMerged,
  parseQueue,
  substituteMergeArgv,
  targetHealthBlock,
  withClassification,
  type TrainPr,
} from './merge-train.ts';
import type { PrReadiness } from './pr-readiness.ts';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const minutesAgo = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();
const SHA = 'a'.repeat(40);

const readiness = (over: Partial<PrReadiness> = {}): PrReadiness => ({
  pr: 7,
  head_sha: SHA,
  gate_run: { status: 'completed', conclusion: 'success' },
  labels: [],
  mergeable: true,
  owner_approved_fresh: null,
  blocking_reasons: [],
  ...over,
});
const ctx = { gated: false, now: NOW, stuckAfterMinutes: 20 };
const none = { gate_absent_since: null };

const entry = (over: Partial<TrainPr> = {}): TrainPr => ({
  pr: 7,
  status: 'merging',
  first_seen_at: minutesAgo(60),
  gate_absent_since: null,
  gate_timeout_reruns: 0,
  rebases: 0,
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
  ];
  for (const [name, r, over, e, cls, since] of cases) {
    test(name, () => {
      const verdict = classifyPr(r, e, { ...ctx, ...over });
      expect(verdict.class).toBe(cls);
      expect(verdict.gate_absent_since).toBe(since);
    });
  }

  test('a gate run that appears clears gate_absent_since', () => {
    const verdict = classifyPr(readiness(), { gate_absent_since: minutesAgo(30) }, ctx);
    expect(verdict.gate_absent_since).toBeNull();
    expect(withClassification(entry({ gate_absent_since: minutesAgo(30) }), verdict).gate_absent_since).toBeNull();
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
  const base = { driftExitCode: 3, gated: false, rebase: rebaseOk };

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
    expect(q.prs[0]).toMatchObject({ pr: 5, status: 'queued', gate_absent_since: null, rebases: 0, gate_timeout_reruns: 0 });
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
});
