import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { withTempDir } from './lib/test-fixtures.ts';

const CLI = path.join(import.meta.dir, 'doc-related.ts');
const run = (args: string[]) => spawnSync('bun', ['run', CLI, ...args], { encoding: 'utf-8' });

const listing = (dir: string): string[] => fs.readdirSync(dir, { recursive: true }).map(String).sort();

describe('doc-related CLI', () => {
  test('prints advisory JSON with related docs and writes nothing', () => {
    withTempDir('doc-related-cli-', (root) => {
      const docs = path.join(root, 'documentation/audits');
      fs.mkdirSync(docs, { recursive: true });
      fs.writeFileSync(path.join(docs, 'widget-cache.md'), '---\ntype: audit\nstatus: current\n---\n# W\n');
      const before = listing(root);
      const r = run(['--title', 'widget cache', '--issue', '7', '--repo-root', root]);
      expect(r.status).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.advisory).toBe(true);
      expect(out.related[0].path).toBe('documentation/audits/widget-cache.md');
      expect(out.duplicate_plan).toBeNull();
      expect(listing(root)).toEqual(before);
    });
  });

  test('without --title it reads the title from the campaign queue', () => {
    withTempDir('doc-related-cli-', (root) => {
      fs.mkdirSync(path.join(root, 'documentation/audits'), { recursive: true });
      fs.writeFileSync(path.join(root, 'documentation/audits/widget-cache.md'), '---\ntype: audit\nstatus: current\n---\n# W\n');
      fs.mkdirSync(path.join(root, '.blackhole'));
      fs.writeFileSync(path.join(root, '.blackhole/queue.json'), JSON.stringify({ issues: { '7': { title: 'widget cache' } } }));
      const r = run(['--issue', '7', '--repo-root', root]);
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).related[0].path).toBe('documentation/audits/widget-cache.md');
    });
  });

  test('empty corpus exits 0 with an empty result', () => {
    withTempDir('doc-related-cli-', (root) => {
      const r = run(['--title', 'anything', '--repo-root', root]);
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).corpus_size).toBe(0);
    });
  });

  test('no title and no queue exits 2 with usage', () => {
    const r = run([]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: doc-related.ts');
  });

  test.each([
    ['--limit 0', ['--title', 't', '--limit', '0']],
    ['--limit abc', ['--title', 't', '--limit', 'abc']],
    ['non-integer --issue', ['--title', 't', '--issue', '1.5']],
  ])('%s exits 2', (_name, args) => {
    const r = run(args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: doc-related.ts');
  });
});
