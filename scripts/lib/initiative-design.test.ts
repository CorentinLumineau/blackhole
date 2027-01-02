import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runGroupCheck } from '../group-check.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { makeTempDir } from './fs.ts';
import { applyExtension, applyInitiative, candidatesOf, designExtension, designInitiative, milestoneBudget, topicOf, withoutEndedDrainClaims, type DesignedMilestone } from './initiative-design.ts';
import { parseAcCount } from './forge-sync.ts';
import { PR_SIZING_DEFAULTS, sizingForInitiative } from './pr-sizing.ts';
import { validateStateWrite } from './state-write-guard.ts';
import { domainsOf, unitLoc } from './unit-size.ts';

const sizing = PR_SIZING_DEFAULTS;
type Issues = Record<string, QueueIssue>;
const entry = (over: Record<string, unknown> = {}): QueueIssue => ({ status: 'ready', ac_count: 2, size: 'xs', ...over }) as QueueIssue;
const queue = (spec: Record<number, Record<string, unknown>>): Issues => Object.fromEntries(Object.entries(spec).map(([n, over]) => [n, entry(over)]));
const ids = (p: ReturnType<typeof designInitiative>): number[][] => p.milestones.map((m) => m.issues);
const topic = (extra: Record<string, unknown> = {}) => ({ labels: ['app:web', 'kind/bug'], touch_paths: ['web/list.tsx'], ...extra });

describe('candidates', () => {
  const reasonOf = (over: Record<string, unknown>): string | undefined =>
    candidatesOf(queue({ 1: over })).excluded.find((e) => e.issue === 1)?.reason;

  test('a free ready entry is a candidate and a non-ready entry is absent', () => {
    const r = candidatesOf(queue({ 1: {}, 2: { status: 'blocked' }, 3: { status: 'merged' } }));
    expect(r).toEqual({ candidates: [1], excluded: [] });
  });
  test.each([
    ['has-initiative', { initiative: 'x', milestone_id: 'M1' }],
    ['has-initiative', { milestone_id: 'M1' }],
    ['has-pr', { pr: 12 }],
    ['claimed', { dispatch: { receipt_id: 'r', role: 'planner', step: 'plan', at: 't' } }],
    ['claimed', { park_kind: 'owner' }],
    ['claimed', { labels: ['in-progress:lane-a'] }],
    ['held', { notes: 'awaiting-user' }],
    ['held', { notes: 'another lane: x' }],
  ])('%s excludes the entry', (reason, over) => {
    expect(reasonOf(over)).toBe(reason);
  });
  test('a configured hold label excludes the entry as held, beside the default park label', () => {
    const issues = queue({ 1: { labels: ['wait'] }, 2: {}, 3: { labels: ['needs-owner'] } });
    const p = designInitiative(issues, sizing, [], [], [], ['wait']);
    expect(p.candidates).toEqual([2]);
    expect(p.excluded).toEqual([{ issue: 1, reason: 'held' }, { issue: 3, reason: 'held' }]);
    expect(candidatesOf(issues).candidates).toEqual([1, 2]);
  });
  test('agent:* routing labels remain design candidates while in-progress:* still excludes as claimed', () => {
    const r = candidatesOf(queue({ 1: { labels: ['agent:lane-a'] }, 2: { labels: ['in-progress:lane-a'] } }));
    expect(r).toEqual({ candidates: [1], excluded: [{ issue: 2, reason: 'claimed' }] });
    const p = designInitiative(queue({ 1: { labels: ['agent:lane-a'] }, 2: { labels: ['in-progress:lane-a'] } }), sizing);
    expect(p.candidates).toEqual([1]);
    expect(ids(p)).toEqual([[1]]);
    expect(p.excluded).toEqual([{ issue: 2, reason: 'claimed' }]);
  });
  test('an unmet dependency on a non-candidate excludes the dependent, transitively', () => {
    const r = candidatesOf(queue({ 1: { depends_on: [9] }, 2: { depends_on: [1] }, 3: {}, 9: { status: 'blocked' } }));
    expect(r.candidates).toEqual([3]);
    expect(r.excluded).toEqual([{ issue: 1, reason: 'unmet-dependency' }, { issue: 2, reason: 'unmet-dependency' }]);
  });
  test('a dependency on a candidate or a done issue does not exclude', () => {
    const r = candidatesOf(queue({ 1: { depends_on: [2, 3] }, 2: {}, 3: { status: 'merged' } }));
    expect(r.candidates).toEqual([1, 2]);
  });
});

describe('topic clustering', () => {
  test('a shared epic_parent lands in one milestone with no touch_paths overlap', () => {
    const p = designInitiative(queue({ 1: { epic_parent: 7, touch_paths: ['a/x.ts'] }, 2: { epic_parent: 7, touch_paths: ['b/y.ts'] } }), sizing);
    expect(ids(p)).toEqual([[1, 2]]);
    expect(p.milestones[0].topic).toBe('epic:7');
  });
  test('issues of one app and kind topic share a milestone when they touch the same surface', () => {
    const p = designInitiative(queue({ 1: topic(), 2: topic({ labels: ['kind/bug', 'app:web'] }) }), sizing);
    expect(ids(p)).toEqual([[1, 2]]);
    expect(topicOf(entry(topic()))).toBe('app:web|kind/bug');
  });
  test('two issues with the same labels and disjoint paths become two milestones', () => {
    const p = designInitiative(queue({ 1: topic(), 2: topic({ touch_paths: ['web/login.tsx'] }) }), sizing);
    expect(ids(p)).toEqual([[1], [2]]);
    expect(p.milestones.map((m) => m.topic)).toEqual(['app:web|kind/bug', 'app:web|kind/bug']);
  });
  test('12 xs issues on one surface become one milestone, with or without a topic', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => i + 1);
    const surface = (over: Record<string, unknown>) => queue(Object.fromEntries(twelve.map((n) => [n, { ac_count: 3, touch_paths: ['web/list.tsx', `web/list/${n % 4}.ts`], ...over }])));
    for (const over of [{ labels: ['app:web', 'kind/bug'] }, {}]) {
      const p = designInitiative(surface(over), sizingForInitiative(sizing, null));
      expect(ids(p)).toEqual([twelve]);
      expect(p.milestones[0].budget).toEqual({ ok: true, findings: [] });
    }
  });
  test('a kind label alone is not a topic, and different topics do not share a milestone', () => {
    expect(topicOf(entry({ labels: ['kind/bug'] }))).toBeNull();
    const p = designInitiative(queue({ 1: { epic_parent: 1 }, 2: { epic_parent: 2 }, 3: { labels: ['kind/bug'] }, 4: { labels: ['kind/bug'] } }), sizing);
    expect(ids(p)).toEqual([[1], [2], [3], [4]]);
  });
  test('topic-less singletons with overlapping paths and one forge milestone join; unrelated ones stay apart', () => {
    const joined = designInitiative(queue({ 1: { touch_paths: ['a/x.ts'], milestone: 'v1' }, 2: { touch_paths: ['a/x.ts'], milestone: 'v1' } }), sizing);
    expect(ids(joined)).toEqual([[1, 2]]);
    const apart = designInitiative(queue({ 1: { touch_paths: ['a/x.ts'] }, 2: { touch_paths: ['b/y.ts'] } }), sizing);
    expect(ids(apart)).toEqual([[1], [2]]);
  });
  test('size m issues of one topic share a milestone; risky ones get one each', () => {
    const m = { epic_parent: 7, size: 'm', touch_paths: ['a/x.ts'] };
    const design = (other: Record<string, unknown>, solo_paths: string[] = [], defaults: string[] = []) =>
      ids(designInitiative(queue({ 1: m, 2: { ...m, ...other } }), { ...sizing, solo_paths }, [], [], defaults)).sort((a, b) => a[0] - b[0]);
    expect(design({})).toEqual([[1, 2]]);
    expect(design({ route: { security_review_required: true } })).toEqual([[1], [2]]);
    expect(design({ touch_paths: ['db/u.ts'] }, ['db/**'])).toEqual([[1], [2]]);
    expect(design({ touch_paths: ['src/**'] }, ['db/**'], ['src/**'])).toEqual([[1], [2]]);
  });
  test('a 7-issue topic splits inside every budget', () => {
    const spec = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [n, { epic_parent: 3, size: 's' }]));
    const p = designInitiative(queue(spec), sizing);
    expect(p.milestones.length).toBeGreaterThanOrEqual(2);
    for (const m of p.milestones) {
      expect(m.issues.length).toBeLessThanOrEqual(sizing.max_issues);
      expect(m.issues.length * 2).toBeLessThanOrEqual(sizing.max_criteria);
      expect(m.issues.length * 80).toBeLessThanOrEqual(sizing.max_loc);
      expect(m.budget.ok).toBe(true);
    }
  });
  test('an issue with no acceptance criteria is a one-issue milestone', () => {
    const p = designInitiative(queue({ 1: { epic_parent: 3 }, 2: { epic_parent: 3, ac_count: 0 } }), sizing);
    expect(ids(p)).toEqual([[1], [2]]);
  });
  test('issues whose criteria are plain bullets under an Acceptance criteria heading group by topic', () => {
    const body = (n: number) => `## Acceptance criteria\n\n- criterion ${n}a\n- criterion ${n}b`;
    const p = designInitiative(queue({ 1: topic({ ac_count: parseAcCount(body(1)) }), 2: topic({ ac_count: parseAcCount(body(2)) }) }), sizing);
    expect(ids(p)).toEqual([[1, 2]]);
    const bare = (n: number) => `## Problem\n\n- observation ${n}a\n- observation ${n}b`;
    const apart = designInitiative(queue({ 1: topic({ ac_count: parseAcCount(bare(1)) }), 2: topic({ ac_count: parseAcCount(bare(2)) }) }), sizing);
    expect(ids(apart)).toEqual([[1], [2]]);
  });
  test('distinct explicit topics never merge in pass 2 even with shared forge milestone, overlapping paths, and dependencies', () => {
    const p = designInitiative(
      queue({
        1: { epic_parent: 1, milestone: 'v1', touch_paths: ['shared/a.ts'] },
        2: { epic_parent: 2, milestone: 'v1', touch_paths: ['shared/a.ts'], depends_on: [1] },
        3: { labels: ['app:web', 'kind/bug'], milestone: 'v1', touch_paths: ['shared/a.ts'] },
        4: { labels: ['app:api', 'kind/feature'], milestone: 'v1', touch_paths: ['shared/a.ts'], depends_on: [3] },
        5: { milestone: 'v1', touch_paths: ['shared/a.ts'] },
      }),
      sizing
    );
    expect(ids(p)).toEqual([[1], [2], [3], [4], [5]]);
    expect(p.milestones.map((m) => m.topic)).toEqual(['epic:1', 'epic:2', 'app:web|kind/bug', 'app:api|kind/feature', null]);
  });
  describe('topic_issues', () => {
    const by = { ...sizing, topic_issues: 4 };
    const design = (spec: Record<number, Record<string, unknown>>, over: Record<string, unknown> = {}) => designInitiative(queue(spec), sizingForInitiative({ ...by, ...over }, null));
    const at = (n: number, extra: Record<string, unknown> = {}) => topic({ touch_paths: [`web/${n}.tsx`], ac_count: 0, ...extra });
    const spread = (count: number, extra: Record<string, unknown> = {}) => Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, at(i + 1, extra)]));

    test('issues of one topic share a milestone without a shared surface or parsed criteria, up to the limit', () => {
      const p = design(spread(6));
      expect(ids(p)).toEqual([[1, 2, 3, 4], [5, 6]]);
      expect(p.milestones.every((m) => m.budget.ok)).toBe(true);
    });
    test('without it they stay apart', () => {
      expect(ids(design(spread(3), { topic_issues: null }))).toEqual([[1], [2], [3]]);
    });
    test('the lines and files budgets still split a topic', () => {
      expect(ids(design(spread(4, { size: undefined })))).toEqual([[1, 2, 3], [4]]);
      const files = (n: number) => ({ touch_paths: Array.from({ length: 7 }, (_, i) => `web/${n}/${i}.ts`) });
      expect(ids(design({ 1: at(1, files(1)), 2: at(2, files(2)) }))).toEqual([[1], [2]]);
    });
    test('an issue without parsed criteria takes room in the criteria budget, one with them only what it has', () => {
      const sizes = (ac_count: number | undefined) => ids(design(spread(20, { size: 'xs', touch_paths: [], ac_count }), { topic_issues: 20 })).map((issues) => issues.length);
      expect(sizes(undefined)).toEqual([12, 8]);
      expect(sizes(0)).toEqual([12, 8]);
      expect(sizes(1)).toEqual([20]);
    });
    test('another app, another kind and an issue without a topic stay apart', () => {
      expect(ids(design({ 1: at(1), 2: at(2, { labels: ['app:api', 'kind/bug'] }), 3: at(3, { labels: ['app:web', 'kind/feature'] }), 4: at(4, { labels: ['kind/bug'] }), 5: at(5, { labels: ['kind/bug'] }) }))).toEqual([[1], [2], [3], [4], [5]]);
    });
    test('a migration, a security review and a solo label keep an issue alone', () => {
      const p = design({ 1: at(1), 2: at(2, { migration_slot: true }), 3: at(3, { route: { security_review_required: true } }), 4: at(4, { labels: ['app:web', 'kind/bug', 'urgent'] }), 5: at(5) }, { solo_labels: ['urgent'] });
      expect(ids(p)).toEqual([[1, 5], [2], [3], [4]]);
    });
    test('a shared surface may still make a larger milestone, which takes no more by topic', () => {
      const shared = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, at(n, { touch_paths: ['web/list.tsx'] })]));
      expect(ids(design({ ...shared, 6: at(6) }))).toEqual([[1, 2, 3, 4, 5], [6]]);
    });
    test('an issue another milestone must deliver first is not joined into a wait on itself', () => {
      const p = design({ 1: at(1), 2: at(2, { labels: ['app:api', 'kind/bug'], depends_on: [1] }), 3: at(3, { depends_on: [2] }) });
      expect(ids(p)).toEqual([[1], [2], [3]]);
      expect(p.cycles).toEqual([]);
    });
    test('a chain of dependencies inside one topic is one milestone, whatever the numbers', () => {
      expect(ids(design({ 1: at(1, { depends_on: [3] }), 2: at(2), 3: at(3, { depends_on: [2] }) }))).toEqual([[1, 2, 3]]);
    });
    test('an issue that can start does not join one that waits on another topic', () => {
      expect(ids(design({ 1: at(1), 2: at(2, { labels: ['app:api', 'kind/bug'] }), 3: at(3, { depends_on: [2] }) }))).toEqual([[1], [2], [3]]);
    });

    const m = (id: string, issues: number[], over: Record<string, unknown> = {}) => ({ id, issues, depends_on: [], pr: null, status: 'pending', ...over }) as never;
    const grow = (spec: Record<number, Record<string, unknown>>, existing: never[], over: Record<string, unknown> = {}) => {
      const p = designExtension('i', queue(spec), sizingForInitiative({ ...by, ...over }, null), existing);
      return { added: p.extended.map((e) => [e.id, e.added]), fresh: p.milestones.map((x) => x.issues) };
    };
    const other = (n: number) => at(n, { labels: ['app:api', 'kind/bug'] });

    test('a member another lane held still fills its milestone, since it may come back', () => {
      const dropped = [1, 2, 3, 4].map((issue) => ({ issue, reason: 'claimed-elsewhere', at: 't' }));
      expect(grow(spread(8), [m('M1', [1, 2, 3, 4], { dropped })])).toEqual({ added: [], fresh: [[5, 6, 7, 8]] });
      const large = spread(4, { size: 'm' });
      expect(grow(large, [m('M1', [1, 2, 3], { dropped })])).toEqual({ added: [], fresh: [[4]] });
      const shared = spread(4, { size: 'm', ac_count: 1, touch_paths: ['web/list.tsx'] });
      expect(grow(shared, [m('M1', [1, 2, 3], { dropped })])).toEqual({ added: [], fresh: [[4]] });
      expect(grow(shared, [m('M1', [1, 2, 3], { dropped })], { topic_issues: null })).toEqual({ added: [['M1', [4]]], fresh: [] });
    });
    test('a dropped issue that is free again takes no room in the milestone that lists it and does not rejoin it', () => {
      const existing = [m('M1', [1, 2], { dropped: [{ issue: 2, reason: 'moved', at: 't' }] })];
      expect(grow(spread(3), existing, { topic_issues: 2 })).toEqual({ added: [['M1', [3]]], fresh: [[2]] });
    });
    test('a join never makes either side wait on a milestone it does not wait on alone', () => {
      const behind = [m('M1', [1], { depends_on: ['M2'] }), m('M2', [2])];
      expect(grow({ 1: at(1), 2: other(2), 3: at(3) }, behind)).toEqual({ added: [], fresh: [[3]] });
      expect(grow({ 1: at(1), 2: other(2), 3: at(3, { depends_on: [2] }) }, [m('M1', [1]), m('M2', [2])])).toEqual({ added: [], fresh: [[3]] });
      expect(grow({ 1: at(1), 2: other(2), 3: at(3, { depends_on: [2] }) }, behind)).toEqual({ added: [['M1', [3]]], fresh: [] });
    });
    test('a topic join that would make a milestone wait on itself through a labelled issue is refused', () => {
      const spec = { 1: at(1, { labels: ['app:web', 'kind/bug', 'urgent'], depends_on: [3] }), 2: at(2, { depends_on: [1] }), 3: at(3) };
      expect(grow(spec, [m('M1', [2])], { topic_issues: 3, solo_labels: ['urgent'] })).toEqual({ added: [], fresh: [[3], [1]] });
    });
    test('a finished parent, a drain every new milestone waits on too and a dependency no milestone lists stop no join', () => {
      const spec = { 1: at(1, { depends_on: [7] }), 2: at(2), 3: other(3), 4: { status: 'merged' }, 7: { status: 'blocked' }, 9: { pr: 90 } };
      const existing = [m('D1', [9], { drain: { prs: [90] } }), m('M3', [3]), m('M4', [4], { status: 'merged', depends_on: ['M3'] }), m('M1', [1], { depends_on: ['D1', 'M4'] })];
      expect(grow(spec, existing)).toEqual({ added: [['M1', [2]]], fresh: [] });
    });
    test('an extension fills a pending milestone of the topic first, never a started one, and a second run adds nothing', () => {
      const existing = [m('M1', [1, 2]), m('M2', [3], { status: 'in-flight' })];
      const p = designExtension('i', queue(spread(7)), sizingForInitiative(by, null), existing);
      expect(p.extended.map((e) => [e.id, e.added])).toEqual([['M1', [4, 5]]]);
      expect(p.milestones.map((x) => x.issues)).toEqual([[6, 7]]);
      const after = applyExtension({ issues: queue(spread(7)), initiatives: { i: { topic: 't', status: 'active', milestones: existing } } } as never, 'i', p);
      const again = designExtension('i', after.issues!, sizingForInitiative(by, null), after.initiatives!.i.milestones);
      expect([again.extended, again.milestones]).toEqual([[], []]);
    });
  });
  test('a high-file-count topic splits inside max_files', () => {
    const filesFor = (tag: string) => Array.from({ length: 5 }, (_, i) => `scripts/topic/${tag}-${i + 1}.ts`);
    const p = designInitiative(
      queue({
        1: { epic_parent: 8, touch_paths: filesFor('a') },
        2: { epic_parent: 8, touch_paths: filesFor('b') },
        3: { epic_parent: 8, touch_paths: filesFor('c') },
      }),
      sizing
    );
    expect(ids(p)).toEqual([[1, 2], [3]]);
    for (const m of p.milestones) {
      expect(m.touch_paths?.length ?? 0).toBeLessThanOrEqual(sizing.max_files);
      expect(m.budget.ok).toBe(true);
    }
  });
  test('a migration_slot issue stays a one-issue milestone inside its topic', () => {
    const p = designInitiative(
      queue({
        1: { epic_parent: 9, touch_paths: ['db/users.ts'] },
        2: { epic_parent: 9, touch_paths: ['db/users.ts', 'db/migrations/001.sql'], migration_slot: true },
        3: { epic_parent: 9, touch_paths: ['db/users.ts'] },
      }),
      sizing
    );
    expect(ids(p)).toEqual([[1, 3], [2]]);
    expect(p.milestones.find((m) => m.issues.includes(2))?.topic).toBe('epic:9');
  });
});

describe('40-ready-issue AC1 group-check fixture', () => {
  const filesFor = (dir: string, count: number): string[] => Array.from({ length: count }, (_, i) => `${dir}/f${i + 1}.ts`);
  const scored = (priority: number, effort: number, extra: Record<string, unknown> = {}) => ({ pareto: { gain: priority, effort, priority }, ...extra });

  const planFor = (m: DesignedMilestone, issues: Issues): string => {
    const paths = [...new Set(m.issues.flatMap((n) => issues[String(n)].touch_paths ?? []))].sort();
    const loc = unitLoc(m.issues.map((issue) => ({ issue, size: issues[String(issue)].size })), sizing).loc;
    const blocks = m.issues.map((n) => {
      const count = issues[String(n)].ac_count ?? 0;
      const criteria = Array.from({ length: count }, (_, k) => `- #${n}.${k + 1}: criterion - test: \`design.test.ts\``);
      return [`### #${n}`, ...criteria].join('\n');
    });
    return [
      '## Touch-Paths',
      ...paths.map((p) => `- \`${p}\``),
      '',
      '## Issues',
      ...blocks,
      '',
      '## Group Size',
      `- loc: ${loc}`,
      `- files: ${paths.length}`,
      `- domains: ${domainsOf(paths).size}`,
      '',
    ].join('\n');
  };

  test('40 ready issues cluster into milestones that each pass group-check with no mixed revert-units', () => {
    const spec: Record<number, Record<string, unknown>> = {
      // Epic 100 (7 issues): splits across max_issues
      1: scored(9, 2, { epic_parent: 100, size: 's', ac_count: 2, touch_paths: ['scripts/e100/a1.ts'] }),
      2: scored(8, 2, { epic_parent: 100, size: 's', ac_count: 2, touch_paths: ['scripts/e100/a2.ts'] }),
      3: scored(7, 2, { epic_parent: 100, size: 's', ac_count: 2, touch_paths: ['scripts/e100/a3.ts'] }),
      4: scored(6, 2, { epic_parent: 100, size: 's', ac_count: 2, touch_paths: ['scripts/e100/a4.ts'] }),
      5: scored(5, 2, { epic_parent: 100, size: 's', ac_count: 2, touch_paths: ['scripts/e100/a5.ts'] }),
      6: scored(4, 2, { epic_parent: 100, size: 's', ac_count: 2, touch_paths: ['scripts/e100/a6.ts'] }),
      7: scored(3, 2, { epic_parent: 100, size: 's', ac_count: 2, touch_paths: ['scripts/e100/a7.ts'], depends_on: [1] }),

      // Epic 200 (5 issues): 5 distinct files each -> splits at max_files (12)
      8: scored(8, 3, { epic_parent: 200, size: 'xs', ac_count: 2, touch_paths: filesFor('scripts/e200-a', 5) }),
      9: scored(7, 3, { epic_parent: 200, size: 'xs', ac_count: 2, touch_paths: filesFor('scripts/e200-b', 5) }),
      10: scored(6, 3, { epic_parent: 200, size: 'xs', ac_count: 2, touch_paths: filesFor('scripts/e200-c', 5) }),
      11: scored(5, 3, { epic_parent: 200, size: 'xs', ac_count: 2, touch_paths: filesFor('scripts/e200-d', 5) }),
      12: scored(4, 3, { epic_parent: 200, size: 'xs', ac_count: 2, touch_paths: filesFor('scripts/e200-e', 5), depends_on: [8] }),

      // Epic 300 (5 issues): migration_slot and ac_count 0 stay singletons
      13: scored(7, 2, { epic_parent: 300, size: 's', ac_count: 2, touch_paths: ['db/users.ts'] }),
      14: scored(10, 2, { epic_parent: 300, size: 's', ac_count: 2, touch_paths: ['db/migrations/001.sql', 'db/users.ts'], migration_slot: true }),
      15: scored(6, 2, { epic_parent: 300, size: 's', ac_count: 2, touch_paths: ['db/users.ts'], depends_on: [14] }),
      16: scored(5, 1, { epic_parent: 300, size: 'xs', ac_count: 0, touch_paths: ['db/users.ts'] }),
      17: scored(9, 1, { epic_parent: 300, size: 'xs', ac_count: 3, touch_paths: ['db/migrations/002.sql'], migration_slot: true }),

      // app:web|kind/bug (5 issues): includes size:l issues that cannot pair together (> max_loc)
      18: scored(8, 4, { labels: ['app:web', 'kind/bug'], size: 'l', ac_count: 3, touch_paths: ['web/page.tsx'], milestone: 'v2' }),
      19: scored(7, 4, { labels: ['app:web', 'kind/bug'], size: 'l', ac_count: 3, touch_paths: ['web/sidebar.tsx'], milestone: 'v2' }),
      20: scored(6, 3, { labels: ['app:web', 'kind/bug'], size: 'm', ac_count: 2, touch_paths: ['web/nav.tsx'], milestone: 'v2' }),
      21: scored(5, 2, { labels: ['app:web', 'kind/bug'], size: 's', ac_count: 3, touch_paths: ['web/header.tsx'], milestone: 'v2' }),
      22: scored(4, 2, { labels: ['app:web', 'kind/bug'], size: 's', ac_count: 3, touch_paths: ['web/footer.tsx'], milestone: 'v2' }),

      // app:api|kind/feature (4 issues): shares forge milestone & touch_paths with app:web to prove topic isolation
      23: scored(8, 2, { labels: ['app:api', 'kind/feature'], size: 's', ac_count: 2, touch_paths: ['api/routes.ts', 'web/header.tsx'], milestone: 'v2' }),
      24: scored(7, 2, { labels: ['app:api', 'kind/feature'], size: 's', ac_count: 2, touch_paths: ['api/auth.ts'], depends_on: [14] }),
      25: scored(6, 1, { labels: ['app:api', 'kind/feature'], size: 'xs', ac_count: 3, touch_paths: ['api/tokens.ts'], depends_on: [24] }),
      26: scored(5, 1, { labels: ['app:api', 'kind/feature'], size: 'xs', ac_count: 2, touch_paths: ['api/rate-limit.ts'] }),

      // Single-issue distinct explicit topics sharing milestone & path (must never merge)
      27: scored(5, 1, { epic_parent: 401, milestone: 'v2', touch_paths: ['shared/util.ts'], ac_count: 2, size: 'xs' }),
      28: scored(5, 1, { epic_parent: 402, milestone: 'v2', touch_paths: ['shared/util.ts'], ac_count: 2, size: 'xs' }),
      29: scored(5, 1, { milestone_plan_id: 'plan-alpha', milestone: 'v2', touch_paths: ['shared/util.ts'], ac_count: 2, size: 'xs' }),
      30: scored(5, 1, { labels: ['app:cli', 'kind/chore'], milestone: 'v2', touch_paths: ['shared/util.ts'], ac_count: 2, size: 'xs' }),

      // Topic-less issues (10 issues): overlapping, size:l, migration_slot, multi-domain, disjoint, ac_count 0
      31: scored(9, 2, { labels: ['kind/bug'], milestone: 'v3', touch_paths: ['core/engine.ts', 'core/loop.ts'], ac_count: 2, size: 's' }),
      32: scored(8, 2, { labels: ['kind/bug'], milestone: 'v3', touch_paths: ['core/engine.ts', 'core/queue.ts'], ac_count: 2, size: 's' }),
      33: scored(7, 2, { labels: ['kind/bug'], milestone: 'v3', touch_paths: ['core/engine.ts', 'core/state.ts'], ac_count: 2, size: 's' }),
      34: scored(6, 4, { milestone: 'v3', touch_paths: ['core/parser.ts'], size: 'l', ac_count: 3 }),
      35: scored(5, 4, { milestone: 'v3', touch_paths: ['core/parser.ts'], size: 'l', ac_count: 3 }),
      36: scored(8, 1, { milestone: 'v3', touch_paths: ['core/engine.ts'], ac_count: 2, size: 'xs', migration_slot: true }),
      37: scored(4, 2, { milestone: 'v3', touch_paths: ['d1/a.ts', 'd2/a.ts'], ac_count: 2, size: 'xs' }),
      38: scored(3, 2, { milestone: 'v3', touch_paths: ['d3/b.ts', 'd4/b.ts'], ac_count: 2, size: 'xs', depends_on: [37] }),
      39: { touch_paths: ['ops/deploy.ts'], ac_count: 2, size: 'xs', depends_on: [31] },
      40: { milestone: 'v3', touch_paths: ['core/engine.ts'], ac_count: 0, size: 'xs' },
    };

    const fixture = queue(spec);
    expect(Object.keys(fixture)).toHaveLength(40);

    const p = designInitiative(fixture, sizing);

    // 1. All 40 issues covered with no missing or duplicate entries
    expect(p.candidates).toHaveLength(40);
    const covered = p.milestones.flatMap((m) => m.issues);
    expect(covered).toHaveLength(40);
    expect([...new Set(covered)].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));

    // Non-trivial clustering occurred
    expect(p.milestones.some((m) => m.issues.length >= 2)).toBe(true);
    expect(p.milestones.length).toBeLessThan(40);

    // 2. No dependency cycles
    expect(p.cycles).toEqual([]);

    for (const m of p.milestones) {
      // 3. Every milestone passes milestoneBudget
      expect(m.budget).toEqual({ ok: true, findings: [] });

      // 4. Every milestone passes runGroupCheck against a full plan (Touch-Paths + Issues + Group Size)
      const check = runGroupCheck({ planText: planFor(m, fixture), members: m.issues, config: {} });
      expect(check.ok).toBe(true);
      expect(check.findings).toEqual([]);

      // 5. No mixed explicit topics and no migration_slot grouped with another issue
      const memberTopics = new Set(m.issues.map((n) => topicOf(fixture[String(n)])));
      expect(memberTopics.size).toBe(1);
      if (m.issues.some((n) => fixture[String(n)].migration_slot === true)) {
        expect(m.issues).toHaveLength(1);
      }
    }
  });
});

describe('milestoneBudget', () => {
  const six = queue(Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [n, {}])));
  test('six issues exceed max_issues and the finding names it', () => {
    const r = milestoneBudget([1, 2, 3, 4, 5, 6], six, sizing);
    expect(r.ok).toBe(false);
    expect(r.findings.join()).toContain('issues 6 exceeds 5');
  });
  test('a one-issue milestone is skipped', () => {
    expect(milestoneBudget([1], six, sizing)).toEqual({ ok: true, findings: [] });
  });
  test('an unmapped-criterion style finding never surfaces', () => {
    expect(milestoneBudget([1, 2], six, sizing)).toEqual({ ok: true, findings: [] });
  });
  test('loc over budget is reported', () => {
    const big = queue({ 1: { size: 'l' }, 2: { size: 'l' } });
    expect(milestoneBudget([1, 2], big, sizing).findings.join()).toContain('loc 800 exceeds 600');
  });
});

describe('order', () => {
  const scored = (priority: number, effort: number, extra: Record<string, unknown> = {}) => ({ pareto: { gain: 1, effort, priority }, ...extra });
  test('highest summed stored priority first, then lowest effort, then lead number', () => {
    const p = designInitiative(queue({ 1: scored(10, 2), 2: scored(30, 5), 3: scored(30, 1) }), sizing);
    expect(ids(p)).toEqual([[3], [2], [1]]);
    expect(p.milestones.map((m) => m.id)).toEqual(['M1', 'M2', 'M3']);
  });
  test('an unscored member adds 0 and is listed', () => {
    const p = designInitiative(queue({ 1: scored(8, 2, { epic_parent: 4 }), 2: { epic_parent: 4 } }), sizing);
    expect(p.milestones[0]).toMatchObject({ priority: 8, effort: 2, unscored: [2] });
  });
  test('a milestone follows the one it depends on even when its priority is higher', () => {
    const p = designInitiative(queue({ 1: scored(5, 1), 2: scored(50, 1, { depends_on: [1] }) }), sizing);
    expect(ids(p)).toEqual([[1], [2]]);
    expect(p.milestones[1].depends_on).toEqual(['M1']);
  });
  test('grouping by surface makes no cycle out of dependencies that have none, inside a topic or across two', () => {
    const at = (path: string, label: string, ...depends_on: number[]) => ({ size: 'm', labels: [label], touch_paths: [path], depends_on });
    for (const other of ['app:web', 'app:api']) {
      const p = designInitiative(queue({ 1: at('web/a.ts', 'app:web'), 2: at('web/b.ts', other, 1), 3: at('web/b.ts', other), 4: at('web/a.ts', 'app:web', 3) }), sizingForInitiative(sizing, null));
      expect(p.cycles).toEqual([]);
      expect(ids(p)).toEqual([[1], [2, 3], [4]]);
    }
  });
  test('a group that waited on another one joins once that one is in the same milestone', () => {
    const at = (touch_paths: string[], extra: Record<string, unknown> = {}) => ({ size: 'xs', touch_paths, ...extra });
    const p = designInitiative(queue({ 1: at(['web/a.ts'], { milestone: 'v1', depends_on: [2] }), 2: at(['web/d.ts'], { depends_on: [3] }), 3: at(['web/a.ts', 'web/d.ts'], { milestone: 'v1' }) }), sizingForInitiative(sizing, null));
    expect(ids(p)).toEqual([[1, 2, 3]]);
  });
  test('a done dependency adds no edge', () => {
    const p = designInitiative({ ...queue({ 2: scored(50, 1, { depends_on: [1] }) }), '1': entry({ status: 'merged' }) }, sizing);
    expect(p.milestones[0].depends_on).toEqual([]);
  });
  test('a dependency cycle does not throw and is reported', () => {
    const p = designInitiative(queue({ 1: scored(5, 1, { depends_on: [2] }), 2: scored(9, 1, { depends_on: [1] }) }), sizing);
    expect(p.milestones).toHaveLength(2);
    expect(p.cycles).toEqual(['M1', 'M2']);
  });
});

describe('purity and shape', () => {
  const fixture = () => queue({ 1: topic({ touch_paths: ['a/x.ts'] }), 2: topic({ touch_paths: ['a/y.ts'] }), 3: { epic_parent: 2 } });
  test('deterministic, input not mutated, empty set gives no milestones', () => {
    const input = fixture();
    const before = structuredClone(input);
    expect(designInitiative(input, sizing)).toEqual(designInitiative(fixture(), sizing));
    expect(input).toEqual(before);
    expect(designInitiative({}, sizing)).toEqual({ candidates: [], milestones: [], excluded: [], cycles: [] });
  });
  test('a proposal embedded as an initiative is accepted by the state write guard', () => {
    const issues = fixture();
    const p = designInitiative(issues, sizing);
    const dir = makeTempDir('initiative-design-');
    try {
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues, initiatives: { burn: { topic: 'x', status: 'proposed', milestones: p.milestones } } }));
      expect(validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' })).toEqual({ ok: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('started milestones', () => {
  const pending = (issues: number[], extra: Record<string, unknown> = {}) => ({ id: 'M1', issues, status: 'pending', ...extra });
  const q = () => queue({ 1: topic(), 2: topic(), 3: topic({ labels: ['app:api'] }) });

  test('an in-flight milestone keeps its issues out of the proposal as started-milestone', () => {
    const p = designInitiative(q(), sizing, [pending([1, 2], { status: 'in-flight' })]);
    expect(p.excluded.filter((e) => e.reason === 'started-milestone').map((e) => e.issue)).toEqual([1, 2]);
    expect(ids(p)).toEqual([[3]]);
  });
  test('a pending milestone with a tagged member entry is started too', () => {
    const issues = { ...q(), 1: entry({ ...topic(), initiative: 'x', milestone_id: 'M1' }) };
    const p = designInitiative(issues, sizing, [pending([1, 2])]);
    expect(p.excluded.find((e) => e.issue === 2)?.reason).toBe('started-milestone');
  });
  test('new ids continue after the highest existing id and the input is untouched', () => {
    const existing = [pending([1], { status: 'merged' }), { id: 'M4', issues: [9], status: 'in-flight' }];
    const before = structuredClone(existing);
    const p = designInitiative(q(), sizing, existing);
    expect(p.milestones.every((m) => /^M([5-9])$/.test(m.id))).toBe(true);
    expect(p.milestones[0].id).toBe('M5');
    expect(existing).toEqual(before);
  });
  test('a pending milestone is re-designed: its id is reused and new ids continue after the highest started one', () => {
    const existing = [{ id: 'M1', issues: [9], status: 'in-flight' }, pending([1], { id: 'M2' })];
    expect(designInitiative(q(), sizing, existing).milestones[0].id).toBe('M2');
  });
  test('without existing the output equals the plain design, and a pending untouched milestone changes nothing', () => {
    expect(designInitiative(q(), sizing, [])).toEqual(designInitiative(q(), sizing));
    expect(ids(designInitiative(q(), sizing, [pending([1, 2])]))).toEqual(ids(designInitiative(q(), sizing)));
  });
  test('the design modules import no claim or forge module', () => {
    for (const f of ['lib/initiative-design.ts', 'initiative-design.ts']) {
      const imports = fs.readFileSync(path.join(import.meta.dir, '..', f), 'utf8').split('\n').filter((l) => /^import /.test(l));
      expect(imports.filter((l) => /claim|forge-adapter/.test(l))).toEqual([]);
    }
  });
});

describe('applyInitiative', () => {
  const proposalOf = (issues: Issues, existing: Parameters<typeof designInitiative>[2] = []) => designInitiative(issues, sizing, existing);

  test('applyInitiative builds an active initiative with pending stripped milestones', () => {
    const issues = queue({ 1: topic(), 2: topic() });
    const out = applyInitiative({ issues }, 'a', 'Topic A', proposalOf(issues));
    expect(out.initiatives?.a.topic).toBe('Topic A');
    expect(out.initiatives?.a.status).toBe('active');
    const m = out.initiatives!.a.milestones;
    expect(m.length).toBeGreaterThan(0);
    for (const ms of m) {
      expect(ms.status).toBe('pending');
      expect(ms.pr).toBeNull();
      for (const key of ['topic', 'priority', 'effort', 'unscored', 'budget']) expect(key in ms).toBe(false);
    }
    expect(out.issues).toEqual(issues);
  });

  test('applyInitiative keeps a started milestone verbatim and continues ids after the highest M<k>', () => {
    const issues = queue({ 1: { milestone_id: 'M1', initiative: 'a' }, 2: topic() });
    const started = { id: 'M1', issues: [1], status: 'in-flight', depends_on: [], touch_paths: ['x'], pr: 7 };
    const q = { issues, initiatives: { a: { topic: 'Old', status: 'active', milestones: [started] } } };
    const out = applyInitiative(q, 'a', 'New', proposalOf(issues, [started]));
    const m = out.initiatives!.a.milestones;
    expect(m[0]).toEqual(started);
    expect(m.map((x) => x.id)).toEqual(['M1', 'M2']);
    expect(out.initiatives!.a.topic).toBe('Old');
  });

  test('applyInitiative drops an unstarted pending milestone in favour of the proposal', () => {
    const issues = queue({ 1: topic(), 2: topic() });
    const stale = { id: 'M1', issues: [1], status: 'pending', depends_on: [], touch_paths: [], pr: null };
    const q = { issues, initiatives: { a: { topic: 'T', status: 'active', milestones: [stale] } } };
    const out = applyInitiative(q, 'a', 'T', proposalOf(issues, [stale]));
    expect(out.initiatives!.a.milestones).toEqual([{ id: 'M1', issues: [1, 2], touch_paths: ['web/list.tsx'], depends_on: [], pr: null, status: 'pending' }]);
  });

  test('applyInitiative drops an ended parent that never started from the milestone it keeps, and keeps a started parent', () => {
    const issues = queue({ 1: { status: 'closed' }, 2: { milestone_id: 'M2', initiative: 'a' }, 3: topic(), 4: topic() });
    const ended = { id: 'M1', issues: [1], status: 'pending', depends_on: [], touch_paths: [], pr: null };
    const started = { id: 'M2', issues: [2], status: 'in-flight', depends_on: ['M1'], touch_paths: [], pr: null };
    const apply = (parent: object) => {
      const milestones = [{ ...ended, ...parent }, started];
      return applyInitiative({ issues, initiatives: { a: { topic: 'T', status: 'active', milestones } } }, 'a', 'T', proposalOf(issues, milestones)).initiatives!.a.milestones;
    };
    expect(apply({}).find((m) => m.id === 'M2')!.depends_on).toEqual([]);
    expect(apply({ status: 'closed' }).find((m) => m.id === 'M2')!.depends_on).toEqual(['M1']);
  });

  test('applyInitiative does not mutate its input or add initiative/milestone_id to issues', () => {
    const issues = queue({ 1: topic(), 2: topic() });
    const q = { issues };
    const snapshot = JSON.stringify(q);
    const out = applyInitiative(q, 'a', 'T', proposalOf(issues));
    expect(JSON.stringify(q)).toBe(snapshot);
    for (const i of Object.values(out.issues!)) {
      expect('initiative' in i).toBe(false);
      expect('milestone_id' in i).toBe(false);
    }
  });
});

describe('designExtension', () => {
  const unlimited = sizingForInitiative(sizing, null);
  const at = (touch_paths: string[], extra: Record<string, unknown> = {}) => ({ touch_paths, ...extra });
  const ms = (id: string, issues: number[], extra: Record<string, unknown> = {}) => ({ id, issues, depends_on: [], touch_paths: [], pr: null, status: 'pending', ...extra });
  const extend = (issues: Issues, existing: ReturnType<typeof ms>[], budget = unlimited) => designExtension('a', issues, budget, existing);
  const added = (p: ReturnType<typeof designExtension>) => p.extended.map((e) => [e.id, e.added]);
  const fresh = (p: ReturnType<typeof designExtension>) => p.milestones.map((m) => [m.id, m.issues, m.depends_on]);
  const two = () => [ms('M1', [1]), ms('M2', [2])];
  const base = (spec: Record<number, Record<string, unknown>> = {}) => queue({ 1: at(['a/x.ts']), 2: at(['b/y.ts']), ...spec });

  test('a free issue joins the pending milestone of its surface, and every milestone keeps its id and issues', () => {
    const p = extend(base({ 3: at(['a/x.ts']) }), two());
    expect(p.extended).toEqual([{ id: 'M1', added: [3], issues: [1, 3], touch_paths: ['a/x.ts'], depends_on: [], budget: { ok: true, findings: [] } }]);
    expect(p.milestones).toEqual([]);
  });

  test('the budgets count the issues the milestone reserves: a full one is left alone and the issue opens the next id', () => {
    const issues = base({ 1: at(['a/x.ts'], { size: 'l' }), 3: at(['a/x.ts'], { size: 'l' }) });
    const p = extend(issues, two());
    expect(p.extended).toEqual([]);
    expect(fresh(p)).toEqual([['M3', [3], []]]);
  });

  test('one of two issues joins when only one still fits', () => {
    const p = extend(base({ 3: at(['a/x.ts']), 4: at(['a/x.ts']) }), two(), { ...unlimited, max_issues: 2 });
    expect(added(p)).toEqual([['M1', [3]]]);
    expect(fresh(p)).toEqual([['M3', [4], []]]);
  });

  test('a free issue on another surface opens the milestone after the highest id, pending ones included', () => {
    const p = extend(base({ 3: at(['c/z.ts']) }), [ms('M1', [1]), ms('M7', [2])]);
    expect(p.extended).toEqual([]);
    expect(fresh(p)).toEqual([['M8', [3], []]]);
  });

  test.each([
    ['in-flight', { status: 'in-flight' }],
    ['merged', { status: 'merged' }],
    ['closed', { status: 'closed' }],
    ['drain', { drain: { prs: [9] } }],
  ])('a milestone that is %s takes nothing', (_name, extra) => {
    const p = extend(base({ 3: at(['a/x.ts']) }), [ms('M1', [1], extra)]);
    expect(p.extended).toEqual([]);
    expect(p.milestones.flatMap((m) => m.issues)).toContain(3);
  });

  test('a pending milestone takes nothing once a member carries it, or once every listed issue is done', () => {
    const tagged = extend(base({ 1: at(['a/x.ts'], { initiative: 'a', milestone_id: 'M1' }), 3: at(['a/x.ts']) }), [ms('M1', [1])]);
    const over = extend(base({ 1: at(['a/x.ts'], { status: 'merged' }), 3: at(['a/x.ts']) }), [ms('M1', [1])]);
    for (const p of [tagged, over]) {
      expect(p.extended).toEqual([]);
      expect(p.milestones.map((m) => m.issues)).toContainEqual([3]);
    }
  });

  test('a pending milestone whose member carries milestone_id without initiative stays treated as started', () => {
    const issues = queue({ 1: at(['a/x.ts'], { milestone_id: 'M1' }), 2: at(['b/y.ts']), 3: at(['a/x.ts']) });
    const p = extend(issues, [ms('M1', [1, 2])]);
    expect(p.extended).toEqual([]);
    expect(fresh(p)).toEqual([['M2', [3], []]]);
    expect(p.excluded).toEqual([
      { issue: 1, reason: 'started-milestone' },
      { issue: 2, reason: 'started-milestone' },
    ]);
  });

  test('two seeds linked by one candidate: the closest takes it and they stay apart', () => {
    const issues = queue({ 1: at(['a/x.ts']), 2: at(['b/y.ts'], { milestone: 'v1' }), 3: at(['a/x.ts', 'b/y.ts'], { milestone: 'v1' }) });
    const p = extend(issues, two());
    expect(added(p)).toEqual([['M2', [3]]]);
    expect(p.milestones).toEqual([]);
  });

  test('a solo candidate joins nothing, and nothing joins a milestone with a solo member or an unsynced one', () => {
    const solo = extend(base({ 3: at(['a/x.ts'], { migration_slot: true }) }), two());
    const held = extend(base({ 1: at(['a/x.ts'], { migration_slot: true }), 3: at(['a/x.ts']) }), two());
    const unsynced = extend(base({ 3: at(['a/x.ts']) }), [ms('M1', [1, 99])]);
    for (const p of [solo, held, unsynced]) {
      expect(p.extended).toEqual([]);
      expect(p.milestones.map((m) => m.issues)).toContainEqual([3]);
    }
  });

  test('an issue of another topic does not join', () => {
    const p = extend(base({ 1: at(['a/x.ts'], { epic_parent: 1 }), 3: at(['a/x.ts'], { epic_parent: 2 }) }), two());
    expect(p.extended).toEqual([]);
  });

  test('a dependency on a pending member is one that can be met: the new milestone depends on that milestone', () => {
    const p = extend(base({ 3: at(['c/z.ts'], { depends_on: [2] }) }), two());
    expect(p.candidates).toEqual([3]);
    expect(fresh(p)).toEqual([['M3', [3], ['M2']]]);
    expect(p.excluded).toEqual([
      { issue: 1, reason: 'pending-milestone' },
      { issue: 2, reason: 'pending-milestone' },
    ]);
  });

  test('a seed that takes an issue keeps its drains and gains the dependency of the issue; a new milestone waits on the open drain', () => {
    const issues = base({ 3: at(['a/x.ts'], { depends_on: [2] }), 4: at(['c/z.ts']), 9: at([], { pr: 90 }) });
    const existing = [ms('D1', [9], { drain: { prs: [90] } }), ms('M1', [1], { touch_paths: ['z/last.ts'] }), ms('M2', [2])];
    const p = extend(issues, existing);
    expect(p.extended[0]).toMatchObject({ id: 'M1', added: [3], depends_on: ['M2'], touch_paths: ['a/x.ts', 'z/last.ts'] });
    expect(fresh(p)).toEqual([['M3', [4], ['D1']]]);
  });

  test('a join that would close a cycle over a milestone-level edge is refused', () => {
    const p = extend(base({ 3: at(['a/x.ts'], { depends_on: [2] }) }), [ms('M1', [1]), ms('M2', [2], { depends_on: ['M1'] })]);
    expect(p.extended).toEqual([]);
    expect(fresh(p)).toEqual([['M3', [3], ['M2']]]);
    expect(p.cycles).toEqual([]);
  });

  test('no join makes a milestone wait on itself through issues of another one', () => {
    const p = extend(base({ 3: at(['c/z.ts'], { depends_on: [1] }), 4: at(['a/x.ts'], { depends_on: [3] }) }), two());
    expect(p.extended).toEqual([]);
    expect(p.cycles).toEqual([]);
    expect(fresh(p)).toEqual([['M3', [3], ['M1']], ['M4', [4], ['M3']]]);
  });

  test('a dependency on an issue a seed takes in the same run names that milestone', () => {
    const onNew = extend(base({ 3: at(['a/x.ts']), 4: at(['c/z.ts'], { depends_on: [3] }) }), two());
    expect(fresh(onNew)).toEqual([['M3', [4], ['M1']]]);
    const onSeed = extend(base({ 3: at(['a/x.ts']), 4: at(['b/y.ts'], { depends_on: [3] }) }), two());
    expect(onSeed.extended.map((e) => [e.id, e.added, e.depends_on])).toEqual([['M1', [3], []], ['M2', [4], ['M1']]]);
  });

  test('a dropped member takes no room in its own milestone only', () => {
    const issues = base({ 2: at(['a/x.ts']) });
    const existing = [ms('M1', [1]), ms('M2', [2, 9], { dropped: [{ issue: 2, reason: 'closed', at: 't' }] })];
    const p = extend({ ...issues, '9': entry(at(['b/y.ts'])) }, existing, { ...unlimited, max_issues: 1 });
    expect(p.extended).toEqual([]);
    expect(fresh(p)).toEqual([['M3', [2], []]]);
  });

  const blocked = (p: ReturnType<typeof designExtension>) => p.excluded.filter((e) => e.reason !== 'pending-milestone');

  test('an issue whose new milestone would close a cycle with an existing one is left out, and the rest is proposed', () => {
    const issues = base({ 2: at(['b/y.ts'], { depends_on: [3] }), 3: at(['c/z.ts'], { depends_on: [1] }), 5: at(['e/v.ts']), 6: at(['f/u.ts'], { depends_on: [3] }) });
    const p = extend(issues, [ms('M1', [1, 2])]);
    expect(blocked(p)).toEqual([{ issue: 3, reason: 'would-cycle' }, { issue: 6, reason: 'unmet-dependency' }]);
    expect(p.candidates).toEqual([5]);
    expect(fresh(p)).toEqual([['M2', [5], []]]);
    expect(p.cycles).toEqual([]);
  });

  test('a cycle among the free issues alone is still reported', () => {
    const p = extend(base({ 3: at(['c/z.ts'], { depends_on: [4], size: 'l' }), 4: at(['c/z.ts'], { depends_on: [3], size: 'l' }) }), two());
    expect(p.cycles).toEqual(['M3', 'M4']);
  });

  test('a join is refused when the cycle runs through a milestone whose issues have all left', () => {
    const issues = base({ 2: at(['b/y.ts'], { status: 'closed' }), 3: at(['c/z.ts']), 4: at(['a/x.ts'], { depends_on: [3] }), 5: at(['e/v.ts']) });
    const emptied = ms('M2', [2], { status: 'closed', depends_on: ['M1'], dropped: [{ issue: 2, reason: 'closed', at: 't' }] });
    const p = extend(issues, [ms('M1', [1]), emptied, ms('M3', [3], { depends_on: ['M2'] })]);
    expect(p.extended).toEqual([]);
    expect(fresh(p)).toEqual([['M4', [4], ['M3']], ['M5', [5], []]]);
    expect(p.cycles).toEqual([]);
  });

  test('a join is refused when the cycle runs through the drain a new milestone waits on', () => {
    const issues = base({ 1: at(['a/x.ts'], { status: 'merged' }), 3: at(['c/z.ts']), 4: at(['b/y.ts'], { depends_on: [3] }), 9: at([], { pr: 90 }) });
    const p = extend(issues, [ms('M2', [2]), ms('D4', [9], { drain: { prs: [90] }, depends_on: ['M2'] })]);
    expect(p.extended).toEqual([]);
    expect(fresh(p).map(([, members, deps]) => [members, deps])).toEqual([[[3], ['D4']], [[4], ['D4', 'M3']]]);
    expect(p.cycles).toEqual([]);
  });

  test('a member waiting on a blocked issue is not taken for a new milestone behind the drain', () => {
    const issues = base({ 1: at(['a/x.ts'], { depends_on: [7] }), 3: at(['a/x.ts']), 7: at([], { status: 'blocked' }), 9: at([], { pr: 90 }) });
    const p = extend(issues, [ms('M1', [1]), ms('D1', [9], { drain: { prs: [90] }, depends_on: ['M1'] })]);
    expect(added(p)).toEqual([['M1', [3]]]);
  });

  test('an issue held elsewhere and free again is taken from a milestone that is over, not from an open one', () => {
    const issues = base({ 1: at(['a/x.ts'], { status: 'merged' }) });
    const dropped = [{ issue: 2, reason: 'claimed-elsewhere', at: 't' }];
    const over = extend(issues, [ms('M1', [1, 2], { status: 'merged', dropped })]);
    expect(fresh(over)).toEqual([['M2', [2], []]]);
    const open = extend(issues, [ms('M1', [1, 2], { status: 'in-flight', dropped })]);
    expect([open.candidates, open.excluded]).toEqual([[], [{ issue: 2, reason: 'started-milestone' }]]);
  });

  test('a milestone stored without touch_paths gets those of its own members too', () => {
    const issues = base({ 1: at(['a/x.ts', 'c/w.ts']), 3: at(['a/x.ts']) });
    const p = extend(issues, [ms('M1', [1], { touch_paths: undefined }), ms('M2', [2])]);
    expect(p.extended.map((e) => e.touch_paths)).toEqual([['a/x.ts', 'c/w.ts']]);
  });

  test('a pending milestone already over budget or in a cycle is left alone and does not fail the extension', () => {
    const issues = queue({ 1: at(['a/x.ts'], { size: 'xl' }), 2: at(['a/x.ts'], { size: 'xl' }), 4: at(['b/y.ts']), 5: at(['d/w.ts']), 3: at(['c/z.ts']) });
    const existing = [ms('M1', [1, 2]), ms('M2', [4], { depends_on: ['M3'] }), ms('M3', [5], { depends_on: ['M2'] })];
    const p = extend(issues, existing);
    expect(p.extended).toEqual([]);
    expect(p.cycles).toEqual([]);
    expect(p.milestones.map((m) => [m.id, m.budget.ok])).toEqual([['M4', true]]);
  });

  test('the leftover issue of an ended drain is taken, an owner-held one stays out', () => {
    const issues = base({ 3: at(['a/x.ts']), 4: at(['a/x.ts'], { labels: ['wait'] }) });
    const p = designExtension('a', issues, unlimited, [ms('D1', [3], { drain: { prs: [30] }, status: 'closed' }), ms('M1', [1])], [], ['wait']);
    expect(added(p)).toEqual([['M1', [3]]]);
    expect(p.excluded).toContainEqual({ issue: 4, reason: 'held' });
  });

  const moved = [{ issue: 5, reason: 'moved', at: 't' }];
  const apply = (issues: Issues, existing: ReturnType<typeof ms>[]) => {
    const q = { issues, initiatives: { a: { topic: 'T', status: 'active' as const, milestones: existing as never } } };
    return applyExtension(q, 'a', extend(issues, existing));
  };

  test('a milestone that lists a dropped issue which is free again still takes others, only not that one', () => {
    const issues = queue({ 4: at(['a/x.ts']), 5: at(['z/q.ts']), 6: at(['a/x.ts']) });
    const p = extend(issues, [ms('M1', [4, 5], { dropped: moved })]);
    expect(added(p)).toEqual([['M1', [6]]]);
    expect(fresh(p)).toEqual([['M2', [5], []]]);
    const same = extend({ ...issues, '5': entry(at(['a/x.ts'])) }, [ms('M1', [4, 5], { dropped: moved })]);
    expect(added(same)).toEqual([['M1', [6]]]);
    expect(fresh(same)).toEqual([['M2', [5], []]]);
  });

  test('a second run adds nothing after a milestone with a freed dropped issue', () => {
    const issues = queue({ 4: at(['a/x.ts']), 5: at(['z/q.ts']), 6: at(['a/x.ts'], { depends_on: [4] }), 7: at(['a/x.ts'], { depends_on: [6] }) });
    const out = apply(issues, [ms('M1', [4, 5, 7], { dropped: moved })]);
    expect(out.initiatives!.a.milestones.map((m) => m.issues)).toEqual([[4, 5, 7, 6], [5]]);
    const again = extend(out.issues!, out.initiatives!.a.milestones as never);
    expect([again.extended, again.milestones]).toEqual([[], []]);
  });

  const inFlightPr = () => ms('D1', [4], { drain: { prs: [90] } });

  test('a dependency on an issue a drain and a pending milestone both list names the pending milestone, each id once', () => {
    const issues = queue({ 4: at(['a/x.ts'], { pr: 90 }), 5: at(['c/z.ts'], { depends_on: [4] }) });
    const p = extend(issues, [inFlightPr(), ms('M1', [4], { depends_on: ['D1'] })]);
    expect(fresh(p)).toEqual([['M2', [5], ['D1', 'M1']]]);
    expect(p.cycles).toEqual([]);
  });

  test('a milestone that shares an issue with the drain it depends on still takes others', () => {
    const issues = queue({ 4: at(['a/x.ts'], { pr: 90 }), 6: at(['a/x.ts']), 9: at([], { pr: 91 }) });
    const existing = [ms('D1', [4, 9], { drain: { prs: [90, 91] } }), ms('M1', [4], { depends_on: ['D1'], touch_paths: ['a/x.ts'] })];
    expect(added(extend(issues, existing))).toEqual([['M1', [6]]]);
  });

  test('the cycle check follows the pending milestone of a doubly listed issue', () => {
    const issues = queue({ 3: at(['c/z.ts'], { depends_on: [4] }), 4: at(['a/x.ts'], { pr: 90 }), 7: at(['b/y.ts'], { depends_on: [3] }) });
    const p = extend(issues, [inFlightPr(), ms('M2', [7]), ms('M1', [4], { depends_on: ['D1', 'M2'] })]);
    expect(p.excluded).toContainEqual({ issue: 3, reason: 'would-cycle' });
    expect(p.milestones).toEqual([]);
  });

  test('no join closes a cycle over the second of two open milestones that list one issue', () => {
    const issues = queue({ 2: at(['a/x.ts'], { size: 'm' }), 7: at(['c/q.ts'], { size: 'l', depends_on: [14] }), 14: at(['c/q.ts']) });
    const p = extend(issues, [ms('M1', [2, 7]), ms('M2', [7], { depends_on: ['M1'] })]);
    expect(added(p)).toEqual([]);
    expect(fresh(p)).toEqual([['M3', [14], []]]);
    expect(p.cycles).toEqual([]);
  });

  test('two joins that would close such a cycle together are not both made', () => {
    const issues = queue({ 1: at(['a/x.ts'], { depends_on: [3] }), 2: at(['a/x.ts', 'b/z.ts']), 3: at(['b/z.ts']) });
    const p = extend(issues, [ms('M1', [2]), ms('M2', [2], { depends_on: ['M1'] })], { ...unlimited, max_issues: 2 });
    expect(p.cycles).toEqual([]);
    expect(added(p)).toEqual([['M1', [1]]]);
    expect(fresh(p)).toEqual([['M3', [3], []]]);
  });

  test('a milestone that lists a dependency itself does not depend on the other one that lists it', () => {
    const issues = queue({ 7: at(['a/x.ts']), 8: at(['b/y.ts']), 14: at(['b/y.ts'], { depends_on: [7] }) });
    const p = extend(issues, [ms('M1', [7], { depends_on: ['M2'] }), ms('M2', [7, 8])]);
    expect(p.cycles).toEqual([]);
    expect(p.extended.map((e) => [e.id, e.added, e.depends_on])).toEqual([['M2', [14], []]]);
  });

  test('a new milestone depends on every open milestone that lists its dependency, never on one that is over', () => {
    const issues = queue({ 1: at(['b/y.ts']), 2: at(['a/x.ts']), 5: at(['a/x.ts'], { depends_on: [1] }), 7: at(['c/z.ts'], { depends_on: [2] }) });
    const over = ms('M3', [1], { status: 'merged' });
    const p = extend(issues, [over, ms('M4', [1, 7])]);
    expect(p.cycles).toEqual([]);
    expect(fresh(p)).toEqual([['M5', [2], []], ['M6', [5], ['M4']]]);
    const both = extend(issues, [over, ms('M4', [1, 7]), ms('M8', [1])]);
    expect(fresh(both)).toEqual([['M9', [2], []], ['M10', [5], ['M4', 'M8']]]);
  });

  test('an issue whose own milestone would close a cycle joins one that took another issue in the same run, and a second run adds nothing', () => {
    const issues = queue({ 1: at(['b/z.ts']), 2: at(['d/r.ts', 'b/z.ts']), 8: at(['d/r.ts'], { depends_on: [1] }), 9: at(['c/q.ts']) });
    const existing = [ms('M1', [8]), ms('D1', [9], { drain: { prs: [90] }, depends_on: ['M1'] })];
    const p = extend(issues, existing);
    expect(p.extended).toEqual([{ id: 'M1', added: [2, 1], issues: [8, 2, 1],touch_paths: ['b/z.ts', 'd/r.ts'], depends_on: [], budget: { ok: true, findings: [] } }]);
    expect(p.candidates).toEqual([1, 2]);
    expect(p.excluded.map((e) => e.issue)).toEqual([8, 9]);
    const out = apply(issues, existing);
    const again = extend(out.issues!, out.initiatives!.a.milestones as never);
    expect([again.extended, again.milestones]).toEqual([[], []]);
  });

  test('what waited on such an issue is placed in the same run too', () => {
    const issues = queue({ 1: at(['b/z.ts']), 2: at(['d/r.ts', 'b/z.ts']), 6: at(['f/u.ts'], { depends_on: [1] }), 8: at(['d/r.ts'], { depends_on: [1] }), 9: at(['c/q.ts']) });
    const p = extend(issues, [ms('M1', [8]), ms('D1', [9], { drain: { prs: [90] }, depends_on: ['M1'] })]);
    expect(added(p)).toEqual([['M1', [2, 1]]]);
    expect(fresh(p)).toEqual([['M2', [6], ['D1', 'M1']]]);
  });

  test('an edge that only passes through a finished or drain milestone does not exclude a free issue', () => {
    const issues = queue({ 1: at(['a/x.ts'], { depends_on: [3] }), 2: at(['b/y.ts']), 3: at(['c/z.ts'], { depends_on: [2] }) });
    const runWith = (id: string, over: Record<string, unknown>) => extend(issues, [ms(id, [1], over), ms('M2', [2], { depends_on: [id] })]);
    for (const [id, over, expected] of [
      ['M1', { status: 'merged' }, [['M3', [3], ['M2']]]],
      ['M1', { status: 'closed' }, [['M3', [3], ['M2']]]],
      ['D1', { drain: { prs: [90] } }, [['M3', [3], ['D1', 'M2']]]],
      ['D1', { drain: { prs: [90] }, status: 'closed' }, [['M3', [3], ['M2']], ['M4', [1], ['M3']]]],
    ] as const) {
      const p = runWith(id, over);
      expect(p.excluded.filter((e) => e.reason === 'would-cycle')).toEqual([]);
      expect(fresh(p)).toEqual(expected.map(([m, members, deps]) => [m, [...members], [...deps]]));
      expect(p.cycles).toEqual([]);
    }
    for (const live of [{ status: 'in-flight' }, { status: 'pending' }]) {
      expect(runWith('M1', live).excluded).toContainEqual({ issue: 3, reason: 'would-cycle' });
    }
  });

  test('an issue whose milestone_id names another milestone adds no edges to the one that still lists it', () => {
    const runWith = (movedTag: Record<string, unknown>, m1Extra: Record<string, unknown> = {}) => {
      const issues = queue({ 1: at(['a/x.ts']), 2: at(['b/y.ts'], { depends_on: [3], size: 'xl', ...movedTag }), 3: at(['c/z.ts'], { depends_on: [1] }), 4: at(['a/x.ts']) });
      return extend(issues, [ms('M1', [1, 2], m1Extra), ms('M2', [2], { status: 'in-flight' })]);
    };
    for (const tag of [{ initiative: 'a', milestone_id: 'M2' }, { milestone_id: 'M2' }, { initiative: 'other', milestone_id: 'M1' }]) {
      const p = runWith(tag);
      expect(p.excluded.filter((e) => e.reason === 'would-cycle')).toEqual([]);
      expect(p.excluded).toContainEqual({ issue: 1, reason: 'pending-milestone' });
      expect(p.excluded).not.toContainEqual({ issue: 1, reason: 'started-milestone' });
      expect(added(p)).toEqual([['M1', [4]]]);
      expect(p.extended[0].budget).toEqual({ ok: true, findings: [] });
      expect(fresh(p)).toEqual([['M3', [3], ['M1']]]);
      expect(p.cycles).toEqual([]);
    }
    expect(runWith({}).excluded).toContainEqual({ issue: 3, reason: 'would-cycle' });
    expect(runWith({ initiative: 'a', milestone_id: 'M2' }, { depends_on: ['M2'] }).excluded).toContainEqual({ issue: 3, reason: 'would-cycle' });
  });

  test('a milestone stored without touch_paths takes none from an issue that left it', () => {
    const issues = base({ 2: at(['b/y.ts'], { initiative: 'a', milestone_id: 'M2' }), 4: at(['a/x.ts']) });
    const p = extend(issues, [ms('M1', [1, 2], { touch_paths: undefined }), ms('M2', [2], { status: 'in-flight' })]);
    expect(added(p)).toEqual([['M1', [4]]]);
    expect(p.extended[0].touch_paths).toEqual(['a/x.ts']);
  });

  test('applyExtension changes only the milestone that takes, keeps unknown keys and order, and a second run adds nothing', () => {
    const issues = { ...base({ 3: at(['a/x.ts']), 5: at(['e/v.ts']) }), '3': entry({ ...at(['a/x.ts']), initiative: undefined }) };
    const existing = [{ status: 'pending', issues: [1], id: 'M1', note: 'kept' }, { status: 'pending', issues: [2], id: 'M2' }] as never;
    const q = { issues, initiatives: { a: { topic: 'T', status: 'active', milestones: existing } } };
    const snapshot = JSON.stringify(q);
    const out = applyExtension(q, 'a', designExtension('a', issues, unlimited, existing));
    const [m1, m2, m3] = out.initiatives!.a.milestones;
    expect(JSON.stringify(m1)).toBe('{"status":"pending","issues":[1,3],"id":"M1","note":"kept","touch_paths":["a/x.ts"]}');
    expect(JSON.stringify(m2)).toBe(JSON.stringify(q.initiatives.a.milestones[1]));
    expect(m3).toEqual({ id: 'M3', issues: [5], touch_paths: ['e/v.ts'], depends_on: [], pr: null, status: 'pending' });
    expect(JSON.stringify(q)).toBe(snapshot);
    const again = designExtension('a', out.issues!, unlimited, out.initiatives!.a.milestones);
    expect([again.extended, again.milestones]).toEqual([[], []]);
  });

  test('applyExtension frees the claim an ended drain left on an issue that a seed takes', () => {
    const issues = base({ 3: at(['a/x.ts'], { initiative: 'a', milestone_id: 'D1' }) });
    const existing = [ms('D1', [3], { drain: { prs: [30] }, status: 'closed' }), ms('M1', [1])];
    const q = { issues, initiatives: { a: { topic: 'T', status: 'active', milestones: existing } } };
    const p = designExtension('a', withoutEndedDrainClaims(q), unlimited, existing);
    const out = applyExtension(q, 'a', p);
    expect(out.initiatives!.a.milestones[1].issues).toEqual([1, 3]);
    expect(out.issues!['3']).not.toHaveProperty('milestone_id');
  });

  test('candidatesOf skips cross-repo ready entries without throwing or returning NaN (#4077)', () => {
    const issues = {
      '1': entry({ status: 'ready', depends_on: [] }),
      'other/repo#42': entry({ status: 'ready', pr: null }),
    };
    const res = candidatesOf(issues);
    expect(res.candidates).toEqual([1]);
    expect(res.excluded).toEqual([]);
  });
});
