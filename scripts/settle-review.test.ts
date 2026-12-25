import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

// CLI contract for scripts/settle-review.ts against a tmp campaign dir.
const root = path.resolve(import.meta.dirname);

let dir: string;
beforeEach(() => {
  dir = makeTempDir('settle-review');
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  const last_review = { status: 'changes_requested', head_sha: 'a'.repeat(40), at: '2026-12-24T09:00:00.000Z' };
  fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ refreshed_at: 'x', issues: { '7': { status: 'in-flight', phase: 'review', pr: 12, review_iteration: 1, last_review } } }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const text = (): string => fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8');
const run = (args: string[]) => {
  const r = Bun.spawnSync(['bun', 'run', path.join(root, 'settle-review.ts'), ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};
const settle = (answer: string) => run(['--campaign-dir', dir, '--pr', '12', '--answer', answer]);

describe('settle-review CLI', () => {
  test('settles the verdict in queue.json and names the issues it wrote', () => {
    const r = settle('body-fixed');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ settled: true, pr: 12, answer: 'body-fixed', issues: [7] });
    expect('last_review' in JSON.parse(text()).issues['7']).toBe(false);
  });

  test('an answer that does not fit exits 1 and writes nothing', () => {
    const before = text();
    const r = settle('accept');
    expect(r.code).toBe(1);
    expect(r.err).toContain('answers a rethink verdict');
    expect(text()).toBe(before);
  });

  test('an unknown answer, a missing pull request and an unknown flag exit 2', () => {
    expect(settle('approve').code).toBe(2);
    expect(run(['--campaign-dir', dir, '--answer', 'accept']).code).toBe(2);
    expect(run(['--campaign-dir', dir, '--pr', '12', '--answer', 'accept', '--force']).code).toBe(2);
  });
});
