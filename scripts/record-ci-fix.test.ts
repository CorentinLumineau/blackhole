import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

// CLI contract for scripts/record-ci-fix.ts against a tmp campaign dir.
const root = path.resolve(import.meta.dirname);
const script = path.join(root, 'record-ci-fix.ts');
const HEAD = 'b'.repeat(40);

let dir: string;
beforeEach(() => {
  dir = makeTempDir('record-ci-fix');
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  fs.writeFileSync(
    path.join(dir, 'queue.json'),
    JSON.stringify({ refreshed_at: 'x', issues: { '7': { status: 'in-flight', phase: 'review', pr: 12, review_iteration: 0 } } }),
  );
  fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ refreshed_at: 'x', next_id: 1, findings: [] }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const read = (name: string): any => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8'));
const diagFile = (data: unknown): string => {
  const p = path.join(dir, 'diagnosis.json');
  fs.writeFileSync(p, JSON.stringify(data));
  return p;
};
const genuine = { classification: 'genuine', failing_jobs: [{ id: 1, name: 'ci', conclusion: 'failure', workflowName: 'CI', runId: 1 }], step_logs: [], run_ids: [1], failing_checks: [] };
const run = async (args: string[]) => {
  const proc = Bun.spawn(['bun', 'run', script, ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, stdout, stderr };
};
const record = (file: string, extra: string[] = []) => run(['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--diagnosis-file', file, ...extra]);

describe('record-ci-fix CLI', () => {
  test('a genuine diagnosis writes the ledger row and the queue routing in one call', async () => {
    const r = await record(diagFile(genuine));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ recorded: true, issue: 7, round: 'started', review_iteration: 1 });
    expect(read('queue.json').issues['7']).toMatchObject({ phase: 'implement', status: 'ready', notes: 'ci-red', review_iteration: 1 });
    expect(read('findings-ledger.json').findings).toHaveLength(1);
  });

  test('a repeat on the same head records nothing', async () => {
    const file = diagFile(genuine);
    await record(file);
    const queueBefore = fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8');
    const again = await record(file);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout)).toEqual({ recorded: false, issue: 7 });
    expect(fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8')).toBe(queueBefore);
    expect(read('findings-ledger.json').findings).toHaveLength(1);
  });

  test('an undiagnosed diagnosis is refused and nothing is written', async () => {
    const queueBefore = fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8');
    const ledgerBefore = fs.readFileSync(path.join(dir, 'findings-ledger.json'), 'utf-8');
    const r = await record(diagFile({ ...genuine, classification: 'undiagnosed' }));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('undiagnosed');
    expect(fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8')).toBe(queueBefore);
    expect(fs.readFileSync(path.join(dir, 'findings-ledger.json'), 'utf-8')).toBe(ledgerBefore);
  });

  test('an environment diagnosis needs --environment-rerun-used', async () => {
    const file = diagFile({ ...genuine, classification: 'environment' });
    expect((await record(file)).code).toBe(1);
    expect((await record(file, ['--environment-rerun-used'])).code).toBe(0);
  });

  test('bad usage exits 2', async () => {
    expect((await run(['--campaign-dir', dir, '--issue', 'x'])).code).toBe(2);
    expect((await run(['--bogus'])).code).toBe(2);
  });
});

describe('record-ci-fix CLI round limit and switches', () => {
  test('at the round limit the CLI parks the entry and keeps the row', async () => {
    const q = read('queue.json');
    q.issues['7'].review_iteration = 3;
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify(q));
    const r = await record(diagFile(genuine));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ recorded: true, issue: 7, round: 'exhausted', review_iteration: 3 });
    const entry = read('queue.json').issues['7'];
    expect(entry.phase).toBe('review');
    expect(entry.notes).toMatch(/^awaiting-user:/);
    expect(read('findings-ledger.json').findings).toHaveLength(1);
  });

  test('--environment-rerun-used given a value is a usage error', async () => {
    const r = await record(diagFile({ ...genuine, classification: 'environment' }), ['--environment-rerun-used', 'true']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--environment-rerun-used takes no value');
  });

  test('--environment-rerun-used with a value exits 2 before reading a missing --diagnosis-file or corrupt state', async () => {
    fs.writeFileSync(path.join(dir, 'queue.json'), '{not-json');
    const missing = path.join(dir, 'does-not-exist.json');
    const r = await record(missing, ['--environment-rerun-used', 'true']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--environment-rerun-used takes no value');
  });

  test('empty or whitespace --diagnosis-file exits 2 before file I/O', async () => {
    const empty = await record('');
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('--diagnosis-file');

    const blank = await record('   ');
    expect(blank.code).toBe(2);
    expect(blank.stderr).toContain('--diagnosis-file');
  });

  test('valueless, empty, or whitespace value flags exit 2', async () => {
    const file = diagFile(genuine);
    const cases: string[][] = [
      ['--campaign-dir', '--issue', '7', '--pr', '12', '--head', HEAD, '--diagnosis-file', file],
      ['--campaign-dir', '', '--issue', '7', '--pr', '12', '--head', HEAD, '--diagnosis-file', file],
      ['--campaign-dir', '   ', '--issue', '7', '--pr', '12', '--head', HEAD, '--diagnosis-file', file],
      ['--campaign-dir', dir, '--issue', '--pr', '12', '--head', HEAD, '--diagnosis-file', file],
      ['--campaign-dir', dir, '--issue', '   ', '--pr', '12', '--head', HEAD, '--diagnosis-file', file],
      ['--campaign-dir', dir, '--issue', '7', '--pr', '--head', HEAD, '--diagnosis-file', file],
      ['--campaign-dir', dir, '--issue', '7', '--pr', '', '--head', HEAD, '--diagnosis-file', file],
      ['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', '--diagnosis-file', file],
      ['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', '   ', '--diagnosis-file', file],
      ['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--diagnosis-file'],
      ['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--diagnosis-file', '--environment-rerun-used'],
    ];
    for (const args of cases) {
      const r = await run(args);
      expect(r.code).toBe(2);
    }
  });

  test('stray positionals, --, and shadowed invalid flags exit 2', async () => {
    const file = diagFile(genuine);
    const base = ['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--diagnosis-file', file];
    const cases: string[][] = [
      [...base, 'extra'],
      ['extra', ...base],
      [...base, '--'],
      [...base, '--', 'extra'],
      [...base, '--environment-rerun-used', 'true', '--environment-rerun-used'],
      ['--diagnosis-file', '', ...base],
    ];
    for (const args of cases) {
      const r = await run(args);
      expect(r.code).toBe(2);
    }
  });

  test('importing scripts/record-ci-fix.ts does not execute the CLI', async () => {
    const mod = await import('./record-ci-fix.ts');
    expect(typeof mod.main).toBe('function');
  });
});
