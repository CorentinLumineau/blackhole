import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import type { RestWorkflowRunRow } from './lib/forge-adapter/github-rest.ts';
import type { ForgeAdapter, ForgeCheck, ForgePr, ForgeType } from './lib/forge-adapter/types.ts';
import { makeTempDir } from './lib/fs.ts';
import { GATE_ORDER } from './lib/land/evaluate.ts';
import type { TargetHealthReader } from './lib/merge-gate/merge-train-target.ts';
import type { PrReadiness } from './lib/merge-gate/pr-readiness.ts';
import type { GitResult, SnapshotIo } from './lib/open-pr-snapshot.ts';
import { defaultLandDeps, main, runLand, type LandDeps } from './land.ts';

const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const MAIN_HEAD = 'c'.repeat(40);
const CI_PRODUCER = 'actions:42:pull_request:claude/issue-7:12:main';

const ciRuns = (name = 'CI', conclusions: Array<string | null> = ['cancelled', 'success']): RestWorkflowRunRow[] =>
  conclusions.map((conclusion, index) => ({
    id: 200 + index,
    name,
    status: 'completed',
    conclusion,
    check_suite_id: 1001 + index,
    workflow_id: 42,
    event: 'pull_request',
    head_branch: 'claude/issue-7',
    pull_requests: [{ number: 12, base: { ref: 'main' } }],
  }));

const GREEN_READINESS: PrReadiness = {
  pr: 12,
  head_sha: HEAD,
  base_ref: 'main',
  gate_run: 'absent',
  labels: [],
  mergeable: true,
  owner_approved_fresh: null,
  blocking_reasons: [],
};

let dir: string;
let campaignDir: string;

const writeJson = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

const basePr = (over: Partial<ForgePr> = {}): ForgePr => ({
  number: 12,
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

const readOnlyAdapter = (opts: {
  forge?: ForgeType;
  pr?: ForgePr;
  open?: ForgePr[];
  checks?: ForgeCheck[];
  files?: Record<number, string[]>;
  onPrList?: () => void;
} = {}): ForgeAdapter => {
  const pr = opts.pr ?? basePr();
  const open = opts.open ?? [pr];
  const forbidWrite = (name: string) => () => {
    throw new Error(`unexpected forge write: ${name}`);
  };
  return {
    forge: opts.forge ?? 'github',
    repo: 'owner/repo',
    prView: async () => pr,
    prList: async () => {
      opts.onPrList?.();
      return open;
    },
    prChecks: async () => opts.checks ?? [{ name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    prFiles: async (n) => opts.files?.[n] ?? ['src/a.ts'],
    issueList: forbidWrite('issueList'),
    issueView: forbidWrite('issueView'),
    issueCreate: forbidWrite('issueCreate'),
    issueComment: forbidWrite('issueComment'),
    prComment: forbidWrite('prComment'),
    prCreate: forbidWrite('prCreate'),
    prEdit: forbidWrite('prEdit'),
    prMerge: forbidWrite('prMerge'),
    claim: forbidWrite('claim'),
    release: forbidWrite('release'),
    labelAdd: forbidWrite('labelAdd'),
    labelRemove: forbidWrite('labelRemove'),
  } as unknown as ForgeAdapter;
};

const fakeGit = (headByPr: Record<number, string> = { 12: HEAD }): ((args: string[]) => GitResult) => (args) => {
  if (args[0] === 'rev-parse') {
    const ref = args[args.length - 1] ?? '';
    const match = ref.match(/refs\/blackhole\/pr\/(\d+)/);
    const sha = match ? headByPr[Number(match[1])] : undefined;
    return sha ? { code: 0, stdout: `${sha}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'no ref' };
  }
  if (args[0] === 'fetch') return { code: 1, stdout: '', stderr: 'offline' };
  if (args[0] === 'merge-tree') return { code: 0, stdout: 'tree\n', stderr: '' };
  return { code: 0, stdout: '', stderr: '' };
};

const greenTarget: TargetHealthReader = {
  viewBranchHeadSha: () => MAIN_HEAD,
  listCheckRunsSnapshot: () => ({ check_runs: [{ name: 'verify', status: 'completed', conclusion: 'success' }], truncated: false }),
  listWorkflowRunsForSha: () => [],
  viewCommitSummary: () => ({ sha: MAIN_HEAD, parentShas: [], files: ['src/a.ts'], filesTruncated: false }),
};

const baseDeps = (adapter: ForgeAdapter, over: Partial<LandDeps> = {}): Partial<LandDeps> => ({
  now: () => Date.parse('2026-12-28T12:00:00Z'),
  adapter,
  git: fakeGit(),
  diff: () => ({
    nameStatus: 'M\tsrc/a.ts\n',
    patches: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const x = 0;\n+const x = 1;\n',
  }),
  headGap: () => null,
  claims: () => null,
  me: { lane: 'claude', host: 'box', session: 's1' },
  buildOutput: false,
  stackApi: 'unknown',
  mergeSettings: () => ({ allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true }),
  readiness: null,
  listWorkflowRuns: () => [],
  targetHealthReader: greenTarget,
  snapshotIo: (listOpenPrs): SnapshotIo => ({
    listOpenPrs,
    prFiles: (n) => adapter.prFiles(n),
    git: fakeGit(),
    readCache: () => null,
    writeCache: () => {},
  }),
  ...over,
});

const seedCampaign = (
  mode: 'immediate' | 'gated-batch' | 'leave-open' = 'immediate',
  queueExtra: Record<string, unknown> = {},
  configExtra: Record<string, unknown> = {},
): void => {
  writeJson(path.join(campaignDir, 'config.json'), {
    repo: 'owner/repo',
    forge: 'github',
    target_branch: 'main',
    merge_mode: mode,
    merge_ready: { required_checks: ['verify'] },
    ...configExtra,
  });
  writeJson(path.join(campaignDir, 'queue.json'), {
    issues: {
      '7': {
        status: 'in-flight',
        phase: 'review',
        pr: 12,
        route: { size: 's', plan_mode: 'skip' },
        last_review: { status: 'approved', head_sha: HEAD, at: '2026-12-28T11:00:00Z' },
      },
      ...queueExtra,
    },
  });
  writeJson(path.join(campaignDir, 'findings-ledger.json'), { findings: [] });
};

beforeEach(() => {
  dir = makeTempDir('land-cli');
  campaignDir = path.join(dir, '.blackhole');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('land command (T5)', () => {
  test('full run with a write-forbidding adapter ends with merge, calls prList once, and leaves queue.json byte-identical', async () => {
    seedCampaign('immediate');
    const queueBefore = fs.readFileSync(path.join(campaignDir, 'queue.json'));
    let prListCalls = 0;
    const adapter = readOnlyAdapter({ onPrList: () => { prListCalls += 1; } });

    const res = await runLand({ pr: 12, campaignDir, repoRoot: dir }, baseDeps(adapter));
    expect(res.answer).toBe('merge');
    expect(res.head).toBe(HEAD);
    expect(prListCalls).toBe(1);
    expect(fs.readFileSync(path.join(campaignDir, 'queue.json'))).toEqual(queueBefore);
    // Composed list holds every gate of GATE_ORDER except target (outside gated-batch).
    expect(res.gates.map((g) => g.gate)).toEqual(GATE_ORDER.filter((g) => g !== 'target'));
  });

  test('composed gate list matches GATE_ORDER in gated-batch and omits hold+target in leave-open', async () => {
    seedCampaign('gated-batch');
    const batch = await runLand({ pr: 12, campaignDir, repoRoot: dir }, baseDeps(readOnlyAdapter()));
    expect(batch.answer).toBe('merge');
    expect(batch.gates.map((g) => g.gate)).toEqual([...GATE_ORDER]);

    seedCampaign('leave-open');
    const leave = await runLand({ pr: 12, campaignDir, repoRoot: dir }, baseDeps(readOnlyAdapter()));
    expect(leave.answer).toBe('merge');
    expect(leave.gates.map((g) => g.gate)).toEqual(GATE_ORDER.filter((g) => g !== 'hold' && g !== 'target'));
  });

  test('another head in the open-PR snapshot yields wait with code head-moved', async () => {
    seedCampaign('immediate');
    const pr = basePr();
    const adapter = readOnlyAdapter({ pr, open: [basePr({ headRefOid: OTHER_HEAD })] });
    const res = await runLand({ pr: 12, campaignDir, repoRoot: dir }, baseDeps(adapter));
    expect(res).toMatchObject({ answer: 'wait', gate: 'stack' });
    expect(res.gates.find((g) => g.gate === 'stack')).toMatchObject({ answer: 'wait', code: 'head-moved' });
  });

  test('--stacked-into parent branch ignores stack edge and depends_on naming the parent while keeping merge_after and holds', async () => {
    const parent = basePr({ number: 10, body: 'Closes #5', headRefName: 'claude/issue-5', headRefOid: OTHER_HEAD });
    const child = basePr({ number: 12, body: 'Closes #7', headRefName: 'claude/issue-7', baseRefName: 'claude/issue-5', headRefOid: HEAD });
    const makeParentQueue = (childExtra: Record<string, unknown> = {}) => {
      seedCampaign('immediate', {
        '5': { status: 'in-flight', phase: 'review', pr: 10, route: { size: 's', plan_mode: 'skip' } },
        '7': {
          status: 'in-flight',
          phase: 'review',
          pr: 12,
          stacked_on: 5,
          depends_on: [5],
          route: { size: 's', plan_mode: 'skip' },
          last_review: { status: 'approved', head_sha: HEAD, at: '2026-12-28T11:00:00Z' },
          ...childExtra,
        },
      });
    };

    // Without --stacked-into: waits on gate 1 (and refuses gate 7).
    makeParentQueue();
    const adapter = readOnlyAdapter({ pr: child, open: [parent, child], files: { 10: ['src/p.ts'], 12: ['src/a.ts'] } });
    const withoutOpt = await runLand({ pr: 12, campaignDir, repoRoot: dir }, baseDeps(adapter, { git: fakeGit({ 10: OTHER_HEAD, 12: HEAD }) }));
    expect(withoutOpt).toMatchObject({ answer: 'wait', gate: 'hold' });

    // With --stacked-into claude/issue-5: stack edge and depends_on on parent are ignored -> merge.
    const withOpt = await runLand(
      { pr: 12, campaignDir, repoRoot: dir, stackedInto: 'claude/issue-5' },
      baseDeps(adapter, { git: fakeGit({ 10: OTHER_HEAD, 12: HEAD }) }),
    );
    expect(withOpt.answer).toBe('merge');

    // Explicit merge_after on parent still waits even with --stacked-into.
    makeParentQueue({ merge_after: [5] });
    const withMergeAfter = await runLand(
      { pr: 12, campaignDir, repoRoot: dir, stackedInto: 'claude/issue-5' },
      baseDeps(adapter, { git: fakeGit({ 10: OTHER_HEAD, 12: HEAD }) }),
    );
    expect(withMergeAfter).toMatchObject({ answer: 'wait', gate: 'hold' });

    // Owner merge_hold still holds even with --stacked-into.
    makeParentQueue({ merge_hold: true });
    const withHold = await runLand(
      { pr: 12, campaignDir, repoRoot: dir, stackedInto: 'claude/issue-5' },
      baseDeps(adapter, { git: fakeGit({ 10: OTHER_HEAD, 12: HEAD }) }),
    );
    expect(withHold).toMatchObject({ answer: 'hold', gate: 'hold' });

    // Held parent PR (needs-chef) still holds the child even under --stacked-into (fail-closed).
    makeParentQueue();
    const heldParentAdapter = readOnlyAdapter({
      pr: child,
      open: [basePr({ number: 10, body: 'Closes #5', headRefName: 'claude/issue-5', headRefOid: OTHER_HEAD, labels: ['needs-chef'] }), child],
      files: { 10: ['src/p.ts'], 12: ['src/a.ts'] },
    });
    const withHeldParent = await runLand(
      { pr: 12, campaignDir, repoRoot: dir, stackedInto: 'claude/issue-5' },
      baseDeps(heldParentAdapter, { git: fakeGit({ 10: OTHER_HEAD, 12: HEAD }) }),
    );
    expect(withHeldParent).toMatchObject({ answer: 'hold', gate: 'hold' });
  });

  test('folded issues are included in LandAnswer.issues and defaultDeps resolves omitted lane without null', async () => {
    seedCampaign('immediate', {
      '9': {
        status: 'in-flight',
        phase: 'review',
        pr: null,
        folded_into: 12,
        last_review: { status: 'approved', head_sha: HEAD, at: '2026-12-28T11:00:00Z' },
      },
    });
    const pr = basePr({ body: 'Closes #7\nCloses #9' });
    const res = await runLand({ pr: 12, campaignDir, repoRoot: dir }, baseDeps(readOnlyAdapter({ pr, open: [pr] })));
    expect(res.answer).toBe('merge');
    expect(res.issues).toEqual([7, 9]);

    // Default lane (catchup.lane absent -> null) resolves to 'claude' in claimHolder and matches an own claim ref.
    const withoutMe = baseDeps(readOnlyAdapter({ pr, open: [pr] }));
    delete withoutMe.me;
    const expectedMe = (await import('./lib/claim-ref.ts')).claimHolder(campaignDir, 'claude');
    const ownClaimRes = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      {
        ...withoutMe,
        claims: () => ({
          read: () =>
            new Map([
              [7, { sha: '1'.repeat(40), record: { v: 1 as const, issue: 7, ...expectedMe, at: '2026-12-28T11:59:00Z', lease_ms: 3_600_000 } }],
            ]),
        }),
      },
    );
    expect(ownClaimRes.answer).toBe('merge');
  });

  test('main exits 0 on merge, 1 on wait/hold/delegate/refuse, and 2 on bad flags or config', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = (answer: 'merge' | 'wait') => ({
      runLand: async () => ({ pr: 12, head: HEAD, base: 'main', mode: 'immediate' as const, issues: [7], answer, gates: [] }),
      write: (l: string) => { out.push(l); },
      error: (l: string) => { err.push(l); },
    });

    expect(await main(['--pr', '12'], io('merge'))).toBe(0);
    expect(JSON.parse(out.pop()!)).toMatchObject({ answer: 'merge' });

    expect(await main(['--pr', '12'], io('wait'))).toBe(1);
    expect(JSON.parse(out.pop()!)).toMatchObject({ answer: 'wait' });

    expect(await main(['--pr', '0'], io('merge'))).toBe(2);
    expect(await main(['--pr', '12', '--unknown', '1'], io('merge'))).toBe(2);
    expect(await main(['--pr', '12', '--stacked-into'], io('merge'))).toBe(2);
    expect(await main(['--pr', '12', '--stacked-into', ''], io('merge'))).toBe(2);
    expect(await main(['--pr', '12', '--campaign-dir'], io('merge'))).toBe(2);
    expect(await main(['--pr', '12', '--campaign-dir', ''], io('merge'))).toBe(2);
    expect(await main(['--pr', '12', '--repo-root'], io('merge'))).toBe(2);
    expect(await main(['--pr', '12', '--repo-root', ''], io('merge'))).toBe(2);
    expect(await main(['--pr', '12', '--campaign-dir', path.join(dir, 'missing')], {
      runLand: (o) => runLand(o),
      write: (l) => { out.push(l); },
      error: (l) => { err.push(l); },
    })).toBe(2);
    expect(err.length).toBeGreaterThanOrEqual(9);
  });

  test('recheckPrHead detects a head push during checks via second prView call', async () => {
    seedCampaign('immediate');
    const pr = basePr();
    let views = 0;
    const base = readOnlyAdapter({ pr, open: [pr] });
    const movingAdapter: ForgeAdapter = {
      ...base,
      prView: async (n) => {
        views += 1;
        return views === 1 ? base.prView(n) : { ...(await base.prView(n)), headRefOid: OTHER_HEAD };
      },
    };
    const res = await runLand({ pr: 12, campaignDir, repoRoot: dir }, baseDeps(movingAdapter));
    expect(res).toMatchObject({ answer: 'wait', gate: 'ci' });
    expect(res.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'head-moved' });
  });

  test('Gate 8 on GitHub filters concurrency-cancelled duplicate suites and unexpanded matrix placeholders using PR head SHA', async () => {
    seedCampaign('immediate');
    const workflowRuns = ciRuns();
    const checks: ForgeCheck[] = [
      { name: 'verify', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 500 },
      { name: 'test (${{ matrix.os }})', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 501 },
      { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 502 },
      { name: 'test (ubuntu-latest)', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 503 },
    ];
    const seenShas: string[] = [];
    const res = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(readOnlyAdapter({ checks }), {
        listWorkflowRuns: (sha) => {
          seenShas.push(sha);
          return workflowRuns;
        },
      }),
    );
    expect(seenShas).toEqual([HEAD]);
    expect(res.answer).toBe('merge');
    expect(res.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'pass' });
  });

  test('Gate 8 on GitHub clears a cancelled check when merge_ready.cancelled_clears_on_later_skip matches a later skipped suite', async () => {
    seedCampaign('immediate', {}, {
      merge_ready: {
        required_checks: ['verify'],
        cancelled_clears_on_later_skip: ['optional-e2e'],
      },
    });
    const workflowRuns = ciRuns();
    const checks: ForgeCheck[] = [
      { name: 'optional-e2e', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 500 },
      { name: 'optional-e2e', status: 'COMPLETED', conclusion: 'SKIPPED', producer: CI_PRODUCER, suiteId: 1002, runId: 502 },
      { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 503 },
    ];
    const seenShas: string[] = [];
    const res = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(readOnlyAdapter({ checks }), {
        listWorkflowRuns: (sha) => {
          seenShas.push(sha);
          return workflowRuns;
        },
      }),
    );
    expect(seenShas).toEqual([HEAD]);
    expect(res.answer).toBe('merge');
    expect(res.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'pass' });
  });

  test('Gate 8 keeps a cancelled required check red even with a later skipped run in cancelled_clears_on_later_skip or a prefix-matching green job', async () => {
    const workflowRuns = ciRuns();

    seedCampaign('immediate', {}, {
      merge_ready: {
        required_checks: ['verify'],
        cancelled_clears_on_later_skip: ['verify'],
      },
    });
    const skippedRequired = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(
        readOnlyAdapter({
          checks: [
            { name: 'verify', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 500 },
            { name: 'verify', status: 'COMPLETED', conclusion: 'SKIPPED', producer: CI_PRODUCER, suiteId: 1002, runId: 502 },
            { name: 'other', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 503 },
          ],
        }),
        { listWorkflowRuns: () => workflowRuns },
      ),
    );
    expect(skippedRequired).toMatchObject({ answer: 'delegate', gate: 'ci' });
    expect(skippedRequired.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'delegate', code: 'ci-red' });

    // A prefix-matching green job (e.g. "verify (ubuntu)") must not clear a cancelled required check as an unexpanded name.
    seedCampaign('immediate', {}, { merge_ready: { required_checks: ['verify'] } });
    const prefixRequired = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(
        readOnlyAdapter({
          checks: [
            { name: 'verify', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 500 },
            { name: 'verify (ubuntu)', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 502 },
          ],
        }),
        { listWorkflowRuns: () => workflowRuns },
      ),
    );
    expect(prefixRequired).toMatchObject({ answer: 'delegate', gate: 'ci' });
    expect(prefixRequired.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'delegate', code: 'ci-red' });
  });

  test('Gate 8 keeps a cancelled owner-gate workflow check red even with a later skipped run in cancelled_clears_on_later_skip', async () => {
    seedCampaign('immediate', {}, {
      decisions: {
        owner_gate: {
          pending_label: 'needs-owner',
          approved_label: 'owner-approved',
          gate_workflow: 'owner-gate',
        },
      },
      merge_ready: {
        required_checks: ['verify'],
        cancelled_clears_on_later_skip: ['owner-gate / check'],
      },
    });
    const res = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(
        readOnlyAdapter({
          checks: [
            { name: 'owner-gate / check', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 500 },
            { name: 'owner-gate / check', status: 'COMPLETED', conclusion: 'SKIPPED', producer: CI_PRODUCER, suiteId: 1002, runId: 502 },
            { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 503 },
          ],
        }),
        { listWorkflowRuns: () => ciRuns('owner-gate'), readiness: () => GREEN_READINESS },
      ),
    );
    expect(res).toMatchObject({ answer: 'delegate', gate: 'ci' });
    expect(res.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'delegate', code: 'ci-red' });
  });

  test('Gate 8 keeps a cancelled owner-gate workflow check red when configured via plural gate_workflows only', async () => {
    seedCampaign('immediate', {}, {
      decisions: {
        owner_gate: {
          pending_label: 'needs-owner',
          approved_label: 'owner-approved',
          gate_workflows: ['owner-gate'],
        },
      },
      merge_ready: {
        required_checks: ['verify'],
        cancelled_clears_on_later_skip: ['owner-gate / check'],
      },
    });
    const res = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(
        readOnlyAdapter({
          checks: [
            { name: 'owner-gate / check', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 500 },
            { name: 'owner-gate / check', status: 'COMPLETED', conclusion: 'SKIPPED', producer: CI_PRODUCER, suiteId: 1002, runId: 502 },
            { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 503 },
          ],
        }),
        { listWorkflowRuns: () => ciRuns('owner-gate'), readiness: () => GREEN_READINESS },
      ),
    );
    expect(res).toMatchObject({ answer: 'delegate', gate: 'ci' });
    expect(res.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'delegate', code: 'ci-red' });
  });

  test('Gate 8 fails closed (ci-red) when listWorkflowRuns throws instead of dropping cancelled checks', async () => {
    seedCampaign('immediate');
    const checks: ForgeCheck[] = [
      { name: 'test (${{ matrix.os }})', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 501 },
      { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 502 },
      { name: 'test (ubuntu-latest)', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 503 },
    ];
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await runLand(
        { pr: 12, campaignDir, repoRoot: dir },
        baseDeps(readOnlyAdapter({ checks }), {
          listWorkflowRuns: async () => {
            throw new Error('HTTP 502');
          },
        }),
      );
      const logged = errSpy.mock.calls.map((args) => String(args[0]));
      expect(logged.some((line) => line.includes('workflow-runs read failed') && line.includes('HTTP 502'))).toBe(true);
      expect(res).toMatchObject({ answer: 'delegate', gate: 'ci' });
      expect(res.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'delegate', code: 'ci-red' });
    } finally {
      errSpy.mockRestore();
    }
  });

  test('Gate 8 preserves producer-less failing commit statuses while dropping cancelled duplicate checks', async () => {
    seedCampaign('immediate');
    const checks: ForgeCheck[] = [
      { name: 'test (${{ matrix.os }})', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 501 },
      { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 502 },
      { name: 'test (ubuntu-latest)', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1002, runId: 503 },
      { name: 'legacy/ci-status', status: 'COMPLETED', conclusion: 'FAILURE' },
    ];
    const res = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(readOnlyAdapter({ checks }), { listWorkflowRuns: () => ciRuns() }),
    );
    expect(res).toMatchObject({ answer: 'delegate', gate: 'ci' });
    const ci = res.gates.find((g) => g.gate === 'ci');
    expect(ci).toMatchObject({ answer: 'delegate', code: 'ci-red' });
    expect(ci && 'reason' in ci ? ci.reason : '').toContain('legacy/ci-status');
    expect(ci && 'reason' in ci ? ci.reason : '').not.toContain('${{ matrix.os }}');
  });

  test('defaultLandDeps wires listWorkflowRuns to GitHub REST with repo and SHA and leaves it null on non-GitHub forges', async () => {
    seedCampaign('immediate', {}, { forge: 'github' });
    const ghDeps = defaultLandDeps({ pr: 12, campaignDir, repoRoot: dir });
    expect(typeof ghDeps.listWorkflowRuns).toBe('function');

    const fixtureRuns = ciRuns();
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((cmd, args) => {
      calls.push({ cmd: String(cmd), args: [...(args as string[])] });
      const child = new EventEmitter() as childProcess.ChildProcess & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        stdin: EventEmitter & { write: () => boolean; end: () => void };
      };
      child.stdout = new EventEmitter() as never;
      child.stderr = new EventEmitter() as never;
      child.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} }) as never;
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from(JSON.stringify({ workflow_runs: fixtureRuns }), 'utf-8'));
        child.emit('close', 0);
      });
      return child;
    });
    try {
      const runs = await ghDeps.listWorkflowRuns!(HEAD);
      expect(calls).toEqual([
        { cmd: 'gh', args: ['api', '-X', 'GET', `repos/owner/repo/actions/runs?head_sha=${HEAD}&per_page=100`] },
      ]);
      expect(runs).toEqual(fixtureRuns);
    } finally {
      spawnSpy.mockRestore();
    }

    seedCampaign('immediate', {}, { forge: 'gitea' });
    const giteaDeps = defaultLandDeps({ pr: 12, campaignDir, repoRoot: dir });
    expect(giteaDeps.listWorkflowRuns).toBeNull();
  });

  test('Gate 8 still returns delegate (ci-red) for a cancelled or failed check with no superseding green run', async () => {
    seedCampaign('immediate');
    const workflowRuns = ciRuns('CI', ['cancelled']);
    const seenShas: string[] = [];
    const cancelledOnly = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(
        readOnlyAdapter({
          checks: [
            { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1001, runId: 500 },
            { name: 'lint', status: 'COMPLETED', conclusion: 'CANCELLED', producer: CI_PRODUCER, suiteId: 1001, runId: 501 },
          ],
        }),
        {
          listWorkflowRuns: (sha) => {
            seenShas.push(sha);
            return workflowRuns;
          },
        },
      ),
    );
    expect(seenShas).toEqual([HEAD]);
    expect(cancelledOnly).toMatchObject({ answer: 'delegate', gate: 'ci' });
    expect(cancelledOnly.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'delegate', code: 'ci-red' });

    let failedRunCalls = 0;
    const failedCheck = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(
        readOnlyAdapter({
          checks: [
            { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS', producer: CI_PRODUCER, suiteId: 1001, runId: 500 },
            { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', producer: CI_PRODUCER, suiteId: 1001, runId: 501 },
          ],
        }),
        {
          listWorkflowRuns: () => {
            failedRunCalls += 1;
            return workflowRuns;
          },
        },
      ),
    );
    expect(failedRunCalls).toBe(0);
    expect(failedCheck).toMatchObject({ answer: 'delegate', gate: 'ci' });
    expect(failedCheck.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'delegate', code: 'ci-red' });
  });

  test('malformed merge_ready settings return wait on the ci gate instead of throwing out of runLand', async () => {
    seedCampaign('immediate', {}, { merge_ready: { required_checks: 'verify' } });
    const badRequired = await runLand({ pr: 12, campaignDir, repoRoot: dir }, baseDeps(readOnlyAdapter()));
    expect(badRequired).toMatchObject({ answer: 'wait', gate: 'ci' });
    expect(badRequired.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'unreadable' });

    seedCampaign('immediate', {}, {
      merge_ready: {
        required_checks: ['verify'],
        cancelled_clears_on_later_skip: 'optional-e2e',
      },
    });
    const badClears = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(
        readOnlyAdapter({
          checks: [
            { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS' },
            { name: 'optional-e2e', status: 'COMPLETED', conclusion: 'CANCELLED' },
          ],
        }),
      ),
    );
    expect(badClears).toMatchObject({ answer: 'wait', gate: 'ci' });
    expect(badClears.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });

  test('malformed cancelled_clears_on_later_skip with an owner gate returns wait on the ci gate instead of throwing', async () => {
    seedCampaign('immediate', {}, {
      decisions: {
        owner_gate: {
          pending_label: 'needs-owner',
          approved_label: 'owner-approved',
          gate_workflow: 'owner-gate',
        },
      },
      merge_ready: {
        required_checks: ['verify'],
        cancelled_clears_on_later_skip: 'optional-e2e',
      },
    });
    let readinessCalls = 0;
    const res = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(readOnlyAdapter(), {
        readiness: () => {
          readinessCalls += 1;
          return GREEN_READINESS;
        },
      }),
    );
    expect(readinessCalls).toBe(0);
    expect(res).toMatchObject({ answer: 'wait', gate: 'ci' });
    expect(res.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'wait', code: 'unreadable' });
  });

  test('Gate 8 on non-GitHub forges uses adapter.prChecks directly without calling listWorkflowRuns', async () => {
    seedCampaign('immediate', {}, { forge: 'gitea' });
    let workflowRunsCalls = 0;
    const adapter = readOnlyAdapter({
      forge: 'gitea',
      checks: [
        { name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { name: 'lint', status: 'COMPLETED', conclusion: 'CANCELLED' },
      ],
    });
    const res = await runLand(
      { pr: 12, campaignDir, repoRoot: dir },
      baseDeps(adapter, {
        listWorkflowRuns: () => {
          workflowRunsCalls += 1;
          return [];
        },
      }),
    );
    expect(workflowRunsCalls).toBe(0);
    expect(res).toMatchObject({ answer: 'delegate', gate: 'ci' });
    expect(res.gates.find((g) => g.gate === 'ci')).toMatchObject({ answer: 'delegate', code: 'ci-red' });
  });
});
