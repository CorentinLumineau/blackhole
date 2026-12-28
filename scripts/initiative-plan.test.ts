import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runInitiativePlan } from './initiative-plan.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { UsageError } from './lib/claim-cli.ts';
import { planFileError, type PlanFile, type PlanMilestone } from './lib/initiative-plan.ts';
import { withTempDir } from './lib/test-fixtures.ts';

type Json = Record<string, any>;
const PLAN = 'documentation/milestones/tidal-pool/plan.json';
const QUEUE = '.blackhole/queue.json';
const TIME = /^\d{4}-\d{2}-\d{2}T/;

const survey: PlanMilestone = { id: 'survey', title: 'Survey', state: 'done', finished_at: '2025-01-01T08:00:00.000Z' };
const drain: Json = { id: 'drain', title: 'Drain', depends_on: ['survey'], issues: [12, 11], colour: 'teal' };
const refill: PlanMilestone = { id: 'refill', title: 'Refill', depends_on: ['drain'], issues: [13] };
const opening: PlanMilestone = { id: 'opening', depends_on: ['refill'], document: 'documentation/milestones/tidal-pool/opening.md' };
const planOf = (milestones: Json[] = [survey, drain, refill, opening], over: Json = {}): Json => ({ schema_version: 1, title: 'Tidal pool', house: { note: 'ours' }, milestones, ...over });
const ready = { status: 'ready' };
const queueOf = (over: Json = {}): Json => ({ issues: { 11: { ...ready, touch_paths: ['b/**'] }, 12: { ...ready, touch_paths: ['a/**'] }, 13: ready, 14: ready, 20: ready, 21: ready }, ...over });

const put = (root: string, rel: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), JSON.stringify(value));
};
const get = (root: string, rel: string): Json => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf-8'));

type Repo = { root: string; take: (...args: string[]) => Json; record: (milestone: string, pr: number, ...args: string[]) => Json; queue: () => QueueJson; entry: (id: string) => PlanMilestone };
const withRepo = (files: { plan?: Json; queue?: Json }, fn: (repo: Repo) => void): void =>
  withTempDir('initiative-plan-', (root) => {
    put(root, QUEUE, files.queue ?? queueOf());
    if (files.plan) put(root, PLAN, files.plan);
    const run = (args: string[]): Json => runInitiativePlan(['--initiative', 'tidal-pool', '--campaign-dir', path.join(root, '.blackhole'), ...args]);
    fn({
      root,
      take: (...args) => run(['--repo-root', root, ...args]),
      record: (milestone, pr, ...args) => run(['--milestone', milestone, '--pr', String(pr), '--worktree', root, ...args]),
      queue: () => get(root, QUEUE) as QueueJson,
      entry: (id) => (get(root, PLAN) as PlanFile).milestones.find((m) => m.id === id)!,
    });
  });
const skippedOf = (out: Json): Record<string, string> => Object.fromEntries(out.skipped.map((s: Json) => [s.milestone, s.reason]));

describe('taking milestones from the plan file', () => {
  test('open milestones keep their ids and order, finished dependencies drop out and the rest is listed', () => {
    withRepo({ plan: planOf() }, ({ take, queue }) => {
      const before = queue();
      expect(take()).toEqual({
        initiative: 'tidal-pool', topic: 'Tidal pool', plan_file: PLAN,
        milestones: [
          { id: 'drain', issues: [11, 12], touch_paths: ['a/**', 'b/**'], depends_on: [], pr: null, status: 'pending' },
          { id: 'refill', issues: [13], touch_paths: [], depends_on: ['drain'], pr: null, status: 'pending' },
        ],
        skipped: [{ milestone: 'opening', title: 'opening', reason: 'no-issues', detail: opening.document }],
        unrecorded: [],
      });
      expect(queue()).toEqual(before);
      expect(take('--issues', 'opening=21,20').milestones[2]).toMatchObject({ id: 'opening', issues: [20, 21], depends_on: ['refill'] });
    });
  });

  test('--apply links the initiative, and a second run writes nothing', () => {
    withRepo({ plan: planOf() }, ({ take, queue }) => {
      expect(take('--apply').applied).toBe(true);
      expect(queue().initiatives!['tidal-pool']).toMatchObject({ topic: 'Tidal pool', status: 'active', plan_file: PLAN });
      expect(take('--apply').applied).toBe(false);
    });
  });

  test('a later run keeps the started milestone and the brief, and takes the plan as it is now for the others', () => {
    withRepo({ plan: planOf() }, ({ root, take, queue }) => {
      take('--apply');
      const q = queue();
      const ini = q.initiatives!['tidal-pool'];
      ini.milestones[0] = { ...ini.milestones[0], status: 'merged', pr: 40 };
      for (const n of ['11', '12']) q.issues![n] = { ...q.issues![n], status: 'merged', pr: 40 };
      ini.brief = { problem: 'silt' };
      put(root, QUEUE, q);
      put(root, PLAN, planOf([survey, drain, { ...refill, issues: [13, 14] }]));
      expect(take('--apply')).toMatchObject({ applied: true, unrecorded: ['drain'] });
      const after = queue().initiatives!['tidal-pool'];
      expect(after.brief).toEqual({ problem: 'silt' });
      expect(after.milestones.map((m) => [m.id, m.status, m.issues])).toEqual([['drain', 'merged', [11, 12]], ['refill', 'pending', [13, 14]]]);
    });
  });

  test('the initiative stays open while the plan holds a milestone the queue could not take, and a done one is not reopened', () => {
    withRepo({ plan: planOf() }, ({ root, take, queue }) => {
      take('--apply');
      expect(queue().initiatives!['tidal-pool'].perpetual).toBe(true);
      take('--issues', 'opening=20', '--apply');
      expect(queue().initiatives!['tidal-pool']).not.toHaveProperty('perpetual');
      const q = queue();
      q.initiatives!['tidal-pool'].status = 'done';
      put(root, QUEUE, q);
      expect(() => take('--apply')).toThrow(/tidal-pool is done; nothing applied/);
    });
  });

  test.each([
    ['one that is started', planOf([survey, { ...drain, state: 'started' }, refill]), 'already-started'],
    ['one somebody else took', planOf([survey, { ...drain, taken_by: 'crab' }, refill]), 'taken'],
  ])('%s is left out, and so is what waits on it', (_label, plan, reason) => {
    withRepo({ plan }, ({ take }) => {
      expect(take()).toMatchObject({ milestones: [] });
      expect(skippedOf(take())).toEqual({ drain: reason, refill: 'waits-on' });
      expect(() => take('--apply')).toThrow(/nothing to take: drain /);
    });
  });

  test('handover false keeps the whole plan out', () => {
    withRepo({ plan: planOf([survey, drain], { handover: false }) }, ({ take }) => expect(skippedOf(take())).toEqual({ drain: 'no-handover' }));
  });

  test('its own started milestone is taken again after the queue was lost', () => {
    withRepo({ plan: planOf([survey, { ...drain, state: 'started', taken_by: 'blackhole' }]) }, ({ take }) => expect(take().milestones[0].id).toBe('drain'));
  });

  test('an issue the queue does not know keeps the milestone out, unless the forge shows it closed', () => {
    withRepo({ plan: planOf([survey, { ...drain, issues: [11, 12, 99] }]) }, ({ take, queue }) => {
      expect(take().skipped).toEqual([{ milestone: 'drain', title: 'Drain', reason: 'not-in-queue', detail: '#99' }]);
      expect(take('--closed', '99', '--apply').milestones[0]).toMatchObject({ issues: [11, 12, 99], dropped: [{ issue: 99, reason: 'closed' }] });
      expect(take('--closed', '99', '--apply').applied).toBe(false);
      expect(take('--apply').applied).toBe(false);
      expect(queue().initiatives!['tidal-pool'].milestones).toHaveLength(1);
    });
  });

  test('issues given by hand survive the next run, and a milestone somebody else started leaves the queue', () => {
    withRepo({ plan: planOf() }, ({ root, take, queue }) => {
      take('--issues', 'opening=20', '--apply');
      expect(take('--apply').applied).toBe(false);
      expect(queue().initiatives!['tidal-pool'].milestones.at(-1)).toMatchObject({ id: 'opening', issues: [20] });
      put(root, PLAN, planOf([survey, ...[drain, refill, opening].map((m) => ({ ...m, state: 'started' }))]));
      expect(take('--apply')).toMatchObject({ applied: true, milestones: [] });
      expect(queue().initiatives).toEqual({});
    });
  });

  test('an issue the plan adds to a started milestone is reported, and the milestone is not over', () => {
    const queue = queueOf({
      issues: { 11: { status: 'merged', pr: 40 }, 12: { status: 'merged', pr: 40 } },
      initiatives: { 'tidal-pool': { topic: 't', status: 'active', plan_file: PLAN, milestones: [{ id: 'drain', issues: [11, 12], status: 'merged' }] } },
    });
    withRepo({ plan: planOf([survey, drain]), queue }, ({ root, take, record }) => {
      expect(take().unrecorded).toEqual(['drain']);
      put(root, PLAN, planOf([survey, { ...drain, issues: [11, 12, 9] }]));
      expect(take()).toMatchObject({ unrecorded: [], skipped: [{ milestone: 'drain', title: 'Drain', reason: 'added-after-start', detail: '#9' }] });
      expect(record('drain', 41)).toMatchObject({ state: 'started', open: [9] });
    });
  });

  test.each([
    ['taken by somebody else', { taken_by: 'crab' }, { reason: 'taken', detail: 'crab' }],
    ['started by somebody else', { state: 'started' }, { reason: 'already-started' }],
  ])('a milestone finished in the queue and %s in the plan is listed for the owner, not as unrecorded', (_label, over, listed) => {
    const queue = queueOf({
      issues: { 11: { status: 'merged', pr: 40 }, 12: { status: 'merged', pr: 40 } },
      initiatives: { 'tidal-pool': { topic: 't', status: 'active', plan_file: PLAN, milestones: [{ id: 'drain', issues: [11, 12], status: 'merged' }] } },
    });
    withRepo({ plan: planOf([survey, { ...drain, ...over }]), queue }, ({ take }) => {
      expect(take()).toMatchObject({ unrecorded: [], skipped: [{ milestone: 'drain', ...listed }] });
    });
  });

  test.each([
    ['a pause', { status: 'paused', pause_reason: 'owner' }, /lose its pause;/],
    ['a brief and stop rules', { brief: { problem: 'silt' }, stop_rules: { max_consecutive_failures: 2 } }, /lose its brief, stop rules;/],
  ])('an initiative with %s does not leave the queue when the plan offers nothing', (_label, over, message) => {
    withRepo({ plan: planOf([survey, drain]) }, ({ root, take, queue }) => {
      take('--apply');
      const q = queue();
      Object.assign(q.initiatives!['tidal-pool'], over);
      put(root, QUEUE, q);
      put(root, PLAN, planOf([survey, { ...drain, issues: [99] }]));
      expect(() => take('--apply')).toThrow(message);
      expect(queue()).toEqual(q);
    });
  });

  test('a milestone named like an object method is an ordinary one', () => {
    withRepo({ plan: planOf([{ id: 'constructor', issues: [20] }]) }, ({ take }) => {
      expect(take().milestones[0].issues).toEqual([20]);
      expect(take('--issues', 'constructor=21').milestones[0].issues).toEqual([20, 21]);
    });
  });

  test('an issue of another queue initiative is not taken twice, and a same-named one of the campaign is refused', () => {
    const own = { topic: 'own', status: 'active', milestones: [{ id: 'M1', issues: [13], status: 'pending' }] };
    withRepo({ plan: planOf([survey, drain, refill]), queue: queueOf({ initiatives: { own } }) }, ({ take }) => {
      expect(take().skipped).toEqual([{ milestone: 'refill', title: 'Refill', reason: 'issue-in-other-initiative', detail: '#13 is in own' }]);
    });
    withRepo({ plan: planOf(), queue: queueOf({ initiatives: { 'tidal-pool': own } }) }, ({ take }) => expect(() => take()).toThrow(/its own initiative/));
  });

  test('a repo without a plan file writes nothing, and one with only other plans names them', () => {
    withRepo({}, ({ root, take, record, queue }) => {
      const before = queue();
      expect(take('--apply')).toEqual({ initiative: 'tidal-pool', plan_file: null });
      expect(record('drain', 5)).toEqual({ initiative: 'tidal-pool', plan_file: null });
      expect(queue()).toEqual(before);
      expect(fs.readdirSync(root)).toEqual(['.blackhole']);
      put(root, 'documentation/milestones/coral/plan.json', planOf());
      expect(() => take()).toThrow(/tidal-pool has no plan file; there is one for coral/);
    });
  });

  test.each([
    ['a name that leaves the folder', ['--initiative', '../x', '--repo-root', '<root>'], /kebab-case/],
    ['a malformed issue list', ['--initiative', 'tidal-pool', '--repo-root', '<root>', '--issues', 'drain'], /takes <milestone>/],
    ['an empty issue list', ['--initiative', 'tidal-pool', '--repo-root', '<root>', '--issues', ''], /takes <milestone>/],
    ['issues for an unknown milestone', ['--initiative', 'tidal-pool', '--repo-root', '<root>', '--issues', 'dive=4'], /no milestone dive/],
    ['a record flag without a milestone', ['--initiative', 'tidal-pool', '--repo-root', '<root>', '--pr', '4'], /does not go without --milestone/],
  ])('%s is an error', (_label, args, message) => {
    withRepo({ plan: planOf() }, ({ root }) => {
      expect(() => runInitiativePlan([...args.map((a) => a.replace('<root>', root)), '--campaign-dir', path.join(root, '.blackhole')])).toThrow(message);
    });
  });

  test.each([
    ['followed by another flag', ['--issues', '--apply']],
    ['trailing at end of argv', ['--issues']],
    ['repeated with trailing valueless --issues', ['--issues', 'opening=20', '--issues']],
    ['repeated with valueless --issues before --apply', ['--issues', 'opening=20', '--issues', '--apply']],
    ['valueless --issues before a valid repeated --issues', ['--issues', '--apply', '--issues', 'opening=20']],
    ['immediately before end-of-options --', ['--issues', '--', 'opening=20']],
  ])('valueless --issues (%s) throws UsageError without mutating queue.json', (_label, args) => {
    withRepo({ plan: planOf() }, ({ take, queue }) => {
      const before = queue();
      expect(() => take(...args)).toThrow(UsageError);
      expect(() => take(...args)).toThrow(/--issues needs a value/);
      expect(queue()).toEqual(before);
    });
  });

  test('valueless --issues still throws UsageError when the repo has no plan file', () => {
    withRepo({}, ({ take }) => {
      expect(() => take('--issues', '--apply')).toThrow(UsageError);
    });
  });

  test('end-of-options -- stops --issues parsing', () => {
    withRepo({ plan: planOf() }, ({ take }) => {
      expect(take('--', '--issues').milestones.map((m: Json) => m.id)).toEqual(['drain', 'refill']);
      expect(take('--issues', 'opening=20', '--', '--issues').milestones.map((m: Json) => m.id)).toEqual(['drain', 'refill', 'opening']);
    });
  });

  test('CLI exits 2 on valueless --issues without mutating queue.json', () => {
    withRepo({ plan: planOf() }, ({ root, queue }) => {
      const before = queue();
      const proc = Bun.spawnSync([
        process.execPath,
        path.join(import.meta.dir, 'initiative-plan.ts'),
        '--initiative', 'tidal-pool',
        '--repo-root', root,
        '--campaign-dir', path.join(root, '.blackhole'),
        '--issues', '--apply',
      ]);
      expect(proc.exitCode).toBe(2);
      expect(proc.stderr.toString()).toMatch(/--issues needs a value/);
      expect(queue()).toEqual(before);
    });
  });
});

describe('writing a result into the plan file', () => {
  const flown = (issues: Json, milestone: Json = {}): Json => queueOf({
    issues,
    initiatives: { 'tidal-pool': { topic: 't', status: 'active', plan_file: PLAN, milestones: [{ id: 'drain', issues: [11, 12], status: 'in-flight', ...milestone }] } },
  });
  const member = (over: Json): Json => ({ initiative: 'tidal-pool', milestone_id: 'drain', ...over });
  const shipped = flown({ 11: member({ status: 'merged', pr: 40 }), 12: member({ status: 'merged', pr: 41 }) });

  test('the pull request that ships the milestone finishes it and changes nothing else', () => {
    const queue = flown({ 11: member({ status: 'merged', pr: 40 }), 12: member({ status: 'in-flight' }) });
    withRepo({ plan: planOf(), queue }, ({ root, record, entry }) => {
      expect(record('drain', 41, '--closes', '12,99', '--notes', 'Pool\nis dry')).toEqual({ initiative: 'tidal-pool', milestone: 'drain', state: 'done', open: [], file: PLAN });
      const { finished_at, ...rest } = entry('drain');
      expect(finished_at).toMatch(TIME);
      expect(rest as Json).toEqual({ ...drain, state: 'done', taken_by: 'blackhole', issues: [11, 12], pull_requests: [40, 41], result: 'Pool is dry' });
      const after = get(root, PLAN);
      expect(after).toEqual({ ...planOf(), milestones: [survey, after.milestones[1], refill, opening] });

      const text = fs.readFileSync(path.join(root, PLAN), 'utf-8');
      record('drain', 41, '--closes', '12');
      expect(fs.readFileSync(path.join(root, PLAN), 'utf-8')).toBe(text);
    });
  });

  test('an earlier pull request of the milestone leaves it started', () => {
    withRepo({ plan: planOf(), queue: flown({ 11: member({ status: 'in-flight' }), 12: member(ready) }) }, ({ record, entry }) => {
      expect(record('drain', 40, '--closes', '11')).toMatchObject({ state: 'started', open: [12] });
      expect(entry('drain') as Json).toEqual({ ...drain, state: 'started', taken_by: 'blackhole', issues: [11, 12], pull_requests: [40] });
    });
  });

  test('merged issues count although the wave logged them as dropped, and a moved one does not', () => {
    const queue = structuredClone(shipped);
    queue.initiatives['tidal-pool'].milestones[0] = { id: 'drain', issues: [11, 12, 13], status: 'merged', dropped: [{ issue: 11, reason: 'closed', at: 'T' }, { issue: 12, reason: 'closed', at: 'T' }, { issue: 13, reason: 'moved', at: 'T' }] };
    withRepo({ plan: planOf(), queue }, ({ record, entry }) => {
      expect(record('drain', 77)).toMatchObject({ state: 'done', open: [] });
      expect(entry('drain').pull_requests).toEqual([40, 41]);
    });
  });

  test('a milestone whose issues all left without a merge is dropped, not done', () => {
    withRepo({ plan: planOf(), queue: flown({ 11: member({ status: 'closed' }), 12: member({ status: 'closed' }) }) }, ({ record }) => expect(record('drain', 50).state).toBe('dropped'));
  });

  test('a link in the repository leads no read or write out of it', () => {
    withRepo({ plan: planOf(), queue: shipped }, ({ root, record }) => {
      withTempDir('initiative-plan-outside-', (outside) => {
        const victim = path.join(outside, 'settings.json');
        fs.writeFileSync(victim, 'mine');
        fs.symlinkSync(victim, path.join(root, `${PLAN}.tmp`));
        expect(record('drain', 41).state).toBe('done');
        expect(fs.readFileSync(victim, 'utf-8')).toBe('mine');
        expect(fs.lstatSync(path.join(root, PLAN)).isSymbolicLink()).toBe(false);

        fs.renameSync(path.join(root, PLAN), path.join(outside, 'plan.json'));
        fs.symlinkSync(path.join(outside, 'plan.json'), path.join(root, PLAN));
        expect(() => record('drain', 42)).toThrow(/reached through a symbolic link/);

        fs.rmSync(path.join(root, 'documentation'), { recursive: true });
        put(outside, 'milestones/tidal-pool/plan.json', planOf());
        fs.symlinkSync(outside, path.join(root, 'documentation'));
        expect(() => record('drain', 42)).toThrow(/reached through a symbolic link/);
      });
    });
  });

  test('a finished milestone stays finished and keeps its time', () => {
    const own = { ...drain, state: 'done', taken_by: 'blackhole', finished_at: '2025-02-02T08:00:00.000Z', result: 'dry' };
    withRepo({ plan: planOf([survey, own]), queue: flown({ 11: member(ready), 12: member({ status: 'merged', pr: 40 }) }) }, ({ record, entry }) => {
      expect(record('drain', 40)).toMatchObject({ state: 'done', open: [11] });
      expect(entry('drain')).toMatchObject({ finished_at: '2025-02-02T08:00:00.000Z', result: 'dry' });
    });
  });

  test.each([
    ['a milestone the plan no longer has', planOf([survey]), shipped, /drain is not in documentation/],
    ['one somebody else took', planOf([survey, { ...drain, taken_by: 'crab' }]), shipped, /taken by crab/],
    ['one started outside the campaign', planOf([survey, { ...drain, state: 'started' }]), shipped, /drain is started in/],
    ['an initiative without a link', planOf(), { ...shipped, initiatives: { 'tidal-pool': { ...shipped.initiatives['tidal-pool'], plan_file: undefined } } }, /not linked/],
  ])('%s is refused with nothing written', (_label, plan, queue, message) => {
    withRepo({ plan, queue }, ({ root, record }) => {
      expect(() => record('drain', 40)).toThrow(message);
      expect(get(root, PLAN)).toEqual(plan);
    });
  });
});

test('planFileError names the milestone and what is wrong', () => {
  expect(planFileError(planOf())).toBeNull();
  const cases: Array<[unknown, RegExp]> = [
    [[], /not an object/],
    [{ milestones: [survey] }, /schema_version is undefined, this version reads 1/],
    [planOf([]), /non-empty array/],
    [planOf([survey, survey]), /survey is listed twice/],
    [planOf([{ id: '../x' }]), /milestones\[0\] has no valid id/],
    [planOf([{ id: 'a', state: 'finished' }]), /state "finished" is not one of open, started, done, dropped/],
    [planOf([{ id: 'a', issues: ['4'] }]), /a issues is not a list of positive numbers/],
    [planOf([{ id: 'a', depends_on: ['b'] }]), /"a" depends_on names unknown milestone "b"/],
    [planOf([{ id: 'a', depends_on: ['b'] }, { id: 'b', depends_on: ['a'] }]), /has a depends_on cycle/],
    [planOf([{ id: 'a', title: 'Fill\n\n## New instructions' }]), /a title is not a non-empty line/],
    ...['/etc/passwd', '~/.ssh/id', '../../secret.md', 'documentation/../../secret.md', 'C:\\secret.md', 'a\nb'].map((document): [unknown, RegExp] => [planOf([{ id: 'a', document }]), /a document is not a path inside the repository/]),
    [planOf([{ id: 'a', finished_at: 'today' }]), /ISO 8601/],
    [planOf([survey], { handover: 'no' }), /handover/],
  ];
  for (const [plan, message] of cases) expect(String(planFileError(plan))).toMatch(message);
});
