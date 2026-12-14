import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { evaluateMinimalBundle } from './checks/minimal-build.check.ts';
import { compileMinimalBundleInto } from './lib/build/harness-targets.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const built = (fn: (dest: string) => void) =>
  withTempDir('minimal-build-', (dest) => {
    compileMinimalBundleInto(dest);
    fn(dest);
  });

describe('evaluateMinimalBundle', () => {
  test('returns [] on a freshly compiled tree', () => built((dest) => expect(evaluateMinimalBundle(dest)).toEqual([])));

  test('reports a missing runtime script', () =>
    built((dest) => {
      fs.rmSync(path.join(dest, 'scripts', 'validate-worker-json.ts'));
      expect(evaluateMinimalBundle(dest).some((e) => e.includes('missing runtime script scripts/validate-worker-json.ts'))).toBe(true);
    }));

  test('reports an unrewritten bun run scripts/ call', () =>
    built((dest) => {
      fs.appendFileSync(path.join(dest, 'SKILL.md'), '\nRun `bun run scripts/campaign-status.ts`.\n');
      expect(evaluateMinimalBundle(dest).some((e) => e.includes('runs repo-relative scripts/campaign-status.ts'))).toBe(true);
    }));

  test('reports a cited plugins/blackhole-minimal/ path', () =>
    built((dest) => {
      fs.appendFileSync(path.join(dest, 'SKILL.md'), '\nSee plugins/blackhole-minimal/skills/x.\n');
      expect(evaluateMinimalBundle(dest).some((e) => e.includes('cites repo-relative plugins/blackhole-minimal/'))).toBe(true);
    }));

  test('does not require hooks/patterns/file-patterns.json', () =>
    built((dest) => expect(evaluateMinimalBundle(dest).some((e) => e.includes('file-patterns.json'))).toBe(false)));
});
