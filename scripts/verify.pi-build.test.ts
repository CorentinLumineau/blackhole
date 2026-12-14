import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { evaluatePiBundle } from './checks/pi-build.check.ts';
import { compilePiBundleInto } from './lib/build/harness-targets.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const built = (fn: (dest: string) => void) =>
  withTempDir('pi-build-check-', (dest) => {
    compilePiBundleInto(dest, '1.0.0');
    fn(dest);
  });

describe('evaluatePiBundle', () => {
  test('returns [] on a freshly compiled tree', () => built((dest) => expect(evaluatePiBundle(dest)).toEqual([])));

  test('fails when a required file is removed from the tree', () =>
    built((dest) => {
      fs.rmSync(path.join(dest, 'skills', 'blackhole', 'SKILL.md'));
      expect(evaluatePiBundle(dest)).toContain('missing skills/blackhole/SKILL.md');
    }));

  test('reports a cited plugins/blackhole-pi/ path', () =>
    built((dest) => {
      fs.appendFileSync(path.join(dest, 'skills', 'blackhole', 'SKILL.md'), '\nSee plugins/blackhole-pi/skills/x.\n');
      expect(evaluatePiBundle(dest).some((e) => e.includes('cites repo-relative plugins/blackhole-pi/'))).toBe(true);
    }));
});
