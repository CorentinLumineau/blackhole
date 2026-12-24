import { describe, expect, test } from 'bun:test';
import type { QueueIssue } from './campaign-status/types.ts';
import { ORCHESTRATOR_SESSION_DEFAULTS, type OrchestratorSession } from './orchestrator-session.ts';
import {
  ACCOUNT_READING_MAX_AGE_SECONDS, allowedAccounts, ciDepth, explainWave, lotSize, readOptimizer, SWAP_FULL_PCT, SWAP_TIGHT_MEM_MB, tightenWave, type ExplainInput,
} from './optimizer.ts';
import { planWave, type WaveInput, type WavePlan } from './pareto-order.ts';
import { PR_SIZING_DEFAULTS } from './pr-sizing.ts';
import { touchPathsOverlap } from './stack-parent.ts';
import { DEFAULT_USAGE_BUDGET } from './usage-budget.ts';
import { checkProposal } from './wave-plan.ts';

const NOW = 1_800_000_000;
const HOUR = 3600;
const p = (gain: number, effort: number) => ({ gain, effort, priority: gain * (11 - effort) });
/** An issue at the implement step, whose plan named `paths`. */
const build = (priority: number, paths: string[] | undefined, extra: QueueIssue = {}): QueueIssue => ({
  status: 'ready', phase: 'implement', route: {}, pareto: p(priority, 1), size: 's', ac_count: 2, ...(paths ? { touch_paths: paths } : {}), ...extra,
});
const fresh = (priority: number, extra: QueueIssue = {}): QueueIssue => ({ status: 'ready', pareto: p(priority, 1), size: 's', ac_count: 2, ...extra });
const running = (step: string, extra: QueueIssue = {}): QueueIssue => ({ status: 'in-flight', phase: 'implement', dispatch: { receipt_id: 'r', role: 'implementer', step, at: 't' }, ...extra });
const batch = (over: Partial<OrchestratorSession> = {}): OrchestratorSession => ({ ...ORCHESTRATOR_SESSION_DEFAULTS, granularity: 'batch', declared: 'batch', batch_min_issues: 2, batch_max_issues: 6, ...over });
const HOST = { mem_available_mb: 16_000, load1: 1, cores: 8 };
const wave = (issues: Record<string, QueueIssue>, over: Partial<WaveInput> = {}): WaveInput => ({
  campaigns: [{ repo: 'acme/widgets', issues }],
  parallelMax: 4,
  pace: { verdict: 'ok', reasons: [], wake_at: null },
  usage: { verdict: 'GO', workers: 4, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null },
  resource: { verdict: 'go', batch_size: 4, reasons: [], host: HOST },
  sizing: PR_SIZING_DEFAULTS,
  session: ORCHESTRATOR_SESSION_DEFAULTS,
  ...over,
});
const planned = (input: WaveInput, asyncCi = false) => planWave(tightenWave(input, asyncCi).input);
const nums = (plan: WavePlan) => plan.units.map((u) => u.issue);
const reasonOf = (plan: WavePlan, issue: number) => plan.held.find((h) => h.issue === issue)?.reason;
const ci = (queued_jobs: number, idle_runners = 0) => ({ usage: { verdict: 'GO' as const, workers: 4, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null, ci: { queued_jobs, idle_runners, queue_allowance: 100 } } });
const awaiting = (pr: number, extra: object = {}): QueueIssue => ({
  status: 'in-flight', phase: 'review', pr, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 't' },
  ci_watch: { pr, head: 'sha', state: 'awaiting-ci', awaiting_since: 't', settled_at: null, ...extra },
});
/** Twelve related issues of one epic, each in a file of its own. */
const epic = (): Record<string, QueueIssue> => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), fresh(9, { epic_parent: 100, touch_paths: [`src/part-${i + 1}.ts`, 'src/shared.ts'] })]));

describe('readOptimizer', () => {
  test('is off unless the config turns it on', () => {
    expect([{}, { optimizer: {} }, { optimizer: { enabled: false } }, { optimizer: { enabled: true } }].map(readOptimizer)).toEqual([false, false, false, true]);
  });
  test.each([[{ optimizer: true }, 'optimizer:'], [{ optimizer: { enabled: 'yes' } }, 'optimizer.enabled:'], [{ optimizer: { lots: 3 } }, 'optimizer.lots:']])('%j is refused with its key path', (config, key) => {
    expect(() => readOptimizer(config)).toThrow(key);
  });
});

describe('ciDepth', () => {
  const of = (issues: Record<string, QueueIssue>, reading: { queued_jobs: number; idle_runners: number } | null, asyncCi: boolean) => ciDepth([{ repo: 'r', issues }], reading, asyncCi).depth;
  test('is unknown when neither the runners nor the pull requests were read', () => {
    expect(of({ '1': awaiting(10) }, null, false)).toBeNull();
  });
  test('counts the jobs no idle runner can take', () => {
    expect([of({}, { queued_jobs: 5, idle_runners: 2 }, false), of({}, { queued_jobs: 1, idle_runners: 4 }, false)]).toEqual([3, 0]);
  });
  test('counts each waiting pull request once, and neither a stuck nor a finished one', () => {
    expect(of({ '1': awaiting(10), '2': awaiting(10), '3': awaiting(11), '4': awaiting(12, { stuck: true }), '5': { ...awaiting(13), status: 'merged' }, '6': awaiting(14, { state: 'ready' }), '7': awaiting(15, { pr: 9 }) }, null, true)).toBe(2);
  });
  test('takes the deeper of the two', () => {
    expect(of({ '1': awaiting(10) }, { queued_jobs: 4, idle_runners: 0 }, true)).toBe(4);
  });
});

describe('lot size follows the CI queue', () => {
  test('grows with the depth inside the declared bounds, and is the maximum when CI was not read', () => {
    const sizes = [0, 1, 2, 3, 4, 50].map((d) => lotSize(2, 6, d));
    expect(sizes).toEqual([2, 3, 4, 5, 6, 6]);
    expect(lotSize(2, 6, null)).toBe(6);
  });

  test('a deeper queue gives larger lots and so fewer pull requests for the same issues', () => {
    const lots = [0, 2, 4].map((depth) => planned(wave(epic(), { ...ci(depth), session: batch(), parallelMax: 12, ...{ resource: { verdict: 'go', batch_size: 12, reasons: [] } } }))
    ).map((plan) => [...plan.units.map((u) => u.members?.length ?? 1), ...plan.held.filter((h) => h.reason === 'no-slot' || h.reason === 'overlap').map((h) => 1 + plan.held.filter((g) => g.detail?.[0] === h.id && g.reason === 'grouped').length)]);
    const largest = lots.map((l) => Math.max(...l));
    expect(largest).toEqual([2, 4, 6]);
    expect(lots.map((l) => l.length)).toEqual([6, 3, 2]);
  });

  test('leaves `single` and `initiative` alone', () => {
    for (const granularity of ['single', 'initiative'] as const) {
      const session = { ...ORCHESTRATOR_SESSION_DEFAULTS, granularity };
      expect(tightenWave(wave(epic(), { ...ci(9), session }), false).input.session).toEqual(session);
    }
    expect(planned(wave(epic(), ci(9))).units.every((u) => u.members === undefined)).toBe(true);
  });

  test('a started lot keeps the members it was planned with, whatever the size is now', () => {
    const member = (n: number, lead: number, members: number[]) => build(9, [`src/part-${n}.ts`, 'src/shared.ts'], { epic_parent: 100, group_id: `grp-${lead}`, group_lead: lead, group_members: members });
    const five = [1, 2, 3, 4, 5];
    const issues = Object.fromEntries([...five.map((n) => [String(n), member(n, 1, five)]), ...[6, 7].map((n) => [String(n), member(n, 6, [6, 7])])]);
    for (const depth of [0, 50]) {
      const plan = planned(wave(issues, { ...ci(depth), session: batch() }));
      expect(plan.units.map((u) => u.members)).toEqual([five]);
      expect(reasonOf(plan, 6)).toBe('overlap');
    }
  });

  test('with an idle CI smaller lots start more pull requests than without the optimizer, inside the same worker room', () => {
    const issues = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), fresh(9, { epic_parent: 100, touch_paths: [`src/part-${i + 1}.ts`] })]));
    const raw = wave(issues, { ...ci(0), session: batch() });
    const [before, after] = [planWave(raw), planned(raw)];
    expect([before.units.map((u) => u.members?.length), after.units.map((u) => u.members?.length)]).toEqual([[6, 6], [2, 2, 2, 2]]);
    expect(after.slots).toBe(before.slots);
  });

  test.each<[string, QueueIssue]>([
    ['runs', running('implement', { touch_paths: ['src/a.ts'] })],
    ['has its pull request', awaiting(40)],
  ])('the rest of a lot waits while one of its issues %s', (_name, lead) => {
    const group = { group_id: 'grp-1', group_lead: 1, group_members: [1, 2, 3] };
    const issues = { '1': { ...lead, ...group }, '2': build(9, ['src/b.ts'], group), '3': build(8, ['src/c.ts'], group), '4': build(7, ['src/d.ts']) };
    const plan = planned(wave(issues, { session: batch() }));
    expect(nums(plan)).toEqual([4]);
    expect(plan.held).toContainEqual({ id: 'acme/widgets#3', issue: 3, reason: 'grouped', detail: ['acme/widgets#1'] });
  });

  test('the rest of a lot waits in every granularity, inside an initiative milestone and before its first step', () => {
    const group = { group_id: 'grp-1', group_lead: 1, group_members: [1, 2, 3] };
    const issues = { '1': { ...awaiting(40), ...group }, '2': build(9, ['src/b.ts'], group), '3': build(8, ['src/c.ts'], group) };
    expect(planned(wave(issues)).units).toEqual([]);
    const listed = Object.fromEntries(Object.entries(issues).map(([n, i]) => [n, { ...i, initiative: 'i1', milestone_id: 'm1' }]));
    const initiatives = { i1: { topic: 't', status: 'active', milestones: [{ id: 'm1', status: 'in-flight', issues: [1, 2, 3] }] } } as unknown as WaveInput['campaigns'][number]['initiatives'];
    for (const granularity of ['batch', 'initiative'] as const) {
      expect(planned(wave(listed, { session: { ...batch(), granularity }, campaigns: [{ repo: 'acme/widgets', issues: listed, initiatives }] })).units).toEqual([]);
    }
    const routed = { '1': running('router', { phase: 'handle', ...group }), '2': fresh(9, { epic_parent: 100, ...group }), '3': fresh(8, { epic_parent: 100, ...group }) };
    expect(planned(wave(routed, { session: batch() })).units).toEqual([]);
  });

  test('a skipped issue holds the rest of its lot, here and in what another account is offered', () => {
    const group = { group_id: 'grp-1', group_lead: 1, group_members: [1, 2, 3] };
    const issues = { '1': build(9, ['src/a.ts'], group), '2': build(9, ['src/b.ts'], group), '3': build(8, ['src/c.ts'], group), '4': build(7, ['src/d.ts']) };
    const plan = planned(wave(issues, { session: batch(), skip: ['acme/widgets#1'] }));
    expect(nums(plan)).toEqual([4]);
    expect(plan.held).toContainEqual({ id: 'acme/widgets#2', issue: 2, reason: 'grouped', detail: ['acme/widgets#1'] });
  });

  test('the rest of a lot goes on when one of its issues is merged or left to the owner', () => {
    const group = { group_id: 'grp-1', group_lead: 1, group_members: [1, 2, 3] };
    const landed: QueueIssue = { status: 'blocked', pr: 40, notes: 'linked-pr-landed #40', pr_facts: { state: 'merged', read_at: 't' } };
    for (const lead of [{ status: 'merged' }, landed, { status: 'ready', phase: 'implement', labels: ['needs-owner'], notes: 'owner-gate: asks' }]) {
      const issues = { '1': { ...lead, ...group }, '2': build(9, ['src/b.ts'], group), '3': build(8, ['src/c.ts'], group) };
      expect(planned(wave(issues, { session: batch() })).units.map((u) => u.members)).toEqual([[2, 3]]);
    }
  });
});

describe('disjoint lanes', () => {
  /** Every two units that write code at once have known paths with nothing in common. */
  const expectDisjoint = (issues: Record<string, QueueIssue>, plan: WavePlan) => {
    const lanes = [...Object.keys(issues).filter((n) => issues[n].dispatch).map((n) => [Number(n)]), ...plan.units.map((u) => u.members ?? [u.issue])].map((ns) => ns.flatMap((n) => issues[String(n)].touch_paths ?? []));
    if (lanes.length < 2) return;
    for (const [i, a] of lanes.entries()) {
      expect(a.length).toBeGreaterThan(0);
      for (const b of lanes.slice(i + 1)) expect(touchPathsOverlap(a, b)).toBe(false);
    }
  };

  test.each<[string, Record<string, QueueIssue>, number[]]>([
    ['different files run together', { '1': build(9, ['src/a.ts']), '2': build(8, ['src/b.ts']) }, [1, 2]],
    ['one file in common waits', { '1': build(9, ['src/a.ts']), '2': build(8, ['src/a.ts', 'src/b.ts']), '3': build(7, ['src/c.ts']) }, [1, 3]],
    ['unknown paths wait for the first lane', { '1': build(9, ['src/a.ts']), '2': build(8, undefined), '3': build(7, ['src/c.ts']) }, [1, 3]],
    ['unknown paths in front run alone', { '1': build(9, undefined), '2': build(8, ['src/b.ts']) }, [1]],
    ['a whole-repository glob counts as unknown', { '1': build(9, ['src/a.ts']), '2': build(8, ['**']) }, [1]],
    ['a running worker with unknown paths holds the rest', { '1': running('implement'), '2': build(8, ['src/b.ts']) }, []],
  ])('%s', (_name, issues, want) => {
    const plan = planned(wave(issues));
    expect(nums(plan)).toEqual(want);
    expectDisjoint(issues, plan);
  });

  test('the hold names the unit it waits for', () => {
    const plan = planned(wave({ '1': build(9, ['src/a.ts']), '2': build(8, undefined) }));
    expect(plan.held).toContainEqual({ id: 'acme/widgets#2', issue: 2, reason: 'unknown-paths', detail: ['acme/widgets#1'] });
  });

  test('a running lot holds what touches any of its issues, not only the first', () => {
    const group = { group_id: 'grp-1', group_lead: 1, group_members: [1, 2] };
    const lot = (second: QueueIssue) => ({ '1': running('implement', { touch_paths: ['src/a.ts'], ...group }), '2': { status: 'in-flight', phase: 'implement', ...second, ...group } });
    const next = { '3': build(9, ['src/b.ts']), '4': build(8, ['src/c.ts']) };
    const plan = planned(wave({ ...lot({ touch_paths: ['src/b.ts'] }), ...next }));
    expect(nums(plan)).toEqual([4]);
    expect(plan.held).toContainEqual({ id: 'acme/widgets#3', issue: 3, reason: 'overlap', detail: ['acme/widgets#1'] });
    expect(reasonOf(planned(wave({ ...lot({}), ...next })), 4)).toBe('unknown-paths');
  });

  test('what another session claimed holds this one', () => {
    const next = { '3': build(9, ['src/b.ts']), '4': build(8, ['src/c.ts']) };
    const beside = (claimed: QueueIssue) => { const issues = { '1': claimed, ...next }; return planned(wave(issues, { campaigns: [{ repo: 'acme/widgets', issues, peerClaims: { '1': 'peer' } }] })); };
    expect(nums(beside(build(9, ['src/b.ts'])))).toEqual([4]);
    expect(reasonOf(beside(build(9, undefined)), 4)).toBe('unknown-paths');
    expect(nums(beside({ status: 'merged' }))).toEqual([3, 4]);
  });

  test('a fix round on an open pull request always starts, and new work waits for it', () => {
    const fix = (pr: number): QueueIssue => ({ status: 'in-flight', phase: 'review', pr, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true, read_at: 't' } });
    const plan = planned(wave({ '1': fix(10), '2': fix(11), '3': build(8, ['src/b.ts']) }));
    expect(nums(plan)).toEqual([1, 2]);
    expect(reasonOf(plan, 3)).toBe('unknown-paths');

    // The fix round of a lot claims every issue of the lot already in the wave that starts it.
    const lot = (path: string): QueueIssue => ({ ...fix(10), touch_paths: [path], group_id: 'grp-1', group_lead: 1, group_members: [1, 2] });
    const same = planned(wave({ '1': lot('src/a.ts'), '2': lot('src/b.ts'), '3': build(8, ['src/b.ts']), '4': build(7, ['src/c.ts']) }));
    expect(nums(same)).toEqual([1, 4]);
    expect(reasonOf(same, 3)).toBe('overlap');

    // So does one whose issues share the pull request without a recorded lot.
    const shared = planned(wave({ '1': { ...fix(10), touch_paths: ['src/a.ts'] }, '2': { ...fix(10), touch_paths: ['src/b.ts'] }, '3': build(8, ['src/b.ts']), '4': build(7, ['src/c.ts']) }));
    expect(nums(shared)).toEqual([1, 4]);
    expect(reasonOf(shared, 3)).toBe('overlap');
  });

  test('a wave held only by a peer\'s claim plans again later instead of waiting for a person', () => {
    const issues = { '1': { status: 'in-flight', phase: 'implement', route: {} }, '2': build(9, ['src/b.ts']) };
    const plan = planned(wave(issues, { campaigns: [{ repo: 'acme/widgets', issues, peerClaims: { '1': 'peer' } }] }));
    expect(reasonOf(plan, 2)).toBe('unknown-paths');
    expect(plan.rest).toBe('wait-foreign');
  });

  test('a config default is no known path', () => {
    const issues = { '1': build(9, ['src/a.ts']), '2': build(8, ['app/**']) };
    const plan = planned(wave(issues, { campaigns: [{ repo: 'r', issues, defaultTouchPaths: ['app/**'] }] }));
    expect(nums(plan)).toEqual([1]);
  });

  test('reading steps and other repositories are not held', () => {
    expect(nums(planned(wave({ '1': build(9, ['src/a.ts']), '2': fresh(8), '3': fresh(7), '4': running('review') })))).toEqual([1, 2, 3]);
    const two = planned(wave({}, { campaigns: [{ repo: 'a', issues: { '1': build(9, undefined) } }, { repo: 'b', issues: { '2': build(8, undefined) } }] }));
    expect(nums(two).sort()).toEqual([1, 2]);
  });
});

describe('compute and pacing guards', () => {
  const four = () => Object.fromEntries([1, 2, 3, 4].map((n) => [String(n), build(10 - n, [`src/${n}.ts`])]));
  const starts = (resource: Partial<NonNullable<WaveInput['resource']>>, over: Partial<WaveInput> = {}) => {
    const plan = planned(wave(four(), { resource: { verdict: 'go', batch_size: 4, reasons: [], host: HOST, ...resource }, ...over }));
    return { n: plan.units.length, reason: plan.scale.reason };
  };

  test('memory and load limit the wave without a scaling block', () => {
    expect(starts({}).n).toBe(4);
    expect(starts({ host: { ...HOST, mem_available_mb: 4600 } })).toEqual({ n: 2, reason: '4 to 2: limited by cap (4600 MB available)' });
    expect(starts({ host: { ...HOST, load1: 7.5 } }).n).toBe(1);
  });

  test('full swap adds no worker while memory is short, and changes nothing when there is memory', () => {
    expect(starts({ swap_used_pct: SWAP_FULL_PCT, host: { ...HOST, mem_available_mb: SWAP_TIGHT_MEM_MB - 1 } })).toMatchObject({ n: 1, reason: expect.stringContaining('swap 90% full') });
    expect(starts({ swap_used_pct: 100 }).n).toBe(4);
    expect(starts({ swap_used_pct: SWAP_FULL_PCT - 1 }).n).toBe(4);
  });

  test('a lower ceiling of the caller stays, and a gate that stops still stops', () => {
    expect(starts({}, { ceiling: { workers: 1, reason: 'incident mode' } })).toMatchObject({ n: 1, reason: expect.stringContaining('incident mode') });
    expect(starts({ verdict: 'defer', batch_size: 0 }).n).toBe(0);
    expect(starts({}, { pace: { verdict: 'STOP-NEW', reasons: ['5-hour'], wake_at: NOW + 60 } }).n).toBe(0);
    expect(starts({}, { pace: { verdict: 'THROTTLE', reasons: [], wake_at: null } }).n).toBe(1);
  });
});

const FIXTURES: Array<[string, WaveInput, boolean]> = [
  ['one issue per lot', wave(epic()), false],
  ['batch, idle CI', wave(epic(), { ...ci(0), session: batch() }), false],
  ['batch, deep CI', wave(epic(), { ...ci(9), session: batch() }), false],
  ['batch, pull requests waiting for CI', wave({ ...epic(), '20': awaiting(200), '21': awaiting(201) }, { session: batch() }), true],
  ['unknown paths', wave({ '1': build(9, undefined), '2': build(8, ['src/b.ts']), '3': build(7, undefined) }), false],
  ['drain work first', wave({ '1': { status: 'in-flight', phase: 'review', pr: 10, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true, read_at: 't' } }, '2': build(8, ['src/b.ts']), '3': fresh(7) }), false],
  ['a busy host', wave(epic(), { resource: { verdict: 'degrade', batch_size: 1, reasons: ['busy'], host: { ...HOST, mem_available_mb: 3000 }, swap_used_pct: 95 } }), false],
  ['a scaling block', wave(epic(), { scaling: { floor: 1, cap: 8, mb_per_worker: 1000 } }), false],
  ['two repositories', wave({}, { campaigns: [{ repo: 'a', issues: epic() }, { repo: 'b', issues: { '1': build(9, undefined), '2': build(8, undefined) } }] }), false],
  ['a stop', wave(epic(), { usage: { verdict: 'STOP-WORKERS', workers: 0, reasons: ['spent'], wake_at: NOW + HOUR, hours_to_reset: 1, weekly_fit: null } }), false],
];

describe('the plan stays inside the gates', () => {
  test.each(FIXTURES)('%s: the spawn gate accepts the plan as printed', (_name, raw, asyncCi) => {
    const { input } = tightenWave(raw, asyncCi);
    const plan = planWave(input);
    expect(checkProposal(input, { units: plan.units, actions: plan.actions }, { sizing: PR_SIZING_DEFAULTS })).toMatchObject({ ok: true, violations: [] });
  });

  test.each(FIXTURES)('%s: it has no more room, the same merges and the same chains as without the optimizer', (_name, raw, asyncCi) => {
    const [before, after] = [planWave(raw), planned(raw, asyncCi)];
    expect(after.slots).toBeLessThanOrEqual(before.slots);
    expect(after.testSlots).toBeLessThanOrEqual(before.testSlots);
    expect(after.actions).toEqual(before.actions);
    const chains = new Map(planWave({ ...raw, session: ORCHESTRATOR_SESSION_DEFAULTS, parallelMax: 99, scaling: null, ceiling: null }).units.map((u) => [u.id, u.chain]));
    for (const u of after.units) if (chains.has(u.id)) expect(u.chain).toEqual(chains.get(u.id)!);
  });

  test('the input is not changed in place', () => {
    const raw = wave(epic(), { ...ci(1), session: batch() });
    const copy = structuredClone(raw);
    tightenWave(raw, false);
    expect(raw).toEqual(copy);
  });
});

describe('explainWave', () => {
  const budget = { ...DEFAULT_USAGE_BUDGET, weekly: { ...DEFAULT_USAGE_BUDGET.weekly, target_at_reset: 95, no_new_starts_at: 95, stop_campaign_at: 95 } };
  const explain = (raw: WaveInput, over: Partial<ExplainInput> = {}, asyncCi = false) => {
    const { input, basis } = tightenWave(raw, asyncCi);
    return explainWave({ input, basis, plan: planWave(input), session: { account: 'north', host: 'desk' }, accounts: [], history: [], budget, configuredCap: null, now: NOW, ...over });
  };
  const lanes = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), build(9 - (i % 9), [`src/${i + 1}.ts`])]));
  const reading = (account: string, used_percentage: number, over: object = {}) => ({ account, used_percentage, observed_at: NOW - HOUR, resets_at: NOW + 48 * HOUR, ...over });
  const spent: Partial<WaveInput> = { usage: { verdict: 'PACE-WAIT', workers: 0, reasons: ['0 workers fit'], wake_at: NOW + 5 * HOUR, hours_to_reset: 60, weekly_fit: 0 } };

  test('says why each lot was chosen, how many run and why the lots have this size', () => {
    const issues = { ...epic(), '30': build(7, ['docs/x.md']), '31': build(6, undefined) };
    const r = explain(wave(issues, { ...ci(1), session: batch(), campaigns: [{ repo: 'acme/widgets', issues, userQueueOrder: [1] }] }));
    expect(r.lots[0]).toEqual({ id: 'acme/widgets#30', members: [30], step: 'implement', why: 'already started, next step implement; shares no path with a running unit' });
    expect(r.lots[1]).toMatchObject({ id: 'acme/widgets#1', members: [1, 2, 3], why: 'priority 90 (gain 9, effort 1); put first by the owner; 3 related issues in one pull request' });
    expect(r.lot_size).toEqual({ max_issues: 3, reason: '1 CI jobs queued, 0 runners idle: 2 to 6 issues allowed' });
    expect(r.waiting['unknown-paths']).toBe(1);
    expect(r.parallelism).toMatchObject({ running: 0, starting: r.lots.length });
    expect(r.parallelism.reason).toContain('limited by');
    expect(r.session).toEqual({ account: 'north', host: 'desk' });
  });

  test('the lots that found no room go to the allowed account whose budget resets first', () => {
    const r = explain(wave(lanes(6), { ...spent }), { accounts: ['north', 'south', 'east'], history: [reading('south', 10), reading('east', 10, { resets_at: NOW + 24 * HOUR })] });
    expect(r.lots).toEqual([]);
    expect(r.other_accounts.map((a) => a.account)).toEqual(['east', 'south']);
    expect(r.other_accounts[0].lots).toEqual(['acme/widgets#1', 'acme/widgets#2', 'acme/widgets#3', 'acme/widgets#4']);
    expect(r.other_accounts[1].lots).toEqual([]);
  });

  test('what another account gets shares nothing with this session or the other lots', () => {
    const issues = { '1': build(9, ['src/a.ts']), '2': build(8, ['src/a.ts']), '3': build(7, ['src/b.ts']), '4': build(6, undefined) };
    const r = explain(wave(issues, { usage: { verdict: 'GO', workers: 1, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: 1 } }), { accounts: ['north', 'south'], history: [reading('south', 5)] });
    expect(r.lots.map((l) => l.id)).toEqual(['acme/widgets#1']);
    expect(r.other_accounts[0].lots).toEqual(['acme/widgets#3']);
  });

  test('the host, the repository cap and the CI queue limit the accounts together', () => {
    const accounts = { accounts: ['south'], history: [reading('south', 5)] };
    expect(explain(wave(lanes(6), { ...spent, resource: { verdict: 'go', batch_size: 4, reasons: [], host: { ...HOST, mem_available_mb: 3600 } } }), accounts).other_accounts[0].lots).toHaveLength(1);
    expect(explain(wave(lanes(6)), accounts).other_accounts[0].lots).toEqual([]);
    expect(explain(wave(lanes(6), { ...spent, resource: { verdict: 'defer', batch_size: 0, reasons: [], host: HOST } }), accounts).other_accounts[0].lots).toEqual([]);
  });

  test('a cap that is this account\'s own usage does not bind another account', () => {
    const catchup: Partial<WaveInput> = { parallelMax: 2, usage: { verdict: 'GO', workers: 2, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: 2 } };
    const args = { accounts: ['south'], history: [reading('south', 5)] };
    expect(explain(wave(lanes(6), catchup), args).other_accounts[0].lots).toEqual([]);
    const other = explain(wave(lanes(6), catchup), { ...args, configuredCap: 3 }).other_accounts[0];
    expect(other).toMatchObject({ workers: 3, lots: ['acme/widgets#3', 'acme/widgets#4'] });
    expect(other.reason).toContain('5-hour window is not known');
  });

  test('the CI queue binds the accounts together, by its reading and not by what this account can spend', () => {
    const accounts = { accounts: ['south'], history: [reading('south', 5)] };
    const share = (queued_jobs: number) => explain(wave(lanes(8), { usage: { ...ci(0).usage, workers: 1, fit: 1, ci: { queued_jobs, idle_runners: 0, queue_allowance: 1 } } }), accounts).other_accounts[0].lots.length;
    expect([share(1), share(3), share(50)]).toEqual([3, 1, 0]);

    // More accounts share the same total: the queue is not subtracted again from a larger one.
    const usage = { ...ci(0).usage, workers: 1, fit: 1, ci: { queued_jobs: 3, idle_runners: 0, queue_allowance: 1 } };
    const names = ['south', 'east', 'west'];
    const many = explain(wave(lanes(8), { usage, resource: { verdict: 'go', batch_size: 20, reasons: [] } }), { accounts: names, history: names.map((a) => reading(a, 5)), configuredCap: 4 });
    expect(many.other_accounts.flatMap((a) => a.lots)).toHaveLength(1);
  });

  test('the heavy steps this session starts leave another account that much less room for tests', () => {
    const over: Partial<WaveInput> = { usage: { verdict: 'GO', workers: 1, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: 1 }, resource: { verdict: 'go', batch_size: 2, reasons: [], host: HOST } };
    const r = explain(wave(lanes(6), over), { accounts: ['south'], history: [reading('south', 5)] });
    expect([r.lots.length, r.other_accounts[0].lots.length]).toEqual([1, 1]);
  });

  test('a lot of several issues is one worker in the room left for another account', () => {
    const issues = { ...epic(), ...Object.fromEntries([21, 22, 23, 24].map((n) => [String(n), fresh(5, { touch_paths: [`lib/${n}.ts`] })])) };
    const usage = { ...ci(9).usage, workers: 1, fit: 1, ci: null };
    const r = explain(wave(issues, { usage, session: batch() }), { accounts: ['south'], history: [reading('south', 5)] });
    expect(r.lots.map((l) => l.members.length)).toEqual([6]);
    expect(r.other_accounts[0].lots).toHaveLength(3);
  });

  test('a running unit is counted as running, not as waiting', () => {
    const r = explain(wave({ '1': running('implement', { touch_paths: ['src/z.ts'] }), ...{ '2': build(9, ['src/a.ts']) } }));
    expect(r.parallelism).toMatchObject({ running: 1, starting: 1 });
    expect(r.waiting).toEqual({});
  });

  test('the rest of a lot counts as waiting behind a pull request it is not in, and not as a part of a unit at work', () => {
    const group = { group_id: 'grp-1', group_lead: 1, group_members: [1, 2, 3] };
    const lot = (lead: QueueIssue, rest: QueueIssue = {}) => ({ '1': { ...lead, ...group }, '2': build(9, ['src/b.ts'], { ...group, ...rest }), '3': build(8, ['src/c.ts'], { ...group, ...rest }) });
    expect(explain(wave(lot(awaiting(40)))).waiting).toEqual({ 'awaiting-ci': 1, grouped: 2 });
    expect(explain(wave(lot(running('implement', { touch_paths: ['src/a.ts'] })))).waiting).toEqual({});
    expect(explain(wave(lot(build(9, ['src/a.ts'])), { session: batch() })).waiting).toEqual({});
  });

  test('units the proposal left out are counted and named in the reason', () => {
    const raw = wave(lanes(3));
    const all = planned(raw).units;
    const r = explain(raw, { units: all.slice(0, 1) });
    expect(r.parallelism).toMatchObject({ starting: 1, reason: expect.stringMatching(/; the proposal left out 2$/) });
    expect(r.waiting).toEqual({ skipped: 2 });
  });

  test.each([
    ['no reading', []],
    ['an old reading', [reading('south', 5, { observed_at: NOW - ACCOUNT_READING_MAX_AGE_SECONDS - 1 })]],
    ['a window that has reset since', [reading('south', 5, { resets_at: NOW - 1 })]],
    ['a spent budget', [reading('south', 95)]],
    ['a reading of an account the boundary does not list', [reading('west', 5)]],
  ])('%s gives another account nothing', (_name, history) => {
    const r = explain(wave(lanes(6), spent), { accounts: ['north', 'south'], history });
    expect(r.other_accounts).toHaveLength(1);
    expect(r.other_accounts[0]).toMatchObject({ account: 'south', workers: 0, lots: [] });
    expect(r.other_accounts[0].reason).not.toBe('');
  });

  test('recompute is the first reset or wake time ahead, whichever budget it belongs to', () => {
    const at = (h: number) => new Date((NOW + h * HOUR) * 1000).toISOString();
    expect(explain(wave(lanes(1))).recompute).toBeNull();
    expect(explain(wave(lanes(1), spent)).recompute).toEqual({ at: at(5), reason: 'the usage gate opens again' });
    const args = { accounts: ['south'], history: [reading('north', 5, { resets_at: NOW + 4 * HOUR }), reading('south', 5, { resets_at: NOW + 2 * HOUR })] };
    expect(explain(wave(lanes(1), spent), args).recompute).toEqual({ at: at(2), reason: 'the weekly budget of south resets' });
    expect(explain(wave(lanes(1), spent), { ...args, accounts: [] }).recompute).toEqual({ at: at(4), reason: 'the weekly budget of this account resets' });
  });

  test('recompute knows the pace gate, the forge API and the usage window', () => {
    const at = (h: number) => new Date((NOW + h * HOUR) * 1000).toISOString();
    const of = (over: Partial<WaveInput>) => explain(wave(lanes(1), over)).recompute;
    expect(of({ pace: { verdict: 'STOP-NEW', reasons: [], wake_at: NOW + 3 * HOUR } })).toEqual({ at: at(3), reason: 'the pace gate opens again' });
    expect(of({ usage: { verdict: 'GO', workers: 4, reasons: [], wake_at: null, hours_to_reset: 1.5, weekly_fit: null } })).toEqual({ at: at(1.5), reason: 'the usage window resets' });
    const forge = (verdict: 'ok' | 'back-off') => of({ ghBudget: { verdict, reset: NOW + HOUR } as WaveInput['ghBudget'] });
    expect(forge('back-off')).toEqual({ at: at(1), reason: 'the forge API budget resets' });
    expect(forge('ok')).toBeNull();
  });

  test('allowedAccounts keeps the labels every boundary lists', () => {
    const boundary = (...ai_accounts: string[]) => ({ boundary: { ai_accounts } });
    expect(allowedAccounts([{}])).toEqual([]);
    expect(allowedAccounts([boundary('north', 'south'), boundary('south', 'east')])).toEqual(['south']);
  });
});
