import { describe, expect, test } from 'bun:test';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { planWave, type WaveInput } from './pareto-order.ts';
import { PR_SIZING_DEFAULTS, type PrSizing } from './pr-sizing.ts';
import { disjointParts, nextRepo } from './wave-share.ts';

const p = { gain: 8, effort: 5, priority: 48 };
const ready = (extra: QueueIssue = {}): QueueIssue => ({ status: 'ready', pareto: p, ...extra });
const live = (extra: QueueIssue = {}): QueueIssue => ({ status: 'in-flight', phase: 'implement', pareto: p, dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: 't' }, ...extra }) as QueueIssue;
const awaitingCi = (pr: number): QueueIssue => ({
  status: 'in-flight', phase: 'review', pr, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 't' },
  ci_watch: { pr, head: 'sha', state: 'awaiting-ci', awaiting_since: 't', settled_at: null },
});
const many = (from: number, count: number, extra: QueueIssue = {}): Record<string, QueueIssue> => Object.fromEntries(Array.from({ length: count }, (_, i) => [String(from + i), ready(extra)]));
const scaling = { floor: 1, cap: 12, mb_per_worker: 1000 };
type Campaign = WaveInput['campaigns'][number];
const plan = (campaigns: Campaign[], parallelMax: number, extra: Partial<WaveInput> = {}) => planWave({ campaigns, parallelMax, ...extra });
const perRepo = (units: Array<{ repo: string }>) => units.reduce<Record<string, number>>((n, u) => ({ ...n, [u.repo]: (n[u.repo] ?? 0) + 1 }), {});

describe('nextRepo', () => {
  const share = (repo: string, over: object = {}) => ({ repo, running: 0, wants: 1, drain: false, lastServed: 0, ...over });
  test.each([
    ['no repo', [], null],
    ['one with nothing running goes before one with more work', [share('a', { running: 1, wants: 50 }), share('b')], 'b'],
    ['of two with nothing running, the one served longest ago', [share('a', { lastServed: 20 }), share('b', { lastServed: 10 })], 'b'],
    ['never served counts as longest ago', [share('a', { lastServed: 20 }), share('b')], 'b'],
    ['then the one with a pull request to finish', [share('a'), share('b', { drain: true })], 'b'],
    ['then flag order', [share('a'), share('b')], 'a'],
    ['all running: the most work per worker', [share('a', { running: 1, wants: 3 }), share('b', { running: 1, wants: 9 })], 'b'],
  ])('%s', (_, shares, want) => {
    expect(nextRepo(shares as never)).toBe(want as never);
  });
});

describe('planWave shares slots between repos', () => {
  test('each repo with work gets a slot, then slots follow the work', () => {
    const out = plan([{ repo: 'a', issues: many(1, 9) }, { repo: 'b', issues: many(1, 1) }, { repo: 'c', issues: many(1, 3) }], 6);
    expect(perRepo(out.units)).toEqual({ a: 4, b: 1, c: 1 });
  });

  test('a repo that wants fewer slots than its share leaves the rest to the others', () => {
    const out = plan([{ repo: 'a', issues: many(1, 1) }, { repo: 'b', issues: many(1, 9) }], 6);
    expect(perRepo(out.units)).toEqual({ a: 1, b: 5 });
  });

  test('running workers count as the repo share', () => {
    const out = plan([{ repo: 'a', issues: { ...many(1, 5), '90': live(), '91': live() } }, { repo: 'b', issues: many(1, 5) }], 4);
    expect(perRepo(out.units)).toEqual({ b: 2 });
  });

  test('with fewer slots than repos, every repo is served within as many waves as there are repos', () => {
    const lastServed: Record<string, number> = {};
    const order: string[] = [];
    for (let wave = 1; wave <= 6; wave++) {
      const out = plan(['a', 'b', 'c'].map((repo) => ({ repo, issues: many(1, 4), ...(lastServed[repo] ? { lastServed: lastServed[repo] } : {}) })), 1);
      lastServed[out.units[0].repo] = wave;
      order.push(out.units[0].repo);
    }
    expect(order).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
  });

  test('a repo whose units are all held does not use up a turn', () => {
    const full = { status: 'blocked', pr: 80, notes: 'another lane: codex' } as QueueIssue;
    const out = plan([{ repo: 'a', openPrCap: 1, issues: { '80': full, ...many(1, 3) } }, { repo: 'b', issues: many(1, 3) }], 2);
    expect(perRepo(out.units)).toEqual({ b: 2 });
    expect(out.held.filter((h) => h.reason === 'open-pr-cap').map((h) => h.id)).toEqual(['a#1', 'a#2', 'a#3']);
  });

  test('one repo keeps its order: units first, then what found no slot', () => {
    const out = plan([{ repo: 'a', issues: many(1, 5) }], 2);
    expect(out.units.map((u) => u.issue)).toEqual([1, 2]);
    expect(out.held.map((h) => [h.issue, h.reason])).toEqual([[3, 'no-slot'], [4, 'no-slot'], [5, 'no-slot']]);
  });
});

describe('planWave holds new issues at the open pull request cap', () => {
  const pr = (n: number): QueueIssue => ({ status: 'in-flight', phase: 'review', pr: n, pareto: p, route: {}, notes: 'another lane: codex' }) as QueueIssue;

  test('open pull requests, live workers without one and units of this wave all count', () => {
    const out = plan([{ repo: 'a', openPrCap: 4, issues: { '80': pr(80), '90': live(), ...many(1, 4) } }], 9);
    expect(out.units.map((u) => u.issue)).toEqual([1, 2]);
    expect(out.held.filter((h) => h.reason === 'open-pr-cap')).toEqual([3, 4].map((issue) => ({ id: `a#${issue}`, issue, reason: 'open-pr-cap', detail: ['4 of 4 pull requests open or on the way'] })));
  });

  test('issues of one pull request count once, and a finished one does not count', () => {
    const issues = { '80': pr(80), '81': pr(80), '82': { ...pr(82), status: 'merged' } as QueueIssue, ...many(1, 2) };
    expect(plan([{ repo: 'a', openPrCap: 2, issues }], 9).units.map((u) => u.issue)).toEqual([1]);
  });

  test('a P0 issue and started work go on, and other repos use the slots', () => {
    const issues = { '80': pr(80), '1': ready(), '2': ready({ labels: ['priority:P0'] }), '3': ready({ phase: 'plan' }) };
    const out = plan([{ repo: 'a', openPrCap: 1, issues }, { repo: 'b', openPrCap: 1, issues: many(1, 1) }], 9);
    expect(out.units.map((u) => u.id).sort()).toEqual(['a#2', 'a#3', 'b#1']);
  });

  test('held issues are not work that can start', () => {
    const out = plan([{ repo: 'a', openPrCap: 2, issues: many(1, 9) }], 4);
    expect(out.scale).toMatchObject({ target: 2, limited_by: 'ready' });
  });

  test('#3403 openAgentPrs counts other lanes open PRs whose queue entries have pr: null, while keeping P0 and existing-PR drain exempt', () => {
    const otherLane = { status: 'blocked', pr: null, notes: 'another lane: in-progress:codex' } as QueueIssue;
    const ownPr: QueueIssue = { status: 'ready', phase: 'review', pr: 101, pareto: p, route: {}, pr_facts: { state: 'open', verdict: null, mergeable: true, read_at: '2026-12-28T00:00:00Z', draft: false } };
    const issues = {
      '10': ownPr,
      '11': otherLane,
      '12': otherLane,
      '13': otherLane,
      '14': otherLane,
      '15': otherLane,
      '1': ready(),
      '2': ready({ labels: ['priority:P0'] }),
    };
    const out = plan([{ repo: 'a', openPrCap: 6, openAgentPrs: [101, 102, 103, 201, 202, 203, 204, 205], issues }], 9);
    expect(out.units.map((u) => [u.issue, u.kind])).toEqual([[10, 'drain'], [2, 'new']]);
    // Without the P0 unit taking a slot, the held count equals the exact openAgentPrs count (8 of 6).
    const noP0 = plan([{ repo: 'a', openPrCap: 6, openAgentPrs: [101, 102, 103, 201, 202, 203, 204, 205], issues: { '11': otherLane, '1': ready() } }], 9);
    expect(noP0.units).toEqual([]);
    expect(noP0.rest).toBe('wait-foreign');
    expect(noP0.held.filter((h) => h.reason === 'open-pr-cap')).toEqual([
      { id: 'a#1', issue: 1, reason: 'open-pr-cap', detail: ['8 of 6 pull requests open or on the way'] },
    ]);
  });

  test('#3403 with openAgentPrs present, newly linked PRs without pr_facts still count while synced non-agent PRs do not', () => {
    const syncedNonAgent: QueueIssue = { status: 'blocked', pr: 50, notes: 'awaiting-user', pr_facts: { state: 'open', verdict: null, mergeable: true, read_at: '2026-12-28T00:00:00Z' } };
    const unsyncedNewPr: QueueIssue = { status: 'in-flight', phase: 'review', pr: 200, notes: 'awaiting-user' };
    // Synced non-agent PR #50 is absent from openAgentPrs -> does not count; unsynced PR #200 (no pr_facts) counts -> 1 open, room for 1 new.
    const out = plan([{ repo: 'a', openPrCap: 2, openAgentPrs: [], issues: { '5': syncedNonAgent, '6': unsyncedNewPr, ...many(1, 2) } }], 9);
    expect(out.units.map((u) => u.issue)).toEqual([1]);
    expect(out.held.filter((h) => h.reason === 'open-pr-cap')).toEqual([
      { id: 'a#2', issue: 2, reason: 'open-pr-cap', detail: ['2 of 2 pull requests open or on the way'] },
    ]);
  });
});

describe('disjointParts', () => {
  const at = (...paths: string[]): QueueIssue => ready({ touch_paths: paths });
  test.each([
    ['separate folders', { '3': at('src/a/x.ts'), '4': at('src/b/y.ts') }, {}, [[3], [4]]],
    ['a chain of overlaps is one part', { '3': at('src/a/x.ts'), '4': at('src/b/y.ts'), '5': at('src/a/x.ts', 'src/b/y.ts') }, {}, [[3, 4, 5]]],
    ['unknown paths stay with the first part', { '3': at('src/a/x.ts'), '4': at('src/b/y.ts'), '5': ready(), '2': at('src/**') }, {}, [[2, 3, 5], [4]]],
    ['a config default is not known', { '3': at('src/a/x.ts'), '4': at('src/b/y.ts') }, { defaultTouchPaths: ['src/b/y.ts'] }, [[3, 4]]],
    ['two issues that match hot files', { '3': at('src/a/hot.ts'), '4': at('src/b/hot.ts') }, { hotFiles: ['src/a/hot.ts', 'src/b/hot.ts'] }, [[3, 4]]],
    ['two migrations', { '3': { ...at('src/a/x.ts'), migration_slot: true }, '4': { ...at('src/b/y.ts'), migration_slot: true } }, {}, [[3, 4]]],
    ['the part of a started issue comes first', { '3': at('src/a/x.ts'), '4': at('src/b/y.ts'), '5': at('src/b/y.ts'), '6': ready() }, { begun: [5] }, [[4, 5, 6], [3]]],
    ['a started issue with unknown paths keeps everything together', { '3': ready(), '4': at('src/a/x.ts'), '5': at('src/b/y.ts') }, { begun: [3] }, [[3, 4, 5]]],
  ])('%s', (_, issues, opts, want) => {
    expect(disjointParts(issues as Record<string, QueueIssue>, Object.keys(issues).map(Number), opts)).toEqual(want);
  });
});

describe('several workers in one milestone', () => {
  const at = (dir: string, extra: QueueIssue = {}): QueueIssue => ready({ touch_paths: [`src/${dir}/x.ts`], ...extra });
  const milestone = (issues: number[]): Record<string, Initiative> => ({ ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues, status: 'pending' }] } });
  const wave = (issues: Record<string, QueueIssue>, members: number[], parallelMax: number, extra: Partial<WaveInput> = {}, over: Partial<Campaign> = {}) =>
    plan([{ repo: 'r', issues, initiatives: milestone(members), ...over }], parallelMax, { scaling: { ...scaling }, ...extra });
  const shape = (out: ReturnType<typeof wave>) => out.units.map((u) => u.members ?? [u.issue]);
  const three = () => ({ '3': at('a'), '4': at('b'), '5': at('a') });

  test('free slots go to parts that do not touch each other', () => {
    const out = wave(three(), [3, 4, 5], 4);
    expect(shape(out)).toEqual([[3, 5], [4]]);
    expect(out.held).toEqual([{ id: 'r#5', issue: 5, reason: 'grouped', detail: ['r#3'] }]);
    expect(out.scale).toMatchObject({ target: 2, limited_by: 'ready' });
  });

  test('without a scaling block the milestone stays one unit', () => {
    expect(shape(wave(three(), [3, 4, 5], 4, { scaling: null }))).toEqual([[3, 4, 5]]);
  });

  test('a campaign that groups by topic keeps its milestones whole', () => {
    const issues = { '3': at('a'), '4': at('b'), '5': at('c') };
    const sizing: PrSizing = { ...PR_SIZING_DEFAULTS, topic_issues: 4 };
    expect(shape(wave(issues, [3, 4, 5], 4, {}, { topicIssues: 4 }))).toEqual([[3, 4, 5]]);
    expect(shape(wave(issues, [3, 4, 5], 4, { sizing }))).toEqual([[3, 4, 5]]);
    expect(shape(wave(issues, [3, 4, 5], 4, { sizing }, { topicIssues: null }))).toEqual([[3], [4], [5]]);
  });

  test('no other unit loses its slot, and only as many parts are cut off as slots are free', () => {
    const issues = { ...three(), '6': at('c'), '9': at('z') };
    expect(shape(wave(issues, [3, 4, 5, 6], 2)).sort()).toEqual([[3, 4, 5, 6], [9]]);
    expect(shape(wave(issues, [3, 4, 5, 6], 3)).sort()).toEqual([[3, 5, 6], [4], [9]]);
  });

  test('the open pull request cap bounds the parts', () => {
    expect(shape(wave(three(), [3, 4, 5], 4, {}, { openPrCap: 1 }))).toEqual([[3, 4, 5]]);
  });

  test('milestones of one repo share its room under the open pull request cap', () => {
    const issues = { '3': at('a'), '4': at('b'), '5': at('c'), '6': at('d') };
    const initiatives = { ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [3, 4], status: 'pending' }, { id: 'M2', issues: [5, 6], status: 'pending' }] } } as Record<string, Initiative>;
    const out = plan([{ repo: 'r', issues, initiatives, openPrCap: 3 }], 8, { scaling: { ...scaling } });
    expect(shape(out).sort()).toEqual([[3], [4], [5, 6]]);
    expect(out.held.map((h) => h.reason)).toEqual(['grouped']);
  });

  test('a part ranks right behind its milestone: what waited for the whole milestone still waits for the part', () => {
    const issues = { '3': at('a'), '4': at('b', { migration_slot: true }), '9': at('z', { migration_slot: true, pareto: { gain: 2, effort: 9, priority: 4 } }) };
    const out = wave(issues, [3, 4], 4);
    expect(shape(out)).toEqual([[3], [4]]);
    expect(out.held).toEqual([{ id: 'r#9', issue: 9, reason: 'migration-slot', detail: ['r#4'] }]);
  });

  test('a part keeps the members the milestone unit had, and one on another route waits for them', () => {
    const issues = { '3': at('a'), '4': at('b', { route: { needs_design: true } }), '5': at('b') };
    expect(shape(wave(issues, [3, 4, 5], 1))).toEqual([[3, 5]]);
    const out = wave(issues, [3, 4, 5], 4);
    expect(shape(out)).toEqual([[3], [5]]);
    expect(out.held).toEqual([{ id: 'r#4', issue: 4, reason: 'milestone-mismatch', detail: ['r#5'] }]);
  });

  test('beside a started issue whose paths are not known, new issues wait', () => {
    const out = wave({ '3': ready({ phase: 'plan' }), '4': at('a'), '5': at('b') }, [3, 4, 5], 4);
    expect(shape(out)).toEqual([[3]]);
    expect(out.held.map((h) => [h.issue, h.reason])).toEqual([[4, 'milestone-mismatch'], [5, 'milestone-mismatch']]);
  });

  test('a plan_mode skip part starts with its light plan step, so it needs no test slot', () => {
    const skip = { route: { plan_mode: 'skip' } } as QueueIssue;
    const issues = { '3': at('a', skip), '4': at('b', skip) };
    const gate = { pace: { verdict: 'ok', reasons: [] }, usage: { verdict: 'GO', workers: 4, wake_at: null, reasons: [] }, resource: { verdict: 'degrade', batch_size: 1, reasons: [] } } as never;
    expect(shape(wave(issues, [3, 4], 4, gate))).toEqual([[3], [4]]);
  });

  test('a member on another route gets its own worker when it touches nothing of the rest', () => {
    const issues = { '3': at('a'), '4': at('b', { route: { needs_design: true } }), '5': at('a', { route: { needs_design: true } }) };
    const out = wave(issues, [3, 4, 5], 4);
    expect(shape(out)).toEqual([[3], [4]]);
    expect(out.held).toEqual([{ id: 'r#5', issue: 5, reason: 'milestone-mismatch', detail: ['r#3'] }]);
  });

  test('parts planned apart stay apart, and a planned group stays a group', () => {
    const begun = { phase: 'plan' as const };
    const group = { group_id: 'grp-3', group_lead: 3, group_members: [3, 5] };
    const issues = { '3': at('a', { ...begun, ...group }), '4': at('b', begun), '5': at('a', { ...begun, ...group }) } as Record<string, QueueIssue>;
    expect(shape(wave(issues, [3, 4, 5], 1))).toEqual([[3, 5]]);
    expect(shape(wave(issues, [3, 4, 5], 4))).toEqual([[3, 5], [4]]);
  });

  test('beside a started part, a new issue waits when it touches it and starts when it does not', () => {
    const issues = { '3': at('a', { phase: 'plan' }), '4': at('b'), '5': at('a') };
    const out = wave(issues, [3, 4, 5], 4);
    expect(shape(out)).toEqual([[3], [4]]);
    expect(out.held).toEqual([{ id: 'r#5', issue: 5, reason: 'milestone-mismatch', detail: ['r#3'] }]);
  });

  test('in milestone mode no issue ends up in two units', () => {
    const sizing: PrSizing = { ...PR_SIZING_DEFAULTS, mode: 'milestone', consumer_gate_ready: true, ac_tag_pattern: 'x' };
    const kin = { ac_count: 2, size: 'size:s', epic_parent: 10 } as QueueIssue;
    const issues = { '3': at('a', kin), '4': at('b', { ...kin, route: { needs_design: true } }), '8': at('a', kin) };
    const out = wave(issues, [3, 4], 4, { sizing });
    const all = shape(out).flat();
    expect(all).toEqual([...new Set(all)]);
    expect(shape(out)).toContainEqual([3, 8]);
  });

  test('the same input gives the same plan', () => {
    expect(wave(three(), [3, 4, 5], 4)).toEqual(wave(three(), [3, 4, 5], 4));
  });
});

describe('what a lane does when nothing can start', () => {
  const rest = (issues: Record<string, QueueIssue>, over: Partial<Campaign> = {}) => plan([{ repo: 'r', issues, ...over }], 4).rest;
  test.each([
    ['nothing left', { '1': { status: 'merged' } }, 'empty'],
    ['no issue at all', {}, 'empty'],
    ['another lane holds the last issue', { '1': ready({ notes: 'another lane: codex' }) }, 'wait-foreign'],
    ['a blocked issue of another session', { '1': { status: 'blocked', notes: 'another session: sess_x' }, '2': { status: 'blocked', notes: 'awaiting-user' } }, 'wait-foreign'],
    ['only an owner decision is left', { '1': { status: 'blocked', notes: 'awaiting-user' } }, 'parked'],
    ['a unit can start', { '1': ready(), '2': ready({ notes: 'another lane: codex' }) }, undefined],
    ['a worker is still running', { '1': live() }, undefined],
    ['only pull requests waiting for CI are left', { '1': awaitingCi(10) }, 'wait-ci'],
    ['CI outranks an owner wait and another lane', { '1': awaitingCi(10), '2': { status: 'blocked', notes: 'awaiting-user' }, '3': ready({ notes: 'another lane: codex' }) }, 'wait-ci'],
    ['a pull request waits for CI and an issue can start', { '1': awaitingCi(10), '2': ready() }, undefined],
  ] as Array<[string, Record<string, QueueIssue>, string | undefined]>)('%s', (_, issues, want) => {
    expect(rest(issues)).toBe(want as never);
  });

  test('a full open-PR cap of pull requests waiting for CI is a CI wait, not an end', () => {
    const out = plan([{ repo: 'r', openPrCap: 1, issues: { '1': awaitingCi(10), '2': ready() } }], 4);
    expect(out.held.map((h) => h.reason).sort()).toEqual(['awaiting-ci', 'open-pr-cap']);
    expect(out.rest).toBe('wait-ci');
  });

  test('a pull request waiting for CI takes no slot, and a red one is fixed before a new issue starts', () => {
    const waiting = plan([{ repo: 'r', issues: { '1': awaitingCi(10), '2': ready() } }], 1);
    expect(waiting.units.map((u) => u.issue)).toEqual([2]);
    const red = plan([{ repo: 'r', issues: { '1': { ...awaitingCi(10), ci_watch: { ...awaitingCi(10).ci_watch!, state: 'needs-fix' } }, '2': ready() } }], 1);
    expect(red.units.map((u) => [u.issue, u.step])).toEqual([[1, 'ci-fix']]);
  });

  test('an issue a session on this campaign claimed is foreign work', () => {
    expect(rest({ '1': ready() }, { peerClaims: { '1': 'sess_peer' } })).toBe('wait-foreign');
  });

  test('a pause or a wave with no slot says nothing about what is left', () => {
    const pace = { verdict: 'STOP-NEW', reasons: [] } as never;
    expect(plan([{ repo: 'r', issues: {} }], 4, { pace }).rest).toBeUndefined();
  });

  test('when another lane holds the best milestone, the next free one is planned', () => {
    const theirs = { notes: 'another lane: codex' };
    const initiatives = { ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'in-flight' }, { id: 'M2', issues: [3, 4], status: 'pending' }] } } as Record<string, Initiative>;
    const out = plan([{ repo: 'r', issues: { '1': ready(theirs), '2': ready(theirs), '3': ready(), '4': ready() }, initiatives }], 1);
    expect(out.units.map((u) => u.members)).toEqual([[3, 4]]);
    expect(out.rest).toBeUndefined();
  });
});
