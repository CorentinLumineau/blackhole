import { describe, expect, test } from 'bun:test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './lib/test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const SEC_SUMMARY = 'secret store readable';

const fixture = (root: string): string => {
  const dir = path.join(root, '.blackhole');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'documentation/reference'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r' }));
  fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [{ date: '2026-11-21', text: 'Approve design', refs: [7] }] }));
  fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({
    refreshed_at: '2026-12-02T00:00:00Z', routing_decisions: [],
    findings: [{ id: 'F-1', vcode: 'V-SEC-03', summary: SEC_SUMMARY, reason: 'attack', issue_ref: 3, status: 'deferred', gain: 5, effort: 5 }],
  }));
  fs.writeFileSync(path.join(root, 'documentation/reference/decision-log.md'),
    '---\nlast_updated: 2026-12-01\n---\n| PR/Issue | Kind | Touch Paths | Decision | Why |\n|---|---|---|---|---|\n| 9 | reuse | a.ts | Reuse it | exists |\n');
  return dir;
};

const run = (args: string[], configDir: string) =>
  Bun.spawnSync([process.execPath, 'run', 'scripts/decision-journal.ts', ...args], { cwd: REPO_ROOT, env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } });

const hashTree = (root: string): string => {
  const files: string[] = [];
  const walk = (d: string): void => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name))));
  walk(root);
  return files.sort().map((f) => `${path.relative(root, f)}:${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`).join('\n');
};

describe('decision-journal CLI', () => {
  test('--json prints one record per fixture row with skipped 0, hides route and security text, and writes nothing', () => {
    withTempDir('journal-cli', (root) => withTempDir('journal-cfg', (cfg) => {
      const dir = fixture(root);
      const before = hashTree(root);
      const out = run(['--json', '--campaign-dir', dir], cfg);
      expect(out.exitCode).toBe(0);
      const parsed = JSON.parse(out.stdout.toString());
      expect(parsed.skipped).toBe(0);
      expect(parsed.records.map((r: { id: string }) => r.id).sort()).toEqual(['impl:9#1', 'owner-decisions.json#0', 'pareto:F-1']);
      expect(out.stdout.toString()).not.toContain(SEC_SUMMARY);
      expect(hashTree(root)).toBe(before);
    }));
  });

  test('--include-security-text keeps the finding text and --kind narrows the list', () => {
    withTempDir('journal-cli', (root) => withTempDir('journal-cfg', (cfg) => {
      const dir = fixture(root);
      const shown = JSON.parse(run(['--json', '--campaign-dir', dir, '--include-security-text', '--kind', 'pareto'], cfg).stdout.toString());
      expect(shown.records.map((r: { text: string }) => r.text)).toEqual([SEC_SUMMARY]);
    }));
  });

  test('the default output is a compact table with a count line', () => {
    withTempDir('journal-cli', (root) => withTempDir('journal-cfg', (cfg) => {
      const out = run(['--campaign-dir', fixture(root), '--issue', '7'], cfg).stdout.toString();
      expect(out).toContain('Approve design');
      expect(out).toContain('1 record(s), 0 skipped');
    }));
  });

  test.each([
    [['--kind', 'bogus']],
    [['--issue', 'abc']],
    [['--pr', '0']],
    [['--since', 'soon']],
    [['--kind']],
  ])('%j exits 2', (args) => {
    withTempDir('journal-cli', (root) => withTempDir('journal-cfg', (cfg) => {
      const out = run([...args, '--campaign-dir', fixture(root)], cfg);
      expect(out.exitCode).toBe(2);
      expect(out.stderr.toString()).toContain('Usage:');
    }));
  });

  test.each([
    [['--include-security-text', 'false'], '--include-security-text takes no value'],
    [['--include-archives', 'false'], '--include-archives takes no value'],
    [['--json', 'false'], '--json takes no value'],
    [['--unknown-flag'], 'unknown flag(s): --unknown-flag'],
  ])('%j exits 2 without printing records', (args, expectedErr) => {
    withTempDir('journal-cli', (root) => withTempDir('journal-cfg', (cfg) => {
      const out = run(['--campaign-dir', fixture(root), ...args], cfg);
      expect(out.exitCode).toBe(2);
      expect(out.stdout.toString()).toBe('');
      expect(out.stderr.toString()).toContain(expectedErr);
      expect(out.stderr.toString()).toContain('Usage:');
      expect(out.stderr.toString()).not.toContain(SEC_SUMMARY);
    }));
  });
});
