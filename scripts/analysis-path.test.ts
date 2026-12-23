import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './lib/test-fixtures.ts';

const CLI = path.join(import.meta.dir, 'analysis-path.ts');
const run = (...args: string[]) => {
  const r = Bun.spawnSync(['bun', 'run', CLI, ...args]);
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};

describe('analysis-path CLI', () => {
  test('reads the title from the campaign queue, shell characters included', () => {
    withTempDir('analysis-path-cli-', (root) => {
      fs.mkdirSync(path.join(root, '.blackhole'));
      fs.writeFileSync(path.join(root, '.blackhole/queue.json'), JSON.stringify({ issues: { '7': { title: 'Cache `order` of $HOME' } } }));
      expect(run('--issue', '7', '--repo-root', root)).toMatchObject({ code: 0, out: 'documentation/audits/analysis-cache-order-of-home.md\n' });
      expect(run('--issue', '7', '--repo-root', '/nonexistent', '--campaign-dir', path.join(root, '.blackhole'))).toMatchObject({ code: 0 });
      expect(run('--issue', '8', '--repo-root', root)).toMatchObject({ code: 2 });
    });
  });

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
