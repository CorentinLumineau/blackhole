import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './lib/test-fixtures.ts';

const SCRIPT = path.resolve(import.meta.dir, 'initiative-design.ts');
const run = (args: string[]) => {
  const r = Bun.spawnSync(['bun', 'run', SCRIPT, ...args], { cwd: import.meta.dir });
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
});
