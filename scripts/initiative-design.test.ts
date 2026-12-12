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

  test('an unknown flag and a missing queue exit 2', () => {
    expect(run(['--bogus']).code).toBe(2);
    withTempDir('initiative-design-cli-', (dir) => expect(run(['--campaign-dir', dir]).code).toBe(2));
  });
});
