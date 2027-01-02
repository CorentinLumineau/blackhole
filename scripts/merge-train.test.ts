import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { cleanupDirEntries, makeTempDir } from './lib/fs.ts';
import { resolveArchiveRetention } from './lib/state-write-guard.ts';
import { MERGE_COMMAND_TIMEOUT_MS, MERGE_TRAIN_LOCK_LEASE_MS } from './lib/merge-gate/merge-train.ts';
import type { CiVerdict } from './lib/merge-gate/ci-verdict.ts';
import type { PrReadiness } from './lib/merge-gate/pr-readiness.ts';
import type { PrLanding } from './lib/forge-adapter/pr-landing.ts';
import { main, makeDeps, runStep, spawnMerge, type MainIo, type StepDeps, type StepRun } from './merge-train.ts';
import { realDeps as peerRealDeps, run as runPeerCampaigns } from './peer-campaigns.ts';

const T0 = new Date('2026-12-03T12:00:00.000Z');
const sha = (pr: number): string => String(pr % 10).repeat(40);
const readiness = (pr: number, over: Partial<PrReadiness> = {}): PrReadiness => ({
  pr,
  head_sha: sha(pr),
  base_ref: 'main',
  gate_run: { status: 'completed', conclusion: 'success' },
  labels: [],
  mergeable: true,
  owner_approved_fresh: null,
  blocking_reasons: [],
  ...over,
});
const OPEN: PrLanding = { state: 'open', mergedAt: null, mergeCommitSha: null };
const MERGED: PrLanding = { state: 'merged', mergedAt: '2026-12-03T12:05:00.000Z', mergeCommitSha: 'f'.repeat(40) };

const GREEN: CiVerdict = { verdict: 'green', failing: [], pending: [], ignored: [] };

type Harness = {
  deps: StepDeps;
  merged: number[];
  mergeArgv: string[][];
  rebased: { pr: number; head: string }[];
  targetReads: string[];
  heartbeats: number;
  events: string[];
  state: { target: CiVerdict | Error; now: Date; readiness: Record<number, PrReadiness>; landing: Record<number, PrLanding | null>; exit: number; throwOnMerge: boolean; alive: boolean };
};

const harness = (): Harness => {
  const state: Harness['state'] = { target: GREEN, now: T0, readiness: {}, landing: {}, exit: 0, throwOnMerge: false, alive: true };
  const h: Harness = { targetReads: [], merged: [], mergeArgv: [], rebased: [], heartbeats: 0, events: [], state, deps: undefined as unknown as StepDeps };
  h.deps = {
    now: () => state.now,
    targetHealth: (repo, branch) => {
      h.targetReads.push(`${repo}@${branch}`);
      if (state.target instanceof Error) throw state.target;
      return state.target;
    },
    readiness: (_repo, pr) => {
      h.events.push(`readiness:${pr}`);
      return state.readiness[pr] ?? readiness(pr);
    },
    landing: (_repo, pr) => {
      h.events.push(`landing:${pr}`);
      return pr in state.landing ? state.landing[pr] : OPEN;
    },
    runMerge: (argv) => {
      h.events.push('merge');
      if (state.throwOnMerge) throw new Error('spawn failed');
      h.mergeArgv.push(argv);
      const pr = Number(argv[2]);
      h.merged.push(pr);
      if (state.exit === 0) state.landing[pr] = MERGED;
      return { status: state.exit, stderr: state.exit === 0 ? '' : 'merge failed' };
    },
    updateBranch: (_repo, pr, head) => {
      h.rebased.push({ pr, head });
      return { verdict: 'UPDATED' };
    },
    pendingLabel: 'owner-gate',
    pidAlive: () => state.alive,
    refreshHeartbeat: () => {
      h.heartbeats += 1;
      h.events.push('heartbeat');
    },
  };
  return h;
};

describe('merge-train step', () => {
  let dir: string;
  let queuePath: string;
  const writeQueue = (prs: unknown[], extra: Record<string, unknown> = {}): void => {
    fs.writeFileSync(queuePath, JSON.stringify({ version: 1, repo: 'o/n', merge_command: ['bash', 'merge.sh', '{pr}', '{head}'], prs, ...extra }, null, 2));
  };
  const readQueue = () => JSON.parse(fs.readFileSync(queuePath, 'utf-8')) as { prs: Record<string, unknown>[] };
  const entryOf = (pr: number) => readQueue().prs.find((p) => p.pr === pr) as Record<string, unknown>;

  beforeEach(() => {
    dir = makeTempDir('merge-train');
    queuePath = path.join(dir, 'merge-train.json');
  });
  afterEach(() => {
    cleanupDirEntries(dir);
    fs.rmdirSync(dir);
  });

  test('stops reading at the ready PR it merges: later PRs get no landing or readiness read that step (#3238)', () => {
    writeQueue([{ pr: 1 }, { pr: 2 }, { pr: 3, status: 'blocked', last_reason: 'gate-failure' }, { pr: 4 }, { pr: 5, status: 'merged' }, { pr: 6, status: 'dropped' }, { pr: 7, last_class: 'stuck', last_reason: 'gate run absent' }]);
    const h = harness();
    const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(run.result.action).toBe('merged');
    expect(run.result.pr).toBe(1);
    expect(h.events.filter((e) => e.startsWith('readiness:'))).toEqual(['readiness:1']);
    expect(h.events.filter((e) => e.startsWith('landing:'))).toEqual(['landing:1', 'landing:1']);
    expect(run.result.classes).toEqual([
      { pr: 1, class: 'ready', reason: 'gate passed' },
      { pr: 2, class: 'waiting', reason: 'not read: #1 merges first' },
      { pr: 3, class: 'blocked', reason: 'gate-failure' },
      { pr: 4, class: 'waiting', reason: 'not read: #1 merges first' },
      { pr: 7, class: 'stuck', reason: 'gate run absent' },
    ]);
    expect(entryOf(2).status).toBe('queued');
    expect(entryOf(3).status).toBe('blocked');
    // The next step reads from the front again and reaches #2.
    const next = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(next.result.pr).toBe(2);
  });

  test('time in which a PR was not read does not count for its stuck report (#3918)', () => {
    writeQueue([{ pr: 1 }, { pr: 2 }, { pr: 3, last_class: 'stuck', last_reason: 'gate run absent for 21 min', gate_absent_since: '2026-12-03T10:00:00.000Z' }]);
    const h = harness();
    const pending = { blocking_reasons: ['checks-pending'] };
    h.state.readiness = { 1: readiness(1, pending), 2: readiness(2, pending), 3: readiness(3, { gate_run: 'absent' }) };
    const stepAt = (minutes: number) => {
      h.state.now = new Date(T0.getTime() + minutes * 60_000);
      const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
      return run.result.classes.find((c) => c.pr === 2);
    };
    expect(stepAt(0)).toEqual({ pr: 2, class: 'waiting', reason: 'checks pending' });
    expect(entryOf(2).gate_absent_since).toBe(T0.toISOString());
    h.state.readiness[1] = readiness(1);
    expect(stepAt(5)).toEqual({ pr: 2, class: 'waiting', reason: 'not read: #1 merges first' });
    expect(entryOf(3).gate_absent_since).toBe('2026-12-03T10:00:00.000Z');
    expect(stepAt(36)).toEqual({ pr: 2, class: 'waiting', reason: 'checks pending' });
    expect(stepAt(57)).toEqual({ pr: 2, class: 'stuck', reason: 'checks pending for 21 min' });
  });

  test('a PR that is not read keeps a blocked class with its stored reason (#3918)', () => {
    writeQueue([{ pr: 1 }, { pr: 2 }]);
    const h = harness();
    h.state.readiness = { 1: readiness(1, { blocking_reasons: ['checks-pending'] }), 2: readiness(2, { labels: ['needs-chef'] }) };
    const classOf2 = () => (runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>).result.classes.find((c) => c.pr === 2);
    expect(classOf2()).toEqual({ pr: 2, class: 'blocked', reason: 'needs-chef' });
    expect(entryOf(2).status).toBe('queued');
    h.state.readiness[1] = readiness(1);
    expect(classOf2()).toEqual({ pr: 2, class: 'blocked', reason: 'needs-chef' });
    expect(h.merged).toEqual([1]);
    expect(entryOf(2).status).toBe('queued');
  });

  test('a held target reads the whole queue: nothing merges, so later PRs still reconcile (#3238)', () => {
    writeQueue([{ pr: 1 }, { pr: 2 }]);
    const h = harness();
    h.state.target = { verdict: 'red', failing: ['verify main'], pending: [], ignored: [] };
    h.state.landing[2] = MERGED;
    const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(run.result.action).toBe('none');
    expect(run.result.target).toBeDefined();
    expect(h.targetReads).toHaveLength(1);
    expect(h.events.filter((e) => e.startsWith('landing:'))).toEqual(['landing:1', 'landing:2']);
    expect(run.result.classes).toEqual([{ pr: 1, class: 'ready', reason: 'gate passed' }]);
    expect(entryOf(2).status).toBe('merged');
  });

  test('a ready retry of an expired block does not stop the reads: a fresh ready PR later in the queue goes first', () => {
    writeQueue([{ pr: 1, status: 'blocked', last_reason: 'merge command exit 4', expiring_block_since: '2026-12-03T09:00:00.000Z' }, { pr: 2 }]);
    const h = harness();
    const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(h.events.filter((e) => e.startsWith('readiness:'))).toEqual(['readiness:1', 'readiness:2']);
    expect(run.result.pr).toBe(2);
  });

  test('a stuck PR is reported and skipped; the later ready PR merges in the same call', () => {
    writeQueue([{ pr: 1, gate_absent_since: '2026-12-03T10:00:00.000Z' }, { pr: 2 }]);
    const h = harness();
    h.state.readiness[1] = readiness(1, { gate_run: 'absent' });
    const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(run.result.action).toBe('merged');
    expect(run.result.pr).toBe(2);
    expect(run.result.classes).toEqual([{ pr: 1, class: 'stuck', reason: expect.any(String) }, { pr: 2, class: 'ready', reason: 'gate passed' }]);
    expect(entryOf(1).status).toBe('queued');
    expect(entryOf(2)).toMatchObject({ status: 'merged', merging_head: null });
  });

  test('at most one PR merges per call and the merge command receives {pr} and {head}', () => {
    writeQueue([{ pr: 1 }, { pr: 2 }]);
    const h = harness();
    runStep(queuePath, h.deps);
    expect(h.merged).toEqual([1]);
    expect(h.mergeArgv[0]).toEqual(['bash', 'merge.sh', '1', sha(1)]);
    expect(entryOf(2).status).toBe('queued');
  });

  test('restart resume: gate_absent_since persists and a later fresh call classifies stuck', () => {
    writeQueue([{ pr: 1 }]);
    const h = harness();
    h.state.readiness[1] = readiness(1, { gate_run: 'absent' });
    const first = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(first.result.classes[0].class).toBe('waiting');
    expect(entryOf(1).gate_absent_since).toBe(T0.toISOString());
    const later = harness();
    later.state.readiness[1] = readiness(1, { gate_run: 'absent' });
    later.state.now = new Date(T0.getTime() + 21 * 60_000);
    const second = runStep(queuePath, later.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(second.result.classes[0].class).toBe('stuck');
    expect(later.merged).toEqual([]);
  });

  test('an entry left merging whose landing reads merged is reconciled without re-running the merge', () => {
    writeQueue([{ pr: 1, status: 'merging', merging_head: sha(1) }]);
    const h = harness();
    h.state.landing[1] = MERGED;
    const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(h.merged).toEqual([]);
    expect(run.result.action).toBe('none');
    expect(entryOf(1)).toMatchObject({ status: 'merged', merged_at: MERGED.mergedAt });
  });

  test('an entry left merging whose landing reads open is merged at most once across calls', () => {
    writeQueue([{ pr: 1, status: 'merging', merging_head: sha(1) }]);
    const h = harness();
    runStep(queuePath, h.deps);
    runStep(queuePath, h.deps);
    expect(h.merged).toEqual([1]);
    expect(entryOf(1).status).toBe('merged');
  });

  test('a PR closed without merging is dropped; an unreadable landing leaves a merging entry alone', () => {
    writeQueue([{ pr: 1 }, { pr: 2, status: 'merging', merging_head: sha(2) }]);
    const h = harness();
    h.state.landing[1] = { state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null };
    h.state.landing[2] = null;
    runStep(queuePath, h.deps);
    expect(h.merged).toEqual([]);
    expect(entryOf(1).status).toBe('dropped');
    expect(entryOf(2).status).toBe('merging');
  });

  test('a queued, merging, or blocked PR whose landing is folded-into is dropped with zero readiness reads (#4073)', () => {
    writeQueue([
      { pr: 1 },
      { pr: 2 },
      { pr: 3, status: 'merging', merging_head: sha(3) },
      { pr: 4, status: 'merging', merging_head: sha(4) },
      { pr: 5, status: 'blocked', merging_head: sha(5), last_reason: 'gate-failure' },
    ]);
    const h = harness();
    h.state.landing[1] = { state: 'folded-into', mergedAt: null, mergeCommitSha: null, foldedIntoPr: 99 };
    h.state.landing[2] = { state: 'folded-into', mergedAt: null, mergeCommitSha: null, foldedIntoPr: null };
    h.state.landing[3] = { state: 'folded-into', mergedAt: null, mergeCommitSha: null, foldedIntoPr: 100 };
    h.state.landing[4] = { state: 'folded-into', mergedAt: null, mergeCommitSha: null };
    h.state.landing[5] = { state: 'folded-into', mergedAt: null, mergeCommitSha: null, foldedIntoPr: 101 };
    const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(run.result.action).toBe('none');
    expect(h.merged).toEqual([]);
    expect(h.events.filter((e) => e.startsWith('readiness:'))).toEqual([]);
    expect(entryOf(1)).toMatchObject({ status: 'dropped', merging_head: null, last_reason: 'folded into #99' });
    expect(entryOf(2)).toMatchObject({ status: 'dropped', merging_head: null, last_reason: 'folded into another PR' });
    expect(entryOf(3)).toMatchObject({ status: 'dropped', merging_head: null, last_reason: 'folded into #100' });
    expect(entryOf(4)).toMatchObject({ status: 'dropped', merging_head: null, last_reason: 'folded into another PR' });
    expect(entryOf(5)).toMatchObject({ status: 'dropped', merging_head: null, last_reason: 'folded into #101' });
  });

  test('a blocked entry whose PR was merged or closed by hand is reconciled to merged or dropped', () => {
    writeQueue([{ pr: 1, status: 'blocked', last_reason: 'x' }, { pr: 2, status: 'blocked' }, { pr: 3, status: 'blocked' }]);
    const h = harness();
    h.state.landing[1] = MERGED;
    h.state.landing[2] = { state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null };
    h.state.landing[3] = null;
    runStep(queuePath, h.deps);
    expect(entryOf(1)).toMatchObject({ status: 'merged', merged_at: MERGED.mergedAt });
    expect(entryOf(2).status).toBe('dropped');
    expect(entryOf(3).status).toBe('blocked');
  });

  test('the merge command timeout is shorter than the lock lease, so a lock is never reclaimed under a live merge', () => {
    expect(MERGE_COMMAND_TIMEOUT_MS).toBeLessThan(MERGE_TRAIN_LOCK_LEASE_MS);
  });

  test('gate timeout re-queues once and a second timeout blocks the PR for good', () => {
    writeQueue([{ pr: 1 }]);
    const h = harness();
    h.state.exit = 124;
    expect((runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>).result.action).toBe('rerun');
    expect(entryOf(1)).toMatchObject({ status: 'queued', gate_timeout_reruns: 1 });
    runStep(queuePath, h.deps);
    expect(entryOf(1).status).toBe('blocked');
    runStep(queuePath, h.deps);
    expect(h.merged).toEqual([1, 1]);
  });

  test('base drift on a non-gated PR rebases once through updateBranch with the merged head', () => {
    writeQueue([{ pr: 1 }]);
    const h = harness();
    h.state.exit = 3;
    expect((runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>).result.action).toBe('rebased');
    expect(h.rebased).toEqual([{ pr: 1, head: sha(1) }]);
    expect(entryOf(1)).toMatchObject({ status: 'queued', rebases: 1 });
    runStep(queuePath, h.deps);
    expect(h.rebased).toHaveLength(1);
    expect(entryOf(1).status).toBe('blocked');
  });

  test('base drift on an owner-gated PR is blocked and never rebased', () => {
    writeQueue([{ pr: 1 }]);
    const h = harness();
    h.state.exit = 3;
    h.state.readiness[1] = readiness(1, { labels: ['owner-gate'], owner_approved_fresh: true });
    runStep(queuePath, h.deps);
    expect(h.rebased).toEqual([]);
    expect(entryOf(1).status).toBe('blocked');
  });

  test('exit 4 blocks by default; opt-in transient_exit_code re-queues up to 3 times then blocks', () => {
    writeQueue([{ pr: 1 }]);
    const def = harness();
    def.state.exit = 4;
    const blockedByDefault = runStep(queuePath, def.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(blockedByDefault.result.action).toBe('none');
    expect(entryOf(1).status).toBe('blocked');

    writeQueue([{ pr: 1 }], { transient_exit_code: 4 });
    const h = harness();
    h.state.exit = 4;
    for (let i = 1; i <= 3; i++) {
      const rerun = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
      expect(rerun.result.action).toBe('rerun');
      expect(entryOf(1)).toMatchObject({ status: 'queued', merging_head: null, rebases: 0, gate_timeout_reruns: 0, transient_reruns: i });
      expect(String(entryOf(1).last_reason)).toContain('transient refusal (exit 4)');
    }
    const capped = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(capped.result.action).toBe('none');
    expect(entryOf(1).status).toBe('blocked');

    writeQueue([{ pr: 1 }], { transient_exit_code: 4 });
    const recovers = harness();
    recovers.state.exit = 4;
    expect((runStep(queuePath, recovers.deps) as Extract<StepRun, { exitCode: 0 }>).result.action).toBe('rerun');
    recovers.state.exit = 0;
    const merged = runStep(queuePath, recovers.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(merged.result.action).toBe('merged');
    expect(entryOf(1).status).toBe('merged');
  });

  test('checks-pending, checks-truncated, and checks-unreadable return waiting then stuck after stuck_after_minutes', () => {
    for (const reason of ['checks-pending', 'checks-truncated', 'checks-unreadable'] as const) {
      writeQueue([{ pr: 1 }, { pr: 2 }]);
      const first = harness();
      first.state.readiness[1] = readiness(1, {
        gate_run: reason === 'checks-pending' ? { status: 'completed', conclusion: 'success' } : 'absent',
        blocking_reasons: [reason],
      });
      const r1 = runStep(queuePath, first.deps) as Extract<StepRun, { exitCode: 0 }>;
      expect(r1.result.classes[0].class).toBe('waiting');
      expect(entryOf(1).gate_absent_since).toBe(T0.toISOString());

      const later = harness();
      later.state.now = new Date(T0.getTime() + 21 * 60_000);
      later.state.readiness[1] = readiness(1, {
        gate_run: reason === 'checks-pending' ? { status: 'completed', conclusion: 'success' } : 'absent',
        blocking_reasons: [reason],
      });
      const r2 = runStep(queuePath, later.deps) as Extract<StepRun, { exitCode: 0 }>;
      expect(r2.result.classes[0].class).toBe('stuck');
    }
  });

  test('#2937 a draft PR waits without a merge attempt and merges once marked ready on the same head', () => {
    writeQueue([{ pr: 1 }]);
    const h = harness();
    h.state.readiness[1] = readiness(1, { blocking_reasons: ['draft'] });
    h.state.exit = 1;
    const draft = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(draft.result.classes).toEqual([{ pr: 1, class: 'waiting', reason: 'draft' }]);
    expect(h.mergeArgv).toEqual([]);
    expect(entryOf(1)).toMatchObject({ status: 'queued', merging_head: null });

    h.state.readiness[1] = readiness(1);
    h.state.exit = 0;
    const ready = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(ready.result).toMatchObject({ action: 'merged', pr: 1 });
  });

  test('a blocked entry is automatically re-evaluated when its forge head SHA advances past merging_head', () => {
    const oldHead = sha(1);
    const newHead = 'e'.repeat(40);
    writeQueue([{ pr: 1, status: 'blocked', merging_head: oldHead, rebases: 1, gate_timeout_reruns: 1, transient_reruns: 3, last_reason: 'merge command exit 1: conflict' }]);

    // Same head SHA keeps the entry blocked.
    const same = harness();
    same.state.readiness[1] = readiness(1, { head_sha: oldHead });
    const stayed = runStep(queuePath, same.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(stayed.result.action).toBe('none');
    expect(stayed.result.classes).toEqual([{ pr: 1, class: 'blocked', reason: 'merge command exit 1: conflict' }]);
    expect(entryOf(1).status).toBe('blocked');

    // Advancing head SHA with pending checks unblocks to queued/waiting and resets retry counters.
    const waiting = harness();
    waiting.state.readiness[1] = readiness(1, { head_sha: newHead, blocking_reasons: ['checks-pending'] });
    const requeued = runStep(queuePath, waiting.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(requeued.result.action).toBe('none');
    expect(requeued.result.classes).toEqual([{ pr: 1, class: 'waiting', reason: 'checks pending' }]);
    expect(entryOf(1)).toMatchObject({ status: 'queued', merging_head: null, rebases: 0, gate_timeout_reruns: 0, transient_reruns: 0 });

    // Advancing head SHA directly from blocked with green checks merges in the same step.
    writeQueue([{ pr: 1, status: 'blocked', merging_head: oldHead, last_reason: 'merge command exit 1: old' }]);
    const ready = harness();
    ready.state.readiness[1] = readiness(1, { head_sha: newHead });
    const merged = runStep(queuePath, ready.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(merged.result.action).toBe('merged');
    expect(merged.result.pr).toBe(1);
    expect(entryOf(1).status).toBe('merged');
  });

  test('exit 0 with the landing not confirmed leaves the entry merging for the next reconcile', () => {
    writeQueue([{ pr: 1 }]);
    const h = harness();
    h.deps.runMerge = () => ({ status: 0, stderr: '' });
    const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
    expect(run.result.action).toBe('none');
    expect(entryOf(1).status).toBe('merging');
  });

  describe('a refusal that waiting can clear never holds the train for good', () => {
    const minutes = (n: number): Date => new Date(T0.getTime() + n * 60_000);
    const steps = (h: Harness, count: number, from = 0, every = 5): void => {
      for (let i = 0; i < count; i++) {
        h.state.now = minutes(from + i * every);
        runStep(queuePath, h.deps);
      }
    };

    test('transient refusals of every PR during a red main: all of them merge once main recovers, without a new head', () => {
      writeQueue([{ pr: 1 }, { pr: 2 }, { pr: 3 }], { transient_exit_code: 4 });
      const h = harness();
      h.state.exit = 4;
      steps(h, 12, 0, 1);
      h.state.exit = 0;
      steps(h, 12, 12);
      expect([1, 2, 3].map((pr) => entryOf(pr).status)).toEqual(['merged', 'merged', 'merged']);
    });

    test('an expired transient block gets one attempt per window, so a PR that keeps being refused does not crowd out the next one', () => {
      writeQueue([{ pr: 1 }], { transient_exit_code: 4, stuck_after_minutes: 20 });
      const h = harness();
      h.state.exit = 4;
      steps(h, 4, 0, 1);
      expect(entryOf(1).status).toBe('blocked');
      h.state.now = minutes(22);
      runStep(queuePath, h.deps);
      expect(h.merged).toHaveLength(4);
      h.state.now = minutes(24);
      runStep(queuePath, h.deps);
      expect(h.merged).toHaveLength(5);
      expect(entryOf(1).status).toBe('blocked');
      h.state.now = minutes(30);
      runStep(queuePath, h.deps);
      expect(h.merged).toHaveLength(5);
    });

    test('with steps further apart than the window, a PR that is always refused does not keep the others from merging', () => {
      writeQueue([{ pr: 1 }, { pr: 2 }, { pr: 3 }], { transient_exit_code: 4 });
      const h = harness();
      h.state.exit = 4;
      steps(h, 12, 0, 1);
      const merge = h.deps.runMerge;
      h.deps.runMerge = (argv) => {
        h.state.exit = argv[2] === '1' ? 4 : 0;
        return merge(argv);
      };
      steps(h, 4, 60, 30);
      expect([1, 2, 3].map((pr) => entryOf(pr).status)).toEqual(['blocked', 'merged', 'merged']);
    });

    test('a head pushed while an expired block waits for its attempt clears the counters', () => {
      writeQueue([{ pr: 1 }], { transient_exit_code: 4 });
      const h = harness();
      h.state.exit = 4;
      steps(h, 4, 0, 1);
      h.state.target = { ...GREEN, verdict: 'red', failing: ['ci'] };
      steps(h, 1, 30);
      expect(entryOf(1)).toMatchObject({ status: 'queued', transient_reruns: 3 });
      h.state.readiness[1] = readiness(1, { head_sha: 'a'.repeat(40) });
      steps(h, 1, 31);
      expect(entryOf(1)).toMatchObject({ status: 'queued', transient_reruns: 0, expiring_block_since: null });
    });

    test('a failed command, a repeated gate timeout and a repeated drift stay blocked however long the train waits', () => {
      for (const exit of [1, 124, 3]) {
        writeQueue([{ pr: 1 }], { transient_exit_code: 4 });
        const h = harness();
        h.state.exit = exit;
        steps(h, 2);
        const attempts = h.merged.length;
        expect(entryOf(1).status).toBe('blocked');
        steps(h, 3, 500);
        expect(h.merged).toHaveLength(attempts);
      }
    });

    test('a merge command that exits 0 without a landing is blocked after the rerun limit and the next PR merges', () => {
      writeQueue([{ pr: 1 }, { pr: 2 }]);
      const h = harness();
      const merge = h.deps.runMerge;
      h.deps.runMerge = (argv) => {
        const attempt = merge(argv);
        if (argv[2] === '1') h.state.landing[1] = OPEN;
        return attempt;
      };
      steps(h, 6, 0, 1);
      expect(h.merged).toEqual([1, 1, 1, 1, 2]);
      expect(entryOf(1)).toMatchObject({ status: 'blocked', merging_head: sha(1) });
      expect(String(entryOf(1).last_reason)).toContain('never confirmed');
      expect(entryOf(2).status).toBe('merged');
      h.state.landing[1] = MERGED;
      h.state.now = minutes(6);
      runStep(queuePath, h.deps);
      expect(entryOf(1).status).toBe('merged');
    });

    test('a merge command killed by the timeout is a gate timeout of that PR and the next PR merges', () => {
      writeQueue([{ pr: 1 }, { pr: 2 }]);
      const h = harness();
      const merge = h.deps.runMerge;
      h.deps.runMerge = (argv) => (argv[2] === '1' ? spawnMerge(['sleep', '5'], 20) : merge(argv));
      steps(h, 3, 0, 1);
      expect(entryOf(1).status).toBe('blocked');
      expect(entryOf(2).status).toBe('merged');
    });
  });

  describe('target branch health', () => {
    const stepOf = (h: Harness) => (runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>).result;

    test('a red target merges nothing, leaves the PR queued and reports the failing checks', () => {
      writeQueue([{ pr: 1 }, { pr: 2 }]);
      const h = harness();
      h.state.target = { verdict: 'red', failing: ['verify'], pending: [], ignored: [] };
      const result = stepOf(h);
      expect(result.action).toBe('none');
      expect(result.pr).toBeNull();
      expect(h.merged).toEqual([]);
      expect(result.target).toMatchObject({ branch: 'main', state: 'red' });
      expect(result.target?.reason).toContain('verify');
      expect(entryOf(1)).toMatchObject({ status: 'queued', last_class: 'ready' });
      expect(entryOf(2).status).toBe('queued');
    });

    test('a pending target blocks the merge', () => {
      writeQueue([{ pr: 1 }]);
      const h = harness();
      h.state.target = { verdict: 'pending', failing: [], pending: ['verify'], ignored: [] };
      const result = stepOf(h);
      expect(h.merged).toEqual([]);
      expect(result.target?.state).toBe('pending');
    });

    test('an unreadable target fails closed', () => {
      writeQueue([{ pr: 1 }]);
      const h = harness();
      h.state.target = new Error('rate limited');
      const result = stepOf(h);
      expect(h.merged).toEqual([]);
      expect(result.target).toMatchObject({ state: 'unreadable' });
      expect(result.target?.reason).toContain('rate limited');
      expect(entryOf(1).status).toBe('queued');
    });

    test('a green target merges as before and reports no block', () => {
      writeQueue([{ pr: 1 }]);
      const h = harness();
      const result = stepOf(h);
      expect(h.merged).toEqual([1]);
      expect(result.target).toBeUndefined();
      expect(h.targetReads).toEqual(['o/n@main']);
    });

    test('the queue target_branch is the branch read; the next step merges once the target is green', () => {
      writeQueue([{ pr: 1 }], { target_branch: 'release' });
      const h = harness();
      h.state.readiness[1] = readiness(1, { base_ref: 'release' });
      h.state.target = { verdict: 'red', failing: ['verify'], pending: [], ignored: [] };
      stepOf(h);
      expect(h.targetReads).toEqual(['o/n@release']);
      h.state.target = GREEN;
      expect(stepOf(h).action).toBe('merged');
      expect(h.merged).toEqual([1]);
    });

    test('a pending target blocks under strict policy but merges under red_only policy; red and unreadable still hold', () => {
      writeQueue([{ pr: 1 }]);
      const h = harness();
      h.deps.targetHealthPolicy = 'red_only';
      h.state.target = { verdict: 'red', failing: ['verify main'], pending: [], ignored: [] };
      expect(stepOf(h).target?.state).toBe('red');
      expect(h.merged).toEqual([]);

      h.state.target = new Error('api down');
      expect(stepOf(h).target?.state).toBe('unreadable');
      expect(h.merged).toEqual([]);

      h.state.target = { verdict: 'pending', failing: [], pending: ['verify main'], ignored: [] };
      expect(stepOf(h).action).toBe('merged');
      expect(h.merged).toEqual([1]);
    });

    test('the target is not read when no PR is ready', () => {
      writeQueue([{ pr: 1 }]);
      const h = harness();
      h.state.readiness[1] = readiness(1, { gate_run: 'absent' });
      stepOf(h);
      expect(h.targetReads).toEqual([]);
    });
  });

  describe('lock', () => {
    const lockPath = (): string => `${queuePath}.lock`;

    test('a live holder yields action locked, no merge and an unchanged queue file', () => {
      writeQueue([{ pr: 1 }]);
      fs.writeFileSync(lockPath(), JSON.stringify({ pid: 424242, acquired_at: T0.getTime() }));
      const before = fs.readFileSync(queuePath);
      const h = harness();
      const run = runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>;
      expect(run.result.action).toBe('locked');
      expect(h.merged).toEqual([]);
      expect(fs.readFileSync(queuePath).equals(before)).toBe(true);
    });

    test('a dead-pid lock is reclaimed and the step proceeds', () => {
      writeQueue([{ pr: 1 }]);
      fs.writeFileSync(lockPath(), JSON.stringify({ pid: 424242, acquired_at: T0.getTime() }));
      const h = harness();
      h.state.alive = false;
      expect((runStep(queuePath, h.deps) as Extract<StepRun, { exitCode: 0 }>).result.action).toBe('merged');
      expect(fs.existsSync(lockPath())).toBe(false);
    });

    test('the lock is gone after every call, a throwing merge command included', () => {
      writeQueue([{ pr: 1 }]);
      const h = harness();
      runStep(queuePath, h.deps);
      expect(fs.existsSync(lockPath())).toBe(false);
      writeQueue([{ pr: 2 }]);
      h.state.throwOnMerge = true;
      const run = runStep(queuePath, h.deps);
      expect(run.exitCode).toBe(1);
      expect(fs.existsSync(lockPath())).toBe(false);
      expect(entryOf(2).status).toBe('merging');
    });
  });

  describe('persistence guard', () => {
    test('a candidate smaller than the live file is refused: exit 1, live bytes unchanged, no .tmp left', () => {
      writeQueue([{ pr: 1 }]);
      const h = harness();
      const grown = `${JSON.stringify({ version: 1, repo: 'o/n', merge_command: ['x'], prs: [{ pr: 1 }, { pr: 2 }, { pr: 3 }] })}\n`;
      // Another writer grows the live file after this step loaded it, so the step's candidate shrinks it.
      h.deps.readiness = (_repo, pr) => {
        fs.writeFileSync(queuePath, grown);
        return readiness(pr, { gate_run: { status: 'in_progress', conclusion: null } });
      };
      const run = runStep(queuePath, h.deps);
      expect(run.exitCode).toBe(1);
      expect(fs.readFileSync(queuePath, 'utf-8')).toBe(grown);
      expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    });

    test('an invalid queue file exits 1 and is never rewritten', () => {
      fs.writeFileSync(queuePath, JSON.stringify({ version: 1, repo: 'o/n', merge_command: ['x'] }));
      const before = fs.readFileSync(queuePath);
      expect(runStep(queuePath, harness().deps).exitCode).toBe(1);
      expect(fs.readFileSync(queuePath).equals(before)).toBe(true);
    });

    test('archive snapshots stay within the retention and no .tmp file remains', () => {
      writeQueue([{ pr: 1 }, { pr: 2 }, { pr: 3 }, { pr: 4 }]);
      const h = harness();
      for (let i = 0; i < 4; i++) {
        h.state.now = new Date(T0.getTime() + i * 1000);
        runStep(queuePath, h.deps);
      }
      const archive = path.join(dir, 'archive');
      expect(fs.readdirSync(archive).filter((n) => n.startsWith('merge-train-')).length).toBeLessThanOrEqual(resolveArchiveRetention());
      expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    });
  });

  describe('peer heartbeat refresh', () => {
    test('refreshes the peer heartbeat once per step before forge reads or merge, including waiting and locked steps', () => {
      writeQueue([{ pr: 1 }]);
      const merged = harness();
      runStep(queuePath, merged.deps);
      expect(merged.heartbeats).toBe(1);
      expect(merged.events[0]).toBe('heartbeat');

      writeQueue([{ pr: 2 }]);
      const waiting = harness();
      waiting.state.readiness[2] = readiness(2, { gate_run: 'absent' });
      runStep(queuePath, waiting.deps);
      expect(waiting.heartbeats).toBe(1);
      expect(waiting.events[0]).toBe('heartbeat');

      fs.writeFileSync(`${queuePath}.lock`, JSON.stringify({ pid: 424242, acquired_at: T0.getTime() }));
      const locked = harness();
      expect((runStep(queuePath, locked.deps) as Extract<StepRun, { exitCode: 0 }>).result.action).toBe('locked');
      expect(locked.heartbeats).toBe(1);
    });
  });
});

describe('main', () => {
  const stubDeps = harness().deps;
  const io = (over: Partial<MainIo> = {}): { io: MainIo; out: string[]; err: string[] } => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      io: {
        runStep: () => ({ exitCode: 0, result: { action: 'none', pr: null, classes: [], refreshed_at: T0.toISOString() } }),
        makeDeps: () => stubDeps,
        write: (l) => out.push(l),
        error: (l) => err.push(l),
        ...over,
      },
    };
  };

  test('an unknown flag, a missing --queue or a missing subcommand exits 2 with usage', () => {
    for (const argv of [['step'], ['step', '--queue', 'q.json', '--bogus', 'x'], ['--queue', 'q.json'], ['step', '--queue']]) {
      const t = io();
      expect(main(argv, t.io)).toBe(2);
      expect(t.err[0]).toContain('Usage:');
    }
  });

  test('an unusable config exits 2', () => {
    const t = io({ makeDeps: () => { throw new Error('config decisions.owner_gate with gate_workflow is required'); } });
    expect(main(['step', '--queue', 'q.json'], t.io)).toBe(2);
  });

  test('a valid invocation prints exactly one JSON object and exits 0', () => {
    const t = io();
    expect(main(['step', '--queue', 'q.json', '--json'], t.io)).toBe(0);
    expect(t.out).toHaveLength(1);
    expect(JSON.parse(t.out[0])).toMatchObject({ action: 'none', pr: null, classes: [] });
  });

  test('a refused state write exits 1 with the reason on stderr', () => {
    const t = io({ runStep: () => ({ exitCode: 1, error: 'state write refused: x' }) });
    expect(main(['step', '--queue', 'q.json', '--json'], t.io)).toBe(1);
    expect(t.err).toEqual(['state write refused: x']);
  });
});

describe('spawnMerge', () => {
  test('runs the argv without a shell: a metacharacter argument is passed literally', () => {
    // With `shell: true` this would run `printf %s a;exit 7` and exit 7.
    expect(spawnMerge(['printf', '%s', 'a;exit 7']).status).toBe(0);
  });
  test('returns the exit status and stderr of a failing command', () => {
    const attempt = spawnMerge(['bash', '-c', 'echo oops >&2; exit 4']);
    expect(attempt.status).toBe(4);
    expect(attempt.stderr).toContain('oops');
  });
  test.each(['1', '2'])('lets a command that prints more than 1 MiB on stream %s run to its end', (stream) => {
    const attempt = spawnMerge(['bash', '-c', `head -c 1048577 /dev/zero | tr '\\0' x >&${stream}; echo last >&2; exit 4`]);
    expect(attempt.status).toBe(4);
    expect(attempt.stderr.endsWith('last\n')).toBe(true);
  });
  test('throws when the command cannot be spawned', () => {
    expect(() => spawnMerge(['/nonexistent/merge-binary'])).toThrow();
  });
});

describe('makeDeps targetHealth', () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir('merge-train-deps');
  });
  afterEach(() => {
    cleanupDirEntries(dir);
    fs.rmdirSync(dir);
  });
  const config = (extra: Record<string, unknown> = {}): string => {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ decisions: { owner_gate: { pending_label: 'p', approved_label: 'a', gate_workflow: 'gate' } }, ...extra }));
    return file;
  };
  const mockApi = (checkRuns: unknown[]) =>
    spyOn(childProcess, 'spawnSync').mockImplementation(((_cmd: string, args: string[]) => {
      const endpoint = args[3];
      const body = endpoint.includes('/check-runs') ? { total_count: checkRuns.length, check_runs: checkRuns }
        : endpoint.includes('/actions/runs') ? { workflow_runs: [] }
        : { sha: 'b'.repeat(40) };
      return { status: 0, stdout: JSON.stringify(body), stderr: '' };
    }) as never);

  test('reads the branch tip and judges its check runs, honouring ignored_checks', () => {
    const spy = mockApi([{ name: 'verify', status: 'completed', conclusion: 'failure' }, { name: 'Vercel', status: 'completed', conclusion: 'failure' }]);
    try {
      expect(makeDeps(config()).targetHealth('o/n', 'main')).toMatchObject({ verdict: 'red', failing: ['verify', 'Vercel'] });
      expect(makeDeps(config({ merge_ready: { ignored_checks: ['^Vercel'] } })).targetHealth('o/n', 'main')).toMatchObject({ verdict: 'red', failing: ['verify'], ignored: ['Vercel'] });
    } finally {
      spy.mockRestore();
    }
  });

  test('merge_mode leave-open is refused; the modes that merge are not', () => {
    expect(() => makeDeps(config({ merge_mode: 'leave-open' }))).toThrow('merge_mode is "leave-open"');
    for (const merge_mode of ['immediate', 'gated-batch']) expect(() => makeDeps(config({ merge_mode }))).not.toThrow();
  });

  test('the remaining wiring is bound to the queue repo and the process clock', () => {
    const spy = mockApi([]);
    try {
      const deps = makeDeps(config());
      expect(deps.pendingLabel).toBe('p');
      expect(deps.now().getTime()).toBeGreaterThan(0);
      expect(deps.pidAlive(process.pid)).toBe(true);
      for (const call of [() => deps.readiness('o/n', 1), () => deps.landing('o/n', 1), () => deps.updateBranch('o/n', 1, 'c'.repeat(40))]) {
        try {
          call();
        } catch {
          // the stubbed forge reply is not a PR; only the binding to the real readers is under test
        }
      }
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test('a PR-only required check absent from the tip does not hold the target (pr-lint never runs on a push)', () => {
    const spy = mockApi([
      { name: 'Protocol Conformance', status: 'completed', conclusion: 'success' },
      { name: 'Claude Plugin Validate', status: 'completed', conclusion: 'success' },
      { name: 'Release Notes Gate', status: 'completed', conclusion: 'skipped' },
    ]);
    try {
      const required = { merge_ready: { required_checks: ['Protocol Conformance', 'pr-lint'] } };
      expect(makeDeps(config(required)).targetHealth('o/n', 'main')).toMatchObject({ verdict: 'green', pending: [], failing: [] });
    } finally {
      spy.mockRestore();
    }
  });

  test('target_required_checks judges the tip: a red or a missing name holds it, a check of the pull request does not', () => {
    const file = config({ merge_ready: { required_checks: ['unit'], target_required_checks: ['verify main', 'e2e main'] } });
    const row = (name: string, conclusion: string) => ({ name, status: 'completed', conclusion });
    const health = (rows: unknown[]) => {
      const spy = mockApi(rows);
      try {
        return makeDeps(file).targetHealth('o/n', 'main');
      } finally {
        spy.mockRestore();
      }
    };
    expect(health([row('verify main', 'success'), row('e2e main', 'success')])).toMatchObject({ verdict: 'green', pending: [], failing: [] });
    expect(health([row('verify main', 'success'), row('e2e main', 'failure')])).toMatchObject({ verdict: 'red', failing: ['e2e main'] });
    const missing = { verdict: 'pending', pending: ['e2e main'], missing_config: 'merge_ready.target_required_checks' };
    expect(health([row('verify main', 'success'), row('unit', 'success')])).toMatchObject(missing);
  });

  test('required list non-empty with none present on the tip stays pending even when other gating checks passed (fail closed)', () => {
    const spy = mockApi([
      { name: 'Protocol Conformance (ubuntu)', status: 'completed', conclusion: 'success' },
      { name: 'Protocol Conformance (windows)', status: 'completed', conclusion: 'success' },
      { name: 'Claude Plugin Validate', status: 'completed', conclusion: 'success' },
    ]);
    try {
      const required = { merge_ready: { required_checks: ['Protocol Conformance'] } };
      expect(makeDeps(config(required)).targetHealth('o/n', 'main').verdict).toBe('pending');
    } finally {
      spy.mockRestore();
    }
  });

  test('a present required check that failed still turns the target red', () => {
    const spy = mockApi([{ name: 'Protocol Conformance', status: 'completed', conclusion: 'failure' }]);
    try {
      const required = { merge_ready: { required_checks: ['Protocol Conformance', 'pr-lint'] } };
      expect(makeDeps(config(required)).targetHealth('o/n', 'main')).toMatchObject({ verdict: 'red', failing: ['Protocol Conformance'] });
    } finally {
      spy.mockRestore();
    }
  });

  test('when no required check ran on the tip, skipped checks leave it pending with missing_config', () => {
    const spy = mockApi([{ name: 'Release Notes Gate', status: 'completed', conclusion: 'skipped' }]);
    try {
      const required = { merge_ready: { required_checks: ['pr-lint'] } };
      expect(makeDeps(config(required)).targetHealth('o/n', 'main')).toMatchObject({ verdict: 'pending', missing_config: 'merge_ready.required_checks' });
    } finally {
      spy.mockRestore();
    }
  });

  test('#2937 reads the workflow runs, so a cancelled superseded push run does not hold the target', () => {
    const row = (id: number, conclusion: string) => ({ id, name: 'verify', status: 'completed', conclusion, check_suite: { id } });
    const run = (suite: number, conclusion: string) =>
      ({ check_suite_id: suite, workflow_id: 5, event: 'push', head_branch: 'main', pull_requests: [], conclusion });
    const spy = spyOn(childProcess, 'spawnSync').mockImplementation(((_cmd: string, args: string[]) => {
      const endpoint = args[3];
      const body = endpoint.includes('/check-runs') ? { total_count: 2, check_runs: [row(1, 'cancelled'), row(2, 'success')] }
        : endpoint.includes('/actions/runs') ? { workflow_runs: [run(1, 'cancelled'), run(2, 'success')] }
        : { sha: 'b'.repeat(40) };
      return { status: 0, stdout: JSON.stringify(body), stderr: '' };
    }) as never);
    try {
      expect(makeDeps(config()).targetHealth('o/n', 'main')).toMatchObject({ verdict: 'green', failing: [] });
    } finally {
      spy.mockRestore();
    }
  });

  test('a green tip is green', () => {
    const spy = mockApi([{ name: 'verify', status: 'completed', conclusion: 'success' }]);
    try {
      expect(makeDeps(config()).targetHealth('o/n', 'main').verdict).toBe('green');
    } finally {
      spy.mockRestore();
    }
  });

  test('walks back over memory/**-only commits when merge_ready.ignored_paths is configured and wires targetHealthPolicy', () => {
    const tipSha = 'a'.repeat(40);
    const parentSha = 'b'.repeat(40);
    const spy = spyOn(childProcess, 'spawnSync').mockImplementation(((_cmd: string, args: string[]) => {
      const endpoint = args[3];
      if (endpoint === 'repos/o/n/commits/main') return { status: 0, stdout: JSON.stringify({ sha: tipSha }), stderr: '' };
      if (endpoint.includes(`/commits/${tipSha}/check-runs`)) return { status: 0, stdout: JSON.stringify({ total_count: 0, check_runs: [] }), stderr: '' };
      if (endpoint === `repos/o/n/commits/${tipSha}`) {
        return { status: 0, stdout: JSON.stringify({ sha: tipSha, files: [{ filename: 'memory/AGENTS.md' }], parents: [{ sha: parentSha }] }), stderr: '' };
      }
      if (endpoint.includes(`/commits/${parentSha}/check-runs`)) {
        return { status: 0, stdout: JSON.stringify({ total_count: 1, check_runs: [{ name: 'verify main', status: 'completed', conclusion: 'success' }] }), stderr: '' };
      }
      return { status: 1, stdout: '', stderr: `unexpected ${endpoint}` };
    }) as never);
    try {
      const deps = makeDeps(
        config({ merge_ready: { required_checks: ['verify main'], ignored_paths: ['memory/**'], target_health_policy: 'red_only' } }),
      );
      expect(deps.targetHealthPolicy).toBe('red_only');
      expect(deps.targetHealth('o/n', 'main').verdict).toBe('green');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('makeDeps refreshHeartbeat', () => {
  test('wires refreshHeartbeat to refresh the campaign session in process without changing its turn', () => {
    const repo = makeTempDir('merge-train-heartbeat');
    const savedSession = process.env.CLAUDE_CODE_SESSION_ID;
    const savedPid = process.env.CLAUDE_PID;
    delete process.env.CLAUDE_CODE_SESSION_ID;
    delete process.env.CLAUDE_PID;
    try {
      const runGit = (args: string[]) => {
        const r = childProcess.spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' });
        if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      };
      runGit(['init', '-q', '-b', 'main']);
      runGit(['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
      const campaignDir = path.join(repo, '.blackhole');
      fs.mkdirSync(campaignDir, { recursive: true });
      const cfgPath = path.join(campaignDir, 'config.json');
      fs.writeFileSync(cfgPath, JSON.stringify({ decisions: { owner_gate: { pending_label: 'p', approved_label: 'a', gate_workflow: 'gate' } } }));

      const oldTime = Date.now() - 30 * 60_000;
      const oldIso = new Date(oldTime).toISOString();
      expect(
        runPeerCampaigns(['heartbeat', '--campaign-dir', campaignDir, '--turn', '9'], {
          ...peerRealDeps,
          hostSessionId: () => null,
          hostPid: () => null,
          nowMs: () => oldTime,
        }).code,
      ).toBe(0);

      const token = JSON.parse(fs.readFileSync(path.join(campaignDir, '.tmp', 'campaign-session.json'), 'utf-8')).session as string;
      const recordPath = path.join(repo, '.git', 'blackhole', 'campaigns', `${token}.json`);
      const before = JSON.parse(fs.readFileSync(recordPath, 'utf-8')) as { heartbeat_at: string; started_at: string; turn: number };
      expect(before.heartbeat_at).toBe(oldIso);

      const deps = makeDeps(cfgPath);
      expect(deps.refreshHeartbeat).toBeFunction();
      deps.refreshHeartbeat?.();

      const after = JSON.parse(fs.readFileSync(recordPath, 'utf-8')) as { heartbeat_at: string; started_at: string; turn: number };
      expect(after.turn).toBe(9);
      expect(after.started_at).toBe(before.started_at);
      expect(Date.parse(after.heartbeat_at)).toBeGreaterThan(oldTime);
    } finally {
      if (savedSession !== undefined) process.env.CLAUDE_CODE_SESSION_ID = savedSession;
      if (savedPid !== undefined) process.env.CLAUDE_PID = savedPid;
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
