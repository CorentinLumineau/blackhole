import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runCli } from './e2e-inventory.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const write = (root: string, rel: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
};

const fixtureRoot = (root: string) => {
  write(root, 'scripts/alpha.ts', '');
  write(root, 'src/references/blackhole-vcodes.md', '| V-AAA-01 | rule | BLOCK | site |\n');
  write(root, 'templates/hooks/pretooluse/patterns/file-patterns.json', '{"sensitiveFiles":[{"id":"env"}]}');
  write(root, 'e2e/behaviours.md', '| dispatch.one | x |\n');
  write(root, 'e2e/scenarios/s1/scenario.json', '{"id":"s1","steps":[{"run":"alpha"}]}');
};

describe('e2e-inventory --write-baseline', () => {
  test('rewrites the baseline with the uncovered units', () => {
    withTempDir('e2e-inventory', (root) => {
      fixtureRoot(root);
      write(root, 'e2e/coverage-baseline.json', '{"version":1,"uncovered":["stale:x"]}');
      expect(runCli(['--write-baseline'], root)).toBe(0);
      const written = JSON.parse(fs.readFileSync(path.join(root, 'e2e/coverage-baseline.json'), 'utf8'));
      expect(written.uncovered).toContain('hook:env');
      expect(written.uncovered).toContain('vcode:V-AAA-01');
      expect(written.uncovered).not.toContain('script:alpha');
      expect(written.uncovered).not.toContain('stale:x');
    });
  });

  test('without the flag the baseline is left untouched', () => {
    withTempDir('e2e-inventory-ro', (root) => {
      fixtureRoot(root);
      write(root, 'e2e/coverage-baseline.json', '{"version":1,"uncovered":["stale:x"]}');
      expect(runCli([], root)).toBe(0);
      expect(fs.readFileSync(path.join(root, 'e2e/coverage-baseline.json'), 'utf8')).toContain('stale:x');
    });
  });
});
