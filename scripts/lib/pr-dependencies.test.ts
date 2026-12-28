import { describe, expect, test } from 'bun:test';
import { DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit } from './forge-adapter/cli.ts';
import { unmetDependencies } from './campaign-status/queue.ts';
import type { DependencyRef } from './forge-adapter/types.ts';
import { PRE_PR_READ_BUDGET, forgeDeclaredCrossRepo, planPrDependencies, syncPrDependencies, type PlanInput, type PrDepsIssue } from './pr-dependencies.ts';

const REPO = 'acme/app';
const ref = (number: number, kind: 'pr' | 'issue' = 'issue', repo = REPO): DependencyRef => ({ repo, number, kind });
/** An edge as a native read returns it: GitHub/Gitea blocked_by joins issues only. */
const nat = (number: number, kind: 'pr' | 'issue' = 'issue', repo = REPO): DependencyRef => ({ repo, number, kind, via: 'native' });
const open = (pr: number, extra: Partial<PrDepsIssue> = {}): PrDepsIssue => ({ status: 'in-flight', pr, ...extra });

/** Issues 1..4 with open PRs 101..104 on branches blackhole/issue-N; issue 5 has no PR yet. */
const base = (issues: Record<string, PrDepsIssue>, rest: Partial<PlanInput> = {}): PlanInput => ({
  repo: REPO,
  forge: 'github',
  issues: { '1': open(101), '2': open(102), '3': open(103), '4': open(104), '5': { status: 'ready' }, ...issues },
  openPrs: [1, 2, 3, 4].map((n) => ({ number: 100 + n, headRefName: `blackhole/issue-${n}` })),
  reads: {},
  crossRepoBody: {},
  ...rest,
});
const planOf = (input: PlanInput, issue: number) => planPrDependencies(input).find((p) => p.issue === issue)!;
const onMain = { blockedBy: [], baseRefName: 'main' };

describe('the stack expresses a single open-PR dependency', () => {
  test('B depends on exactly one open PR A, not stacked yet: restack onto A, plus an interim issue-level edge so the forge shows it now', () => {
    const p = planOf(base({ '4': open(104, { depends_on: [1] }) }, { reads: { '4': onMain } }), 4);
    expect(p.restack).toEqual({ parent: 1, parentPr: 101, parentBranch: 'blackhole/issue-1' });
    expect(p.blockedBy).toEqual([ref(1)]);
    expect(p.dependsOn).toEqual([1]);
  });

  test('once the base really moves onto A the interim edge is removed; the base reads back as the DAG edge', () => {
    const input = base({ '4': open(104, { depends_on: [1], forge_deps: { synced: ['#1'], body_cross: [] } }) }, {
      reads: { '4': { blockedBy: [nat(1)], baseRefName: 'blackhole/issue-1' } },
    });
    expect(planOf(input, 4)).toMatchObject({ restack: null, blockedBy: [], write: true, stackedOn: 1, dependsOn: [1] });
  });

  test('a base a human set on the forge becomes a depends_on edge', () => {
    const p = planOf(base({ '4': open(104) }, { reads: { '4': { blockedBy: [], baseRefName: 'blackhole/issue-2' } } }), 4);
    expect(p).toMatchObject({ dependsOn: [2], stackedOn: 2, blockedBy: [], write: false });
  });
});

describe('native blocked_by only where a stack cannot express the dependency', () => {
  test('two or more open PRs: each is an issue-to-issue edge (issue 4 blocked by issues 1 and 2), no restack', () => {
    const p = planOf(base({ '4': open(104, { depends_on: [1, 2] }) }, { reads: { '4': onMain } }), 4);
    expect(p.restack).toBeNull();
    expect(p.blockedBy).toEqual([ref(1), ref(2)]);
    expect(p.write).toBe(true);
  });

  test('stacked on one of several: the base carries that one, blocked_by the rest', () => {
    const p = planOf(base({ '4': open(104, { depends_on: [1, 2] }) }, { reads: { '4': { blockedBy: [], baseRefName: 'blackhole/issue-1' } } }), 4);
    expect(p.blockedBy).toEqual([ref(2)]);
  });

  test('an issue with no PR yet is a blocked_by edge on that issue', () => {
    const p = planOf(base({ '4': open(104, { depends_on: [5] }) }, { reads: { '4': onMain } }), 4);
    expect(p.restack).toBeNull();
    expect(p.blockedBy).toEqual([ref(5)]);
  });

  test('a cross-repo dependency from the issue body is pushed (the adapter writes it as a PR-body line)', () => {
    const input = base({ '4': open(104) }, { reads: { '4': onMain }, crossRepoBody: { '4': [{ repo: 'other/lib', number: 185 }] } });
    const p = planOf(input, 4);
    expect(p.blockedBy).toEqual([ref(185, 'pr', 'other/lib')]);
    expect(p.forgeDeps).toEqual({ synced: ['other/lib#185'], body_cross: ['other/lib#185'] });
    expect(p.dependsOn).toEqual([]);
  });

  test('where the owner has not accepted the body, the cross-repo edges stay as they are', () => {
    const forge_deps = { synced: ['other/lib#185'], body_cross: ['other/lib#185'] };
    const input = base({ '4': open(104, { forge_deps }) }, { reads: { '4': { ...onMain, blockedBy: [nat(185, 'pr', 'other/lib')] } }, crossRepoBody: { '4': null } });
    expect(planOf(input, 4)).toMatchObject({ blockedBy: [{ repo: 'other/lib', number: 185 }], write: false, forgeDeps: forge_deps });
    expect(planOf({ ...input, crossRepoBody: {} }, 4)).toMatchObject({ blockedBy: [], write: true });
  });

  test('GitLab blocks merge requests: an open-PR dependency is its MR, an issue with no PR stays an issue', () => {
    const p = planOf(base({ '4': open(104, { depends_on: [1, 2, 5] }) }, { forge: 'gitlab', reads: { '4': onMain } }), 4);
    expect(p.blockedBy).toEqual([ref(101, 'pr'), ref(102, 'pr'), ref(5)]);
  });
});

describe('two-way, idempotent sync', () => {
  test('an issue edge a human adds on the forge becomes a depends_on edge', () => {
    const input = base({ '4': open(104, { depends_on: [1, 2], forge_deps: { synced: ['#1', '#2'], body_cross: [] } }) }, {
      reads: { '4': { blockedBy: [nat(1), nat(2), nat(3)], baseRefName: 'main' } },
    });
    expect(planOf(input, 4)).toMatchObject({ dependsOn: [1, 2, 3], write: false });
  });

  test('a same-repo body line naming a queue PR resolves to its issue and is promoted to a native issue edge', () => {
    const input = base({ '4': open(104, { depends_on: [1, 2] }) }, {
      reads: { '4': { blockedBy: [nat(1), nat(2), { ...ref(103), via: 'body' }], baseRefName: 'main' } },
    });
    const p = planOf(input, 4);
    expect(p.dependsOn).toEqual([1, 2, 3]);
    // No `via: 'body'` on the written edge: the adapter places it natively (stack or native first).
    expect(p.blockedBy).toEqual([ref(1), ref(2), ref(3)]);
    expect(p.blockedBy.every((r) => r.via === undefined)).toBe(true);
    expect(p.write).toBe(true);
  });

  test('an edge a human removes on the forge is removed from the queue', () => {
    const input = base({ '4': open(104, { depends_on: [1, 2, 3], forge_deps: { synced: ['#1', '#2', '#3'], body_cross: [] } }) }, {
      reads: { '4': { blockedBy: [nat(1), nat(2)], baseRefName: 'main' } },
    });
    expect(planOf(input, 4)).toMatchObject({ dependsOn: [1, 2], blockedBy: [ref(1), ref(2)], write: false });
  });

  test('an edge the campaign adds since the last sync is pushed, not dropped', () => {
    const input = base({ '4': open(104, { depends_on: [1, 2, 3], forge_deps: { synced: ['#1', '#2'], body_cross: [] } }) }, {
      reads: { '4': { blockedBy: [nat(1), nat(2)], baseRefName: 'main' } },
    });
    expect(planOf(input, 4)).toMatchObject({ dependsOn: [1, 2, 3], blockedBy: [ref(1), ref(2), ref(3)], write: true });
  });

  test('replanning from the written state changes nothing (no duplicate edge, no write)', () => {
    const first = planOf(base({ '4': open(104, { depends_on: [1, 5] }) }, { reads: { '4': { blockedBy: [nat(1)], baseRefName: 'main' } } }), 4);
    const written = first.blockedBy.map((r) => ({ ...r, via: 'native' as const }));
    const again = planOf(
      base({ '4': open(104, { depends_on: first.dependsOn, forge_deps: first.forgeDeps }) }, { reads: { '4': { blockedBy: written, baseRefName: 'main' } } }),
      4,
    );
    expect(again).toEqual({ ...first, write: false });
    expect(again.blockedBy).toEqual([ref(1), ref(5)]);
  });

  test('a merged dependency stays in depends_on and is not mirrored', () => {
    const input = base({ '1': { status: 'merged', pr: 101 }, '4': open(104, { depends_on: [1, 2, 3] }) }, { reads: { '4': onMain } });
    expect(planOf(input, 4)).toMatchObject({ dependsOn: [1, 2, 3], blockedBy: [ref(2), ref(3)] });
  });

  test('a body line naming a number outside the queue may be a PR: kept where it is, never a DAG edge', () => {
    const line: DependencyRef = { ...ref(900), via: 'body' };
    const input = base({ '4': open(104) }, { reads: { '4': { blockedBy: [line], baseRefName: 'main' } } });
    expect(planOf(input, 4)).toMatchObject({ dependsOn: [], blockedBy: [line], unresolved: [line], write: false });
  });

  test('a native edge to an issue outside the queue is a DAG edge (it can only be an issue)', () => {
    const input = base({ '4': open(104) }, { reads: { '4': { blockedBy: [nat(900)], baseRefName: 'main' } } });
    expect(planOf(input, 4)).toMatchObject({ dependsOn: [900], blockedBy: [ref(900)], write: false });
  });

  test('only open-PR issues whose forge state was read are planned', () => {
    const reads = { '1': onMain, '2': onMain, '4': onMain, '5': onMain };
    expect(planPrDependencies(base({}, { reads })).map((p) => p.issue)).toEqual([1, 2, 4]);
  });
});

describe('byPr prefers unsatisfied issues and skips satisfied stackedOn', () => {
  test('a closed or merged higher-numbered sibling sharing a PR does not overwrite a live open issue in byPr', () => {
    const input = base(
      {
        '1': open(101),
        '2': { status: 'closed', pr: 101 },
        '4': open(104, { depends_on: [1] }),
      },
      {
        reads: { '4': { blockedBy: [], baseRefName: 'blackhole/issue-1' } },
      },
    );
    const p = planOf(input, 4);
    expect(p).toMatchObject({
      stackedOn: 1,
      dependsOn: [1],
      forgeDeps: { synced: ['#1'], body_cross: [] },
      blockedBy: [],
      write: false,
      restack: null,
    });
  });

  test('a live open issue overwrites an earlier closed/merged sibling sharing the same PR in byPr', () => {
    const input = base(
      {
        '1': { status: 'merged', pr: 101 },
        '2': open(101),
        '4': open(104, { depends_on: [2] }),
      },
      {
        reads: { '4': { blockedBy: [], baseRefName: 'blackhole/issue-1' } },
      },
    );
    const p = planOf(input, 4);
    expect(p).toMatchObject({
      stackedOn: 2,
      dependsOn: [2],
      forgeDeps: { synced: ['#2'], body_cross: [] },
      blockedBy: [],
      write: false,
      restack: null,
    });
  });

  test('when only a satisfied issue owns the parent PR, stackedOn is not added to forgeSame or dependsOn', () => {
    const input = base(
      {
        '1': { status: 'closed', pr: 101 },
        '4': open(104),
      },
      {
        reads: { '4': { blockedBy: [], baseRefName: 'blackhole/issue-1' } },
      },
    );
    const p = planOf(input, 4);
    expect(p).toMatchObject({
      stackedOn: 1,
      dependsOn: [],
      forgeDeps: { synced: [], body_cross: [] },
      blockedBy: [],
      write: false,
      restack: null,
    });
  });
});

describe('a stacked child whose parent has no listed PR', () => {
  const child = open(104, { depends_on: [1], forge_deps: { synced: ['#1'], body_cross: [] } });
  const stacked = { blockedBy: [], baseRefName: 'blackhole/issue-1' };
  const withoutParentPr: PlanInput['openPrs'] = [2, 3, 4].map((n) => ({ number: 100 + n, headRefName: `blackhole/issue-${n}` }));
  const planned = (parent: PrDepsIssue, read = stacked) => planOf(base({ '1': parent, '4': child }, { reads: { '4': read }, openPrs: withoutParentPr }), 4);

  test.each<[string, PrDepsIssue]>([
    ['was closed unmerged', { status: 'ready', pr: null }],
    ['is missing from the listing', open(101)],
  ])('keeps the edge, on the base alone, while the base names the branch of a parent whose PR %s', (_what, parent) => {
    expect(planned(parent)).toMatchObject({ dependsOn: [1], forgeDeps: { synced: ['#1'] }, blockedBy: [], write: false, restack: null, stackedOn: null });
  });

  test('restacks the child onto the branch of a parent redone under another one', () => {
    const openPrs = [...withoutParentPr, { number: 120, headRefName: 'claude/issue-1' }];
    const p = planOf(base({ '1': open(120), '4': child }, { reads: { '4': stacked }, openPrs }), 4);
    expect(p).toMatchObject({ dependsOn: [1], stackedOn: null, restack: { parent: 1, parentPr: 120, parentBranch: 'claude/issue-1' } });
  });

  /** A forge that keeps the native edges each sync writes; `step` applies one sync to the queue of the last. */
  function statefulForge() {
    let native: DependencyRef[] = [];
    let queue: { issues: Record<string, PrDepsIssue> } = { issues: { '1': { status: 'ready', pr: null }, '4': child } };
    const step = async (baseRefName: string, parent: PrDepsIssue, parentBranch?: string) => {
      const adapter = {
        forge: 'github',
        repo: REPO,
        prList: async () => [
          { number: 104, headRefName: 'blackhole/issue-4', baseRefName, state: 'OPEN' },
          ...(parentBranch ? [{ number: parent.pr as number, headRefName: parentBranch, baseRefName: 'main', state: 'OPEN' }] : []),
        ],
        issueList: async () => [],
        getDependencies: async (target: { issue: number }) => ({ native: true, blockedBy: target.issue === 4 ? native : [] }),
        setDependencies: async (target: { issue: number }, refs: DependencyRef[]) => {
          if (target.issue === 4) native = refs.map((r) => ({ ...r, via: 'native' as const }));
          return { native: true, blockedBy: target.issue === 4 ? native : [] };
        },
      };
      const issues = { ...queue.issues, '1': parent };
      const result = await syncPrDependencies(adapter as never, { issues }, { apply: true, repo: REPO, queuePath: 'q.json' });
      expect(result.errors).toEqual([]);
      queue = result.queue as typeof queue;
      return { dependsOn: queue.issues['4']!.depends_on, native: native.map((r) => r.number) };
    };
    return step;
  }

  test.each<[string, PrDepsIssue]>([
    ['was closed unmerged', { status: 'ready', pr: null }],
    ['is missing from the listing', open(101)],
  ])('releases the child for good once its base moved off a parent whose PR %s', async (_what, parent) => {
    const step = statefulForge();
    expect(await step('blackhole/issue-1', parent)).toEqual({ dependsOn: [1], native: [] });
    expect(await step('main', parent)).toEqual({ dependsOn: [], native: [] });
    expect(await step('main', parent)).toEqual({ dependsOn: [], native: [] });
  });

  test('leaves no native edge after a redone parent is restacked onto and merged', async () => {
    const step = statefulForge();
    expect(await step('blackhole/issue-1', open(120), 'claude/issue-1')).toEqual({ dependsOn: [1], native: [1] });
    expect(await step('claude/issue-1', open(120), 'claude/issue-1')).toEqual({ dependsOn: [1], native: [] });
    expect(await step('main', { status: 'merged', pr: 120 })).toEqual({ dependsOn: [1], native: [] });
  });

  test('releases the child of a parent that merged, its issue closed or left open', () => {
    const closed = planned({ status: 'merged', pr: 101 });
    expect(closed).toMatchObject({ forgeDeps: { synced: [] }, blockedBy: [] });
    expect(unmetDependencies({ depends_on: closed.dependsOn }, { '1': { status: 'merged' } })).toEqual([]);
    const leftOpen = planned({ status: 'blocked', pr: 101, pr_facts: { state: 'merged' } });
    expect(leftOpen).toMatchObject({ dependsOn: [], forgeDeps: { synced: [] } });
  });
});

describe('Merge next reads forge-declared cross-repo blockers', () => {
  test('forge_deps.synced cross-repo keys join the body lines, each once, and name the blocker the same way', async () => {
    const { crossRepoBlockers, crossRepoBlockerText } = await import('../forge-deps.ts');
    const { forgeDeclaredCrossRepo } = await import('./pr-dependencies.ts');
    const declared = forgeDeclaredCrossRepo({
      '4': open(104, { forge_deps: { synced: ['#1', 'other/lib#185', 'other/cli#7'], body_cross: ['other/lib#185'] } }),
      '2': open(102),
    });
    expect([...declared]).toEqual([[4, [{ repo: 'other/lib', number: 185 }, { repo: 'other/cli', number: 7 }]]]);
    const blockers = crossRepoBlockers([{ number: 4, body: 'Depends on other/lib#185' }], () => ({ state: 'open' }) as never, declared);
    expect(blockers.map(crossRepoBlockerText)).toEqual([
      'waits on other/lib#185 (cross-repo, not merged yet)',
      'waits on other/cli#7 (cross-repo, not merged yet)',
    ]);
  });
});

describe('syncPrDependencies (fake adapter)', () => {
  /** A forge with open PRs 101 and 102 on issue branches; native edges are keyed by ISSUE. */
  function fakeAdapter(opts: { failSet?: boolean; native?: boolean; forge?: 'github' | 'gitea' } = {}) {
    let blockers: DependencyRef[] = [];
    const writes: Array<{ target: unknown; refs: DependencyRef[] }> = [];
    const reads: unknown[] = [];
    const adapter = {
      forge: opts.forge ?? 'github',
      repo: REPO,
      prList: async () => [
        { number: 101, headRefName: 'blackhole/issue-1', baseRefName: 'main', state: 'OPEN' },
        { number: 102, headRefName: 'blackhole/issue-2', baseRefName: 'main', state: 'OPEN' },
      ],
      issueList: async () => [{ number: 2, body: 'Depends on other/lib#185' }],
      getDependencies: async (target: { issue: number }) => {
        reads.push(target);
        return { native: opts.native ?? true, blockedBy: target.issue === 2 ? blockers : [] };
      },
      setDependencies: async (target: unknown, refs: DependencyRef[]) => {
        writes.push({ target, refs });
        if (!opts.failSet) blockers = refs.map((r) => ({ ...r, via: r.repo === REPO ? ('native' as const) : ('body' as const) }));
        return { native: true, blockedBy: blockers };
      },
    };
    return { adapter: adapter as never, writes, reads };
  }
  const queue = () => ({ issues: { '1': open(101), '2': open(102, { depends_on: [5] }), '5': { status: 'ready' } } });

  test('a dry run reads each issue with its PR and writes nothing', async () => {
    const f = fakeAdapter();
    const r = await syncPrDependencies(f.adapter, queue(), { apply: false, repo: REPO, queuePath: 'q.json' });
    expect(r.queue).toBeNull();
    expect(f.writes).toEqual([]);
    expect(f.reads).toEqual([{ issue: 1, pr: 101 }, { issue: 2, pr: 102 }]);
    expect(r.rows.find((x) => x.issue === 2)).toMatchObject({ blocked_by: ['acme/app#5', 'other/lib#185'], write: true, applied: false, native: true });
  });

  test('the body of an issue the owner has not accepted, or that changed since, states no dependency', async () => {
    for (const waits of [{ awaiting_acceptance: true }, { accepted_text: 'another text' }]) {
      const { issues } = queue();
      const r = await syncPrDependencies(fakeAdapter().adapter, { issues: { ...issues, '2': { ...issues['2'], ...waits } } }, { apply: false, repo: REPO, queuePath: 'q.json' });
      expect(r.rows.find((x) => x.issue === 2)).toMatchObject({ blocked_by: ['acme/app#5'] });
    }
  });

  test('apply writes on the issue target, then a second sync from the new queue writes nothing', async () => {
    const f = fakeAdapter();
    const first = await syncPrDependencies(f.adapter, queue(), { apply: true, repo: REPO, queuePath: 'q.json', now: 't' });
    expect(first.errors).toEqual([]);
    expect(f.writes[0]!.target).toEqual({ issue: 2, pr: 102 });
    expect(first.queue!.issues!['2']).toMatchObject({ depends_on: [5], forge_deps: { synced: ['#5', 'other/lib#185'], body_cross: ['other/lib#185'] } });
    const second = await syncPrDependencies(f.adapter, first.queue!, { apply: true, repo: REPO, queuePath: 'q.json' });
    expect(f.writes).toHaveLength(1);
    expect(second.queue!.issues!['2']).toEqual(first.queue!.issues!['2']);
  });

  test('a forge without the native feature reports native: false on the row', async () => {
    const f = fakeAdapter({ native: false });
    const r = await syncPrDependencies(f.adapter, queue(), { apply: false, repo: REPO, queuePath: 'q.json' });
    expect(r.rows.map((x) => [x.issue, x.native])).toEqual([[1, false], [2, false]]);
  });

  test.each(['github', 'gitea'] as const)('the printed restack command names the forge of the adapter (%s)', async (forge) => {
    const f = fakeAdapter({ forge });
    const issues = { '1': open(101), '2': open(102, { depends_on: [1] }) };
    const r = await syncPrDependencies(f.adapter, { issues }, { apply: false, repo: REPO, queuePath: 'q.json' });
    expect(r.rows.find((x) => x.issue === 2)!.restack!.command).toContain(` --forge ${forge} `);
  });

  test('native edges that cannot be read remove nothing', async () => {
    const issues = { '2': open(102, { depends_on: [1], forge_deps: { synced: ['#1'], body_cross: [] } }), '1': { status: 'ready' } };
    const sync = (getDependencies: () => Promise<unknown>) => {
      const adapter = {
        forge: 'github',
        repo: REPO,
        prList: async () => [{ number: 102, headRefName: 'blackhole/issue-2', baseRefName: 'blackhole/issue-1', state: 'OPEN' }],
        issueList: async () => [],
        getDependencies,
        setDependencies: async (_target: unknown, blockedBy: DependencyRef[]) => ({ native: false, blockedBy }),
      };
      return syncPrDependencies(adapter as never, { issues }, { apply: true, repo: REPO, queuePath: 'q.json' });
    };
    const failed = await sync(async () => Promise.reject(new Error('HTTP 500')));
    expect(failed.queue!.issues!['2']).toEqual(issues['2']);
    const absent = await sync(async () => ({ native: false, blockedBy: [] }));
    expect(absent.queue!.issues!['2']).toMatchObject({ depends_on: [1], forge_deps: { synced: ['#1'] } });
  });

  test('a write that does not read back keeps the old queue state and reports it', async () => {
    const f = fakeAdapter({ failSet: true });
    const r = await syncPrDependencies(f.adapter, queue(), { apply: true, repo: REPO, queuePath: 'q.json' });
    expect(r.queue!.issues!['2']).toEqual(queue().issues['2']);
    expect(r.errors[0]).toContain('not as planned');
  });
});

describe('an issue with no PR yet is mirrored natively (pr: null)', () => {
  const noPr = (extra: Partial<PrDepsIssue> = {}): PrDepsIssue => ({ status: 'ready', ...extra });
  const read = (...blockedBy: DependencyRef[]) => ({ blockedBy });

  test('B depends on A: a native edge on B with no PR, no restack', () => {
    const p = planOf(base({ '6': noPr({ depends_on: [1] }) }, { reads: { '6': read() } }), 6);
    expect(p).toMatchObject({ pr: null, restack: null, stackedOn: null, blockedBy: [ref(1)], write: true, dependsOn: [1] });
    expect(p.forgeDeps).toEqual({ synced: ['#1'], body_cross: [] });
  });

  test('an edge a human adds on the forge for a queue issue becomes depends_on (forge-side add)', () => {
    const p = planOf(base({ '6': noPr() }, { reads: { '6': read(nat(2)) } }), 6);
    expect(p).toMatchObject({ dependsOn: [2], blockedBy: [ref(2)], write: false });
  });

  test('an edge removed on the forge since the last sync leaves depends_on', () => {
    const p = planOf(base({ '6': noPr({ depends_on: [1, 2], forge_deps: { synced: ['#1', '#2'], body_cross: [] } }) }, { reads: { '6': read(nat(1)) } }), 6);
    expect(p).toMatchObject({ dependsOn: [1], blockedBy: [ref(1)], write: false });
  });

  test('a forge edge naming an issue outside the queue is kept on the forge and never adopted', () => {
    const p = planOf(base({ '6': noPr() }, { reads: { '6': read(nat(99)) } }), 6);
    expect(p.dependsOn).toEqual([]);
    expect(p.unresolved).toEqual([nat(99)]);
    expect(p.blockedBy).toEqual([nat(99)]);
    expect(p.write).toBe(false);
  });

  test('a queue-owned out-of-queue dependency is idempotent across two syncs while a forge-only out-of-queue edge stays unresolved', () => {
    const first = planOf(base({ '6': noPr({ depends_on: [99] }) }, { reads: { '6': read() } }), 6);
    expect(first).toMatchObject({
      pr: null,
      dependsOn: [99],
      forgeDeps: { synced: ['#99'], body_cross: [] },
      blockedBy: [ref(99)],
      write: true,
      unresolved: [],
    });

    const second = planOf(
      base({ '6': noPr({ depends_on: first.dependsOn, forge_deps: first.forgeDeps }) }, { reads: { '6': read(nat(99)) } }),
      6,
    );
    expect(second).toMatchObject({
      pr: null,
      dependsOn: [99],
      forgeDeps: { synced: ['#99'], body_cross: [] },
      blockedBy: [ref(99)],
      write: false,
      unresolved: [],
    });

    const withForgeOnly = planOf(
      base({ '6': noPr({ depends_on: first.dependsOn, forge_deps: first.forgeDeps }) }, { reads: { '6': read(nat(99), nat(88)) } }),
      6,
    );
    expect(withForgeOnly).toMatchObject({
      pr: null,
      dependsOn: [99],
      forgeDeps: { synced: ['#99'], body_cross: [] },
      blockedBy: [ref(99), nat(88)],
      write: false,
      unresolved: [nat(88)],
    });
  });

  test('removing a previously synced out-of-queue dependency from the queue drops it from dependsOn and blockedBy', () => {
    const p = planOf(
      base({ '6': noPr({ depends_on: [], forge_deps: { synced: ['#99'], body_cross: [] } }) }, { reads: { '6': read(nat(99)) } }),
      6,
    );
    expect(p).toMatchObject({
      pr: null,
      dependsOn: [],
      forgeDeps: { synced: [], body_cross: [] },
      blockedBy: [],
      write: true,
      unresolved: [],
    });
  });

  test('removing a previously synced out-of-queue dependency on the forge drops it from dependsOn', () => {
    const p = planOf(
      base({ '6': noPr({ depends_on: [99], forge_deps: { synced: ['#99'], body_cross: [] } }) }, { reads: { '6': read() } }),
      6,
    );
    expect(p).toMatchObject({
      pr: null,
      dependsOn: [],
      forgeDeps: { synced: [], body_cross: [] },
      blockedBy: [],
      write: false,
      unresolved: [],
    });
  });

  test('GitLab has no pre-PR native edge: no plan', () => {
    expect(planPrDependencies(base({ '6': noPr({ depends_on: [1] }) }, { forge: 'gitlab', reads: { '6': read() } })).some((x) => x.issue === 6)).toBe(false);
  });

  test('an issue with nothing to mirror and nothing recorded is not planned', () => {
    expect(planPrDependencies(base({ '6': noPr() }, { reads: { '6': read() } })).some((x) => x.issue === 6)).toBe(false);
  });
});

describe('syncPrDependencies reads pre-PR issues within a budget', () => {
  /** 150 live issues with no PR, each depending on issue 1; a forge that answers every read. */
  function fixture(opts: { forbidden?: boolean; forge?: 'github' | 'gitlab'; native?: boolean } = {}) {
    const reads: number[] = [];
    const issues: Record<string, PrDepsIssue> = { '1': { status: 'ready' } };
    for (let n = 2; n <= 151; n++) issues[String(n)] = { status: 'ready', depends_on: [1] };
    const adapter = {
      forge: opts.forge ?? 'github',
      repo: REPO,
      prList: async () => [],
      issueList: async () => [],
      getDependencies: async (target: { issue: number; pr: number | null }) => {
        reads.push(target.issue);
        if (opts.forbidden) throw new Error('gh: API rate limit exceeded (HTTP 403)');
        return { native: opts.native ?? true, blockedBy: [{ repo: REPO, number: 1, kind: 'issue' as const, via: 'native' as const }] };
      },
      setDependencies: async (_t: unknown, refs: DependencyRef[]) => ({ native: true, blockedBy: refs }),
      getSubIssues: async () => ({ supported: false, children: [] }),
    };
    return { adapter: adapter as never, reads, queue: () => ({ issues: structuredClone(issues) }) };
  }
  const run = (f: ReturnType<typeof fixture>, queue: { issues: Record<string, PrDepsIssue> }, now: string) =>
    syncPrDependencies(f.adapter, queue, { apply: true, repo: REPO, queuePath: 'q.json', now });

  test('a 150-issue fixture (each with a queue edge) makes exactly 40 reads, the next run starts with the 40 not yet read, and none is starved over 4 runs', async () => {
    const f = fixture();
    let q: { issues: Record<string, PrDepsIssue> } = f.queue();
    const seen = new Set<number>();
    let previous: number[] = [];
    for (let i = 0; i < 4; i++) {
      f.reads.length = 0;
      const r = await run(f, q, `2026-12-0${i + 1}T00:00:00Z`);
      expect(f.reads).toHaveLength(PRE_PR_READ_BUDGET);
      expect(r.deferred_reads.pre_pr).toHaveLength(150 - PRE_PR_READ_BUDGET);
      if (i > 0 && i < 3) expect(f.reads.filter((n) => previous.includes(n))).toEqual([]);
      previous = [...f.reads];
      for (const n of f.reads) seen.add(n);
      q = r.queue as typeof q;
    }
    expect(seen.size).toBe(150);
  });

  test('a 403 on a pre-PR read throws and the live queue is untouched', async () => {
    const f = fixture({ forbidden: true });
    const q = f.queue();
    const before = JSON.stringify(q);
    await expect(run(f, q, 't')).rejects.toThrow('HTTP 403');
    expect(JSON.stringify(q)).toBe(before);
  });

  test('GitLab pre-PR issues with a queue edge are skipped rows and none is read', async () => {
    const f = fixture({ forge: 'gitlab' });
    const r = await run(f, f.queue(), 't');
    expect(f.reads).toEqual([]);
    expect(r.skipped.filter((x) => x.kind === 'pre-pr-dependency')).toHaveLength(150);
    expect(r.skipped[0]).toMatchObject({ reason: 'unsupported: gitlab has no pre-PR native edge' });
  });

  test('a forge without the native feature reports native: false rows with pr: null and writes nothing', async () => {
    const f = fixture({ native: false });
    const r = await run(f, f.queue(), 't');
    const off = r.rows.filter((x) => x.pr === null);
    expect(off).toHaveLength(PRE_PR_READ_BUDGET);
    expect(off.every((x) => !x.native && !x.applied)).toBe(true);
  });

  test('a pre-PR write that does not read back is not stamped, so the next run retries it first', async () => {
    const f = fixture();
    const q = f.queue();
    const adapter = {
      ...(f.adapter as object),
      getDependencies: async () => ({ native: true, blockedBy: [] }),
      setDependencies: async () => ({ native: true, blockedBy: [] }),
    } as never;
    const r = await syncPrDependencies(adapter, q, { apply: true, repo: REPO, queuePath: 'q.json', now: 'T1' });
    expect(r.errors.length).toBeGreaterThan(0);
    const failed = r.errors.map((e) => Number(/^#(\d+)/.exec(e)![1]));
    for (const n of failed) expect(r.queue!.issues![String(n)]!.forge_deps?.read_at).toBeUndefined();
  });

  test('an apply run stamps read_at and writes the edge of a pre-PR issue', async () => {
    const f = fixture();
    const r = await run(f, f.queue(), 'T1');
    const first = r.rows.find((x) => x.pr === null)!;
    expect(first).toMatchObject({ applied: true, blocked_by: ['acme/app#1'] });
    expect(r.queue!.issues![String(first.issue)]!.forge_deps).toEqual({ synced: ['#1'], body_cross: [], read_at: 'T1' });
  });
});

describe('syncPrDependencies mirrors epic_parent as sub-issues', () => {
  function adapter(supported = true) {
    const children: Record<number, number[]> = { 10: [] };
    return {
      forge: supported ? 'github' : 'gitea',
      repo: REPO,
      prList: async () => [],
      issueList: async () => [],
      getDependencies: async () => ({ native: true, blockedBy: [] }),
      setDependencies: async () => ({ native: true, blockedBy: [] }),
      getSubIssues: async (p: number) => ({ supported, children: children[p] ?? [] }),
      addSubIssue: async (p: number, c: number) => void (children[p] = [...(children[p] ?? []), c]),
      removeSubIssue: async () => {},
    } as never;
  }
  const queue = () => ({ issues: { '10': { status: 'ready' } as PrDepsIssue, '11': { status: 'ready', epic_parent: 10 } as PrDepsIssue } });

  test('a dry run plans the link and writes nothing', async () => {
    const r = await syncPrDependencies(adapter(), queue(), { apply: false, repo: REPO, queuePath: 'q.json' });
    expect(r.queue).toBeNull();
    expect(r.sub_issue_rows).toMatchObject([{ child: 11, action: 'push' }]);
    expect(r.sub_issue_rows[0]!.applied).toBeUndefined();
  });

  test('an apply run writes epic_parent and forge_parent for the child only', async () => {
    const r = await syncPrDependencies(adapter(), queue(), { apply: true, repo: REPO, queuePath: 'q.json', now: 'T' });
    expect(r.errors).toEqual([]);
    expect(r.queue!.issues!['11']).toMatchObject({ epic_parent: 10, forge_parent: { synced: 10, read_at: 'T' } });
    expect(r.queue!.issues!['10']!.epic_parent).toBeUndefined();
    expect(r.queue!.issues!['10']!.forge_parent).toBeUndefined();
    expect(r.queue!.issues!['11']!.depends_on).toBeUndefined();
  });

  test('Gitea reports one skipped row naming the backend', async () => {
    const r = await syncPrDependencies(adapter(false), queue(), { apply: true, repo: REPO, queuePath: 'q.json' });
    expect(r.skipped).toEqual([{ kind: 'sub-issues', reason: 'unsupported: gitea has no native sub-issues' }]);
    expect(r.queue!.issues!['11']).toMatchObject({ epic_parent: 10 });
    expect(r.queue!.issues!['11']!.forge_parent).toBeUndefined();
  });
});

describe('syncPrDependencies bounded concurrency and fail-fast', () => {
  const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  test('open PR reads overlap up to DEFAULT_GH_CONCURRENCY and preserve deterministic rows and errors order', async () => {
    const count = 12;
    const issues: Record<string, PrDepsIssue> = {};
    const openPrs = [];
    for (let i = 1; i <= count; i++) {
      issues[String(i)] = open(100 + i);
      openPrs.push({ number: 100 + i, headRefName: `blackhole/issue-${i}`, baseRefName: 'main', state: 'OPEN' });
    }
    let active = 0;
    let peak = 0;
    const adapter = {
      forge: 'github',
      repo: REPO,
      prList: async () => openPrs,
      issueList: async () => [],
      getDependencies: async (target: { issue: number; pr: number | null }) => {
        active++;
        peak = Math.max(peak, active);
        // Reverse latency so higher issue numbers finish before lower ones.
        await delay((count + 1 - target.issue) * 4);
        active--;
        if (target.issue === 3 || target.issue === 9) throw new Error(`read-fail-${target.issue}`);
        return { native: true, blockedBy: [] };
      },
      setDependencies: async (_t: unknown, refs: DependencyRef[]) => ({ native: true, blockedBy: refs }),
      getSubIssues: async () => ({ supported: true, children: [] }),
    } as never;

    const r = await syncPrDependencies(adapter, { issues }, { apply: false, repo: REPO, queuePath: 'q.json' });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(Math.min(DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit()));
    expect(r.rows.map((row) => row.issue)).toEqual([1, 2, 4, 5, 6, 7, 8, 10, 11, 12]);
    expect(r.errors).toEqual([
      '#3 (PR #103): reading dependencies failed: read-fail-3',
      '#9 (PR #109): reading dependencies failed: read-fail-9',
    ]);
  });

  test('a 403 error during pre-PR reads aborts without dispatching remaining queued items', async () => {
    const issues: Record<string, PrDepsIssue> = { '1': { status: 'ready' } };
    for (let n = 2; n <= 41; n++) issues[String(n)] = { status: 'ready', depends_on: [1] };
    const dispatched: number[] = [];
    const adapter = {
      forge: 'github',
      repo: REPO,
      prList: async () => [],
      issueList: async () => [],
      getDependencies: async (target: { issue: number; pr: number | null }) => {
        dispatched.push(target.issue);
        await delay(15);
        if (target.issue === 3) throw new Error('gh: API rate limit exceeded (HTTP 403)');
        return { native: true, blockedBy: [] };
      },
      setDependencies: async (_t: unknown, refs: DependencyRef[]) => ({ native: true, blockedBy: refs }),
      getSubIssues: async () => ({ supported: true, children: [] }),
    } as never;

    const q = { issues };
    const before = JSON.stringify(q);
    await expect(syncPrDependencies(adapter, q, { apply: true, repo: REPO, queuePath: 'q.json', now: 't' })).rejects.toThrow('HTTP 403');
    expect(JSON.stringify(q)).toBe(before);
    expect(dispatched.length).toBeLessThan(PRE_PR_READ_BUDGET);
    expect(dispatched.length).toBeLessThanOrEqual(DEFAULT_GH_CONCURRENCY * 2);
  });

  test('benchmark: 12 simulated 100ms getDependencies and 12 simulated 100ms getSubIssues complete in < 600ms', async () => {
    const issues: Record<string, PrDepsIssue> = {};
    const openPrs = [];
    for (let i = 1; i <= 12; i++) {
      issues[String(i)] = open(100 + i, { epic_parent: 200 + i });
      openPrs.push({ number: 100 + i, headRefName: `blackhole/issue-${i}`, baseRefName: 'main', state: 'OPEN' });
    }
    let active = 0;
    let peak = 0;
    const adapter = {
      forge: 'github',
      repo: REPO,
      prList: async () => openPrs,
      issueList: async () => [],
      getDependencies: async () => {
        active++;
        peak = Math.max(peak, active);
        await delay(100);
        active--;
        return { native: true, blockedBy: [] };
      },
      setDependencies: async (_t: unknown, refs: DependencyRef[]) => ({ native: true, blockedBy: refs }),
      getSubIssues: async () => {
        active++;
        peak = Math.max(peak, active);
        await delay(100);
        active--;
        return { supported: true, children: [] };
      },
    } as never;

    const start = performance.now();
    const r = await syncPrDependencies(adapter, { issues }, { apply: false, repo: REPO, queuePath: 'q.json' });
    const elapsed = performance.now() - start;

    expect(r.rows).toHaveLength(12);
    expect(r.sub_issue_rows).toHaveLength(12);
    expect(peak).toBe(DEFAULT_GH_CONCURRENCY);
    expect(elapsed).toBeLessThan(600);
  });
});

describe('cross-repo queue keys are skipped', () => {
  test('planPrDependencies ignores cross-repo keys in byPr and the planning loop', () => {
    const input = base(
      {
        'blackhole#1162': open(101, { depends_on: [2] }),
        'blackhole#1163': { status: 'ready', depends_on: [1] },
        '4': open(104),
      },
      {
        reads: {
          'blackhole#1162': onMain,
          'blackhole#1163': { blockedBy: [] },
          '4': { blockedBy: [], baseRefName: 'blackhole/issue-1' },
        },
      },
    );
    const plans = planPrDependencies(input);
    expect(plans.map((p) => p.issue)).toEqual([4]);
    expect(plans.every((p) => !Number.isNaN(p.issue))).toBe(true);
    // byPr must still map PR 101 to issue 1 (not NaN from blackhole#1162).
    expect(plans[0]).toMatchObject({ issue: 4, stackedOn: 1, dependsOn: [1] });
  });

  test('forgeDeclaredCrossRepo ignores cross-repo queue keys instead of inserting NaN', () => {
    const declared = forgeDeclaredCrossRepo({
      'blackhole#1162': open(101, { forge_deps: { synced: ['other/lib#185'], body_cross: [] } }),
      '4': open(104, { forge_deps: { synced: ['#1', 'other/cli#7'], body_cross: [] } }),
    });
    expect([...declared]).toEqual([[4, [{ repo: 'other/cli', number: 7 }]]]);
    expect(declared.has(Number.NaN)).toBe(false);
  });

  test('syncPrDependencies skips cross-repo pre-PR and open-PR entries on GitHub without NaN calls or TypeError', async () => {
    const readTargets: Array<{ issue: number; pr: number | null }> = [];
    const adapter = {
      forge: 'github',
      repo: REPO,
      prList: async () => [
        { number: 101, headRefName: 'blackhole/issue-1', baseRefName: 'main', state: 'OPEN' },
      ],
      issueList: async () => [],
      getDependencies: async (target: { issue: number; pr: number | null }) => {
        readTargets.push(target);
        return { native: true, blockedBy: [] };
      },
      setDependencies: async (_t: unknown, refs: DependencyRef[]) => ({ native: true, blockedBy: refs }),
      getSubIssues: async () => ({ supported: true, children: [] }),
    } as never;

    const crossPrePr: PrDepsIssue = { status: 'ready', depends_on: [1] };
    const crossOpenPr: PrDepsIssue = open(101, { depends_on: [1] });
    const queue = {
      issues: {
        '1': open(101),
        '2': { status: 'ready', depends_on: [1] },
        'blackhole#1162': crossPrePr,
        'blackhole#1163': crossOpenPr,
      },
    };

    const result = await syncPrDependencies(adapter, queue, { apply: true, repo: REPO, queuePath: 'q.json', now: 'T1' });
    expect(result.errors).toEqual([]);
    expect(readTargets.every((t) => !Number.isNaN(t.issue))).toBe(true);
    expect(readTargets).toEqual([
      { issue: 1, pr: 101 },
      { issue: 2, pr: null },
    ]);
    expect(result.rows.map((r) => r.issue)).toEqual([1, 2]);
    expect(Object.keys(result.queue!.issues!)).not.toContain('NaN');
    expect(result.queue!.issues!['blackhole#1162']).toEqual(crossPrePr);
    expect(result.queue!.issues!['blackhole#1163']).toEqual(crossOpenPr);
  });

  test('syncPrDependencies skips cross-repo pre-PR entries on non-native forges without throwing TypeError', async () => {
    const adapter = {
      forge: 'gitea',
      repo: REPO,
      prList: async () => [],
      issueList: async () => [],
      getDependencies: async () => ({ native: false, blockedBy: [] }),
      setDependencies: async (_t: unknown, refs: DependencyRef[]) => ({ native: false, blockedBy: refs }),
      getSubIssues: async () => ({ supported: false, children: [] }),
    } as never;

    const queue = {
      issues: {
        '1': { status: 'ready' },
        'blackhole#1162': { status: 'ready', depends_on: [1] },
      },
    };

    const result = await syncPrDependencies(adapter, queue, { apply: true, repo: REPO, queuePath: 'q.json', now: 'T1' });
    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([]);
    expect(Object.keys(result.queue!.issues!)).not.toContain('NaN');
  });

  test('syncPrDependencies skips cross-repo pre-PR entries on GitLab without throwing TypeError', async () => {
    const adapter = {
      forge: 'gitlab',
      repo: REPO,
      prList: async () => [],
      issueList: async () => [],
      getDependencies: async () => ({ native: true, blockedBy: [] }),
      setDependencies: async (_t: unknown, refs: DependencyRef[]) => ({ native: true, blockedBy: refs }),
      getSubIssues: async () => ({ supported: false, children: [] }),
    } as never;

    const queue = {
      issues: {
        '1': { status: 'ready' },
        '2': { status: 'ready', depends_on: [1] },
        'blackhole#1162': { status: 'ready', depends_on: [1] },
      },
    };

    const result = await syncPrDependencies(adapter, queue, { apply: false, repo: REPO, queuePath: 'q.json', now: 'T1' });
    expect(result.errors).toEqual([]);
    expect(result.skipped).toEqual([
      { kind: 'pre-pr-dependency', issue: 2, reason: 'unsupported: gitlab has no pre-PR native edge' },
    ]);
  });
});
