import { describe, expect, test } from 'bun:test';
import * as path from 'path';
import { withTempDir } from './lib/test-fixtures.ts';

const CLI = path.join(import.meta.dir, 'analysis-path.ts');
const run = (...args: string[]) => {
  const r = Bun.spawnSync(['bun', 'run', CLI, ...args]);
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};

describe('analysis-path CLI', () => {
  test('prints the path, and refuses a missing or invalid issue', () => {
    withTempDir('analysis-path-cli-', (root) => {
      expect(run('--title', 'Cache order', '--issue', '7', '--repo-root', root)).toMatchObject({ code: 0, out: 'documentation/audits/analysis-cache-order.md\n' });
      for (const bad of [['--title', 'x'], ['--title', 'x', '--issue', 'abc'], ['--issue', '7']]) {
        const r = run(...bad, '--repo-root', root);
        expect(r.code).toBe(2);
        expect(r.err).toContain('usage: analysis-path.ts');
      }
    });
  });
});
