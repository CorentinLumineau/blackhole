import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './lib/test-fixtures.ts';

const SCRIPT = path.resolve(import.meta.dir, 'initiative-design.ts');
const run = (args: string[], env: Record<string, string> = {}, cwd = import.meta.dir) => {
  const r = Bun.spawnSync(['bun', 'run', SCRIPT, ...args], { cwd, env: { ...process.env, ...env } });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};
const ready = (over: Record<string, unknown> = {}) => ({ status: 'ready', ac_count: 2, size: 'xs', ...over });
const withQueue = <T>(issues: Record<string, unknown>, fn: (dir: string, file: string) => T): T =>
  withTempDir('initiative-design-cli-', (dir) => {
    const file = path.join(dir, 'queue.json');
    fs.writeFileSync(file, JSON.stringify({ issues }));
    return fn(dir, file);
  });

describe('initiative-design CLI', () => {
  test('prints the proposal, exits 0 and leaves queue.json byte-identical', () => {
    withQueue({ '1': ready({ epic_parent: 5 }), '2': ready({ epic_parent: 5 }) }, (dir, file) => {
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir]);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).milestones).toMatchObject([{ id: 'M1', issues: [1, 2], topic: 'epic:5', budget: { ok: true } }]);
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('reads the protected zones and the default paths from config.json, and refuses a malformed block', () => {
    const issues = { '1': ready({ epic_parent: 5, touch_paths: ['a/x.ts'] }), '2': ready({ epic_parent: 5, touch_paths: ['db/u.ts'] }), '3': ready({ epic_parent: 5, touch_paths: ['src/**'] }) };
    withQueue(issues, (dir) => {
      const milestones = (config: object) => {
        fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
        const r = run(['--campaign-dir', dir]);
        return { code: r.code, issues: r.code === 0 ? JSON.parse(r.out).milestones.map((m: { issues: number[] }) => m.issues).sort((a: number[], b: number[]) => a[0] - b[0]) : null };
      };
      const zones = (solo_paths: unknown) => ({ wave_scheduling: { pr_sizing: { solo_paths } } });
      expect(milestones({})).toEqual({ code: 0, issues: [[1, 2, 3]] });
      expect(milestones(zones(['db/**']))).toEqual({ code: 0, issues: [[1, 3], [2]] });
      expect(milestones({ ...zones(['db/**']), default_touch_paths: ['src/**'] })).toEqual({ code: 0, issues: [[1], [2], [3]] });
      expect(milestones(zones('db/**'))).toEqual({ code: 2, issues: null });
    });
  });

  test('proposes the free issue and lists the one under a configured hold label as held', () => {
    withQueue({ '1': ready({ epic_parent: 5, labels: ['wait'] }), '2': ready({ epic_parent: 5 }) }, (dir) => {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ decisions: { owner_gate: { hold_labels: ['wait'] } } }));
      const out = JSON.parse(run(['--campaign-dir', dir]).out);
      expect(out.milestones.map((m: { issues: number[] }) => m.issues)).toEqual([[2]]);
      expect(out.excluded).toEqual([{ issue: 1, reason: 'held' }]);
    });
  });

  test('puts 12 issues on one surface in one milestone, and splits them by the max_issues of the initiative it designs', () => {
    const issues = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, ready({ touch_paths: ['web/list.tsx'] })]));
    withQueue(issues, (dir, file) => {
      fs.writeFileSync(file, JSON.stringify({ issues, initiatives: { a: { topic: 'A', status: 'active', milestones: [] }, b: { topic: 'B', status: 'active', milestones: [] } } }));
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ wave_scheduling: { pr_sizing: { initiatives: { b: { max_issues: 6 } } } } }));
      const sizes = (...args: string[]) => JSON.parse(run(['--campaign-dir', dir, ...args]).out).milestones.map((m: { issues: number[] }) => m.issues.length);
      expect(sizes()).toEqual([12]);
      expect(sizes('--initiative', 'a')).toEqual([12]);
      expect(sizes('--initiative', 'b')).toEqual([6, 6]);
    });
  });

  test('an empty candidate set prints no milestones and exits 0', () => {
    withQueue({ '1': { status: 'merged' } }, (dir) => {
      const r = run(['--campaign-dir', dir]);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).milestones).toEqual([]);
    });
  });

  test('a dependency cycle exits 1 and still prints', () => {
    withQueue({ '1': ready({ depends_on: [2] }), '2': ready({ depends_on: [1] }) }, (dir) => {
      const r = run(['--campaign-dir', dir]);
      expect(r.code).toBe(1);
      expect(JSON.parse(r.out).cycles).toEqual(['M1', 'M2']);
    });
  });

  test('--initiative applies the started-milestone rule and continues ids; without it every initiative counts', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const issues = { '1': ready({ milestone_id: 'M1', initiative: 'a' }), '2': ready(), '3': ready({ epic_parent: 9 }) };
      const initiatives = { a: { milestones: [{ id: 'M1', issues: [1, 2], status: 'in-flight', depends_on: [], touch_paths: [], pr: null }] } };
      fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues, initiatives }));
      for (const args of [['--initiative', 'a'], []]) {
        const r = run(['--campaign-dir', dir, ...args]);
        const out = JSON.parse(r.out);
        expect(out.excluded).toContainEqual({ issue: 2, reason: 'started-milestone' });
        expect(out.milestones.map((m: { id: string }) => m.id)).toEqual(['M2']);
      }
    });
  });

  test('an issue an answered owner decision holds is excluded, until a later answer releases it', () => {
    withQueue({ '1': ready(), '2': ready() }, (dir) => {
      const hold = { id: 'PD-1', date: '2026-12-22', text: 'hold #2', answer: 'hold until the suite is complete', refs: [2] };
      const decide = (decisions: unknown[]) => fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions }));
      decide([hold]);
      const held = JSON.parse(run(['--campaign-dir', dir]).out);
      expect(held.candidates).toEqual([1]);
      expect(held.excluded).toEqual([{ issue: 2, reason: 'held' }]);
      decide([hold, { ...hold, id: 'PD-2', answer: 'proceed' }]);
      expect(JSON.parse(run(['--campaign-dir', dir]).out).candidates).toEqual([1, 2]);
    });
  });

  test('a malformed owner-decisions.json exits 2: a hold it may carry is not skipped', () => {
    withQueue({ '1': ready() }, (dir) => {
      fs.writeFileSync(path.join(dir, 'owner-decisions.json'), '{');
      const r = run(['--campaign-dir', dir]);
      expect(r.code).toBe(2);
      expect(r.err).toContain('owner-decisions.json');
    });
  });

  test('an unknown --initiative exits 2', () => {
    withQueue({ '1': ready() }, (dir) => expect(run(['--campaign-dir', dir, '--initiative', 'nope']).code).toBe(2));
  });

  test('an unknown flag and a missing queue exit 2', () => {
    expect(run(['--bogus']).code).toBe(2);
    withTempDir('initiative-design-cli-', (dir) => expect(run(['--campaign-dir', dir]).code).toBe(2));
  });

  test('valueless or blank --campaign-dir exits 2 without reading or mutating cwd/.blackhole/queue.json (#3755)', () => {
    withTempDir('initiative-design-cli-', (cwd) => {
      const dotBlackhole = path.join(cwd, '.blackhole');
      fs.mkdirSync(dotBlackhole);
      const dotQueue = path.join(dotBlackhole, 'queue.json');
      const rootQueue = path.join(cwd, 'queue.json');
      const content = JSON.stringify({ issues: { '1': ready({ epic_parent: 5 }), '2': ready({ epic_parent: 5 }) } });
      fs.writeFileSync(dotQueue, content);
      fs.writeFileSync(rootQueue, content);
      const beforeDot = fs.readFileSync(dotQueue);
      const beforeRoot = fs.readFileSync(rootQueue);

      for (const args of [
        ['--campaign-dir', '--apply', '--activate', '--initiative', 'a'],
        ['--campaign-dir'],
        ['--campaign-dir', ''],
        ['--campaign-dir', '   '],
        ['--campaign-dir', '', '--apply', '--activate', '--initiative', 'a'],
        ['--campaign-dir', '   ', '--apply', '--activate', '--initiative', 'a'],
      ]) {
        const r = run(args, {}, cwd);
        expect(r.code).toBe(2);
        expect(r.out).toBe('');
        expect(r.err).toContain('--campaign-dir');
      }
      expect(fs.readFileSync(dotQueue).equals(beforeDot)).toBe(true);
      expect(fs.readFileSync(rootQueue).equals(beforeRoot)).toBe(true);
    });
  });

  test('valueless or blank --initiative exits 2 without widening scope or writing (#3755)', () => {
    withQueue({ '1': ready({ epic_parent: 5 }), '2': ready({ epic_parent: 5 }) }, (dir, file) => {
      const before = fs.readFileSync(file);
      for (const args of [
        ['--campaign-dir', dir, '--initiative'],
        ['--campaign-dir', dir, '--initiative', '--apply'],
        ['--campaign-dir', dir, '--initiative', '--apply', '--activate'],
        ['--campaign-dir', dir, '--initiative', ''],
        ['--campaign-dir', dir, '--initiative', '   '],
        ['--campaign-dir', dir, '--apply', '--activate', '--initiative', ''],
        ['--campaign-dir', dir, '--apply', '--activate', '--initiative', '   '],
      ]) {
        const r = run(args);
        expect(r.code).toBe(2);
        expect(r.out).toBe('');
        expect(r.err).toContain('--initiative');
      }
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });
});

describe('initiative-design CLI --apply --activate', () => {
  const APPLY = ['--apply', '--activate'];
  const readQueue = (file: string) => JSON.parse(fs.readFileSync(file, 'utf-8'));
  const snapshots = (dir: string) => (fs.existsSync(path.join(dir, 'archive')) ? fs.readdirSync(path.join(dir, 'archive')).filter((n) => /^queue-.*\.json$/.test(n)).sort() : []);
  const epic = () => ({ '1': ready({ epic_parent: 5 }), '2': ready({ epic_parent: 5 }) });

  test('--apply --activate without --initiative exits 2 and writes nothing', () => {
    withQueue(epic(), (dir, file) => {
      const before = fs.readFileSync(file);
      expect(run(['--campaign-dir', dir, ...APPLY]).code).toBe(2);
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('--apply without --activate exits 2', () => {
    withQueue(epic(), (dir, file) => {
      const before = fs.readFileSync(file);
      expect(run(['--campaign-dir', dir, '--apply', '--initiative', 'a']).code).toBe(2);
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('--activate without --apply and --topic without --apply exit 2', () => {
    withQueue(epic(), (dir, file) => {
      const before = fs.readFileSync(file);
      expect(run(['--campaign-dir', dir, '--activate', '--initiative', 'a']).code).toBe(2);
      expect(run(['--campaign-dir', dir, '--topic', 'T']).code).toBe(2);
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('--apply --activate stamps refreshed_at on the queue it writes (#2889)', () => {
    withQueue(epic(), (dir, file) => {
      const before = Date.now();
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']).code).toBe(0);
      expect(Date.parse(readQueue(file).refreshed_at)).toBeGreaterThanOrEqual(before);
    });
  });

  test('--apply --activate installs an active initiative and snapshots the queue', () => {
    withQueue(epic(), (dir, file) => {
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out)).toEqual({ schema_version: 1, applied: true, initiative: 'a', milestones: ['M1'] });
      const q = readQueue(file);
      expect(q.initiatives.a).toMatchObject({ topic: 'a', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'pending', pr: null }] });
      expect(q.issues).toEqual(JSON.parse(before.toString()).issues);
      const snaps = snapshots(dir);
      expect(snaps).toHaveLength(1);
      expect(fs.readFileSync(path.join(dir, 'archive', snaps[0])).equals(before)).toBe(true);
    });
  });

  test('--apply --activate leaves a held issue out and writes no derived hold note into the queue', () => {
    withQueue({ ...epic(), '3': ready({ epic_parent: 5 }) }, (dir, file) => {
      const before = readQueue(file);
      const hold = { id: 'PD-1', date: '2026-12-22', text: 'hold #3', answer: 'hold until the suite is complete', refs: [3] };
      fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [hold] }));
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']).code).toBe(0);
      const q = readQueue(file);
      expect(q.initiatives.a.milestones.flatMap((m: { issues: number[] }) => m.issues)).toEqual([1, 2]);
      expect(q.issues).toEqual(before.issues);
    });
  });

  test('--topic names a new initiative', () => {
    withQueue(epic(), (dir, file) => {
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a', '--topic', 'Billing']).code).toBe(0);
      expect(readQueue(file).initiatives.a.topic).toBe('Billing');
    });
  });

  test('--perpetual marks a new initiative, and is absent without the flag', () => {
    withQueue(epic(), (dir, file) => {
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a', '--perpetual']).code).toBe(0);
      expect(readQueue(file).initiatives.a.perpetual).toBe(true);
    });
    withQueue(epic(), (dir, file) => {
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']).code).toBe(0);
      expect('perpetual' in readQueue(file).initiatives.a).toBe(false);
    });
  });

  test('--perpetual without --apply exits 2 and writes nothing', () => {
    withQueue(epic(), (dir, file) => {
      const before = fs.readFileSync(file);
      expect(run(['--campaign-dir', dir, '--initiative', 'a', '--perpetual']).code).toBe(2);
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('--apply --activate leaves the queue unchanged and exits non-zero when the guard refuses', () => {
    withQueue({ ...epic(), '9': ready({ initiative: 'ghost', milestone_id: 'M1', status: 'blocked' }) }, (dir, file) => {
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']);
      expect(r.code).not.toBe(0);
      expect(r.err).toContain('queue write refused');
      expect(fs.readFileSync(file).equals(before)).toBe(true);
      expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    });
  });

  test('--apply --activate prunes archive snapshots to the retention', () => {
    withQueue(epic(), (dir, file) => {
      const before = fs.readFileSync(file);
      const archive = path.join(dir, 'archive');
      fs.mkdirSync(archive);
      for (const stamp of ['2020-01-01T00-00-00-000Z', '2020-01-02T00-00-00-000Z']) fs.writeFileSync(path.join(archive, `queue-${stamp}.json`), '{}');
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a'], { BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION: '1' }).code).toBe(0);
      const snaps = snapshots(dir);
      expect(snaps).toHaveLength(1);
      expect(snaps[0]).not.toContain('2020');
      expect(fs.readFileSync(path.join(archive, snaps[0])).equals(before)).toBe(true);
    });
  });

  test('--apply --activate on an existing initiative keeps started milestones and continues ids', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const started = { id: 'M1', issues: [1], status: 'in-flight', depends_on: [], touch_paths: [], pr: null };
      const issues = { '1': ready({ milestone_id: 'M1', initiative: 'a' }), '2': ready({ epic_parent: 9 }), '3': ready({ epic_parent: 9 }) };
      fs.writeFileSync(file, JSON.stringify({ issues, initiatives: { a: { topic: 'T', status: 'active', milestones: [started] } } }));
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']).code).toBe(0);
      const ms = readQueue(file).initiatives.a.milestones;
      expect(ms[0]).toEqual(started);
      expect(ms.map((m: { id: string }) => m.id)).toEqual(['M1', 'M2']);
      expect(ms[1]).toMatchObject({ issues: [2, 3], status: 'pending' });
    });
  });

  test('a second --apply --activate run writes nothing', () => {
    withQueue(epic(), (dir, file) => {
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']).code).toBe(0);
      const applied = fs.readFileSync(file);
      const snapsBefore = snapshots(dir);
      const second = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']);
      expect(second.code).toBe(0);
      expect(JSON.parse(second.out)).toEqual({ schema_version: 1, applied: false, initiative: 'a', milestones: ['M1'] });
      expect(fs.readFileSync(file).equals(applied)).toBe(true);
      expect(snapshots(dir)).toEqual(snapsBefore);
    });
  });

  test('--apply --activate does not apply a proposal with a cycle', () => {
    withQueue({ '1': ready({ depends_on: [2] }), '2': ready({ depends_on: [1] }) }, (dir, file) => {
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']);
      expect(r.code).toBe(1);
      expect(JSON.parse(r.out).cycles.length).toBeGreaterThan(0);
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('--apply --activate refuses a done initiative', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const done = { id: 'M1', issues: [1], status: 'done', depends_on: [], touch_paths: [], pr: 3 };
      fs.writeFileSync(file, JSON.stringify({ issues: { '2': ready() }, initiatives: { a: { topic: 'T', status: 'done', milestones: [done] } } }));
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('done');
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('--apply --activate refuses a new design of an initiative taken from a plan file, and still sets its brief', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const linked = { topic: 'a', status: 'active', plan_file: 'documentation/milestones/a/plan.json', milestones: [{ id: 'drain', issues: [1], status: 'pending' }] };
      fs.writeFileSync(file, JSON.stringify({ issues: { '1': ready(), '2': ready() }, initiatives: { a: linked } }));
      const before = fs.readFileSync(file, 'utf-8');
      const apply = (...extra: string[]) => run(['--campaign-dir', dir, '--initiative', 'a', '--apply', '--activate', ...extra]);
      for (const r of [apply(), apply('--perpetual')]) {
        expect(r.code).toBe(1);
        expect(r.err).toContain('takes its milestones from documentation/milestones/a/plan.json');
      }
      expect(fs.readFileSync(file, 'utf-8')).toBe(before);
      const brief = path.join(dir, 'brief.json');
      fs.writeFileSync(brief, JSON.stringify({ goals: ['g'] }));
      expect(apply('--brief', brief).code).toBe(0);
      expect(JSON.parse(fs.readFileSync(file, 'utf-8')).initiatives.a).toEqual({ ...linked, brief: { goals: ['g'] } });
    });
  });

  test('--apply --activate writes the ids --initiative prints when the initiative has a pending milestone', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const started = { id: 'M1', issues: [1], status: 'in-flight', depends_on: [], touch_paths: [], pr: null };
      const stale = { id: 'M2', issues: [2], status: 'pending', depends_on: [], touch_paths: [], pr: null };
      const issues = { '1': ready({ milestone_id: 'M1', initiative: 'a' }), '2': ready({ epic_parent: 9 }), '3': ready({ epic_parent: 9 }) };
      fs.writeFileSync(file, JSON.stringify({ issues, initiatives: { a: { topic: 'T', status: 'active', milestones: [started, stale] } } }));
      const printed = JSON.parse(run(['--campaign-dir', dir, '--initiative', 'a']).out).milestones.map((m: { id: string }) => m.id);
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']).code).toBe(0);
      expect(readQueue(file).initiatives.a.milestones.map((m: { id: string }) => m.id)).toEqual(['M1', ...printed]);
      expect(printed).toEqual(['M2']);
    });
  });

  test('--apply --activate never proposes a member of another initiative\'s milestone', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const other = { id: 'M1', issues: [1, 2], status: 'pending', depends_on: [], touch_paths: [], pr: null };
      fs.writeFileSync(file, JSON.stringify({ issues: epic(), initiatives: { y: { topic: 'Y', status: 'active', milestones: [other] } } }));
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'z']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('nothing to apply');
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('an empty --topic, or one renaming an existing initiative, exits 2 and writes nothing', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      fs.writeFileSync(file, JSON.stringify({ issues: epic(), initiatives: { a: { topic: 'T', status: 'active', milestones: [] } } }));
      const before = fs.readFileSync(file);
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'b', '--topic', '']).code).toBe(2);
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a', '--topic', 'Other']).code).toBe(2);
      expect(fs.readFileSync(file).equals(before)).toBe(true);
      expect(snapshots(dir)).toEqual([]);
    });
  });

  test('a re-run over the same initiative written with another key order writes nothing', () => {
    withQueue(epic(), (dir, file) => {
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']).code).toBe(0);
      const q = readQueue(file);
      const [m] = q.initiatives.a.milestones;
      q.initiatives.a = { milestones: [{ status: m.status, pr: m.pr, depends_on: m.depends_on, touch_paths: m.touch_paths, issues: m.issues, id: m.id }], status: 'active', topic: 'a' };
      fs.writeFileSync(file, JSON.stringify(q));
      const reordered = fs.readFileSync(file);
      const snapsBefore = snapshots(dir);
      expect(JSON.parse(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']).out).applied).toBe(false);
      expect(fs.readFileSync(file).equals(reordered)).toBe(true);
      expect(snapshots(dir)).toEqual(snapsBefore);
    });
  });

  test('--brief sets the brief of a new initiative, a later apply keeps it, and replacing it changes nothing else', () => {
    withQueue(epic(), (dir, file) => {
      const briefFile = path.join(dir, 'brief.json');
      const apply = (brief?: object) => {
        if (brief) fs.writeFileSync(briefFile, JSON.stringify(brief));
        return run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a', ...(brief ? ['--brief', briefFile] : [])]);
      };
      expect(apply({ goals: ['g'], not_goals: ['n'] }).code).toBe(0);
      const first = readQueue(file).initiatives.a;
      expect(first.brief).toEqual({ goals: ['g'], not_goals: ['n'] });

      const q = readQueue(file);
      for (const n of ['1', '2']) Object.assign(q.issues[n], { initiative: 'a', milestone_id: 'M1' });
      fs.writeFileSync(file, JSON.stringify({ ...q, issues: { ...q.issues, '3': ready() } }));
      expect(apply().code).toBe(0);
      expect(readQueue(file).initiatives.a).toMatchObject({ brief: first.brief, milestones: [{ id: 'M1' }, { id: 'M2' }] });

      const queue = readQueue(file);
      Object.assign(queue.issues['3'], { status: 'blocked' });
      Object.assign(queue.issues, { '4': ready({ depends_on: [5] }), '5': ready({ depends_on: [4] }), '6': ready() });
      fs.writeFileSync(file, JSON.stringify(queue));
      expect(apply({ not_goals: ['m'] }).code).toBe(0);
      expect(readQueue(file).initiatives).toEqual({ a: { ...queue.initiatives.a, brief: { not_goals: ['m'] } } });
      const saved = snapshots(dir);
      expect(JSON.parse(apply({ not_goals: ['m'] }).out).applied).toBe(false);
      expect(snapshots(dir)).toEqual(saved);
    });
  });

  describe('--drain', () => {
    const drainOf = (id: string, issue: number) => ({ id, issues: [issue], drain: { prs: [issue * 10], stale_hours: 24 } });
    const apply = (dir: string, drains?: unknown, ...more: string[]) => {
      const drainFile = path.join(dir, 'drain.json');
      if (drains) fs.writeFileSync(drainFile, JSON.stringify(drains));
      return run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a', ...(drains ? ['--drain', drainFile] : []), ...more]);
    };
    const shape = (file: string) => readQueue(file).initiatives.a.milestones.map((m: { id: string; depends_on: string[] }) => [m.id, m.depends_on]);
    const issues = () => ({ '1': ready(), '2': ready({ depends_on: [1] }), '7': ready({ pr: 70 }), '8': ready({ pr: 80 }) });

    test('puts the drain milestones first and every designed milestone behind them, also on a later run', () => {
      withQueue(issues(), (dir, file) => {
        expect(JSON.parse(apply(dir, [drainOf('D1', 7), drainOf('D2', 8)]).out)).toEqual({ schema_version: 1, applied: true, initiative: 'a', milestones: ['D1', 'D2', 'M1', 'M2'] });
        expect(shape(file)).toEqual([['D1', []], ['D2', []], ['M1', ['D1', 'D2']], ['M2', ['D1', 'D2', 'M1']]]);
        expect(readQueue(file).initiatives.a.milestones[0]).toMatchObject({ status: 'pending', pr: null, drain: { prs: [70], stale_hours: 24 } });
        expect(JSON.parse(apply(dir).out).applied).toBe(false);

        const q = readQueue(file);
        q.initiatives.a.milestones[0].status = 'closed';
        fs.writeFileSync(file, JSON.stringify({ ...q, issues: { ...q.issues, '3': ready() } }));
        expect(apply(dir).code).toBe(0);
        expect(shape(file)).toEqual([['D1', []], ['D2', []], ['M1', ['D2']], ['M2', ['D2', 'M1']], ['M3', ['D2']]]);
      });
    });

    test('adds one to an existing initiative with no ready issue, and refuses an id that is taken', () => {
      withQueue({ '7': ready({ pr: 70 }), '8': ready({ pr: 80 }) }, (dir, file) => {
        expect(apply(dir, [drainOf('D1', 7)]).code).toBe(0);
        const before = fs.readFileSync(file);
        const again = apply(dir, [drainOf('D1', 8)]);
        expect(again.code).toBe(2);
        expect(again.err).toContain('already has a milestone D1');
        expect(fs.readFileSync(file).equals(before)).toBe(true);
        expect(apply(dir, [drainOf('D2', 8)]).code).toBe(0);
        expect(shape(file)).toEqual([['D1', []], ['D2', []]]);
      });
    });

    test('goes with --brief and --stop-rules in one write', () => {
      withQueue(issues(), (dir, file) => {
        const brief = path.join(dir, 'brief.json');
        fs.writeFileSync(brief, JSON.stringify({ goals: ['g'] }));
        expect(apply(dir, [drainOf('D1', 7)]).code).toBe(0);
        expect(apply(dir, [drainOf('D2', 8)], '--brief', brief).code).toBe(0);
        expect(readQueue(file).initiatives.a.brief).toEqual({ goals: ['g'] });
        expect(shape(file)[2]).toEqual(['M1', ['D1', 'D2']]);
      });
    });

    test('without --apply, or with a malformed file, exits 2 and writes nothing', () => {
      withQueue(issues(), (dir, file) => {
        const bad = apply(dir, [{ ...drainOf('M1', 7) }]);
        expect(bad.code).toBe(2);
        expect(bad.err).toContain('is not D<number>');
        expect(readQueue(file).initiatives).toBeUndefined();

        expect(apply(dir, [drainOf('D1', 7)]).code).toBe(0);
        const before = fs.readFileSync(file);
        fs.writeFileSync(path.join(dir, 'drain.json'), JSON.stringify([drainOf('D2', 8)]));
        const alone = run(['--campaign-dir', dir, '--initiative', 'a', '--drain', path.join(dir, 'drain.json')]);
        expect(alone.code).toBe(2);
        expect(alone.err).toContain('--topic and --drain need them');
        expect(fs.readFileSync(file).equals(before)).toBe(true);
      });
    });

    test('with no issue free to cluster, the pending milestones stay and wait on the new drain', () => {
      const dispatch = { receipt_id: 'r', role: 'router', step: 'router', at: '2026-12-22T00:00:00Z' };
      withQueue(issues(), (dir, file) => {
        expect(apply(dir).code).toBe(0);
        const q = readQueue(file);
        const busy = { '1': ready({ dispatch }), '2': ready({ dispatch }) };
        fs.writeFileSync(file, JSON.stringify({ ...q, issues: { ...q.issues, ...busy } }));
        expect(JSON.parse(apply(dir, [drainOf('D1', 7)]).out).milestones).toEqual(['D1', 'M1', 'M2']);
        expect(shape(file)).toEqual([['D1', []], ['M1', ['D1']], ['M2', ['D1', 'M1']]]);
        expect(readQueue(file).initiatives.a.milestones[1].issues).toEqual([1]);
      });
    });

    test('an issue a finished drain leaves unfinished joins a later milestone, of this initiative or another', () => {
      withQueue({ '7': ready({ pr: 70 }) }, (dir, file) => {
        expect(apply(dir, [drainOf('D1', 7)]).code).toBe(0);
        const q = readQueue(file);
        const proposed = (initiative: string) => JSON.parse(run(['--campaign-dir', dir, '--initiative', initiative]).out);
        const other = { topic: 'B', status: 'active', milestones: [{ id: 'M1', issues: [99], status: 'merged' }] };
        const write = (status: string) => fs.writeFileSync(file, JSON.stringify({ ...q, issues: { '7': ready({ pr: null }) }, initiatives: { a: { ...q.initiatives.a, milestones: [{ ...q.initiatives.a.milestones[0], status }] }, b: other } }));
        write('pending');
        expect(proposed('a').excluded).toEqual([{ issue: 7, reason: 'started-milestone' }]);
        expect(proposed('b').excluded).toEqual([{ issue: 7, reason: 'has-initiative' }]);
        write('closed');
        expect(proposed('a').candidates).toEqual([7]);
        expect(proposed('b').candidates).toEqual([7]);
      });
    });

    test('the claim of a finished drain is cleared when a later milestone takes the issue, one of an open drain is not', () => {
      withQueue({ '7': ready({ pr: 70 }) }, (dir, file) => {
        expect(apply(dir, [drainOf('D1', 7)]).code).toBe(0);
        const q = readQueue(file);
        const write = (status: string) => fs.writeFileSync(file, JSON.stringify({ ...q, issues: { '7': ready({ pr: null, initiative: 'a', milestone_id: 'D1' }) }, initiatives: { a: { ...q.initiatives.a, milestones: [{ ...q.initiatives.a.milestones[0], status }] } } }));
        write('in-flight');
        expect(apply(dir).code).toBe(1);
        write('closed');
        expect(apply(dir).code).toBe(0);
        expect(shape(file)).toEqual([['D1', []], ['M1', []]]);
        expect(readQueue(file).issues['7']).not.toHaveProperty('initiative');
        expect(readQueue(file).issues['7']).not.toHaveProperty('milestone_id');
      });
    });
  });

  test('--brief without --apply, with no file, or with a file that holds no brief exits 2 and writes nothing', () => {
    withQueue(epic(), (dir, file) => {
      const before = fs.readFileSync(file);
      const bad = path.join(dir, 'brief.json');
      fs.writeFileSync(bad, JSON.stringify({ non_goals: ['x'] }));
      const target = ['--campaign-dir', dir, '--initiative', 'a'];
      expect(run([...target, '--brief', bad]).err).toContain('--brief and --stop-rules need them');
      expect(run([...target, ...APPLY, '--brief']).err).toContain('--brief needs a file');
      const r = run([...target, ...APPLY, '--brief', bad]);
      expect(r.code).toBe(2);
      expect(r.err).toContain('unknown field "non_goals"');
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  const paused = (over: object = {}) => ({ topic: 'T', status: 'paused', pause_reason: 'max_consecutive_failures 1: 1 in a row', stop_rules: { max_consecutive_failures: 1 }, failed_prs: [{ pr: 9, at: '2026-12-20T00:00:00Z' }], milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }], ...over });

  test('--resume sets a paused initiative active again with its milestones as they were, and takes new rules', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const rules = path.join(dir, 'rules.json');
      fs.writeFileSync(file, JSON.stringify({ issues: epic(), initiatives: { a: paused(), b: paused() } }));
      fs.writeFileSync(rules, JSON.stringify({ max_consecutive_failures: 4 }));
      const r = run(['--campaign-dir', dir, '--resume', '--initiative', 'a', '--stop-rules', rules]);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out)).toEqual({ schema_version: 1, resumed: true, initiative: 'a', was: paused().pause_reason });
      const { a, b } = readQueue(file).initiatives;
      expect(a).toEqual({ topic: 'T', status: 'active', resumed_at: expect.any(String), stop_rules: { max_consecutive_failures: 4 }, milestones: paused().milestones });
      expect(b).toEqual(paused());
      expect(snapshots(dir)).toHaveLength(1);
    });
  });

  test('--resume takes an initiative the plan already holds though no sync recorded the pause', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const { pause_reason: _reason, ...broken } = paused({ status: 'active' });
      fs.writeFileSync(file, JSON.stringify({ issues: epic(), initiatives: { a: broken } }));
      const r = run(['--campaign-dir', dir, '--resume', '--initiative', 'a']);
      expect(JSON.parse(r.out)).toMatchObject({ resumed: true, was: expect.stringContaining('#9') });
      const { a } = readQueue(file).initiatives;
      expect(a).toMatchObject({ status: 'active', resumed_at: expect.any(String) });
      expect(a.failed_prs).toBeUndefined();
    });
  });

  test('an apply on a paused initiative, a resume of an active one, and mixed modes write nothing', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const { pause_reason: _reason, ...active } = paused({ status: 'active', failed_prs: undefined });
      fs.writeFileSync(file, JSON.stringify({ issues: { ...epic(), '3': ready() }, initiatives: { a: paused(), b: active } }));
      const before = fs.readFileSync(file);
      const target = ['--campaign-dir', dir, '--initiative'];
      const refused = run([...target, 'a', ...APPLY]);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain('--resume sets it active again');
      const notPaused = run([...target, 'b', '--resume']);
      expect(notPaused.code).toBe(1);
      expect(notPaused.err).toContain('is active, not paused');
      for (const args of [[...target, 'a', '--resume', ...APPLY], [...target, 'nope', '--resume'], ['--campaign-dir', dir, '--resume'], [...target, 'a', '--stop-rules', file], [...target, 'a', '--resume', '--stop-rules', file]]) expect(run(args).code).toBe(2);
      expect(fs.readFileSync(file).equals(before)).toBe(true);
    });
  });

  test('--apply --activate refuses an active initiative with an unrecorded live max_consecutive_failures pause and leaves queue.json untouched (#3758)', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const { pause_reason: _reason, ...broken } = paused({ status: 'active' });
      fs.writeFileSync(file, JSON.stringify({ issues: { ...epic(), '3': ready() }, initiatives: { a: broken } }));
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('is paused');
      expect(r.err).toContain('max_consecutive_failures 1');
      expect(r.err).toContain('#9');
      expect(r.err).toContain('--resume sets it active again');
      expect(fs.readFileSync(file).equals(before)).toBe(true);
      expect(snapshots(dir)).toEqual([]);
    });
  });

  test('--apply --activate --stop-rules refuses an active initiative with an unrecorded live stop-rule pause (#3758)', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const rules = path.join(dir, 'rules.json');
      const { pause_reason: _reason, ...broken } = paused({ status: 'active' });
      fs.writeFileSync(file, JSON.stringify({ issues: { ...epic(), '3': ready() }, initiatives: { a: broken } }));
      fs.writeFileSync(rules, JSON.stringify({ max_consecutive_failures: 5 }));
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a', '--stop-rules', rules]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('is paused');
      expect(r.err).toContain('max_consecutive_failures 1');
      expect(r.err).toContain('--resume sets it active again');
      expect(fs.readFileSync(file).equals(before)).toBe(true);
      expect(snapshots(dir)).toEqual([]);
    });
  });

  test('--apply --activate refuses an active initiative with an unrecorded live min_kpi_delta pause from a loop ledger (#3758)', () => {
    withTempDir('initiative-design-cli-', (root) => {
      const dir = path.join(root, '.blackhole');
      fs.mkdirSync(path.join(dir, 'loops'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'metrics'), { recursive: true });
      const file = path.join(dir, 'queue.json');
      fs.writeFileSync(
        file,
        JSON.stringify({
          issues: { ...epic(), '3': ready() },
          initiatives: { a: { topic: 'T', status: 'active', stop_rules: { min_kpi_delta: 2 }, milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }] } },
        }),
      );
      fs.writeFileSync(
        path.join(dir, 'loops', 'debt.json'),
        JSON.stringify({
          id: 'debt',
          metric_cmd: 'echo 1',
          direction: 'lower',
          min_delta: 1,
          runs: 1,
          guard_cmds: [],
          guard_metrics: [],
          metric_paths: [],
          max_budget: { attempts: 3, minutes: 10 },
          initiative: { id: 'a', milestone: 'M1' },
          scope_version: 1,
        }),
      );
      fs.writeFileSync(
        path.join(dir, 'metrics', 'debt.jsonl'),
        `${JSON.stringify({
          date: '2026-12-20T00:00:00Z',
          loop: 'debt',
          commit: 'bbb',
          base: 'aaa',
          before: 10,
          after: 9,
          delta: -1,
          verdict: 'kept',
          command_hash: 'h',
          method_version: '1',
          scope_version: 1,
          initiative: 'a',
          milestone: 'M1',
          pr: null,
        })}\n`,
      );
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('is paused');
      expect(r.err).toContain('min_kpi_delta 2');
      expect(r.err).toContain('--resume sets it active again');
      expect(fs.readFileSync(file).equals(before)).toBe(true);
      expect(snapshots(dir)).toEqual([]);
    });
  });

  test('--stop-rules is set with the apply that activates the initiative', () => {
    withQueue(epic(), (dir, file) => {
      const rules = path.join(dir, 'rules.json');
      fs.writeFileSync(rules, JSON.stringify({ min_kpi_delta: 1 }));
      expect(run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a', '--stop-rules', rules]).code).toBe(0);
      expect(readQueue(file).initiatives.a.stop_rules).toEqual({ min_kpi_delta: 1 });
    });
  });

  test('--apply --activate with nothing left to propose exits 1 and writes nothing', () => {
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      const started = { id: 'M1', issues: [1], status: 'in-flight', depends_on: [], touch_paths: [], pr: null };
      fs.writeFileSync(file, JSON.stringify({ issues: { '1': ready({ milestone_id: 'M1', initiative: 'a' }) }, initiatives: { a: { topic: 'T', status: 'active', milestones: [started] } } }));
      const before = fs.readFileSync(file);
      const r = run(['--campaign-dir', dir, ...APPLY, '--initiative', 'a']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('nothing to apply');
      expect(fs.readFileSync(file).equals(before)).toBe(true);
      expect(snapshots(dir)).toEqual([]);
    });
  });
});

describe('initiative-design CLI --extend', () => {
  const APPLY = ['--apply', '--activate'];
  const ms = (id: string, issues: number[], extra: Record<string, unknown> = {}) => ({ id, issues, depends_on: [], touch_paths: [], pr: null, status: 'pending', ...extra });
  const at = (path: string, over: Record<string, unknown> = {}) => ready({ touch_paths: [path], ...over });
  const initiative = (over: Record<string, unknown> = {}) => ({ topic: 'T', status: 'active', milestones: [ms('M1', [1]), ms('M2', [2])], ...over });
  const issues = () => ({ '1': at('a/x.ts'), '2': at('b/y.ts'), '3': at('a/x.ts'), '4': at('c/z.ts') });
  const withInitiative = (a: object, queueIssues: object, fn: (dir: string, file: string, go: (...more: string[]) => ReturnType<typeof run>) => void) =>
    withTempDir('initiative-design-cli-', (dir) => {
      const file = path.join(dir, 'queue.json');
      fs.writeFileSync(file, JSON.stringify({ issues: queueIssues, initiatives: { a } }));
      fn(dir, file, (...more) => run(['--campaign-dir', dir, '--initiative', 'a', '--extend', ...more]));
    });
  const unchanged = (file: string, before: Buffer) => expect(fs.readFileSync(file).equals(before)).toBe(true);

  test('prints what each milestone would gain and which are new, and writes nothing', () => {
    withInitiative(initiative(), issues(), (_dir, file, go) => {
      const before = fs.readFileSync(file);
      const r = go();
      expect(r.code).toBe(0);
      const out = JSON.parse(r.out);
      expect(out.extended.map((e: { id: string; added: number[] }) => [e.id, e.added])).toEqual([['M1', [3]]]);
      expect(out.milestones.map((m: { id: string; issues: number[] }) => [m.id, m.issues])).toEqual([['M3', [4]]]);
      unchanged(file, before);
    });
  });

  test('--apply --activate installs it, and a second run leaves the file as it is', () => {
    withInitiative(initiative(), issues(), (dir, file, go) => {
      const before = JSON.parse(fs.readFileSync(file, 'utf-8'));
      const r = go(...APPLY);
      expect(JSON.parse(r.out)).toEqual({ schema_version: 1, applied: true, initiative: 'a', milestones: ['M1', 'M2', 'M3'], extended: [{ id: 'M1', added: [3] }], created: ['M3'] });
      const q = JSON.parse(fs.readFileSync(file, 'utf-8'));
      const [m1, m2, m3] = q.initiatives.a.milestones;
      expect(m1).toMatchObject({ id: 'M1', issues: [1, 3], touch_paths: ['a/x.ts'] });
      expect(JSON.stringify(m2)).toBe(JSON.stringify(before.initiatives.a.milestones[1]));
      expect(m3).toMatchObject({ id: 'M3', issues: [4], status: 'pending' });
      expect(q.issues).toEqual(before.issues);

      const applied = fs.readFileSync(file);
      const snapshots = fs.readdirSync(path.join(dir, 'archive'));
      const again = go(...APPLY);
      expect(again.code).toBe(0);
      expect(JSON.parse(again.out)).toEqual({ schema_version: 1, applied: false, initiative: 'a', milestones: ['M1', 'M2', 'M3'], extended: [], created: [] });
      unchanged(file, applied);
      expect(fs.readdirSync(path.join(dir, 'archive'))).toEqual(snapshots);
    });
  });

  test('a cycle among what it proposes exits 1 and writes nothing', () => {
    withInitiative(initiative(), { '1': at('a/x.ts'), '2': at('b/y.ts'), '3': at('c/z.ts', { depends_on: [4] }), '4': at('d/w.ts', { depends_on: [3] }) }, (_dir, file, go) => {
      const before = fs.readFileSync(file);
      const r = go(...APPLY);
      expect(r.code).toBe(1);
      expect(JSON.parse(r.out).cycles).toEqual(['M3', 'M4']);
      unchanged(file, before);
    });
  });

  const installed = (file: string) => JSON.parse(fs.readFileSync(file, 'utf-8')).initiatives.a.milestones.map((m: { id: string; issues: number[]; depends_on: string[] }) => [m.id, m.issues, m.depends_on]);

  test('a join that would close a cycle over an emptied milestone is refused, and the rest is installed', () => {
    const emptied = ms('M2', [2], { status: 'closed', depends_on: ['M1'], dropped: [{ issue: 2, reason: 'closed', at: '2026-01-01T00:00:00Z' }] });
    const queueIssues = { '1': at('a/x.ts'), '2': at('b/y.ts', { status: 'closed' }), '3': at('c/z.ts'), '4': at('a/x.ts', { depends_on: [3] }), '5': at('e/v.ts') };
    withInitiative(initiative({ milestones: [ms('M1', [1]), emptied, ms('M3', [3], { depends_on: ['M2'] })] }), queueIssues, (_dir, file, go) => {
      expect(go(...APPLY).code).toBe(0);
      expect(installed(file)).toEqual([['M1', [1], []], ['M2', [2], ['M1']], ['M3', [3], ['M2']], ['M4', [4], ['M3']], ['M5', [5], []]]);
    });
  });

  test('an issue an existing milestone waits on in a circle is left out, and the rest is installed', () => {
    const queueIssues = { '1': at('a/x.ts'), '2': at('a/x.ts', { depends_on: [3] }), '3': at('c/z.ts', { depends_on: [1] }), '5': at('e/v.ts') };
    withInitiative(initiative({ milestones: [ms('M1', [1, 2])] }), queueIssues, (_dir, file, go) => {
      expect(JSON.parse(go().out).excluded).toContainEqual({ issue: 3, reason: 'would-cycle' });
      expect(go(...APPLY).code).toBe(0);
      expect(installed(file)).toEqual([['M1', [1, 2], []], ['M2', [5], []]]);
    });
  });

  test('an issue a merged milestone holds as claimed elsewhere is installed in a new one', () => {
    const merged = ms('M1', [1, 2], { status: 'merged', dropped: [{ issue: 2, reason: 'claimed-elsewhere', at: '2026-01-01T00:00:00Z' }] });
    withInitiative(initiative({ perpetual: true, milestones: [merged] }), { '1': at('a/x.ts', { status: 'merged' }), '2': at('b/y.ts') }, (_dir, file, go) => {
      expect(go(...APPLY).code).toBe(0);
      expect(installed(file)).toEqual([['M1', [1, 2], []], ['M2', [2], []]]);
    });
  });

  test.each([
    ['done', { status: 'done' }, 'is done'],
    ['paused', { status: 'paused', pause_reason: 'owner' }, 'is paused'],
    ['taken from a plan file', { plan_file: 'documentation/milestones/a/plan.json' }, 'takes its milestones from'],
  ])('an initiative that is %s is refused, printing or applying',(_name, over, message) => {
    withInitiative(initiative(over), issues(), (_dir, file, go) => {
      const before = fs.readFileSync(file);
      for (const r of [go(), go(...APPLY)]) {
        expect(r.code).toBe(1);
        expect(r.err).toContain(message);
        expect(r.out).toBe('');
      }
      unchanged(file, before);
    });
  });

  test('an unknown initiative, a missing one or a flag that belongs to a design exits 2 and writes nothing', () => {
    withInitiative(initiative(), issues(), (dir, file) => {
      const before = fs.readFileSync(file);
      const target = ['--campaign-dir', dir, '--extend'];
      for (const apply of [[], APPLY]) {
        const r = run([...target, '--initiative', 'nope', ...apply]);
        expect(r.code).toBe(2);
        expect(r.err).toContain('unknown initiative nope');
      }
      for (const more of [['--topic', 'T'], ['--perpetual'], ['--brief', file], ['--stop-rules', file], ['--drain', file], ['--resume']]) {
        for (const apply of [[], APPLY]) {
          const r = run([...target, '--initiative', 'a', ...apply, ...more]);
          expect(r.code).toBe(2);
          expect(r.out).toBe('');
        }
      }
      expect(run(target).code).toBe(2);
      expect(run([...target, ...APPLY]).code).toBe(2);
      expect(run(['--campaign-dir', dir, '--initiative', 'a', '--extend', 'yes']).code).toBe(2);
      unchanged(file, before);
    });
  });

  test('without --extend the pending milestones are still designed again', () => {
    withInitiative(initiative(), issues(), (dir) => {
      const out = JSON.parse(run(['--campaign-dir', dir, '--initiative', 'a']).out);
      expect(out.milestones.map((m: { id: string; issues: number[] }) => [m.id, m.issues])).toEqual([['M1', [1, 3]], ['M2', [2]], ['M3', [4]]]);
      expect('extended' in out).toBe(false);
    });
  });
});
