import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runClaim } from './claim.ts';
import { collectStatusReport } from './lib/campaign-status/collect.ts';
import { MERGED_PR_LIMIT } from './lib/campaign-status/forge.ts';
import { readShownIds } from './lib/campaign-status/pending-decisions.ts';
import { findLedgerSchemaDrift } from './checks/ledger-schema.check.ts';
import { runForgeSync, summaryLine } from './forge-sync.ts';
import { textDigest } from './lib/author-trust.ts';
import { claimRecord, memoryStore } from './lib/claim-ref-fake.ts';
import { acquireClaims, claimHolder, gitClaimStore, releaseClaims, type ClaimStore } from './lib/claim-ref.ts';
import { GIT_REPO_ENV_VARS } from './lib/git-env-guard.ts';
import { manifestOf } from './lib/improvement-loop/fixture.ts';
import { ISSUE_LIMIT } from './lib/pareto-score.ts';
import { countedWaits, fakeForge, prRow } from './lib/campaign-status/forge-fake.ts';
import { drainStep, planWave } from './lib/pareto-order.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import type { ForgeIssue, ForgePr } from './lib/forge-adapter/types.ts';
import * as gtCli from './lib/forge-adapter/gt-cli.ts';
import type { PrLanding } from './lib/forge-adapter/pr-landing.ts';
import { staleAgentPrWarnBody } from './lib/open-pr-cap.ts';
import type { DetectedPeer, DetectResult } from './lib/peer-campaigns.ts';
import { run as peerCampaigns } from './peer-campaigns.ts';

const NOW = '2026-11-17T12:00:00.000Z';
const issue = (number: number, extra: Partial<ForgeIssue> = {}): ForgeIssue => ({ number, title: `Issue ${number}`, body: '', labels: [], milestone: null, state: 'OPEN', author: { login: 'owner' }, authorAssociation: 'OWNER', ...extra });

// The landing read of a PR outside the list goes past the fake adapter: without this it would call the instance `gt` is logged in to.
let gt: ReturnType<typeof spyOn<typeof gtCli, 'runGtApiJson'>>;
beforeAll(() => {
  gt = spyOn(gtCli, 'runGtApiJson').mockImplementation(() => {
    throw new Error('HTTP 404');
  });
});
afterAll(() => gt.mockRestore());

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-sync-'));
  fs.mkdirSync(path.join(dir, '.blackhole'));
  fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'gitea', merge_mode: 'leave-open' }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const campaign = (): string => path.join(dir, '.blackhole');
const read = (name: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(campaign(), name), 'utf8'));

describe('forge-sync from a fresh checkout (only config.json)', () => {
  const forge = () =>
    fakeForge({
      issues: [issue(1, { title: 'Add export' }), issue(2, { title: 'Fix login', body: 'Blocked by #1' })],
      prs: { all: [prRow(10, { headRefName: 'blackhole/issue-1-export', body: 'Closes #1' })], open: [prRow(10, { headRefName: 'blackhole/issue-1-export', body: 'Closes #1' })] },
      views: { 10: prRow(10, { headRefName: 'blackhole/issue-1-export', body: 'Closes #1' }) },
      checks: { 10: [] },
    });

  test('writes queue.json and an empty ledger, with the forge issues and the linked PR', async () => {
    const result = await runForgeSync(campaign(), { adapter: forge(), now: NOW });
    expect(result.added).toEqual([1, 2]);
    const queue = read('queue.json') as { refreshed_at: string; issues: Record<string, { status: string; pr: number | null; depends_on: number[] }> };
    expect(queue.refreshed_at).toBe(NOW);
    expect(queue.issues['1']).toMatchObject({ status: 'ready', pr: 10 });
    expect(queue.issues['2']).toMatchObject({ status: 'ready', depends_on: [1] });
    expect(read('findings-ledger.json')).toEqual({ refreshed_at: NOW, next_id: 1, findings: [] });
  });

  test('the status page then renders those issues', async () => {
    const adapter = forge();
    await runForgeSync(campaign(), { adapter, now: NOW });
    const { report } = await collectStatusReport(campaign(), false, NOW, adapter);
    expect(report.forge.ok).toBe(true);
    expect(report.board.map((c) => c.issue).filter((n) => n !== null).sort()).toEqual([1, 2]);
    expect(report.stage_counts.total).toBe(2);
  });

  test('a second run keeps the entries, ingests nothing new and leaves the ledger alone', async () => {
    await runForgeSync(campaign(), { adapter: forge(), now: NOW });
    fs.writeFileSync(path.join(campaign(), 'findings-ledger.json'), JSON.stringify({ next_id: 2, findings: [{ id: 'F-00001' }] }));
    const again = await runForgeSync(campaign(), { adapter: forge(), now: '2026-11-17T13:00:00.000Z' });
    expect(again.added).toEqual([]);
    expect(Object.keys(read('queue.json').issues as object)).toEqual(['1', '2']);
    expect(read('findings-ledger.json')).toEqual({ next_id: 2, findings: [{ id: 'F-00001' }] });
  });

  test('a live entry closed on the forge is read from the closed list', async () => {
    await runForgeSync(campaign(), { adapter: forge(), now: NOW });
    // No merged PR names #1: only the closed-issue list can tell the sync it is done.
    const closing = fakeForge({ issues: [issue(1, { state: 'CLOSED' }), issue(2)], prs: { all: [] } });
    const r = await runForgeSync(campaign(), { adapter: closing, now: NOW });
    expect(closing.calls.filter((c) => c === 'issueList')).toHaveLength(2);
    expect(r.closed).toEqual([1]);
    expect((read('queue.json').issues as Record<string, unknown>)['1']).toMatchObject({ status: 'closed', phase: 'done' });
  });

  describe('an entry on neither forge list', () => {
    const seed = async () => {
      await runForgeSync(campaign(), { adapter: forge(), now: NOW });
    };
    const status = (n: number) => ((read('queue.json').issues as Record<string, { status: string; phase: string }>)[String(n)]);

    test('closes when the open list was read whole', async () => {
      await seed();
      const r = await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1)], issueViews: { 2: issue(2, { state: 'CLOSED' }) }, prs: { all: [] } }), now: NOW });
      expect(r.closed).toEqual([2]);
      expect(status(2)).toMatchObject({ status: 'closed', phase: 'done' });
      expect(status(1)).toMatchObject({ status: 'ready' });
    });

    test('#2871 an open issue a shifted list page skipped survives, and is synced from its own read', async () => {
      await seed();
      const adapter = fakeForge({ issues: [issue(1)], issueViews: { 2: issue(2, { title: 'Renamed' }) }, prs: { all: [] } });
      const r = await runForgeSync(campaign(), { adapter, now: NOW });
      expect(r.closed).toEqual([]);
      expect(status(2)).toMatchObject({ status: 'ready', title: 'Renamed' });
      expect(adapter.calls.filter((c) => c.startsWith('issueView'))).toEqual(['issueView:2']);
    });

    test('closes when the forge says the issue is gone', async () => {
      await seed();
      const r = await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1)], issueViews: { 2: null }, prs: { all: [] } }), now: NOW });
      expect(r.closed).toEqual([2]);
      expect(status(2)).toMatchObject({ status: 'closed', phase: 'done' });
    });

    test('#2871 stays unchanged, and is named, when its own read fails', async () => {
      await seed();
      const before = status(2);
      const errors = spyOn(console, 'error').mockImplementation(() => {});
      try {
        const r = await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1)], prs: { all: [] } }), now: NOW });
        expect(r.closed).toEqual([]);
        expect(status(2)).toEqual(before);
        expect(errors.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith('forge-sync: #2 not read'))).toHaveLength(1);
      } finally {
        errors.mockRestore();
      }
    });

    test('an entry whose own read fails stays unchanged when an older merged PR names it, and so do its dependents', async () => {
      const issues = [issue(1), issue(2, { title: 'Fix login' }), issue(3, { body: 'Blocked by #2' })];
      await runForgeSync(campaign(), { adapter: fakeForge({ issues, prs: { all: [] } }), now: NOW });
      const before = [status(2), status(3)];
      const merged = prRow(9, { state: 'MERGED', body: 'Closes #2', mergedAt: '2026-11-01T00:00:00Z' });
      const errors = spyOn(console, 'error').mockImplementation(() => {});
      try {
        const r = await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issues[0], issues[2]], prs: { all: [merged] } }), now: NOW });
        expect(errors.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith('forge-sync: #2 not read'))).toHaveLength(1);
        expect(r.closed).toEqual([]);
        expect([status(2), status(3)]).toEqual(before);
      } finally {
        errors.mockRestore();
      }
    });

    test('an entry the forge says is gone is finished as merged when its PR merged', async () => {
      await seed();
      const merged = prRow(9, { state: 'MERGED', body: 'Closes #2', mergedAt: '2026-11-01T00:00:00Z' });
      const r = await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1)], issueViews: { 2: null }, prs: { all: [merged] } }), now: NOW });
      expect(r.closed).toEqual([2]);
      expect(status(2)).toMatchObject({ status: 'merged', phase: 'done', pr: 9 });
    });

    test('stays live when the open list filled its limit', async () => {
      await seed();
      const full = Array.from({ length: ISSUE_LIMIT }, (_, i) => issue(1 + (i === 0 ? 0 : 100 + i)));
      const r = await runForgeSync(campaign(), { adapter: fakeForge({ issues: full, prs: { all: [] } }), now: NOW });
      expect(r.closed).toEqual([]);
      expect(status(2).status).not.toBe('closed');
    });

    test('closes on GitLab too when the forge says the issue is gone', async () => {
      await seed();
      const r = await runForgeSync(campaign(), { adapter: fakeForge({ forge: 'gitlab', issues: [issue(1)], issueViews: { 2: null }, prs: { all: [] } }), now: NOW });
      expect(r.closed).toEqual([2]);
      expect(status(2)).toMatchObject({ status: 'closed', phase: 'done' });
    });

    test('#4072 skips live cross-repo queue entries in readIssues, linkedPrs, and readLandedDeps', async () => {
      fs.writeFileSync(
        path.join(campaign(), 'queue.json'),
        JSON.stringify({
          issues: {
            '1': { title: 'Issue 1', status: 'ready', phase: 'handle', pr: null },
            'other/repo#42': { title: 'Cross-repo dep', status: 'ready', phase: 'handle', pr: 10, depends_on: [99] },
          },
        }),
      );
      const listStates: Array<string | undefined> = [];
      const base = fakeForge({
        forge: 'github',
        issues: [issue(1)],
        issueViews: { [Number.NaN]: null, 99: issue(99, { state: 'CLOSED' }) },
        prs: { all: [prRow(10, { mergeable: undefined, labels: [{ name: 'ai-review:LGTM' }] })] },
        views: { 10: prRow(10, { mergeable: false }) },
      });
      const adapter = Object.assign(Object.create(base), {
        async issueList(filter: { state?: 'open' | 'closed' | 'all'; limit?: number } = {}) {
          listStates.push(filter.state);
          return base.issueList(filter);
        },
      });
      const labelGapCalls: number[] = [];
      const r = await runForgeSync(campaign(), {
        adapter,
        now: NOW,
        dryRun: true,
        labelGap: (pr) => {
          labelGapCalls.push(pr.number);
          return null;
        },
      });
      expect(listStates).toEqual(['open']);
      expect(base.calls.filter((c) => c.startsWith('issueView'))).toEqual([]);
      expect(base.calls.filter((c) => c.startsWith('prView'))).toEqual([]);
      expect(labelGapCalls).toEqual([]);
      expect(r.closed).toEqual([]);
      expect(r.queue.issues['other/repo#42']).toMatchObject({ status: 'ready', phase: 'handle', title: 'Cross-repo dep', pr: 10 });
      expect(r.queue.issues['1']).toMatchObject({ status: 'ready' });
    });

    test('#4077 cross-repo entries do not crash perpetual initiative replan, hold a colliding PR drain, or emit NaN in orphan repair', async () => {
      // 1. Ready cross-repo entry with an active perpetual initiative that has no open milestone -> sync completes without throwing.
      fs.writeFileSync(
        path.join(campaign(), 'queue.json'),
        JSON.stringify({
          issues: {
            '1': { title: 'Issue 1', status: 'ready', phase: 'handle', pr: null },
            'other/repo#42': { title: 'Cross-repo ready', status: 'ready', phase: 'handle', pr: null },
            'other/repo#43': { title: 'Cross-repo bare in-flight', status: 'in-flight', phase: 'implement', pr: null },
          },
          initiatives: {
            perp: {
              topic: 'Perpetual',
              status: 'active',
              perpetual: true,
              milestones: [{ id: 'M1', issues: [2], status: 'merged', depends_on: [], pr: null }],
            },
          },
        }),
      );
      const r1 = await runForgeSync(campaign(), {
        adapter: fakeForge({ forge: 'github', issues: [issue(1)], prs: { all: [], open: [] } }),
        now: NOW,
        dryRun: true,
      });
      expect(r1.queue.issues['other/repo#42']).toMatchObject({ status: 'ready' });
      expect(r1.queue.issues['other/repo#43']).toMatchObject({ status: 'in-flight' });
      expect(r1.unproven).toBeUndefined();
      expect(r1.orphans).toBeUndefined();

      // 2. Blocked cross-repo entry with pr: 10 must not mark this repo's open PR #10 held or close its drain.
      const ownPr10 = prRow(10, { headRefName: 'blackhole/issue-1', body: 'Closes #1', state: 'OPEN' });
      fs.writeFileSync(
        path.join(campaign(), 'queue.json'),
        JSON.stringify({
          issues: {
            '1': { title: 'Issue 1', status: 'in-flight', phase: 'review', pr: 10, notes: null },
            'other/repo#42': { title: 'Cross-repo held', status: 'blocked', phase: 'handle', pr: 10, notes: 'awaiting-user: waiting on owner' },
          },
          initiatives: {
            a: {
              topic: 'Drain check',
              status: 'active',
              milestones: [{ id: 'D1', issues: [1], status: 'pending', depends_on: [], pr: null, drain: { prs: [10] } }],
            },
          },
        }),
      );
      const r2 = await runForgeSync(campaign(), {
        adapter: fakeForge({ forge: 'github', issues: [issue(1)], prs: { all: [ownPr10], open: [ownPr10] } }),
        now: NOW,
        dryRun: true,
      });
      expect(r2.drains).toEqual([{ initiative: 'a', milestone: 'D1', open: [10] }]);
      expect(r2.queue.initiatives?.a.milestones[0].status).toBe('pending');
    });

    test('#4077 pins readLandedDeps recorded-deps guard and openOf isSameRepoKey guard against cross-repo entries', async () => {
      // Guard 1 (readLandedDeps): cross-repo landed_deps: [99] must not satisfy same-repo depends_on: [99].
      fs.writeFileSync(
        path.join(campaign(), 'queue.json'),
        JSON.stringify({
          issues: {
            '1': { title: 'Issue 1', status: 'ready', phase: 'handle', pr: null, depends_on: [99] },
            'other/repo#42': { title: 'Cross-repo dep', status: 'ready', phase: 'handle', pr: null, depends_on: [99], landed_deps: [99] },
          },
        }),
      );
      const depAdapter = fakeForge({
        forge: 'github',
        issues: [issue(1)],
        issueViews: { 99: issue(99, { state: 'OPEN' }) },
        prs: { all: [], open: [] },
      });
      const rDep = await runForgeSync(campaign(), { adapter: depAdapter, now: NOW, dryRun: true });
      expect(depAdapter.calls).toContain('issueView:99');
      expect(rDep.queue.issues['1'].landed_deps).toBeUndefined();

      // Guard 2 (openOf): paused initiative's open issue list excludes cross-repo entries (no NaN).
      fs.writeFileSync(
        path.join(campaign(), 'queue.json'),
        JSON.stringify({
          issues: {
            '42': { title: 'Issue 42', status: 'ready', phase: 'review', pr: 77, notes: null, initiative: 'a', milestone_id: 'M1' },
            'other/repo#42': { title: 'Cross-repo member', status: 'ready', phase: 'handle', pr: null, notes: null, initiative: 'a', milestone_id: 'M1' },
          },
          initiatives: {
            a: {
              topic: 'Stop rule',
              status: 'active',
              stop_rules: { max_consecutive_failures: 1 },
              milestones: [{ id: 'M1', issues: [42], status: 'in-flight', depends_on: [], pr: null }],
            },
          },
        }),
      );
      const rPaused = await runForgeSync(campaign(), {
        adapter: fakeForge({ forge: 'github', issues: [issue(42)], prs: { all: [], open: [] } }),
        now: NOW,
        dryRun: true,
        readLanding: () => ({ state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null }),
      });
      expect(rPaused.paused).toEqual([{ id: 'a', issues: [42] }]);
    });
  });

  describe('mergeability of a linked open PR', () => {
    const linked = (extra: Partial<ForgePr>) => prRow(10, { headRefName: 'blackhole/issue-1-export', body: 'Closes #1', ...extra });
    const facts = () => (read('queue.json').issues as Record<string, { pr_facts?: { state: string; mergeable: boolean | null } }>)['1'].pr_facts;
    const sync = async (list: ForgePr[], views?: Record<number, ForgePr>) => {
      const adapter = fakeForge({ forge: 'github', issues: [issue(1), issue(2)], prs: { all: list }, views });
      await runForgeSync(campaign(), { adapter, now: NOW });
      return adapter.calls.filter((c) => c.startsWith('prView'));
    };

    test('is read from the PR itself when the list does not carry it, for the PRs the queue holds only', async () => {
      const views = { 10: linked({ mergeable: false }), 11: prRow(11, { mergeable: false }) };
      expect(await sync([linked({}), prRow(11)], views)).toEqual(['prView:10']);
      expect(facts()).toMatchObject({ state: 'open', mergeable: false });
    });

    test.each([
      ['the answer of the second read', false],
      ['unknown when the forge has no answer yet', null],
    ])('is read once more, after one wait, when the forge is still working it out: %s', async (_label, answer) => {
      const adapter = fakeForge({ forge: 'github', issues: [issue(1), issue(2)], prs: { all: [linked({})] } });
      const answers = [null, answer];
      adapter.prView = async () => linked({ mergeable: answers.shift() });
      const waits: number[] = [];
      await runForgeSync(campaign(), { adapter, now: NOW, wait: async (ms) => void waits.push(ms) });
      expect(facts()).toMatchObject({ state: 'open', mergeable: answer });
      expect(answers).toEqual([]);
      expect(waits).toHaveLength(1);
    });

    test('is read for all PRs together, so a wait inside the read (Gitea) is served once, and a failed read costs only its own answer', async () => {
      const heads = [1, 2, 3].map((n) => prRow(10 + n, { headRefName: `blackhole/issue-${n}-x`, body: `Closes #${n}`, mergeable: null }));
      const adapter = fakeForge({ issues: [issue(1), issue(2), issue(3)], prs: { all: heads } });
      const waits = countedWaits();
      adapter.prView = async (n) => {
        await waits.wait(0);
        if (n === 12) throw new Error('HTTP 500');
        return { ...heads[n - 11]!, mergeable: n === 13 };
      };
      const errors = spyOn(console, 'error').mockImplementation(() => {});
      try {
        await runForgeSync(campaign(), { adapter, now: NOW });
        const issues = read('queue.json').issues as Record<string, { pr_facts?: { mergeable: boolean | null } }>;
        expect(['1', '2', '3'].map((n) => issues[n]?.pr_facts?.mergeable)).toEqual([false, null, true]);
        expect(errors.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith('forge-sync: mergeability of PR #'))).toEqual([expect.stringContaining('PR #12 not read')]);
        expect(waits.served()).toBe(1);
      } finally {
        errors.mockRestore();
      }
    });

    test('is read from the PR when the list row leaves it unknown (Gitea), except for a draft', async () => {
      expect(await sync([linked({ mergeable: null })], { 10: linked({ mergeable: false }) })).toEqual(['prView:10']);
      expect(facts()).toMatchObject({ mergeable: false });
      expect(await sync([linked({ mergeable: null, draft: true })])).toEqual([]);
      expect(facts()).toMatchObject({ mergeable: null });
    });

    test('is taken from the list when it is there', async () => {
      expect(await sync([linked({ mergeable: false })])).toEqual([]);
      expect(facts()).toMatchObject({ mergeable: false });
    });

    test('stays unknown, and the sync goes on, when that read fails', async () => {
      const errors = spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(await sync([linked({})])).toEqual(['prView:10']);
        expect(facts()).toMatchObject({ state: 'open', mergeable: null });
        expect(errors.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith('forge-sync: mergeability of PR #10 not read'))).toHaveLength(1);
      } finally {
        errors.mockRestore();
      }
    });
  });

  test('a failed forge read writes nothing', async () => {
    await expect(runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1)] }), now: NOW })).rejects.toThrow(/prList/);
    expect(fs.existsSync(path.join(campaign(), 'queue.json'))).toBe(false);
    expect(fs.existsSync(path.join(campaign(), 'findings-ledger.json'))).toBe(false);
  });

  test('dry run returns the queue without writing it', async () => {
    const r = await runForgeSync(campaign(), { adapter: forge(), now: NOW, dryRun: true });
    expect(Object.keys(r.queue.issues)).toEqual(['1', '2']);
    expect(fs.existsSync(path.join(campaign(), 'queue.json'))).toBe(false);
  });

  test('no config.json is refused', async () => {
    fs.rmSync(path.join(campaign(), 'config.json'));
    await expect(runForgeSync(campaign(), { adapter: forge(), now: NOW })).rejects.toThrow(/No .*config\.json/);
  });

  test('the summary line names the scope and the changes', async () => {
    const r = await runForgeSync(campaign(), { adapter: forge(), now: NOW, dryRun: true });
    expect(summaryLine(r, { milestone: 'v1' })).toBe('Forge sync (scope: milestone v1): 2 in queue, +2 new (#1, #2), 0 closed, 1 PR linked (#1), 0 landed, 0 released, 0 rechecked');
  });

  test('writes go through the state write guard: the live queue is snapshotted into archive/', async () => {
    await runForgeSync(campaign(), { adapter: forge(), now: NOW });
    await runForgeSync(campaign(), { adapter: forge(), now: NOW });
    const archived = fs.readdirSync(path.join(campaign(), 'archive')).filter((f) => f.startsWith('queue-'));
    expect(archived.length).toBeGreaterThanOrEqual(1);
  });

  test('the guard refuses a candidate a raw write would install, and the live queue is left as it was', async () => {
    // syncQueue never removes an entry, so a collapse to zero cannot be produced here; an entry with an
    // undocumented status is the refusal the guard adds over a plain write.
    const live = JSON.stringify({ issues: { '1': { title: 'x', status: 'parked-by-hand', phase: 'handle' } } });
    fs.writeFileSync(path.join(campaign(), 'queue.json'), live);
    await expect(runForgeSync(campaign(), { adapter: forge(), now: NOW })).rejects.toThrow(/Refused to write .*queue\.json.*parked-by-hand/);
    expect(fs.readFileSync(path.join(campaign(), 'queue.json'), 'utf8')).toBe(live);
  });

  test('a queue write made while the forge was being read is kept', async () => {
    const base = forge();
    const adapter = Object.assign(Object.create(base), {
      async prList(filter: { state?: 'open' | 'closed' | 'all'; limit?: number }) {
        fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '99': { title: 'orchestrator wrote me', status: 'in-flight', phase: 'implement' } } }));
        return base.prList(filter);
      },
    });
    await runForgeSync(campaign(), { adapter, now: NOW });
    const issues = read('queue.json').issues as Record<string, { status: string }>;
    expect(Object.keys(issues).sort()).toEqual(['1', '2', '99']);
    expect(issues['99'].status).toBe('in-flight');
  });

  test('a legacy offline-sync switch in config.json is ignored: the forge is read and the queue written', async () => {
    fs.writeFileSync(path.join(campaign(), 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'gitea', merge_mode: 'leave-open', auto_sync: false }));
    const adapter = forge();
    const result = await runForgeSync(campaign(), { adapter, now: NOW });
    expect(result.added).toEqual([1, 2]);
    expect(adapter.calls.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(campaign(), 'queue.json'))).toBe(true);
  });

  test('the new ledger is written through the guard too (no stray .tmp left)', async () => {
    await runForgeSync(campaign(), { adapter: forge(), now: NOW });
    expect(fs.readdirSync(campaign()).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});

describe('forge-sync of issues by authors who are not trusted', () => {
  const by = (login: string, extra: Partial<ForgeIssue> = {}) => ({ author: { login }, authorAssociation: undefined, ...extra });
  const configure = (extra: Record<string, unknown>) => fs.writeFileSync(path.join(campaign(), 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'gitea', merge_mode: 'leave-open', ...extra }));

  test('reads each unlisted author once where the rows state no association, and says who waits', async () => {
    configure({ trusted_authors: ['helper[bot]'] });
    const adapter = fakeForge({
      issues: [issue(1, by('dev')), issue(2, by('someone')), issue(3, by('someone')), issue(4, by('helper[bot]')), issue(5, { author: undefined, authorAssociation: undefined })],
      prs: { all: [] },
      associations: { dev: 'COLLABORATOR', someone: 'NONE' },
    });
    const r = await runForgeSync(campaign(), { adapter, now: NOW });
    expect(adapter.calls.filter((c) => c.startsWith('association:'))).toEqual(['association:dev', 'association:someone']);
    const queue = read('queue.json').issues as Record<string, { status: string }>;
    expect(Object.entries(queue).filter(([, e]) => e.status === 'ready').map(([n]) => n)).toEqual(['1', '4']);
    expect(summaryLine(r, {})).toContain('waits for the owner to accept it (#2 Issue by someone; #3 Issue by someone; #5 Issue by an unknown author)');
    const { report } = await collectStatusReport(campaign(), false, NOW, adapter);
    expect(report.waiting_on_owner.map((i) => i.issue)).toEqual([2, 3, 5]);
  });

  test('an access that cannot be read is named once, and what that author filed waits', async () => {
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1), issue(2, by('someone')), issue(3, by('someone'))], prs: { all: [] }, associations: {} }), now: NOW });
      const lines = errors.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('the access of'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('trusted_authors');
    } finally {
      errors.mockRestore();
    }
    const queue = read('queue.json').issues as Record<string, { status: string }>;
    expect([queue['1'].status, queue['2'].status, queue['3'].status]).toEqual(['ready', 'blocked', 'blocked']);
  });

  test.each([
    ['gitea', 'list the author'],
    ['github', 'label it'],
    ['gitlab', 'list the author'],
  ] as const)('on %s a trusted, listed, outside and unknown author is judged alike, and the note says to %s', async (forge, how) => {
    configure({ forge, trusted_authors: ['helper[bot]'] });
    const issues = [issue(1, by('someone')), issue(2, by('other[bot]')), issue(3, by('helper[bot]')), issue(4, by('dev')), issue(5, { author: undefined, authorAssociation: undefined })];
    const comments = Object.fromEntries([1, 2, 5].map((n) => [n, []]));
    await runForgeSync(campaign(), { adapter: fakeForge({ forge, issues, prs: { all: [] }, comments, associations: { someone: 'NONE', 'other[bot]': 'NONE', dev: 'COLLABORATOR' } }), now: NOW });
    const queue = read('queue.json').issues as Record<string, { status: string; notes: string }>;
    expect([1, 2, 3, 4, 5].map((n) => queue[String(n)].status)).toEqual(['blocked', 'blocked', 'ready', 'ready', 'blocked']);
    expect(queue['1'].notes).toStartWith(`awaiting-owner: filed by an outside account, ${how}`);
  });

  test.each([
    ['set after the last edit', '2026-11-17T11:00:00Z', 'ready'],
    ['set before the last edit', '2026-11-17T09:00:00Z', 'blocked'],
    ['set by the author or by nobody known', null, 'blocked'],
  ])('the label ready %s leaves the issue %s', async (_name, labelled, status) => {
    configure({ forge: 'github' });
    const issues = [issue(1, by('someone', { authorAssociation: 'NONE', labels: [{ name: 'ready' }] }))];
    await runForgeSync(campaign(), { adapter: fakeForge({ forge: 'github', issues, prs: { all: [] }, comments: { 1: [] }, textTimes: { 1: { edited: '2026-11-17T10:00:00Z', labelled } } }), now: NOW });
    expect((read('queue.json').issues as Record<string, { status: string }>)['1'].status).toBe(status);
  });

  test('an acceptance of a text that came after the list was read queues the issue with that text, not with the one in the list', async () => {
    configure({ forge: 'github' });
    const listed = issue(1, by('someone', { authorAssociation: 'NONE', body: 'As CSV.' }));
    const edited = { ...listed, body: 'As PDF.' };
    const comments = { 1: [{ id: 1, body: 'Owner decision PD-0', createdAt: '2026-11-17T11:00:00Z', authorAssociation: 'OWNER' }] };
    const textTimes = { 1: { body: edited.body, edited: '2026-11-17T10:00:00Z', labelled: null } };
    const sync = async (row: ForgeIssue) => {
      await runForgeSync(campaign(), { adapter: fakeForge({ forge: 'github', issues: [row], prs: { all: [] }, comments, textTimes }), now: NOW });
      return (read('queue.json').issues as Record<string, { status: string; accepted_text?: string }>)['1'];
    };
    const first = await sync(listed);
    expect(first).toMatchObject({ status: 'blocked', awaiting_acceptance: true, title: 'Issue by someone' });
    expect(first).not.toHaveProperty('accepted_text');
    expect(await sync(edited)).toMatchObject({ status: 'ready', accepted_text: textDigest(edited) });
  });

  test.each(['gitea', 'gitlab'] as const)('on %s neither a comment of the owner nor the label accepts an outside issue, whenever its text was edited', async (forge) => {
    configure({ forge });
    const said = Date.parse('2026-11-17T11:00:00.000Z');
    // The update time of a comment alone, of an edit in the same second, and of an edit one second later.
    for (const ms of [0, 400, 1000]) {
      const row = issue(1, by('someone', { labels: [{ name: 'ready' }], updatedAt: new Date(said + ms).toISOString() }));
      const comments = { 1: [{ id: 1, body: 'Owner decision PD-0', createdAt: new Date(said).toISOString(), authorAssociation: 'OWNER' }] };
      await runForgeSync(campaign(), { adapter: fakeForge({ forge, issues: [row], prs: { all: [] }, comments, associations: { someone: 'NONE' } }), now: NOW });
      expect((read('queue.json').issues as Record<string, unknown>)['1']).toMatchObject({ status: 'blocked', awaiting_acceptance: true, title: 'Issue by someone' });
    }
  });

  test('an acceptance that cannot be read is named, and the issue waits', async () => {
    configure({ forge: 'github' });
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runForgeSync(campaign(), { adapter: fakeForge({ forge: 'github', issues: [issue(1, by('someone', { authorAssociation: 'NONE' }))], prs: { all: [] } }), now: NOW });
      expect(errors.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('the acceptance of #1 not read'))).toHaveLength(1);
    } finally {
      errors.mockRestore();
    }
    expect((read('queue.json').issues as Record<string, { status: string }>)['1'].status).toBe('blocked');
  });

  test('a fork pull request holds its issue when the access read says its author is trusted', async () => {
    const fork = (login: string): ForgePr => ({ number: 9, title: 'p', body: 'Closes #1', headRefName: 'patch-1', headRepoIsFork: true, author: { login }, state: 'OPEN', mergedAt: null });
    for (const [login, status] of [['dev', 'blocked'], ['someone', 'ready']]) {
      fs.rmSync(path.join(campaign(), 'queue.json'), { force: true });
      await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1)], prs: { all: [fork(login)] }, associations: { dev: 'COLLABORATOR', someone: 'NONE' } }), now: NOW });
      expect((read('queue.json').issues as Record<string, { status: string }>)['1'].status).toBe(status);
    }
  });

  test('of the comments only the acceptance phrase of an owner, after the last edit, releases a waiting issue', async () => {
    configure({ forge: 'github' });
    const issues = [issue(1, by('someone', { authorAssociation: 'NONE', updatedAt: '2026-11-17T13:30:00.000Z' }))];
    const after = async (body: string, authorAssociation = 'OWNER', edited = '2026-11-17T12:30:00Z') => {
      fs.rmSync(path.join(campaign(), 'queue.json'), { force: true });
      await runForgeSync(campaign(), { adapter: fakeForge({ forge: 'github', issues, prs: { all: [] }, comments: { 1: [] } }), now: NOW });
      const comments = { 1: [{ id: 1, body, createdAt: '2026-11-17T13:00:00.000Z', authorAssociation }] };
      await runForgeSync(campaign(), { adapter: fakeForge({ forge: 'github', issues, prs: { all: [] }, comments, textTimes: { 1: { edited, labelled: null } } }), now: '2026-11-17T14:00:00.000Z' });
      return (read('queue.json').issues as Record<string, { status: string }>)['1'].status;
    };
    expect(await after('Owner decision PD-0')).toBe('ready');
    expect(await after('Owner decision PD-0', 'OWNER', '2026-11-17T13:10:00Z')).toBe('blocked');
    expect(await after('Owner decision PD-0', 'NONE')).toBe('blocked');
    expect(await after('> Owner decision PD-0\n\nNo.')).toBe('blocked');
    expect(await after('Owner decision PD-12: use CSV')).toBe('blocked');
  });

  test('the status page reads no dependency from a text edited since the owner accepted it', async () => {
    const accepted = issue(1, by('someone', { body: 'As CSV.' }));
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '1': { title: 'Issue 1', status: 'ready', phase: 'plan', pr: null, accepted_text: textDigest(accepted) } } }));
    fs.writeFileSync(path.join(campaign(), 'findings-ledger.json'), JSON.stringify({ findings: [] }));
    const edited = { ...accepted, body: 'Depends on acme/other#9' };
    const { crossRepoBlockers } = await collectStatusReport(campaign(), false, NOW, fakeForge({ issues: [edited], prs: { open: [], all: [] } }));
    expect(crossRepoBlockers).toEqual([]);
  });

  test('the acceptance phrase does not answer another gate of the owner', async () => {
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '1': { title: 'Issue 1', status: 'blocked', phase: 'plan', pr: null, notes: 'awaiting-owner-on-return' } } }));
    const comments = { 1: [{ id: 1, body: 'Owner decision PD-0', createdAt: '2026-11-17T11:00:00Z', authorAssociation: 'OWNER' }] };
    await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1)], prs: { all: [] }, comments }), now: NOW });
    expect((read('queue.json').issues as Record<string, unknown>)['1']).toMatchObject({ status: 'blocked', notes: 'awaiting-owner-on-return' });
  });

  test('a list that is not a list of logins stops the sync', async () => {
    configure({ trusted_authors: 'helper[bot]' });
    await expect(runForgeSync(campaign(), { adapter: fakeForge({ issues: [], prs: { all: [] } }), now: NOW })).rejects.toThrow('trusted_authors');
  });

  test('a worker on an entry that goes back to waiting is named for a stop, and the write passes the guard', async () => {
    const issues = [issue(1, { author: { login: 'someone' }, authorAssociation: 'NONE' })];
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '1': { title: 'Issue 1', status: 'in-flight', phase: 'implement', pr: null, dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: NOW } } } }));
    const r = await runForgeSync(campaign(), { adapter: fakeForge({ issues, prs: { all: [] } }), now: NOW });
    expect(summaryLine(r, {})).toContain('#1 Issue by someone, stop its worker');
    const entry = (read('queue.json').issues as Record<string, Record<string, unknown>>)['1'];
    expect(entry).toMatchObject({ status: 'blocked', awaiting_acceptance: true });
    expect(entry.dispatch).toBeUndefined();
  });
});

describe('forge-sync owner-decision recheck', () => {
  test('reads the comments of an entry that carries the configured owner-gate label, and releases it on the answer', async () => {
    const config = { repo: 'acme/widgets', forge: 'gitea', merge_mode: 'leave-open', decisions: { owner_gate: { pending_label: 'gate:pending' } } };
    fs.writeFileSync(path.join(campaign(), 'config.json'), JSON.stringify(config));
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '1': { title: 'Issue 1', status: 'blocked', phase: 'plan', pr: null, notes: null, labels: ['gate:pending'] } } }));
    const comments = { 1: [{ id: 1, body: 'Owner decision PD-5', createdAt: '2026-11-17T11:00:00Z', authorAssociation: 'OWNER' }] };
    await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1, { labels: [{ name: 'gate:pending' }] })], prs: { all: [] }, comments }), now: NOW });
    expect((read('queue.json').issues as Record<string, unknown>)['1']).toMatchObject({ status: 'ready', recheck_decision: 'PD-5' });
  });

  test('names each blocked issue whose comments could not be read, and still reads the others', async () => {
    const issues = [issue(1), issue(2)];
    const prs = { all: [] };
    await runForgeSync(campaign(), { adapter: fakeForge({ issues, prs }), now: NOW });
    const queue = read('queue.json') as { issues: Record<string, Record<string, unknown>> };
    for (const n of ['1', '2']) Object.assign(queue.issues[n]!, { status: 'blocked', notes: 'awaiting-user: which option' });
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify(queue));
    const adapter = fakeForge({ issues, prs, comments: { 1: [] } });
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runForgeSync(campaign(), { adapter, now: '2026-11-17T13:00:00.000Z' });
      const lines = errors.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('comments of'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^forge-sync: comments of #2 not read, so it stays blocked until the next sync: .*issueComments 2/);
      expect(adapter.calls.filter((call) => call.startsWith('issueComments'))).toEqual(['issueComments:2', 'issueComments:1']);
    } finally {
      errors.mockRestore();
    }
  });
});

describe('forge-sync --lane', () => {
  const adapter = () => fakeForge({ issues: [issue(1, { labels: [{ name: 'in-progress:acct-a' }] }), issue(2, { labels: [{ name: 'in-progress:claude' }] })], prs: { all: [], open: [] } });

  test('the lane reaches the sync: the legacy pair is foreign under it', async () => {
    const r = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, lane: 'acct-a' });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready' });
    expect(r.queue.issues['2']).toMatchObject({ status: 'blocked' });
  });

  test('catchup.lane in config.json is the default, and no lane keeps the legacy rule', async () => {
    const config = path.join(campaign(), 'config.json');
    const base = JSON.parse(fs.readFileSync(config, 'utf8'));
    fs.writeFileSync(config, JSON.stringify({ ...base, catchup: { lane: 'acct-a' } }));
    expect((await runForgeSync(campaign(), { adapter: adapter(), now: NOW })).queue.issues['2']).toMatchObject({ status: 'blocked' });
    fs.writeFileSync(config, JSON.stringify(base));
    expect((await runForgeSync(campaign(), { adapter: adapter(), now: NOW })).queue.issues['2']).toMatchObject({ status: 'ready' });
  });
});

describe('forge-sync peer holds (ADR-057)', () => {
  // The outer host session's id would replace the campaign-dir token these tests write.
  const HOST_ENV = 'CLAUDE_CODE_SESSION_ID';
  const savedHostSession = process.env[HOST_ENV];
  const savedPid = process.env.CLAUDE_PID;
  beforeAll(() => {
    delete process.env[HOST_ENV];
    delete process.env.CLAUDE_PID;
  });
  afterAll(() => {
    if (savedHostSession !== undefined) process.env[HOST_ENV] = savedHostSession;
    if (savedPid !== undefined) process.env.CLAUDE_PID = savedPid;
  });
  const PEER = 'a1b2c3d4-0000-4000-8000-000000000001';
  const own = prRow(10, { headRefName: 'blackhole/issue-1-export', body: 'Closes #1' });
  const adapter = () => fakeForge({ issues: [issue(1), issue(2)], prs: { all: [own], open: [own] }, views: { 10: own }, checks: { 10: [] } });
  const peer = (claims: number[]): DetectedPeer => ({
    session: PEER, worktree: '/repo/wt-a', host: 'box', host_session: null, role: 'solo', manager_session: null,
    turn: 3, heartbeat_at: NOW, heartbeat_age_minutes: 1, liveness: 'lease', claims, names_me: false, coordinated: true,
  });
  const detected = (over: Partial<DetectResult>): DetectResult => ({ verdict: 'peers', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [], ...over });

  test('every live peer claim is held, coordinated peers included, and its PR is not linked', async () => {
    const r = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [peer([1])] }) });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}`, pr: null });
    expect(r.queue.issues['2']).toMatchObject({ status: 'ready' });
    expect(r.linked).toEqual([]);
  });

  describe('a peer on this same campaign dir (wave-plan holds its claims, so no note is written)', () => {
    const onDir = (claims: number[], campaign_dir: string): DetectedPeer => ({ ...peer(claims), campaign_dir });

    test('a same-dir peer claiming issue 1 writes no note and leaves the entry ready, its PR linked', async () => {
      const r = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [onDir([1], campaign())] }) });
      expect(r.queue.issues['1']).toMatchObject({ status: 'ready', pr: 10 });
      expect(String(r.queue.issues['1'].notes)).not.toContain('another session');
    });

    test('a peer on another campaign dir still holds issue 1', async () => {
      const r = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [onDir([1], path.join(dir, 'elsewhere', '.blackhole'))] }) });
      expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}`, pr: null });
    });

    test('a peer with no campaign_dir (an older plugin) keeps today note', async () => {
      const r = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [peer([1])] }) });
      expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}` });
    });

    test('an existing note naming a same-dir peer is released to ready on the next sync', async () => {
      await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [peer([1])] }) });
      const r = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [onDir([1], campaign())] }) });
      expect(r.queue.issues['1']).toMatchObject({ status: 'ready', notes: null, pr: 10 });
    });
  });

  test('unreadable peer records keep an existing hold (fail closed)', async () => {
    await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [peer([1])] }) });
    const r = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ verdict: 'unknown', unreadable: 1, unreadable_files: ['x.json'] }) });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}`, pr: null });
  });

  test('a solo detection releases the hold and links the PR', async () => {
    await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [peer([1])] }) });
    const r = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ verdict: 'solo' }) });
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready', notes: null, pr: 10 });
  });

  describe('the session token and the live peers reach the tie-break', () => {
    const HIGH = 'b0000000-0000-4000-8000-000000000002';
    const LOW = '00000000-0000-4000-8000-000000000003';
    const withToken = async (self: string) => {
      fs.mkdirSync(path.join(campaign(), '.tmp'), { recursive: true });
      fs.writeFileSync(path.join(campaign(), '.tmp', 'campaign-session.json'), JSON.stringify({ session: self }));
      await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [peer([1])] }) });
      return await runForgeSync(campaign(), { adapter: adapter(), now: NOW, peers: detected({ peers: [peer([])] }) });
    };

    test('the higher session id keeps a hold its live peer no longer claims', async () => {
      expect((await withToken(HIGH)).queue.issues['1']).toMatchObject({ status: 'blocked', notes: `another session: ${PEER}`, pr: null });
    });

    test('the lower session id releases it and links its PR', async () => {
      expect((await withToken(LOW)).queue.issues['1']).toMatchObject({ status: 'ready', notes: null, pr: 10 });
    });
  });

  /** A throwaway clone with worktrees `a` and `b`; `a` has issue 1 in flight. Returns both campaign dirs. */
  const twoWorktrees = () => {
    const git = (cwd: string, args: string[]) => {
      const out = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
      if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
    };
    const wtA = path.join(dir, 'a');
    const wtB = path.join(dir, 'b');
    fs.mkdirSync(wtA);
    git(wtA, ['init', '-q', '-b', 'main']);
    git(wtA, ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    git(wtA, ['worktree', 'add', '-q', '-b', 'side', wtB]);
    const campaignA = path.join(wtA, '.blackhole');
    const campaignB = path.join(wtB, '.blackhole');
    for (const c of [campaignA, campaignB]) {
      fs.mkdirSync(c);
      fs.copyFileSync(path.join(campaign(), 'config.json'), path.join(c, 'config.json'));
    }
    fs.writeFileSync(path.join(campaignA, 'queue.json'), JSON.stringify({ issues: { '1': { status: 'in-flight', phase: 'implement', pr: null } } }));
    return { campaignA, campaignB };
  };
  /** Runs `fn` as the host session `id` in host process `pid`, restoring the env afterwards. */
  const asHost = async <T,>(id: string, pid: number, fn: () => T | Promise<T>): Promise<T> => {
    process.env[HOST_ENV] = id;
    process.env.CLAUDE_PID = String(pid);
    try {
      return await fn();
    } finally {
      delete process.env[HOST_ENV];
      delete process.env.CLAUDE_PID;
    }
  };

  test('by default the registry of the clone is read: a heartbeat in one worktree holds its claim in the other', async () => {
    const { campaignA, campaignB } = twoWorktrees();
    expect(peerCampaigns(['heartbeat', '--turn', '1', '--campaign-dir', campaignA]).code).toBe(0);
    const r = await runForgeSync(campaignB, { adapter: adapter(), now: new Date().toISOString(), dryRun: true });
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', pr: null });
    expect(String(r.queue.issues['1'].notes)).toStartWith('another session: ');
    expect(r.queue.issues['2']).toMatchObject({ status: 'ready' });
  });

  test('a host-scoped session holds the claim of a token-id peer in another worktree', async () => {
    const { campaignA, campaignB } = twoWorktrees();
    expect(peerCampaigns(['heartbeat', '--turn', '1', '--campaign-dir', campaignA]).code).toBe(0);
    const token = JSON.parse(fs.readFileSync(path.join(campaignA, '.tmp', 'campaign-session.json'), 'utf-8')).session;
    const r = await asHost('dddddddd-0000-4000-8000-00000000000d', process.pid, () =>
      runForgeSync(campaignB, { adapter: adapter(), now: new Date().toISOString(), dryRun: true }),
    );
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', notes: `another session: ${token}`, pr: null });
  });

  test("a host-scoped session never holds against its own prior session's record", async () => {
    const { campaignA } = twoWorktrees();
    const prior = 'eeeeeeee-0000-4000-8000-00000000000e';
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    await asHost(prior, dead, () => expect(peerCampaigns(['heartbeat', '--turn', '1', '--campaign-dir', campaignA]).code).toBe(0));
    const r = await asHost('ffffffff-0000-4000-8000-00000000000f', process.pid, () =>
      runForgeSync(campaignA, { adapter: adapter(), now: new Date().toISOString(), dryRun: true }),
    );
    expect(String(r.queue.issues['1'].notes ?? '')).not.toContain('another session:');
    expect(r.queue.issues['1'].status).not.toBe('blocked');
  });
});

describe('forge-sync usage', () => {
  test('an unknown flag prints usage naming the script path, not the package.json alias', () => {
    const out = Bun.spawnSync(['bun', 'run', path.join(import.meta.dir, 'forge-sync.ts'), '--bogus'], { cwd: os.tmpdir() });
    expect(out.exitCode).toBe(2);
    expect(out.stderr.toString()).toContain('Usage: bun run scripts/forge-sync.ts [--campaign-dir <dir>]');
  });
});

describe('forge-sync of a linked PR that landed outside the prList window', () => {
  const MERGED: PrLanding = { state: 'merged', mergedAt: '2026-11-17T10:00:00Z', mergeCommitSha: null };
  const seed = () =>
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '42': { title: 'Issue 42', status: 'ready', phase: 'review', pr: 5825, notes: null } } }));
  const forge = () => fakeForge({ issues: [issue(42)], prs: { all: [] } });
  const parked = (): Array<Record<string, unknown>> => (read('pending-decisions.json').decisions as Array<Record<string, unknown>>);
  const entry = () => (read('queue.json').issues as Record<string, Record<string, unknown>>)['42']!;

  test('a merged landing blocks the entry and parks one owner decision, once', async () => {
    seed();
    const r = await runForgeSync(campaign(), { adapter: forge(), now: NOW, readLanding: () => MERGED });
    expect(r.landed).toEqual([{ issue: 42, pr: 5825 }]);
    expect(entry()).toMatchObject({ status: 'blocked', pr: 5825, notes: 'linked-pr-landed #5825', pr_facts: { state: 'merged', read_at: NOW } });
    expect(parked()).toHaveLength(1);
    expect(parked()[0]).toMatchObject({ id: 'PD-1', blocks: [42], gate: 'linked-pr-landed' });
    expect(String(parked()[0]!.question)).toContain('#42');
    expect(String(parked()[0]!.question)).toContain('#5825');
    expect((parked()[0]!.options as Array<{ label: string }>).map((o) => o.label)).toEqual(['Close the issue', 'Re-route the remainder']);
    const again = await runForgeSync(campaign(), { adapter: forge(), now: '2026-11-17T13:00:00.000Z', readLanding: () => MERGED });
    expect(again.landed).toEqual([]);
    expect(parked()).toHaveLength(1);
  });

  test('the id of a question it parks is noted, and a note is left alone when that question was already parked', async () => {
    const note = (id: string, question: string) => {
      fs.mkdirSync(path.join(campaign(), '.tmp'), { recursive: true });
      fs.writeFileSync(path.join(campaign(), '.tmp', 'pd-shown.json'), JSON.stringify({ [id]: question }));
    };
    note('PD-1', 'left from before a state reset?');
    seed();
    await runForgeSync(campaign(), { adapter: forge(), now: NOW, readLanding: () => MERGED });
    expect(readShownIds(campaign())).toEqual({ 'PD-1': 'left from before a state reset?', 'PD-2': String(parked()[0]!.question) });

    note('PD-2', 'told for another question?');
    seed();
    await runForgeSync(campaign(), { adapter: forge(), now: NOW, readLanding: () => MERGED });
    expect(parked()).toHaveLength(1);
    expect(readShownIds(campaign())['PD-2']).toBe('told for another question?');
  });

  test('an unreadable landing records unknown and parks nothing', async () => {
    seed();
    const r = await runForgeSync(campaign(), { adapter: forge(), now: NOW, readLanding: () => null });
    expect(r.landed).toEqual([]);
    expect(entry()).toMatchObject({ status: 'ready', pr: 5825, pr_facts: { state: 'unknown', verdict: null, mergeable: null } });
    expect(fs.existsSync(path.join(campaign(), 'pending-decisions.json'))).toBe(false);
  });

  test('a landing read that throws is an unreadable PR, not a failed sync', async () => {
    seed();
    await runForgeSync(campaign(), {
      adapter: forge(),
      now: NOW,
      readLanding: () => {
        throw new Error('rest down');
      },
    });
    expect(entry()).toMatchObject({ status: 'ready', pr_facts: { state: 'unknown' } });
  });

  test('a dry run reports the landing and parks nothing', async () => {
    seed();
    const r = await runForgeSync(campaign(), { adapter: forge(), now: NOW, dryRun: true, readLanding: () => MERGED });
    expect(r.landed).toEqual([{ issue: 42, pr: 5825 }]);
    expect(fs.existsSync(path.join(campaign(), 'pending-decisions.json'))).toBe(false);
    expect(entry()).toMatchObject({ status: 'ready' });
  });
});

describe('forge-sync of an initiative with a drain milestone', () => {
  const drainPr = (n: number, extra: Parameters<typeof prRow>[1] = {}) => prRow(n, { headRefName: `claude/issue-${n}`, createdAt: '2026-11-12T00:00:00Z', updatedAt: '2026-11-12T00:00:00Z', ...extra });
  const seed = (status = 'active', over: { initiative?: object; issues?: object } = {}) =>
    fs.writeFileSync(
      path.join(campaign(), 'queue.json'),
      JSON.stringify({
        issues: { '42': { title: 'Issue 42', status: 'ready', phase: 'review', pr: 77, notes: null }, ...over.issues },
        initiatives: { a: { topic: 'T', status, milestones: [{ id: 'D1', issues: [42], status: 'pending', drain: { prs: [77], stale_hours: 24 } }, { id: 'M1', issues: [43], status: 'pending', depends_on: ['D1'] }], ...over.initiative } },
      }),
    );
  const forge = (open = [drainPr(77)], comments = {}) => fakeForge({ issues: [issue(42), issue(43)], prs: { all: [drainPr(77)], open }, comments });
  const waitsFor = async (adapter: ReturnType<typeof forge>, over: object = {}) => (await runForgeSync(campaign(), { adapter, now: NOW, ...over })).drains?.[0]?.open;
  const statuses = () => (read('queue.json').initiatives as Record<string, { milestones: Array<{ status: string }> }>).a!.milestones.map((m) => m.status);

  test('names what the drain waits for and leaves it open', async () => {
    seed();
    const r = await runForgeSync(campaign(), { adapter: forge([drainPr(77), drainPr(78)]), now: NOW });
    expect(r.drains).toEqual([{ initiative: 'a', milestone: 'D1', open: [77, 78] }]);
    expect(summaryLine(r, {})).toContain('drain a/D1 waits for (#77, #78)');
    expect(statuses()).toEqual(['pending', 'pending']);
  });

  test('closes the drain once no pull request blocks it', async () => {
    seed();
    const r = await runForgeSync(campaign(), { adapter: forge([]), now: NOW });
    expect(summaryLine(r, {})).toContain('drain a/D1 closed');
    expect(statuses()).toEqual(['closed', 'pending']);
  });

  test('a pull request an answered decision holds does not keep it open', async () => {
    seed();
    fs.writeFileSync(path.join(campaign(), 'owner-decisions.json'), JSON.stringify({ decisions: [{ id: 'PD-1', date: '2026-11-10', text: 'hold', answer: 'hold until the suite is complete', refs: [77] }] }));
    await runForgeSync(campaign(), { adapter: forge(), now: NOW });
    expect(statuses()).toEqual(['closed', 'pending']);
  });

  test('decisions it cannot read stop the sync', async () => {
    seed();
    fs.writeFileSync(path.join(campaign(), 'owner-decisions.json'), '{');
    await expect(runForgeSync(campaign(), { adapter: forge(), now: NOW })).rejects.toThrow('is not valid JSON');
    expect(statuses()).toEqual(['pending', 'pending']);
  });

  test('a stale pull request of the configured lane counts', async () => {
    seed();
    const open = [drainPr(78, { headRefName: 'nightly/issue-43' })];
    expect(await waitsFor(forge(open), { dryRun: true })).toEqual([]);
    expect(await waitsFor(forge(open), { dryRun: true, lane: 'nightly' })).toEqual([78]);
  });

  test('one with the configured owner gate label does not', async () => {
    seed();
    const open = [drainPr(78, { labels: ['ask-me'] })];
    expect(await waitsFor(forge(open), { dryRun: true })).toEqual([78]);
    fs.writeFileSync(path.join(campaign(), 'config.json'), JSON.stringify({ ...read('config.json'), decisions: { owner_gate: { pending_label: 'ask-me' } } }));
    expect(await waitsFor(forge(open), { dryRun: true })).toEqual([]);
  });

  test('one a worker runs on does not', async () => {
    const entry = { title: 'Issue 43', status: 'in-flight', phase: 'review', pr: 78, notes: null };
    seed('active', { issues: { '43': entry } });
    expect(await waitsFor(forge([drainPr(78)]), { dryRun: true })).toEqual([78]);
    seed('active', { issues: { '43': { ...entry, dispatch: { receipt_id: 'r', role: 'implementer', step: 'fix-round', at: NOW } } } });
    expect(await waitsFor(forge([drainPr(78)]), { dryRun: true })).toEqual([]);
  });

  test('the stale notice the campaign posted is not taken for activity', async () => {
    seed();
    const at = '2026-11-17T11:00:00.000Z';
    const open = [drainPr(78, { createdAt: '2026-11-01T00:00:00Z', updatedAt: at })];
    const comments = (body: string) => ({ 78: [{ id: 1, body, createdAt: at, authorAssociation: 'OWNER' }] });
    expect(await waitsFor(forge(open, comments('still on it')), { dryRun: true })).toEqual([]);
    expect(await waitsFor(forge(open, comments(staleAgentPrWarnBody())), { dryRun: true })).toEqual([78]);
  });

  test('an initiative the same sync pauses is written as paused and its drain is not judged', async () => {
    seed('active', { initiative: { stop_rules: { max_consecutive_failures: 1 } }, issues: { '42': { title: 'Issue 42', status: 'ready', phase: 'review', pr: 77, notes: null, initiative: 'a', milestone_id: 'D1' } } });
    const adapter = fakeForge({ issues: [issue(42), issue(43)], prs: { all: [], open: [] } });
    const r = await runForgeSync(campaign(), { adapter, now: NOW, readLanding: () => ({ state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null }) });
    expect(r.drains).toBeUndefined();
    expect((read('queue.json').initiatives as Record<string, unknown>).a).toMatchObject({ status: 'paused' });
    expect(statuses()).toEqual(['pending', 'pending']);
  });

  test('a pull request of another paused initiative does not keep it open', async () => {
    const b = (status: string) => ({ topic: 'B', status, ...(status === 'paused' ? { pause_reason: 'x' } : {}), milestones: [{ id: 'M1', issues: [43], status: 'in-flight' }] });
    for (const [status, open] of [['active', [78]], ['paused', []]] as const) {
      seed('active', { issues: { '43': { title: 'Issue 43', status: 'ready', phase: 'review', pr: 78, notes: null, initiative: 'b', milestone_id: 'M1' } } });
      const queue = read('queue.json') as { initiatives: object };
      fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ ...queue, initiatives: { ...queue.initiatives, b: b(status) } }));
      expect(await waitsFor(forge([drainPr(78)]), { dryRun: true })).toEqual([...open]);
    }
  });

  test('comments it cannot read keep the drain open and do not stop the sync', async () => {
    seed();
    const open = [drainPr(78, { createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-17T11:00:00.000Z' })];
    const r = await runForgeSync(campaign(), { adapter: forge(open), now: NOW });
    expect(r.added).toEqual([43]);
    expect(r.drains?.[0]?.open).toEqual([78]);
  });

  test('a drain with no stale_hours reads no comments', async () => {
    seed('active', { initiative: { milestones: [{ id: 'D1', issues: [42], status: 'pending', drain: { prs: [77] } }] } });
    const adapter = forge([drainPr(77, { createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-17T11:00:00.000Z' })]);
    expect(await waitsFor(adapter)).toEqual([77]);
    expect(adapter.calls.filter((c) => c.startsWith('issueComments'))).toEqual([]);
  });

  test('a list cut at its limit judges nothing', async () => {
    seed();
    const r = await runForgeSync(campaign(), { adapter: forge(Array.from({ length: 1000 }, (_, i) => drainPr(1000 + i))), now: NOW });
    expect(r.drains).toBeUndefined();
    expect(statuses()).toEqual(['pending', 'pending']);
  });

  test('the open list is read only while an active initiative has an open drain', async () => {
    seed('proposed');
    const adapter = forge([]);
    await runForgeSync(campaign(), { adapter, now: NOW });
    expect(adapter.calls.filter((c) => c.startsWith('prList:open'))).toEqual([]);
  });
});

describe('forge-sync of an initiative with stop rules', () => {
  const initiative = (over: object = {}) => ({ topic: 'cash', status: 'active', stop_rules: { max_consecutive_failures: 1 }, milestones: [{ id: 'M1', issues: [42, 43, 44], dropped: [{ issue: 44, reason: 'moved', at: NOW }], status: 'in-flight' }], ...over });
  const member = (n: number, over: object = {}) => ({ title: `Issue ${n}`, status: 'ready', phase: 'review', pr: null, notes: null, initiative: 'a', milestone_id: 'M1', ...over });
  const seed = (a: object = initiative()) =>
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '42': member(42, { pr: 77 }), '43': member(43, { status: 'merged', phase: 'done' }), '44': member(44, { initiative: 'b' }) }, initiatives: { a, b: initiative({ milestones: [{ id: 'M1', issues: [44, 50], status: 'pending' }] }) } }));
  const forge = () => fakeForge({ issues: [issue(42), issue(43, { state: 'CLOSED' }), issue(44)], prs: { all: [] } });
  const CLOSED: PrLanding = { state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null };
  const sync = (over: object = {}) => runForgeSync(campaign(), { adapter: forge(), now: NOW, readLanding: () => CLOSED, ...over });
  const initiatives = () => read('queue.json').initiatives as Record<string, Record<string, unknown>>;
  const parked = () => read('pending-decisions.json').decisions as Array<Record<string, unknown>>;

  test('a broken rule is written as a pause with one parked owner decision, once', async () => {
    seed();
    const r = await sync();
    expect(r.paused).toEqual([{ id: 'a', issues: [42] }]);
    expect(summaryLine(r, {})).toContain('initiative a paused (max_consecutive_failures 1: 1 in a row, last: pull request #77 closed unmerged)');
    expect(initiatives().a).toMatchObject({ status: 'paused', pause_reason: expect.stringContaining('#77') });
    expect(initiatives().b.status).toBe('active');
    expect(parked()).toHaveLength(1);
    expect(parked()[0]).toMatchObject({ gate: 'initiative-paused', blocks: [42], evidence: expect.stringContaining('#77') });
    expect((parked()[0]!.options as Array<{ label: string }>).some((o) => /^hold/i.test(o.label))).toBe(false);
    expect((await sync()).paused).toBeUndefined();
    expect(parked()).toHaveLength(1);
  });

  test('a close on the issue of a loop counts before any initiative has a rule', async () => {
    fs.mkdirSync(path.join(campaign(), 'loops'), { recursive: true });
    fs.writeFileSync(path.join(campaign(), 'loops', 'debt.json'), JSON.stringify(manifestOf({ initiative: { id: 'a', milestone: 'M1' } })));
    const title = '[Kaizen] loop debt';
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '7': { title, status: 'ready', phase: 'review', pr: 77, notes: null } }, initiatives: { a: initiative({ stop_rules: undefined }) } }));
    await sync({ adapter: fakeForge({ issues: [issue(7, { title })], prs: { all: [] } }) });
    expect(initiatives().a.failed_prs).toEqual([{ pr: 77, at: NOW }]);
  });

  test('a pause that could not be written keeps its decision when it is parked again', async () => {
    seed();
    const before = fs.readFileSync(path.join(campaign(), 'queue.json'));
    await sync();
    fs.writeFileSync(path.join(campaign(), 'queue.json'), before);
    await sync();
    expect(parked().map((d) => d.id)).toEqual(['PD-1']);
  });

  test('a second pause replaces a decision still parked about the first', async () => {
    seed();
    await sync();
    const queue = read('queue.json') as { issues: Record<string, Record<string, unknown>>; initiatives: Record<string, unknown> };
    queue.initiatives.a = initiative({ resumed_at: NOW });
    queue.issues['42']!.pr = 78;
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify(queue));
    await sync({ now: '2099-01-01T00:00:00.000Z' });
    expect(parked()).toHaveLength(1);
    expect(parked()[0]).toMatchObject({ id: 'PD-2', evidence: expect.stringContaining('#78') });
  });

  test('a dry run names the pause and writes nothing', async () => {
    seed();
    expect((await sync({ dryRun: true })).paused).toEqual([{ id: 'a', issues: [42] }]);
    expect(initiatives().a.status).toBe('active');
    expect(fs.existsSync(path.join(campaign(), 'pending-decisions.json'))).toBe(false);
  });

  test('an initiative within its rules is not paused', async () => {
    seed(initiative({ stop_rules: { max_consecutive_failures: 2 } }));
    expect((await sync()).paused).toBeUndefined();
    expect(initiatives().a).toMatchObject({ status: 'active', failed_prs: [{ pr: 77, at: NOW }] });
  });
});

describe('forge-sync same-lane peer PR guard (local branches)', () => {
  const git = (cwd: string, args: string[]) => {
    const out = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
    if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
  };
  const initRepo = () => {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    const camp = path.join(repo, '.blackhole');
    fs.mkdirSync(camp);
    fs.copyFileSync(path.join(campaign(), 'config.json'), path.join(camp, 'config.json'));
    return { repo, camp };
  };
  const peerPr = prRow(77, { headRefName: 'blackhole/issue-1-peer', body: 'Closes #1' });
  const forge = () => fakeForge({ issues: [issue(1)], prs: { all: [peerPr], open: [peerPr] }, views: { 77: peerPr }, checks: { 77: [] } });

  test('(a) holds a same-prefix open PR whose branch does not exist in refs/heads with pr: null', async () => {
    const { camp } = initRepo();
    const r = await runForgeSync(camp, { adapter: forge(), now: NOW });
    expect(r.linked).toEqual([]);
    expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', phase: 'handle', pr: null, notes: 'open PR: blackhole/issue-1-peer' });
  });

  test('(b) links the PR once that local branch exists in the git repo', async () => {
    const { repo, camp } = initRepo();
    await runForgeSync(camp, { adapter: forge(), now: NOW });
    git(repo, ['branch', 'blackhole/issue-1-peer']);
    const r = await runForgeSync(camp, { adapter: forge(), now: NOW });
    expect(r.linked).toEqual([1]);
    expect(r.queue.issues['1']).toMatchObject({ status: 'ready', phase: 'review', pr: 77, notes: null });
  });

  test('(c) opts.localBranches overrides git discovery cleanly (Set and null)', async () => {
    const { repo, camp } = initRepo();
    const forcedOwn = await runForgeSync(camp, { adapter: forge(), now: NOW, dryRun: true, localBranches: new Set(['blackhole/issue-1-peer']) });
    expect(forcedOwn.linked).toEqual([1]);
    expect(forcedOwn.queue.issues['1']).toMatchObject({ status: 'ready', phase: 'review', pr: 77 });

    git(repo, ['branch', 'blackhole/issue-1-peer']);
    const forcedPeer = await runForgeSync(camp, { adapter: forge(), now: NOW, dryRun: true, localBranches: new Set(['main']) });
    expect(forcedPeer.linked).toEqual([]);
    expect(forcedPeer.queue.issues['1']).toMatchObject({ status: 'blocked', pr: null, notes: 'open PR: blackhole/issue-1-peer' });

    const disabled = await runForgeSync(camp, { adapter: forge(), now: NOW, dryRun: true, localBranches: null });
    expect(disabled.linked).toEqual([1]);
    expect(disabled.queue.issues['1']).toMatchObject({ status: 'ready', phase: 'review', pr: 77 });
  });

  test('(d) ignores inherited GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE pointing at another repo', async () => {
    const { camp } = initRepo();
    const other = path.join(dir, 'other-repo');
    fs.mkdirSync(other);
    git(other, ['init', '-q', '-b', 'main']);
    git(other, ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    git(other, ['branch', 'blackhole/issue-1-peer']);

    const saved = {
      GIT_DIR: process.env.GIT_DIR,
      GIT_WORK_TREE: process.env.GIT_WORK_TREE,
      GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
    };
    process.env.GIT_DIR = path.join(other, '.git');
    process.env.GIT_WORK_TREE = other;
    process.env.GIT_INDEX_FILE = path.join(other, '.git', 'index');
    try {
      const r = await runForgeSync(camp, { adapter: forge(), now: NOW, dryRun: true });
      expect(r.linked).toEqual([]);
      expect(r.queue.issues['1']).toMatchObject({ status: 'blocked', pr: null, notes: 'open PR: blackhole/issue-1-peer' });
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('forge-sync recheck of blocked entries', () => {
  const seed = (issues: Record<string, Record<string, unknown>>) =>
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: Object.fromEntries(Object.entries(issues).map(([n, e]) => [n, { title: `Issue ${n}`, status: 'blocked', phase: 'plan', pr: null, ...e }])) }));
  const entry = (n: number) => (read('queue.json').issues as Record<string, Record<string, unknown>>)[String(n)]!;
  const comment = (id: number, body: string, authorAssociation: string | null = 'OWNER') => ({ id, body, createdAt: NOW, authorAssociation });

  test('an owner decision posted on the issue releases the parked entry', async () => {
    seed({ '78': { notes: 'awaiting-owner-on-return' } });
    const forge = fakeForge({ issues: [issue(78, { updatedAt: NOW })], prs: { all: [] }, comments: { 78: [comment(1, 'thanks'), comment(2, 'Owner decision PD-78: go with option A')] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(r.rechecked).toEqual([{ issue: 78, reason: 'owner-decision', ref: 'PD-78' }]);
    expect(entry(78)).toMatchObject({ status: 'ready', notes: 'recheck-released owner-decision PD-78', recheck_decision: 'PD-78' });
    expect(summaryLine(r, {})).toContain('1 rechecked (#78)');
  });

  test('a comment that accepts the text and answers a decision below it releases the parked entry', async () => {
    seed({ '78': { notes: 'awaiting-owner-on-return' } });
    const forge = fakeForge({ issues: [issue(78, { updatedAt: NOW })], prs: { all: [] }, comments: { 78: [comment(2, 'Owner decision PD-0\n\nOwner decision PD-78: go with option A')] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(r.rechecked).toEqual([{ issue: 78, reason: 'owner-decision', ref: 'PD-78' }]);
  });

  test('an acceptance alone answers no decision, so an older answer still counts', async () => {
    seed({ '78': { notes: 'awaiting-owner-on-return' }, '79': { notes: 'awaiting-owner-on-return' } });
    const forge = fakeForge({
      issues: [issue(78, { updatedAt: NOW }), issue(79, { updatedAt: NOW })],
      prs: { all: [] },
      comments: { 78: [comment(1, 'Owner decision PD-78: go with option A'), comment(2, 'Owner decision PD-0')], 79: [comment(3, 'Owner decision PD-0')] },
    });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(r.rechecked).toEqual([{ issue: 78, reason: 'owner-decision', ref: 'PD-78' }]);
    expect(entry(79)).toMatchObject({ status: 'blocked' });
  });

  test('an Owner decision comment from an account without write access does not release the entry', async () => {
    seed({ '78': { notes: 'awaiting-owner-on-return' } });
    const forge = fakeForge({ issues: [issue(78, { updatedAt: NOW })], prs: { all: [] }, comments: { 78: [comment(2, 'Owner decision PD-9999', 'NONE'), comment(3, 'Owner decision PD-9998', null), comment(4, 'Owner decision PD-9997', 'CONTRIBUTOR')] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(r.rechecked).toEqual([]);
    expect(entry(78)).toMatchObject({ status: 'blocked', notes: 'awaiting-owner-on-return' });
  });

  test('an old answered decision does not release an entry a newer pending decision blocks', async () => {
    seed({ '78': { notes: 'awaiting-owner-on-return' } });
    fs.writeFileSync(
      path.join(campaign(), 'pending-decisions.json'),
      JSON.stringify({ next_id: 91, decisions: [{ id: 'PD-90', question: 'q', options: [{ label: 'a' }, { label: 'b' }], recommended: 0, blocks: [78], created_at: NOW }] }),
    );
    const forge = fakeForge({ issues: [issue(78, { updatedAt: NOW })], prs: { all: [] }, comments: { 78: [comment(2, 'Owner decision PD-3: earlier answer')] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(r.rechecked).toEqual([]);
    expect(entry(78)).toMatchObject({ status: 'blocked' });
  });

  test('a decision still listed in pending-decisions.json keeps the entry blocked', async () => {
    seed({ '78': { notes: 'awaiting-owner-on-return' } });
    fs.writeFileSync(
      path.join(campaign(), 'pending-decisions.json'),
      JSON.stringify({ next_id: 79, decisions: [{ id: 'PD-78', question: 'q', options: [{ label: 'a' }, { label: 'b' }], recommended: 0, blocks: [78], created_at: NOW }] }),
    );
    const forge = fakeForge({ issues: [issue(78, { updatedAt: NOW })], prs: { all: [] }, comments: { 78: [comment(2, 'Owner decision PD-78 drafted')] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(r.rechecked).toEqual([]);
    expect(entry(78)).toMatchObject({ status: 'blocked' });
  });

  test('a comment read that fails leaves the entry blocked and the sync still installs the queue', async () => {
    seed({ '78': { notes: 'awaiting-owner-on-return' }, '8': { depends_on: [7], notes: 'blocked' }, '7': { status: 'ready' } });
    const forge = fakeForge({ issues: [issue(78, { updatedAt: NOW }), issue(8), issue(7, { state: 'CLOSED' })], prs: { all: [] }, comments: {} });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(entry(78)).toMatchObject({ status: 'blocked' });
    expect('recheck_at' in entry(78)).toBe(false);
    expect(r.rechecked).toEqual([{ issue: 8, reason: 'blocker-landed', ref: '#7' }]);
  });

  test('a blocking PR that merged releases the entry blocked on it', async () => {
    seed({ '8': { notes: 'blocked on #9' } });
    const merged = prRow(9, { state: 'MERGED', mergedAt: NOW });
    const forge = fakeForge({ issues: [issue(8)], prs: { all: [merged] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(r.rechecked).toEqual([{ issue: 8, reason: 'blocker-landed', ref: '#9' }]);
    expect(entry(8)).toMatchObject({ status: 'ready', notes: 'recheck-released blocker-landed #9' });
    expect(summaryLine(r, {})).toContain('1 rechecked (#8)');
  });

  test('--dry-run reports the release and writes nothing', async () => {
    seed({ '8': { notes: 'blocked on #9' } });
    const before = fs.readFileSync(path.join(campaign(), 'queue.json'), 'utf8');
    const forge = fakeForge({ issues: [issue(8)], prs: { all: [prRow(9, { state: 'MERGED', mergedAt: NOW })] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW, dryRun: true });
    expect(r.rechecked).toHaveLength(1);
    expect(fs.readFileSync(path.join(campaign(), 'queue.json'), 'utf8')).toBe(before);
  });
});

describe('forge-sync ledger reconciliation', () => {
  const ledgerPath = () => path.join(campaign(), 'findings-ledger.json');
  const ledgerArchives = () => {
    const archiveDir = path.join(campaign(), 'archive');
    if (!fs.existsSync(archiveDir)) return [];
    return fs.readdirSync(archiveDir).filter((f) => f.startsWith('findings-ledger-'));
  };

  test('reconciles matched, unmatched and BLOCK rows through installStateFile with a pre-mutation snapshot', async () => {
    fs.writeFileSync(
      path.join(campaign(), 'queue.json'),
      JSON.stringify({
        issues: {
          '1': { title: 'Fix V-DRY-01 duplication', status: 'ready', phase: 'review', pr: 10 },
          '2': { title: 'Unrelated docs cleanup', status: 'ready', phase: 'handle', pr: null },
          '3': { title: 'Still active feature', status: 'ready', phase: 'implement', pr: null },
        },
      }),
    );
    const originalLedger = {
      refreshed_at: '2026-11-01T00:00:00.000Z',
      next_id: 6,
      findings: [
        { id: 'F-00001', vcode: 'V-DRY-01', severity: 'WARN', file: 'lib/a.ts', issue_ref: 1, pr_ref: 10, status: 'open', deferred_to_issue: null },
        { id: 'F-00002', vcode: 'V-KISS-01', severity: 'WARN', file: 'lib/b.ts', issue_ref: 2, pr_ref: null, status: 'open', deferred_to_issue: null },
        { id: 'F-00003', vcode: 'V-SEC-01', severity: 'BLOCK', file: 'lib/auth.ts', issue_ref: 2, pr_ref: null, status: 'open', deferred_to_issue: null },
        { id: 'F-00004', vcode: 'V-DRY-01', severity: 'WARN', file: 'lib/c.ts', issue_ref: 3, pr_ref: null, status: 'deferred', deferred_to_issue: 1 },
        { id: 'F-00005', vcode: 'V-DOC-01', severity: 'INFO', file: 'README.md', issue_ref: 3, pr_ref: null, status: 'open', deferred_to_issue: null },
      ],
    };
    fs.writeFileSync(ledgerPath(), JSON.stringify(originalLedger, null, 2));

    const forge = fakeForge({
      issues: [
        issue(1, { title: 'Fix V-DRY-01 duplication', state: 'CLOSED' }),
        issue(2, { title: 'Unrelated docs cleanup', state: 'CLOSED' }),
        issue(3, { title: 'Still active feature', state: 'OPEN' }),
      ],
      prs: { all: [prRow(10, { state: 'MERGED', mergedAt: NOW, body: 'Closes #1' })] },
    });

    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });
    expect(r.ledgerReconciled).toEqual({
      deferredExamined: 1,
      deferredResolved: 1,
      deferredReopened: 0,
      deferredUntracked: 0,
      openExamined: 3,
      openResolved: 0,
      openManualTriage: 3,
      openRestored: 0,
      changed: 4,
    });
    expect(summaryLine(r, {})).toContain('ledger: 1 resolved, 3 manual-triage');

    // Pre-mutation snapshot archived through installStateFile, no stray .tmp
    const snapshots = ledgerArchives();
    expect(snapshots).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(campaign(), 'archive', snapshots[0]!), 'utf8'))).toEqual(originalLedger);
    expect(fs.readdirSync(campaign()).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    const updated = read('findings-ledger.json') as { refreshed_at: string; findings: Array<Record<string, unknown>> };
    expect(updated.refreshed_at).toBe(NOW);
    expect(findLedgerSchemaDrift(updated.findings)).toEqual([]);

    const byId = Object.fromEntries(updated.findings.map((f) => [String(f.id), f]));
    expect(byId['F-00001']).toMatchObject({ status: 'open', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00002']).toMatchObject({ status: 'open', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00003']).toMatchObject({ status: 'open', severity: 'BLOCK', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00004']).toMatchObject({ status: 'resolved', reconciled_at: NOW, reconciliation_rule: 'closed-pr-title-match' });
    expect(byId['F-00005']).toMatchObject({ status: 'open' });
    expect(byId['F-00005'].reconciled_at).toBeUndefined();
  });

  test('a no-change sync leaves the ledger untouched (content, mtime and archive)', async () => {
    fs.writeFileSync(
      path.join(campaign(), 'queue.json'),
      JSON.stringify({ issues: { '3': { title: 'Still active feature', status: 'ready', phase: 'implement', pr: null } } }),
    );
    const raw = JSON.stringify({
      refreshed_at: '2026-11-01T00:00:00.000Z',
      next_id: 2,
      findings: [
        { id: 'F-00001', vcode: 'V-DOC-01', severity: 'INFO', file: 'README.md', issue_ref: 3, pr_ref: null, status: 'open', deferred_to_issue: null },
      ],
    });
    fs.writeFileSync(ledgerPath(), raw);
    const past = new Date('2026-01-01T00:00:00.000Z');
    fs.utimesSync(ledgerPath(), past, past);
    const mtimeBefore = fs.statSync(ledgerPath()).mtimeMs;

    const forge = fakeForge({ issues: [issue(3, { title: 'Still active feature', state: 'OPEN' })], prs: { all: [] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW });

    expect(r.ledgerReconciled?.changed).toBe(0);
    expect(summaryLine(r, {})).not.toContain('ledger:');
    expect(fs.readFileSync(ledgerPath(), 'utf8')).toBe(raw);
    expect(fs.statSync(ledgerPath()).mtimeMs).toBe(mtimeBefore);
    expect(ledgerArchives()).toEqual([]);
  });

  test('--dry-run reports reconciliation counts without modifying the ledger or archive', async () => {
    fs.writeFileSync(
      path.join(campaign(), 'queue.json'),
      JSON.stringify({ issues: { '1': { title: 'Fix V-DRY-01 duplication', status: 'ready', phase: 'handle', pr: null } } }),
    );
    const raw = JSON.stringify({
      refreshed_at: '2026-11-01T00:00:00.000Z',
      next_id: 2,
      findings: [
        { id: 'F-00001', vcode: 'V-DRY-01', severity: 'WARN', file: 'lib/a.ts', issue_ref: 1, pr_ref: null, status: 'open', deferred_to_issue: null },
      ],
    });
    fs.writeFileSync(ledgerPath(), raw);

    const forge = fakeForge({ issues: [issue(1, { title: 'Fix V-DRY-01 duplication', state: 'CLOSED' })], prs: { all: [] } });
    const r = await runForgeSync(campaign(), { adapter: forge, now: NOW, dryRun: true });

    expect(r.ledgerReconciled?.openManualTriage).toBe(1);
    expect(r.ledgerReconciled?.changed).toBe(1);
    expect(fs.readFileSync(ledgerPath(), 'utf8')).toBe(raw);
    expect(ledgerArchives()).toEqual([]);
  });
});

describe('forge-sync on tracked state behind origin', () => {
  const g = (cwd: string, args: string[]) => {
    const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  };

  test('refuses a real write without touching queue.json or archive; dry-run still reads', async () => {
    const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-sync-origin-'));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-sync-other-'));
    try {
      g(origin, ['init', '-q', '--bare', '-b', 'main']);
      g(dir, ['init', '-q', '-b', 'main']);
      g(dir, ['remote', 'add', 'origin', origin]);
      fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: {} }));
      g(dir, ['add', '.blackhole']);
      g(dir, ['commit', '-q', '-m', 'track']);
      g(dir, ['push', '-q', 'origin', 'main']);
      g(other, ['clone', '-q', origin, '.']);
      fs.writeFileSync(path.join(other, '.blackhole', 'marker.json'), '{}');
      g(other, ['add', '.blackhole']);
      g(other, ['commit', '-q', '-m', 'advance']);
      g(other, ['push', '-q', 'origin', 'main']);

      const adapter = fakeForge({ issues: [issue(1)], prs: { all: [], open: [] } });
      const before = fs.readFileSync(path.join(campaign(), 'queue.json'), 'utf8');
      await expect(runForgeSync(campaign(), { adapter, now: NOW })).rejects.toThrow('Refusing to write tracked .blackhole state');
      expect(fs.readFileSync(path.join(campaign(), 'queue.json'), 'utf8')).toBe(before);
      expect(fs.existsSync(path.join(campaign(), 'archive'))).toBe(false);

      const dry = await runForgeSync(campaign(), { adapter, now: NOW, dryRun: true });
      expect(dry.added).toEqual([1]);
    } finally {
      for (const d of [origin, other]) fs.rmSync(d, { recursive: true, force: true });
    }
  });
  test('a landed entry on a stale clone parks no owner decision before the refused queue install', async () => {
    const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-sync-origin-'));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-sync-other-'));
    try {
      g(origin, ['init', '-q', '--bare', '-b', 'main']);
      g(dir, ['init', '-q', '-b', 'main']);
      g(dir, ['remote', 'add', 'origin', origin]);
      fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues: { '42': { title: 'Issue 42', status: 'ready', phase: 'review', pr: 5825, notes: null } } }));
      g(dir, ['add', '.blackhole']);
      g(dir, ['commit', '-q', '-m', 'track']);
      g(dir, ['push', '-q', 'origin', 'main']);
      g(other, ['clone', '-q', origin, '.']);
      fs.writeFileSync(path.join(other, '.blackhole', 'marker.json'), '{}');
      g(other, ['add', '.blackhole']);
      g(other, ['commit', '-q', '-m', 'advance']);
      g(other, ['push', '-q', 'origin', 'main']);

      const adapter = fakeForge({ issues: [issue(42)], prs: { all: [] } });
      const readLanding = () => ({ state: 'merged', mergedAt: '2026-11-17T10:00:00Z', mergeCommitSha: null }) as PrLanding;
      await expect(runForgeSync(campaign(), { adapter, now: NOW, readLanding })).rejects.toThrow('Refusing to write tracked .blackhole state');
      expect(fs.existsSync(path.join(campaign(), 'pending-decisions.json'))).toBe(false);
      expect(fs.existsSync(path.join(campaign(), 'archive'))).toBe(false);
    } finally {
      for (const d of [origin, other]) fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('forge-sync repairs what its worker or its issues left behind', () => {
  const stamp = (hoursAgo: number) => ({ receipt_id: 'r', role: 'implementer', step: 'implement', at: new Date(Date.parse(NOW) - hoursAgo * 3_600_000).toISOString() });
  const signs = { activityAt: () => null };
  const seed = (issues: object, initiatives?: object) => fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ issues, ...(initiatives ? { initiatives } : {}) }));
  const entry = (n: number) => (read('queue.json').issues as Record<string, Record<string, unknown>>)[String(n)];
  const forge = (issues = [issue(1), issue(2)], all: ReturnType<typeof prRow>[] = []) => fakeForge({ issues, prs: { all, open: all.filter((p) => p.state === 'OPEN') } });

  test('a crashed worker is freed once, and a second sync changes nothing', async () => {
    seed({ '1': { title: 'Issue 1', status: 'in-flight', phase: 'implement', pr: null, dispatch: stamp(3) }, '2': { title: 'Issue 2', status: 'in-flight', phase: 'implement', pr: null, dispatch: stamp(1) } });
    const r = await runForgeSync(campaign(), { adapter: forge(), now: NOW, signs });
    expect(summaryLine(r, {})).toContain('1 lost worker (#1)');
    expect(entry(1)).toMatchObject({ status: 'ready', phase: 'implement' });
    expect(entry(2)).toMatchObject({ status: 'in-flight', dispatch: stamp(1) });
    expect((await runForgeSync(campaign(), { adapter: forge(), now: NOW, signs })).orphans).toBeUndefined();
  });

  test.each<[string, object, object]>([
    ['a verdict', { last_review: { status: 'approved', head_sha: 'aaa', at: NOW } }, { last_review: { status: 'approved', head_sha: 'aaa', at: NOW } }],
    ['a round count', { review_iteration: 1 }, { review_iteration: 1 }],
  ])('work in flight that joins a pull request with %s is written, and takes it over', async (_name, reviewed, taken) => {
    seed({ '1': { title: 'Issue 1', status: 'in-flight', phase: 'implement', pr: null, review_iteration: 2 }, '2': { title: 'Issue 2', status: 'in-flight', phase: 'review', pr: 10, ...reviewed } });
    const pr = prRow(10, { headRefName: 'blackhole/issue-2', headRefOid: 'aaa', body: 'Closes #1\nCloses #2' });
    await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1), issue(2)], prs: { all: [pr], open: [pr] }, views: { 10: pr }, checks: { 10: [] } }), now: NOW, signs });
    expect(entry(1)).toMatchObject({ status: 'in-flight', phase: 'review', pr: 10, ...taken });
  });

  describe('with claim refs', () => {
    const at = (hoursAgo: number) => Date.parse(NOW) - hoursAgo * 3_600_000;
    const other = { lane: 'antigravity', holder: 'bbbbbbbbbbbb' };
    const own = () => claimHolder(campaign(), 'claude');
    // Whether the state travels to other holders: pinned, since the default differs between a cloud session and CI.
    const stateStore = (store: 'local' | 'branch') => fs.writeFileSync(path.join(campaign(), 'run-context.json'), JSON.stringify({ route: { state_store: store } }));
    beforeEach(() => stateStore('local'));
    const labelled = () => forge([issue(1, { labels: [{ name: 'in-progress:antigravity' }], updatedAt: NOW }), issue(2)]);

    test('an issue another holder claimed is held by name, and free again once that claim ends, whatever label it left', async () => {
      seed({ '1': { title: 'Issue 1', status: 'ready', phase: 'handle' }, '2': { title: 'Issue 2', status: 'ready', phase: 'handle' } });
      const { store: claimRefs, refs } = memoryStore();
      refs.set(1, { oid: 'x', record: claimRecord(other, at(1)) });
      await runForgeSync(campaign(), { adapter: labelled(), now: NOW, signs, claimRefs });
      expect(entry(1)).toMatchObject({ status: 'blocked', notes: 'another lane: in-progress:antigravity@bbbbbbbb' });
      expect(entry(2)).toMatchObject({ status: 'ready' });

      const down: ClaimStore = { ...claimRefs, read: () => { throw new Error('no network'); } };
      await runForgeSync(campaign(), { adapter: forge(), now: NOW, signs, claimRefs: down });
      expect(entry(1)).toMatchObject({ status: 'blocked' });

      refs.set(1, { oid: 'y', record: claimRecord(other, at(0), 'free') });
      await runForgeSync(campaign(), { adapter: labelled(), now: NOW, signs, claimRefs });
      expect(entry(1)).toMatchObject({ status: 'ready', notes: null });
    });

    test('work in flight whose claim another holder took over stops being ours', async () => {
      seed({ '1': { title: 'Issue 1', status: 'in-flight', phase: 'implement', pr: null, dispatch: stamp(0) } });
      const { store: claimRefs, refs } = memoryStore();
      refs.set(1, { oid: 'x', record: claimRecord(other, at(0)) });
      const r = await runForgeSync(campaign(), { adapter: forge([issue(1)]), now: NOW, signs, claimRefs });
      expect(summaryLine(r, {})).toContain('claim lost to another holder (#1)');
      expect(entry(1)).toMatchObject({ status: 'blocked', phase: 'implement' });
      expect(entry(1).dispatch).toBeUndefined();
    });

    test('a new container on the state branch leaves the worker of the one before it until its claim lapses, then frees it', async () => {
      stateStore('branch');
      seed({ '1': { title: 'Issue 1', status: 'in-flight', phase: 'review', pr: 10, dispatch: stamp(3) } });
      const { store: claimRefs, refs } = memoryStore();
      const sync = (hoursAgo: number) => {
        refs.set(1, { oid: `s${hoursAgo}`, record: claimRecord({ lane: 'claude', holder: 'bbbbbbbbbbbb', shared: true }, at(hoursAgo)) });
        return runForgeSync(campaign(), { adapter: forge([issue(1)], [prRow(10, { headRefName: 'claude/issue-1', body: 'Closes #1' })]), now: NOW, signs, claimRefs });
      };
      await sync(1);
      expect(entry(1)).toMatchObject({ status: 'in-flight', phase: 'review', pr: 10, dispatch: stamp(3) });
      await sync(3);
      expect(entry(1)).toMatchObject({ status: 'in-flight', phase: 'review', pr: 10 });
      expect(entry(1).dispatch).toBeUndefined();
    });

    test('a sync renews the claims behind running work and frees those of finished issues; a dry run writes none', async () => {
      const { store: claimRefs, refs } = memoryStore();
      const queue = () => seed({ '1': { title: 'Issue 1', status: 'in-flight', phase: 'implement', pr: null, dispatch: stamp(0) }, '2': { title: 'Issue 2', status: 'ready', phase: 'handle' } });
      for (const n of [1, 2]) refs.set(n, { oid: `s${n}`, record: claimRecord(own(), at(1)) });
      const adapter = () => forge([issue(1), issue(2, { state: 'CLOSED' })]);
      queue();
      await runForgeSync(campaign(), { adapter: adapter(), now: NOW, signs, claimRefs, dryRun: true });
      expect(refs.get(1)?.oid).toBe('s1');
      await runForgeSync(campaign(), { adapter: adapter(), now: NOW, signs, claimRefs });
      expect(refs.get(1)?.record).toMatchObject({ state: 'held', at: NOW });
      expect(refs.get(2)?.record.state).toBe('free');
    });
  });

  test('a pull request a person closed, or merged with its issue left open, takes the worker stamp with it', async () => {
    seed({ '1': { title: 'Issue 1', status: 'in-flight', phase: 'review', pr: 10, dispatch: stamp(1) }, '2': { title: 'Issue 2', status: 'in-flight', phase: 'review', pr: 11, dispatch: stamp(1) } });
    const adapter = forge(undefined, [prRow(10, { state: 'CLOSED', body: 'Closes #1' }), prRow(11, { state: 'MERGED', body: 'Part of #2', mergedAt: NOW })]);
    await runForgeSync(campaign(), { adapter, now: NOW, signs });
    expect(entry(1)).toMatchObject({ status: 'ready', phase: 'handle', pr: null });
    expect(entry(2)).toMatchObject({ status: 'blocked', pr: 11 });
    for (const n of [1, 2]) expect(entry(n).dispatch).toBeUndefined();
  });

  test('an issue a person opens again is reported and stays finished', async () => {
    seed({ '1': { title: 'Issue 1', status: 'closed', phase: 'done' }, '2': { title: 'Issue 2', status: 'merged', phase: 'done', pr: 11 } });
    const merged = (mergedAt: string) => forge(undefined, [prRow(11, { state: 'MERGED', body: 'Closes #2', mergedAt })]);
    expect((await runForgeSync(campaign(), { adapter: merged('2026-11-17T11:50:00.000Z'), now: NOW, signs })).reopened).toEqual([1]);
    const r = await runForgeSync(campaign(), { adapter: merged('2026-11-16T12:00:00.000Z'), now: NOW, signs });
    expect(summaryLine(r, {})).toContain('reopened on the forge, still finished here (#1, #2)');
    expect([entry(1).status, entry(2).status]).toEqual(['closed', 'merged']);
  });

  test('the last merge closes the milestone and finishes the initiative; a perpetual one asks for its next design', async () => {
    const queue = (over = {}) => [{ '1': { title: 'Issue 1', status: 'in-flight', phase: 'review', pr: 10, initiative: 'a', milestone_id: 'M1' }, '2': { title: 'Issue 2', status: 'ready', phase: 'handle' } }, { a: { topic: 'T', status: 'active', milestones: [{ id: 'M1', issues: [1], status: 'in-flight' }], ...over } }] as const;
    const adapter = () => forge([issue(1, { state: 'CLOSED' }), issue(2)], [prRow(10, { state: 'MERGED', body: 'Closes #1', mergedAt: NOW })]);
    seed(...queue());
    expect(summaryLine(await runForgeSync(campaign(), { adapter: adapter(), now: NOW, signs }), {})).toContain('milestone a/M1 merged, initiative a done');
    seed(...queue({ perpetual: true }));
    expect(summaryLine(await runForgeSync(campaign(), { adapter: adapter(), now: NOW, signs }), {})).toContain('milestone a/M1 merged, initiative a needs a new design');
    expect((read('queue.json').initiatives as Record<string, { status: string }>).a).toMatchObject({ status: 'active', perpetual: true });
  });

  test('a perpetual initiative asks for no design while the only free issue carries a hold label', async () => {
    fs.writeFileSync(path.join(campaign(), 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'gitea', merge_mode: 'leave-open', decisions: { owner_gate: { hold_labels: ['wait'] } } }));
    seed({ '1': { title: 'Issue 1', status: 'closed', phase: 'done', initiative: 'a', milestone_id: 'M1' }, '2': { title: 'Issue 2', status: 'ready', phase: 'handle' } }, { a: { topic: 'T', status: 'active', perpetual: true, milestones: [{ id: 'M1', issues: [1], status: 'merged' }] } });
    const sync = (labels: Array<{ name: string }>) => runForgeSync(campaign(), { adapter: forge([issue(1, { state: 'CLOSED' }), issue(2, { labels })]), now: NOW, signs });
    expect((await sync([{ name: 'wait' }])).settled?.replan ?? []).toEqual([]);
    expect((await sync([])).settled?.replan).toEqual(['a']);
  });

  test('a perpetual initiative asks for no design while the only free issue is under an answered Hold', async () => {
    seed({ '1': { title: 'Issue 1', status: 'closed', phase: 'done', initiative: 'a', milestone_id: 'M1' }, '2': { title: 'Issue 2', status: 'ready', phase: 'handle' } }, { a: { topic: 'T', status: 'active', perpetual: true, milestones: [{ id: 'M1', issues: [1], status: 'merged' }] } });
    const writeDecisions = (decisions: unknown[]) => fs.writeFileSync(path.join(campaign(), 'owner-decisions.json'), JSON.stringify({ decisions }));
    const sync = () => runForgeSync(campaign(), { adapter: forge([issue(1, { state: 'CLOSED' }), issue(2)]), now: NOW, signs });
    writeDecisions([{ id: 'PD-1', date: '2026-11-17', text: 'hold #2', answer: 'Hold until next week', refs: [2] }]);
    expect((await sync()).settled?.replan ?? []).toEqual([]);
    expect(entry(2).notes ?? null).toBeNull();
    writeDecisions([
      { id: 'PD-1', date: '2026-11-17', text: 'hold #2', answer: 'Hold until next week', refs: [2] },
      { id: 'PD-2', date: '2026-11-17', text: 'release #2', answer: 'Proceed', refs: [2] },
    ]);
    expect((await sync()).settled?.replan).toEqual(['a']);
  });

  test('an abandoned in-flight milestone with a foreign-lane issue still returns to pending under a paused initiative or an answered Hold', async () => {
    const foreign = issue(1, { labels: [{ name: 'in-progress:cursor' }] });
    const entry1 = { title: 'Issue 1', status: 'blocked', phase: 'handle', notes: 'another lane: in-progress:cursor', labels: ['in-progress:cursor'] };
    seed({ '1': entry1 }, { a: { topic: 'T', status: 'paused', pause_reason: 'r', milestones: [{ id: 'M1', issues: [1], status: 'in-flight' }] } });
    const paused = await runForgeSync(campaign(), { adapter: forge([foreign]), now: NOW, signs });
    expect(paused.settled?.moved).toEqual([{ initiative: 'a', milestone: 'M1', status: 'pending' }]);

    seed({ '1': entry1 }, { a: { topic: 'T', status: 'active', milestones: [{ id: 'M1', issues: [1], status: 'in-flight' }] } });
    fs.writeFileSync(path.join(campaign(), 'owner-decisions.json'), JSON.stringify({ decisions: [{ id: 'PD-1', date: '2026-11-17', text: 'hold #1', answer: 'Hold', refs: [1] }] }));
    const held = await runForgeSync(campaign(), { adapter: forge([foreign]), now: NOW, signs });
    expect(held.settled?.moved).toEqual([{ initiative: 'a', milestone: 'M1', status: 'pending' }]);
  });
});

describe('forge-sync agent wait record', () => {
  const merged = prRow(10, { state: 'MERGED', headRefName: 'blackhole/issue-1', body: 'Closes #1', createdAt: '2026-11-17T12:05:00Z', mergedAt: '2026-11-17T13:00:00Z' });
  const adapter = () => fakeForge({ forge: 'github', issues: [issue(1)], prs: { all: [merged] } });
  const tenMinutes = () => ({
    runs: [{ name: 'CI', head_branch: 'blackhole/issue-1', head_sha: 'sha10', event: 'pull_request', status: 'completed', created_at: '2026-11-17T12:10:00Z', run_started_at: '2026-11-17T12:10:00Z', updated_at: '2026-11-17T12:20:00Z', run_attempt: 1 }],
    truncated: false,
  });
  const recorded = () => fs.existsSync(path.join(campaign(), 'agent-wait.json'));

  test('a sync with a run reader writes the reading', async () => {
    await runForgeSync(campaign(), { adapter: adapter(), now: NOW, readRuns: tenMinutes });
    expect(read('agent-wait.json')).toMatchObject({ schema_version: 1, readings: [{ issue: 1, pr: 10, agent_wait_ms: 600000, reason: null }] });
  });

  test('a throwing reader or an unreadable record leaves the sync as it was', async () => {
    const expected = (await runForgeSync(campaign(), { adapter: adapter(), now: NOW, dryRun: true })).queue;
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failed = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, readRuns: () => { throw new Error('HTTP 502'); } });
      expect(failed.queue).toEqual(expected);
      expect(recorded()).toBe(false);
      fs.writeFileSync(path.join(campaign(), 'agent-wait.json'), '{');
      const again = await runForgeSync(campaign(), { adapter: adapter(), now: NOW, readRuns: tenMinutes });
      expect(Object.keys(again.queue.issues)).toEqual(['1']);
      expect(errors.mock.calls.map((c) => String(c[0])).filter((line) => line.includes('agent wait'))).toHaveLength(2);
    } finally {
      errors.mockRestore();
    }
  });

  test('a dry run, or an injected forge without a run reader, records nothing', async () => {
    let calls = 0;
    await runForgeSync(campaign(), { adapter: adapter(), now: NOW, dryRun: true, readRuns: () => { calls += 1; return tenMinutes(); } });
    await runForgeSync(campaign(), { adapter: adapter(), now: NOW });
    expect(calls).toBe(0);
    expect(recorded()).toBe(false);
  });
});

describe('forge-sync daily signals', () => {
  test('a sync hands its campaign, config and clock to the refresh; a dry run or an injected forge alone does not refresh', async () => {
    const adapter = fakeForge({ issues: [issue(1)], prs: { all: [] } });
    const calls: { campaignDir: string; now: string }[] = [];
    const refreshSignals = (input: { campaignDir: string; now: string }) => void calls.push(input);
    await runForgeSync(campaign(), { adapter, now: NOW, dryRun: true, refreshSignals });
    await runForgeSync(campaign(), { adapter, now: NOW });
    expect(calls).toEqual([]);
    expect(fs.existsSync(path.join(campaign(), 'doc-health.json'))).toBe(false);
    await runForgeSync(campaign(), { adapter, now: NOW, refreshSignals });
    expect(calls).toMatchObject([{ campaignDir: campaign(), now: NOW, config: { repo: expect.any(String) } }]);
  });
});

describe('forge-sync dates an ai-review label against the head (#2939)', () => {
  const row = (head: string, updatedAt = '2026-11-17T11:00:00Z') => prRow(10, { headRefName: 'blackhole/issue-1', headRefOid: head, body: 'Closes #1', labels: ['ai-review:NEEDS_CHANGES'], updatedAt });
  const forge = (pr: ReturnType<typeof row>) => fakeForge({ issues: [issue(1)], prs: { all: [pr] } });
  const sync = async (pr: ReturnType<typeof row>, gap: 'stale' | 'undated' | null) => {
    const asked: string[] = [];
    const r = await runForgeSync(campaign(), { adapter: forge(pr), now: NOW, labelGap: (_pr, label) => (asked.push(label), gap) });
    return { asked, facts: (r.queue.issues['1'] as { pr_facts?: { verdict: string | null } }).pr_facts };
  };

  test('a label older than the head records no verdict, and is read again only once the PR changed', async () => {
    const first = await sync(row('aaa'), 'stale');
    expect(first.asked).toEqual(['ai-review:NEEDS_CHANGES']);
    expect(first.facts?.verdict).toBeNull();
    expect((await sync(row('aaa'), 'stale')).asked).toEqual([]);
    const relabelled = await sync(row('aaa', '2026-11-17T11:30:00Z'), null);
    expect(relabelled.asked).toEqual(['ai-review:NEEDS_CHANGES']);
    expect(relabelled.facts?.verdict).toBe('NEEDS_CHANGES');
  });

  test('a current label is read once per head, and a push dates it again', async () => {
    expect((await sync(row('aaa'), null)).facts?.verdict).toBe('NEEDS_CHANGES');
    expect((await sync(row('aaa', '2026-11-17T11:30:00Z'), null)).asked).toEqual([]);
    const pushed = await sync(row('bbb'), 'stale');
    expect(pushed.asked).toEqual(['ai-review:NEEDS_CHANGES']);
    expect(pushed.facts?.verdict).toBeNull();
  });

  test.each<[string, string | null]>([['LGTM', null], ['NEEDS_CHANGES', 'NEEDS_CHANGES'], ['CRITICAL_ISSUES', 'CRITICAL_ISSUES']])('#2939 an undatable %s label records %p and is read again', async (label, verdict) => {
    const undatable = { ...row('aaa'), labels: [`ai-review:${label}`] };
    expect((await sync(undatable, 'undated')).facts?.verdict).toBe(verdict);
    expect((await sync(undatable, 'undated')).asked).toEqual([`ai-review:${label}`]);
  });

  test.each<[string, string | null, string | null]>([['only a promotion', null, 'LGTM'], ['a code change', 'changed since aaa: src/a.ts', null]])('#2939 an LGTM awaiting artifact promotion, head moved by %s', async (_name, delta, verdict) => {
    const lgtm = (head: string) => ({ ...row(head), labels: ['ai-review:LGTM'] });
    await sync(lgtm('aaa'), null);
    const file = path.join(campaign(), 'queue.json');
    const queue = read('queue.json') as { issues: Record<string, Record<string, unknown>> };
    queue.issues['1'].notes = 'artifact-unpromoted';
    fs.writeFileSync(file, JSON.stringify(queue));
    const asked: string[][] = [];
    const moved = async (head: string) => {
      const r = await runForgeSync(campaign(), { adapter: forge(lgtm(head)), now: NOW, labelGap: () => 'stale', headGap: (from, to) => (asked.push([from, to]), delta) });
      return (r.queue.issues['1'] as { pr_facts?: { verdict: string | null } }).pr_facts?.verdict;
    };
    expect(await moved('bbb')).toBe(verdict);
    expect(await moved('bbb')).toBe(verdict);
    expect(await moved('ccc')).toBe(verdict);
    expect(asked[0]).toEqual(['aaa', 'bbb']);
  });

  test('a forge that cannot date a label keeps it as it stands', async () => {
    const r = await runForgeSync(campaign(), { adapter: forge(row('aaa')), now: NOW });
    expect((r.queue.issues['1'] as { pr_facts?: { verdict: string | null } }).pr_facts?.verdict).toBe('NEEDS_CHANGES');
  });
});

describe('an approved campaign review across a push on an entry awaiting the artifact promotion', () => {
  const moved = async (headGap?: () => string | null) => {
    const entry = { title: 't', status: 'ready', phase: 'review', pr: 10, notes: 'artifact-unpromoted', route: {}, last_review: { status: 'approved', head_sha: 'aaa', at: NOW } };
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ refreshed_at: NOW, campaign_started_at: NOW, issues: { '1': entry } }));
    const pr = prRow(10, { headRefName: 'blackhole/issue-1', headRefOid: 'bbb', body: 'Closes #1' });
    const r = await runForgeSync(campaign(), { adapter: fakeForge({ issues: [issue(1)], prs: { all: [pr] } }), now: NOW, ...(headGap ? { headGap } : {}) });
    return drainStep(r.queue.issues['1']);
  };

  test('a promotion-only push keeps the review', async () => {
    expect(await moved(() => null)).toMatchObject({ step: 'promote-artifact' });
  });

  test.each<[string, (() => string) | undefined]>([
    ['a code push', () => 'changed since aaa: src/a.ts'],
    ['a push git cannot read', undefined],
  ])('%s sends the new head to review', async (_name, headGap) => {
    expect(await moved(headGap)).toMatchObject({ step: 'review' });
  });
});

describe('#2956 a dependency the queue does not list is read from the forge', () => {
  const dependsOn = (n: number) => issue(10, { body: `Depends on #${n}` });
  const run = (script: Parameters<typeof fakeForge>[0], readLanding?: (pr: number) => PrLanding | null) =>
    runForgeSync(campaign(), { adapter: fakeForge(script), now: NOW, ...(readLanding ? { readLanding } : {}) });
  const plan = () =>
    planWave({ campaigns: [{ repo: 'acme/widgets', issues: (read('queue.json') as unknown as QueueJson).issues! }], parallelMax: 3 });
  const scored = () => issue(10, { body: 'Depends on #5\nPareto: gain=5 effort=2 priority=45' });

  test('#2956 a closed one is met: the issue starts, and it is read once across syncs', async () => {
    const script = { issues: [scored()], issueViews: { 5: issue(5, { state: 'CLOSED' }) }, prs: { all: [] } };
    await run(script);
    expect(plan().units.map((u) => u.issue)).toEqual([10]);
    expect(plan().held).toEqual([]);
    const again = fakeForge(script);
    await runForgeSync(campaign(), { adapter: again, now: NOW });
    expect(again.calls.filter((c) => c === 'issueView:5')).toEqual([]);
    expect(plan().units.map((u) => u.issue)).toEqual([10]);
  });

  test.each(['ready', 'merged'])('#2956 a later issue on the same closed dependency is released while the first is %s', async (first) => {
    const views = { issueViews: { 5: issue(5, { state: 'CLOSED' }) }, prs: { all: [] } };
    await run({ issues: [scored()], ...views });
    if (first === 'merged') {
      const queue = read('queue.json') as unknown as QueueJson;
      Object.assign(queue.issues!['10'], { status: 'merged', phase: 'done' });
      fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify(queue));
    }
    await runForgeSync(campaign(), { adapter: fakeForge({ issues: [scored(), issue(11, { body: 'Depends on #5\nPareto: gain=5 effort=2 priority=45' })], ...views }), now: NOW });
    expect((read('queue.json') as unknown as QueueJson).issues!['11'].landed_deps).toEqual([5]);
    expect(plan().held).toEqual([]);
    expect(plan().units.map((u) => u.issue)).toContain(11);
  });

  test('#2956 an open one is held and named', async () => {
    await run({ issues: [scored()], issueViews: { 5: issue(5) }, prs: { all: [] } });
    expect(plan().held).toEqual([{ id: 'acme/widgets#10', issue: 10, reason: 'unmet-dependency', detail: ['acme/widgets#5'] }]);
  });

  test('#2956 one that could not be read is held', async () => {
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run({ issues: [scored()], prs: { all: [] } });
      expect(plan().held.map((h) => h.reason)).toEqual(['unmet-dependency']);
    } finally {
      errors.mockRestore();
    }
  });

  test('#2956 a pull request closed without merging is not met, a merged one is', async () => {
    const view = issue(5, { state: 'CLOSED', pullRequest: true });
    await run({ issues: [dependsOn(5)], issueViews: { 5: view }, prs: { all: [] } }, () => ({ state: 'closed-unmerged', mergedAt: null, mergeCommitSha: null }));
    expect((read('queue.json') as unknown as QueueJson).issues!['10'].landed_deps).toBeUndefined();
    await run({ issues: [dependsOn(5)], issueViews: { 5: view }, prs: { all: [] } }, () => ({ state: 'merged', mergedAt: NOW, mergeCommitSha: 'abc' }));
    expect((read('queue.json') as unknown as QueueJson).issues!['10'].landed_deps).toEqual([5]);
  });

  test('#2956 a recorded one that is open again is unmet again', async () => {
    await run({ issues: [dependsOn(5)], issueViews: { 5: issue(5, { state: 'CLOSED' }) }, prs: { all: [] } });
    await run({ issues: [dependsOn(5), issue(5, { milestone: { title: 'other' } })], prs: { all: [] } });
    expect((read('queue.json') as unknown as QueueJson).issues!['10'].landed_deps).toBeUndefined();
  });
});

describe('#3137 on GitLab a merge request shares its number with an unrelated issue', () => {
  const merged = prRow(42, { state: 'MERGED', mergedAt: NOW });
  const sync = (script: Parameters<typeof fakeForge>[0]) => runForgeSync(campaign(), { adapter: fakeForge({ prs: { all: [merged] }, ...script }), now: NOW });
  const landedDeps = () => (read('queue.json') as unknown as QueueJson).issues!['10'].landed_deps;
  const dependent = issue(10, { body: 'Depends on #42' });

  test('#3137 the merged MR does not land the open issue, listed or not', async () => {
    await sync({ forge: 'gitlab', issues: [dependent], issueViews: { 42: issue(42) } });
    expect(landedDeps()).toBeUndefined();
    await sync({ forge: 'gitlab', issues: [dependent, issue(42, { milestone: { title: 'other' } })] });
    expect(landedDeps()).toBeUndefined();
  });

  test('#3137 the closed issue behind the MR number is read and lands', async () => {
    await sync({ forge: 'gitlab', issues: [dependent], issueViews: { 42: issue(42, { state: 'CLOSED' }) } });
    expect(landedDeps()).toEqual([42]);
  });

  test('#3137 a blocked entry is not released by the merged MR of its blocker\'s number', async () => {
    const blocked = { title: 't', status: 'blocked', phase: 'plan', blocked_by: [42], notes: 'waits on #42', route: {} };
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify({ refreshed_at: NOW, campaign_started_at: NOW, issues: { '10': blocked } }));
    const r = await sync({ forge: 'gitlab', issues: [issue(10)], issueViews: { 42: issue(42) } });
    expect(r.rechecked).toEqual([]);
    const same = await sync({ forge: 'github', issues: [issue(10)] });
    expect(same.rechecked).toEqual([{ issue: 10, reason: 'blocker-landed', ref: '#42' }]);
  });

  test('#3137 where one series numbers both, the merged pull request still lands it', async () => {
    await sync({ forge: 'github', issues: [dependent] });
    expect(landedDeps()).toEqual([42]);
  });
});

describe('two holders on one shared queue, with real claim refs', () => {
  const HOUR = 3_600_000;
  const script = path.join(import.meta.dir, 'wave-plan.ts');
  const git = (cwd: string, ...args: string[]) => {
    const env = { ...process.env };
    for (const name of GIT_REPO_ENV_VARS) delete env[name];
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  };
  let now: number;
  beforeEach(() => {
    now = Date.now();
    git(dir, 'init', '--bare', '-q', 'origin.git');
    for (const clone of ['a', 'b']) {
      git(dir, 'clone', '-q', 'origin.git', clone);
      fs.mkdirSync(path.join(dir, clone, '.blackhole'));
      fs.writeFileSync(path.join(dir, clone, '.blackhole', 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'gitea', merge_mode: 'leave-open' }));
      fs.writeFileSync(path.join(dir, clone, '.blackhole', 'run-context.json'), JSON.stringify({ route: { state_store: 'branch' } }));
    }
  });
  const home = (clone: string) => path.join(dir, clone, '.blackhole');
  const store = (clone: string) => gitClaimStore(path.join(dir, clone)) as ClaimStore;
  const holder = (clone: string) => claimHolder(home(clone), 'claude');
  const stamp = (hoursAgo: number) => ({ receipt_id: 'r', role: 'implementer', step: 'implement', at: new Date(now - hoursAgo * HOUR).toISOString() });
  const running = (at: ReturnType<typeof stamp>) => ({ title: 'Issue 7', status: 'in-flight', phase: 'implement', pr: null, dispatch: at });
  const write = (clone: string, issues: unknown) => fs.writeFileSync(path.join(home(clone), 'queue.json'), JSON.stringify({ issues }));
  const entries = (clone: string) => (JSON.parse(fs.readFileSync(path.join(home(clone), 'queue.json'), 'utf8')) as QueueJson).issues ?? {};
  const push = (from: string, to: string) => fs.copyFileSync(path.join(home(from), 'queue.json'), path.join(home(to), 'queue.json'));
  const sync = (clone: string, claimRefs = store(clone)) =>
    runForgeSync(home(clone), { adapter: fakeForge({ issues: [7, 8].map((n) => issue(n, { body: 'Pareto: gain=6 effort=5 priority=36' })), prs: { all: [] } }), now: new Date(now).toISOString(), claimRefs, signs: { activityAt: () => null } });
  const plan = (clone: string, ...extra: string[]): { units: Array<{ issue: number }>; held: Array<{ issue: number; reason: string }>; slots: number } => {
    const r = spawnSync(process.execPath, [script, 'plan', '--campaign-dir', home(clone), ...extra], { encoding: 'utf8' });
    expect(r.stderr).not.toContain('wave-plan:');
    return JSON.parse(r.stdout);
  };

  test("a second holder's sync and push leave the running worker's status and stamp, and neither plans a held issue", async () => {
    const at = stamp(3);
    acquireClaims(store('a'), [7, 8], holder('a'), now);
    write('a', { '7': running(at), '8': { title: 'Issue 8', status: 'ready', phase: 'handle' } });
    push('a', 'b');
    const seen = await sync('b');
    expect(seen.lost).toEqual([]);
    expect(entries('b')['7']).toMatchObject({ status: 'in-flight', dispatch: at });
    expect(entries('b')['8']).toMatchObject({ status: 'ready' });
    expect(entries('b')['8'].notes).toBeUndefined();
    expect(plan('b').units.map((u) => u.issue)).toEqual([]);
    expect(plan('b').held).toContainEqual(expect.objectContaining({ issue: 8, reason: 'peer-claim' }));
    push('b', 'a');
    write('a', { ...entries('a'), '7': running(stamp(0)) });
    await sync('a');
    expect(entries('a')['7']).toMatchObject({ status: 'in-flight' });
    expect(plan('a').units.map((u) => u.issue)).toEqual([8]);
  });

  const scored = (title: string, over = {}) => ({ title, status: 'ready', phase: 'handle', pareto: { gain: 6, effort: 5, priority: 36 }, ...over });

  test('a claim under a pinned lane is this campaign own, with or without the flag', () => {
    acquireClaims(store('a'), [7], claimHolder(home('a'), 'cursor'), now);
    write('a', { '7': scored('Issue 7'), '8': scored('Issue 8', { labels: ['in-progress:cursor'] }) });
    expect(plan('a').units.map((u) => u.issue)).toContain(7);
    const pinned = plan('a', '--lane', 'cursor');
    expect(pinned.units.map((u) => u.issue)).toEqual([7]);
    expect(pinned.held).toContainEqual(expect.objectContaining({ issue: 8, reason: 'peer-claim' }));
    const check = spawnSync(process.execPath, [script, 'check', '--campaign-dir', home('a'), '--lane', 'cursor', '--proposal', '{"units":[]}'], { encoding: 'utf8' });
    expect(check.stderr).not.toContain('Unknown flag');
  });

  test('another holder live workers take none of this holder slots', () => {
    const issues = Object.fromEntries([1, 2, 3, 4].map((n) => [String(n), running(stamp(0))]));
    acquireClaims(store('a'), [1, 2, 3, 4], holder('a'), now);
    write('b', { ...issues, '8': scored('Issue 8') });
    expect(plan('b').units.map((u) => u.issue)).toEqual([8]);
  });

  test('with claim refs unreadable no worker is freed on age, and the next readable sync frees a lapsed one', async () => {
    acquireClaims(store('a'), [7], holder('a'), now);
    const at = stamp(3);
    write('b', { '7': running(at) });
    const offline: ClaimStore = { read: () => { throw new Error('offline'); }, write: () => ({ landed: [] }) };
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await sync('b', offline);
      expect(errors.mock.calls.map((c) => String(c[0])).join('\n')).toContain('no worker is freed');
    } finally {
      errors.mockRestore();
    }
    expect(entries('b')['7']).toMatchObject({ status: 'in-flight', dispatch: at });
    releaseClaims(store('a'), [7], holder('a'), now);
    await sync('b');
    expect(entries('b')['7'].dispatch).toBeUndefined();
  });

  test('a claim that was taken over is reported to its old holder, which stops its own stamp and leaves the newer one', async () => {
    acquireClaims(store('a'), [7], holder('a'), now - 9 * HOUR);
    expect(acquireClaims(store('b'), [7], holder('b'), now - HOUR).won).toEqual([7]);
    write('a', { '7': running(stamp(9)) });
    expect((await sync('a')).lost).toEqual([7]);
    expect(entries('a')['7']).toMatchObject({ status: 'ready', phase: 'implement' });
    expect(entries('a')['7'].dispatch).toBeUndefined();
    expect(entries('a')['7'].notes ?? null).toBeNull();
    expect(plan('a').held).toContainEqual(expect.objectContaining({ issue: 7, reason: 'peer-claim' }));

    const newer = stamp(0.5);
    write('a', { '7': running(newer) });
    expect((await sync('a')).lost).toEqual([]);
    expect(entries('a')['7']).toMatchObject({ status: 'in-flight', dispatch: newer });
  });
});

describe('forge-sync + wave-plan + claim open-PR cap parity (#3403)', () => {
  const wavePlanScript = path.join(import.meta.dir, 'wave-plan.ts');
  const plan = (...extra: string[]) => {
    const r = spawnSync(process.execPath, [wavePlanScript, 'plan', '--campaign-dir', campaign(), ...extra], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    return JSON.parse(r.stdout) as {
      units: Array<{ id: string; issue: number; kind: string; step: string }>;
      held: Array<{ id: string; issue: number; reason: string; detail?: string[] }>;
      rest?: string;
    };
  };
  const paretoBody = 'Pareto: gain=8 effort=2 priority=72';

  test('with 8 open agent PRs (3 own + 5 on other lanes with pr: null), wave-plan holds new issues open-pr-cap matching claim.ts (8/6), keeps P0/existing PRs exempt, and excludes held drafts', async () => {
    fs.writeFileSync(
      path.join(campaign(), 'config.json'),
      JSON.stringify({ repo: 'acme/widgets', forge: 'gitea', merge_mode: 'leave-open', catchup: { lane: 'antigravity' } }),
    );
    const ownIssues = [1, 2, 3];
    const otherIssues = [11, 12, 13, 14, 15];
    const newIssues = [21, 22, 23];
    const openPrs: ForgePr[] = [
      ...ownIssues.map((n) => prRow(100 + n, { headRefName: `antigravity/issue-${n}`, body: `Closes #${n}`, draft: false })),
      ...otherIssues.map((n) => prRow(200 + n, { headRefName: `codex/issue-${n}`, body: `Closes #${n}`, draft: n === 15 })),
      // Human PR must not count in either wave-plan or claim.ts
      prRow(900, { headRefName: 'feat/human-work', body: '', draft: false }),
    ];
    const forgeIssues: ForgeIssue[] = [
      ...ownIssues.map((n) => issue(n, { body: paretoBody, labels: [{ name: 'in-progress:antigravity' }] })),
      ...otherIssues.map((n) => issue(n, { body: paretoBody, labels: [{ name: 'in-progress:codex' }] })),
      ...newIssues.map((n) => issue(n, { body: paretoBody })),
    ];
    const views = Object.fromEntries(openPrs.map((p) => [p.number, p]));
    const adapter = fakeForge({ issues: forgeIssues, prs: { all: openPrs, open: openPrs }, views });

    // Seed own entries with route + LGTM + awaiting-ci so they are not drain candidates in the first check,
    // letting us verify `rest` when every remaining new issue is held `open-pr-cap`.
    fs.writeFileSync(
      path.join(campaign(), 'queue.json'),
      JSON.stringify({
        issues: Object.fromEntries(
          ownIssues.map((n) => [
            String(n),
            { title: `Issue ${n}`, phase: 'review', status: 'ready', pr: 100 + n, route: { task_type: 'bugfix' }, notes: 'delivered-at-LGTM' },
          ]),
        ),
      }),
    );

    await runForgeSync(campaign(), { adapter, now: NOW });
    const q = read('queue.json') as QueueJson;
    for (const n of otherIssues) {
      expect(q.issues?.[String(n)]).toMatchObject({ pr: null, notes: 'another lane: in-progress:codex' });
    }
    expect(q.open_agent_prs).toHaveLength(8);

    const claimAdapter = {
      prList: async () => openPrs,
      issueList: async () => [],
      claim: async () => ({ verdict: 'CLAIMED' }),
      viewerLogin: async () => 'me',
    } as unknown as ForgeAdapter;
    const claimVerdict = await runClaim(['--claim', '21', '--campaign-dir', campaign()], { adapter: claimAdapter, git: () => '' });
    expect(claimVerdict).toMatchObject({ verdict: 'CAP-REACHED', open_agent_prs: 8, cap: 6 });

    const planned = plan('--catchup');
    expect(planned.units).toEqual([]);
    expect(planned.rest).toBe('wait-foreign');
    expect(planned.held.filter((h) => h.reason === 'open-pr-cap')).toEqual(
      newIssues.map((n) => ({ id: `acme/widgets#${n}`, issue: n, reason: 'open-pr-cap', detail: ['8 of 6 pull requests open or on the way'] })),
    );

    // Holding another lane's draft PR #215 by owner decision drops the count to 7 in both wave-plan and claim.ts.
    fs.writeFileSync(
      path.join(campaign(), 'owner-decisions.json'),
      JSON.stringify({ decisions: [{ date: '2026-11-17', text: 'hold draft', refs: [215], answer: 'hold until ready' }] }),
    );
    const claimWithHold = await runClaim(['--claim', '21', '--campaign-dir', campaign()], { adapter: claimAdapter, git: () => '' });
    expect(claimWithHold).toMatchObject({ verdict: 'CAP-REACHED', open_agent_prs: 7, cap: 6 });
    const plannedWithHold = plan('--catchup');
    expect(plannedWithHold.held.filter((h) => h.reason === 'open-pr-cap')).toEqual(
      newIssues.map((n) => ({ id: `acme/widgets#${n}`, issue: n, reason: 'open-pr-cap', detail: ['7 of 6 pull requests open or on the way'] })),
    );

    // priority:P0 and work on an existing own PR stay exempt even when over cap.
    const queueWithExempt = read('queue.json') as QueueJson;
    queueWithExempt.issues!['1'] = { ...queueWithExempt.issues!['1'], notes: null }; // needs review (drain)
    queueWithExempt.issues!['24'] = { title: 'Urgent', phase: 'handle', status: 'ready', pr: null, labels: ['priority:P0'], pareto: { gain: 10, effort: 1, priority: 100 } };
    fs.writeFileSync(path.join(campaign(), 'queue.json'), JSON.stringify(queueWithExempt));
    const plannedExempt = plan('--catchup');
    expect(plannedExempt.units.map((u) => [u.issue, u.kind])).toEqual([
      [1, 'drain'],
      [24, 'new'],
    ]);
    expect(plannedExempt.held.filter((h) => h.reason === 'open-pr-cap').map((h) => h.issue)).toEqual(newIssues);
  });

  test('when the all-PR window hits MERGED_PR_LIMIT, forge-sync reads prList:open so older open agent PRs still enter open_agent_prs', async () => {
    const mergedWindow = Array.from({ length: MERGED_PR_LIMIT }, (_, i) =>
      prRow(1000 + i, { headRefName: `blackhole/issue-${1000 + i}`, state: 'MERGED', mergedAt: NOW }),
    );
    const olderOpen = prRow(50, { headRefName: 'codex/issue-50', state: 'OPEN', draft: false });
    const adapter = fakeForge({ issues: [issue(1)], prs: { all: mergedWindow, open: [olderOpen] } });
    await runForgeSync(campaign(), { adapter, now: NOW });
    expect(adapter.calls.some((c) => c.startsWith('prList:open:'))).toBe(true);
    expect((read('queue.json') as QueueJson).open_agent_prs).toEqual([{ number: 50, draft: false }]);

    // The next sync cannot read the open list: the older pull request still counts, and the sync goes on.
    const down = Object.assign(Object.create(adapter), {
      async prList(filter: { state?: 'open' | 'closed' | 'all'; limit?: number }) {
        if (filter.state === 'open') throw new Error('HTTP 502');
        return adapter.prList(filter);
      },
    }) as ForgeAdapter;
    const later = new Date(Date.parse(NOW) + 60_000).toISOString();
    await runForgeSync(campaign(), { adapter: down, now: later });
    expect(read('queue.json')).toMatchObject({ refreshed_at: later, open_agent_prs: [{ number: 50, draft: false }] });
  });
});
