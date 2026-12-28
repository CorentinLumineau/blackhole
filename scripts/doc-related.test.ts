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

  test('empty corpus exits 0 with an empty result (ad-hoc --title without --issue)', () => {
    withTempDir('doc-related-cli-', (root) => {
      const r = run(['--title', 'anything', '--repo-root', root]);
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).corpus_size).toBe(0);
    });
  });

  test('uses explicit --campaign-dir and --limit when valid', () => {
    withTempDir('doc-related-cli-', (root) => {
      const docs = path.join(root, 'documentation/audits');
      fs.mkdirSync(docs, { recursive: true });
      fs.writeFileSync(path.join(docs, 'widget-cache.md'), '---\ntype: audit\nstatus: current\n---\n# W1\n');
      fs.writeFileSync(path.join(docs, 'widget-cache-v2.md'), '---\ntype: audit\nstatus: current\n---\n# W2\n');
      const campaignDir = path.join(root, 'custom-campaign');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: { '7': { title: 'widget cache' } } }));
      const r = run(['--issue', '7', '--repo-root', root, '--campaign-dir', campaignDir, '--limit', '1']);
      expect(r.status).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.related).toHaveLength(1);
    });
  });

  test('missing title in queue exits 2 with usage', () => {
    withTempDir('doc-related-cli-', (root) => {
      const r = run(['--issue', '7', '--repo-root', root]);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('usage: doc-related.ts');
    });
  });

  test('no args exits 2 with usage', () => {
    const r = run([]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: doc-related.ts');
  });

  test.each([
    ['omitted --issue without --title (only --repo-root)', ['--repo-root', '.']],
    ['omitted --issue without --title (only --limit)', ['--limit', '3']],
    ['valueless --issue at end', ['--title', 't', '--issue']],
    ['valueless --issue before another flag', ['--issue', '--title', 't']],
    ['empty --issue', ['--issue', '', '--title', 't']],
    ['whitespace-only --issue', ['--issue', '   ', '--title', 't']],
    ['zero --issue', ['--issue', '0', '--title', 't']],
    ['negative --issue', ['--issue', '-5', '--title', 't']],
    ['non-integer --issue', ['--issue', '1.5', '--title', 't']],
    ['non-numeric --issue', ['--issue', 'abc', '--title', 't']],
    ['overflow --issue', ['--issue', '99999999999999999999', '--title', 't']],
    ['--limit 0', ['--issue', '7', '--title', 't', '--limit', '0']],
    ['--limit negative', ['--issue', '7', '--title', 't', '--limit', '-2']],
    ['--limit decimal', ['--issue', '7', '--title', 't', '--limit', '1.5']],
    ['--limit abc', ['--issue', '7', '--title', 't', '--limit', 'abc']],
    ['valueless --limit at end', ['--issue', '7', '--title', 't', '--limit']],
    ['valueless --limit before another flag', ['--issue', '7', '--limit', '--title', 't']],
    ['empty --limit', ['--issue', '7', '--title', 't', '--limit', '']],
    ['whitespace-only --limit', ['--issue', '7', '--title', 't', '--limit', '  ']],
    ['valueless --repo-root', ['--issue', '7', '--repo-root', '--title', 't']],
    ['empty --repo-root', ['--issue', '7', '--repo-root', '', '--title', 't']],
    ['whitespace-only --repo-root', ['--issue', '7', '--repo-root', '   ', '--title', 't']],
    ['valueless --campaign-dir', ['--issue', '7', '--campaign-dir', '--title', 't']],
    ['empty --campaign-dir', ['--issue', '7', '--campaign-dir', '', '--title', 't']],
    ['whitespace-only --campaign-dir', ['--issue', '7', '--campaign-dir', '   ', '--title', 't']],
    ['valueless --title', ['--issue', '7', '--title']],
    ['valueless --title without --issue', ['--title']],
    ['empty --title', ['--issue', '7', '--title', '']],
    ['empty --title without --issue', ['--title', '']],
    ['whitespace-only --title', ['--issue', '7', '--title', '   ']],
    ['unknown flag --repo_root', ['--issue', '7', '--repo_root', 'other-repo', '--title', 't']],
    ['unknown flag --bogus', ['--issue', '7', '--bogus', '--title', 't']],
  ])('%s exits 2', (_name, args) => {
    const r = run(args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: doc-related.ts');
  });

  test('importing doc-related.ts does not execute main()', async () => {
    await expect(import('./doc-related.ts')).resolves.toBeDefined();
  });
});
