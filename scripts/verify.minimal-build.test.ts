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
    built((dest) => expect(evaluateMinimalBundle(dest).some((e) => e.includes('hooks/patterns'))).toBe(false)));

  test('ships the sensitive-filename patterns outside hooks/ and points the gate prose at them', () =>
    built((dest) => {
      const patterns = JSON.parse(fs.readFileSync(path.join(dest, 'templates', 'patterns', 'file-patterns.json'), 'utf-8'));
      expect(Array.isArray(patterns.sensitiveFiles)).toBe(true);
      const implementer = fs.readFileSync(path.join(dest, 'agents', 'implementer.md'), 'utf-8');
      expect(implementer).toContain('`${BLACKHOLE_PLUGIN_ROOT}/templates/patterns/file-patterns.json`');
      expect(implementer).not.toContain('`/hooks/patterns/file-patterns.json`');
    }));

  test('reports a removed pattern file and a stale gate citation', () =>
    built((dest) => {
      fs.rmSync(path.join(dest, 'templates', 'patterns', 'file-patterns.json'));
      fs.appendFileSync(path.join(dest, 'SKILL.md'), '\nSee `/hooks/patterns/file-patterns.json`.\n');
      const errors = evaluateMinimalBundle(dest);
      expect(errors).toContain('missing templates/patterns/file-patterns.json');
      expect(errors.some((e) => e.startsWith('SKILL.md cites'))).toBe(true);
    }));
});
