import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

// CLI contract for scripts/record-review.ts against a tmp campaign dir.
const root = path.resolve(import.meta.dirname);
const script = path.join(root, 'record-review.ts');
const HEAD = 'b'.repeat(40);

let dir: string;
beforeEach(() => {
  dir = makeTempDir('record-review');
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  fs.writeFileSync(
    path.join(dir, 'queue.json'),
    JSON.stringify({ refreshed_at: 'x', issues: { '7': { status: 'in-flight', phase: 'review', pr: 12, review_iteration: 0 } } }),
  );
  fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ refreshed_at: 'x', next_id: 1, findings: [] }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const read = (name: string): string => fs.readFileSync(path.join(dir, name), 'utf-8');
const aggFile = (data: unknown): string => {
  const p = path.join(dir, 'aggregate.json');
  fs.writeFileSync(p, JSON.stringify(data));
  return p;
};
const finding = { vcode: 'V-DRY-01', severity: 'WARN', file: 'a.ts', line: 3, summary: 'dup', issue_ref: 7, pr_ref: 12 };
const run = async (args: string[]) => {
  const proc = Bun.spawn(['bun', 'run', script, ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, stdout, stderr };
};
const record = (file: string, extra: string[] = []) =>
  run(['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', file, ...extra]);

describe('record-review CLI', () => {
  test('exit 0 writes last_review and the ledger rows through the guard', async () => {
    const r = await record(aggFile({ status: 'changes_requested', findings: [finding], lgtm: false, blockers_count: 0, pareto_candidates: [], unresolved_recheck: [] }));
    expect(r.code).toBe(0);
    const queue = JSON.parse(read('queue.json')).issues['7'];
    expect(queue.last_review).toMatchObject({ status: 'changes_requested', head_sha: HEAD });
    expect(queue.review_iteration).toBe(1);
    const ledger = JSON.parse(read('findings-ledger.json'));
    expect(ledger.findings).toHaveLength(1);
    expect(ledger.findings[0]).toMatchObject({ id: 'F-00001', phase: 'review', status: 'open' });
    expect(ledger.next_id).toBe(2);
    expect(JSON.parse(r.stdout)).toMatchObject({ recorded: true, issue: 7, status: 'changes_requested', appended: 1 });
  });

  test('exit 1 on an error aggregate leaves both files byte-identical', async () => {
    const q = read('queue.json');
    const l = read('findings-ledger.json');
    const r = await record(aggFile({ status: 'error', findings: [], error: 'boom' }));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('record-review');
    expect(read('queue.json')).toBe(q);
    expect(read('findings-ledger.json')).toBe(l);
  });

  test('exit 2 on a missing flag', async () => {
    const r = await run(['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--aggregate-file', aggFile({})]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--head');
  });

  test('exit 2 on an unknown flag', async () => {
    const r = await record(aggFile({}), ['--bogus', '1']);
    expect(r.code).toBe(2);
  });
});
