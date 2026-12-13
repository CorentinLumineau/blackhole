import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import type { QueueIssue } from './campaign-status/types.ts';
import { makeTempDir } from './fs.ts';
import { candidatesOf, designInitiative, milestoneBudget, topicOf } from './initiative-design.ts';
import { PR_SIZING_DEFAULTS } from './pr-sizing.ts';
import { validateStateWrite } from './state-write-guard.ts';

const sizing = PR_SIZING_DEFAULTS;
type Issues = Record<string, QueueIssue>;
const entry = (over: Record<string, unknown> = {}): QueueIssue => ({ status: 'ready', ac_count: 2, size: 'xs', ...over }) as QueueIssue;
const queue = (spec: Record<number, Record<string, unknown>>): Issues => Object.fromEntries(Object.entries(spec).map(([n, over]) => [n, entry(over)]));
const ids = (p: ReturnType<typeof designInitiative>): number[][] => p.milestones.map((m) => m.issues);
const topic = (extra: Record<string, unknown> = {}) => ({ labels: ['app:web', 'kind/bug'], ...extra });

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
    ['claimed', { labels: ['agent:bot'] }],
    ['held', { notes: 'awaiting-user' }],
    ['held', { notes: 'another lane: x' }],
  ])('%s excludes the entry', (reason, over) => {
    expect(reasonOf(over)).toBe(reason);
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
  test('shared app and kind labels are a topic', () => {
    const p = designInitiative(queue({ 1: topic(), 2: topic({ labels: ['kind/bug', 'app:web'] }) }), sizing);
    expect(ids(p)).toEqual([[1, 2]]);
    expect(topicOf(entry(topic()))).toBe('app:web|kind/bug');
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
