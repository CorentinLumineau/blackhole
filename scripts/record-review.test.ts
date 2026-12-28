import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { USAGE, main } from './record-review.ts';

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

describe('record-review peer registry capture', () => {
  test('a host-scoped session lists the reviewed issue in its own record; stdout is the unchanged recorded line', async () => {
    const repo = makeTempDir('record-review-repo');
    try {
      Bun.spawnSync(['git', '-C', repo, 'init', '-q']);
      const campaign = path.join(repo, '.blackhole');
      fs.mkdirSync(campaign);
      for (const name of ['config.json', 'queue.json', 'findings-ledger.json']) fs.copyFileSync(path.join(dir, name), path.join(campaign, name));
      const agg = path.join(campaign, 'aggregate.json');
      fs.writeFileSync(agg, JSON.stringify({ status: 'approved', findings: [], lgtm: true, blockers_count: 0, pareto_candidates: [], unresolved_recheck: [] }));
      const proc = Bun.spawn(['bun', 'run', script, '--campaign-dir', campaign, '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', agg], {
        cwd: root,
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, CLAUDE_CODE_SESSION_ID: 'review_sess', CLAUDE_PID: String(process.pid) },
      });
      const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({ recorded: true, issue: 7 });
      const rec = JSON.parse(fs.readFileSync(path.join(repo, '.git', 'blackhole', 'campaigns', 'review_sess.json'), 'utf-8'));
      expect(rec.claims).toEqual([7]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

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

  test('an abbreviated head exits 2', async () => {
    const r = await run(['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', 'abc1234', '--aggregate-file', aggFile({ status: 'approved', findings: [] })]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('40-hex');
  });

  test('--reviewer-file and --reviewer-agent resolve a fixed recheck with that agent and head', async () => {
    fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ refreshed_at: 'x', next_id: 2, findings: [{ id: 'F-00001', ...finding, status: 'open' }] }));
    const reviewer = path.join(dir, 'reviewer.json');
    fs.writeFileSync(reviewer, JSON.stringify({ status: 'complete', findings: [], recheck: [{ finding_id: 'F-00001', verdict: 'fixed', evidence: 'gone' }] }));
    const r = await record(aggFile({ status: 'approved', findings: [] }), ['--reviewer-file', reviewer, '--reviewer-agent', 'blackhole:reviewer']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ recorded: true, resolved: 1 });
    const row = JSON.parse(read('findings-ledger.json')).findings[0];
    expect(row.status).toBe('resolved');
    expect(row.recheck[0]).toMatchObject({ verdict: 'fixed', reviewer_agent: 'blackhole:reviewer', head: HEAD });
  });

  test('a recheck id that two findings answer to exits 1 and writes nothing', async () => {
    const rows = [{ id: 'F-00001', ...finding, issue_ref: 7, status: 'open' }, { id: 'F-00002', ...finding, line: 99, issue_ref: 7, status: 'open', renumbered_from: ['F-00001'] }];
    fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ refreshed_at: 'x', next_id: 3, findings: rows }));
    const reviewer = path.join(dir, 'reviewer.json');
    fs.writeFileSync(reviewer, JSON.stringify({ status: 'complete', findings: [], recheck: [{ finding_id: 'F-00001', verdict: 'fixed', evidence: 'gone' }] }));
    const before = [read('queue.json'), read('findings-ledger.json')];
    const r = await record(aggFile({ status: 'approved', findings: [] }), ['--reviewer-file', reviewer]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('recheck F-00001: a state merge renumbered findings, so it can name any of F-00001, F-00002');
    expect([read('queue.json'), read('findings-ledger.json')]).toEqual(before);
  });

  test('--comment-file receives the pull request comment of the recorded verdict, and a repeat writes none', async () => {
    const file = aggFile({ status: 'changes_requested', findings: [finding] });
    const comment = path.join(dir, 'comment.md');
    const flags = ['--reviewer-agent', 'blackhole:reviewer', '--comment-file', comment];
    const first = await record(file, flags);
    expect(first.code).toBe(0);
    expect(JSON.parse(first.stdout)).toEqual({ recorded: true, issue: 7, status: 'changes_requested', appended: 1, resolved: 0 });
    const text = fs.readFileSync(comment, 'utf-8');
    expect(text.split('\n')[0]).toBe(`<!-- blackhole:review head=${HEAD} status=changes_requested reviewer=blackhole:reviewer -->`);
    expect(text).toContain('Open findings: 1 WARN.');
    fs.rmSync(comment);
    expect(JSON.parse((await record(file, flags)).stdout)).toEqual({ recorded: false, issue: 7 });
    expect(fs.existsSync(comment)).toBe(false);
  });

  test('a refused record writes no comment', async () => {
    const comment = path.join(dir, 'comment.md');
    expect((await record(aggFile({ status: 'error', findings: [] }), ['--comment-file', comment])).code).toBe(1);
    expect(fs.existsSync(comment)).toBe(false);
  });

  test('a comment that cannot be written records nothing, so the verdict can be recorded again', async () => {
    const before = [read('queue.json'), read('findings-ledger.json')];
    const file = aggFile({ status: 'approved', findings: [] });
    const r = await record(file, ['--comment-file', path.join(dir, 'missing', 'comment.md')]);
    expect(r.code).toBe(1);
    expect([read('queue.json'), read('findings-ledger.json')]).toEqual(before);
    expect(JSON.parse((await record(file, ['--comment-file', path.join(dir, 'comment.md')])).stdout)).toMatchObject({ recorded: true });
  });

  test('--comment-file without a path exits 2 and records nothing', async () => {
    const before = read('queue.json');
    expect((await record(aggFile({ status: 'approved', findings: [] }), ['--comment-file'])).code).toBe(2);
    expect(read('queue.json')).toBe(before);
  });

  test('a second identical record exits 0 with recorded:false and writes nothing', async () => {
    const file = aggFile({ status: 'changes_requested', findings: [finding] });
    await record(file);
    const q = read('queue.json');
    const l = read('findings-ledger.json');
    const r = await record(file);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ recorded: false, issue: 7 });
    expect(read('queue.json')).toBe(q);
    expect(read('findings-ledger.json')).toBe(l);
  });

  test('an unreadable aggregate file exits 1 and leaves both files byte-identical', async () => {
    const q = read('queue.json');
    const l = read('findings-ledger.json');
    const r = await record(path.join(dir, 'missing.json'));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('record-review:');
    expect(read('queue.json')).toBe(q);
    expect(read('findings-ledger.json')).toBe(l);
  });

  const refuseQueue = () =>
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ refreshed_at: 'x', issues: { '7': { status: 'in-flight', phase: 'review', pr: 12 }, '8': { status: 'bogus', phase: 'handle' } } }),
    );

  test('a refused queue install restores the ledger byte-identical', async () => {
    refuseQueue();
    const q = read('queue.json');
    const l = read('findings-ledger.json');
    const r = await record(aggFile({ status: 'changes_requested', findings: [finding] }));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('queue write refused (ledger restored)');
    expect(read('queue.json')).toBe(q);
    expect(read('findings-ledger.json')).toBe(l);
  });

  test('an absent ledger is removed again when the queue install is refused', async () => {
    fs.rmSync(path.join(dir, 'findings-ledger.json'));
    refuseQueue();
    const r = await record(aggFile({ status: 'changes_requested', findings: [finding] }));
    expect(r.code).toBe(1);
    expect(fs.existsSync(path.join(dir, 'findings-ledger.json'))).toBe(false);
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

  test('valueless, empty, or whitespace --reviewer-file exits 2 and writes nothing (#3703)', async () => {
    const file = aggFile({ status: 'approved', findings: [] });
    const before = [read('queue.json'), read('findings-ledger.json')];
    const cases: string[][] = [
      ['--reviewer-file'],
      ['--reviewer-file', '--reviewer-agent', 'blackhole:reviewer'],
      ['--reviewer-file', ''],
      ['--reviewer-file', '   '],
    ];
    for (const extra of cases) {
      const r = await record(file, extra);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain('--reviewer-file');
      expect(r.stderr).toContain(USAGE);
      expect([read('queue.json'), read('findings-ledger.json')]).toEqual(before);
    }
  });

  test('valueless, empty, or whitespace --reviewer-agent exits 2 without writing reviewer=true (#3703)', async () => {
    const file = aggFile({ status: 'approved', findings: [] });
    const comment = path.join(dir, 'comment.md');
    const before = [read('queue.json'), read('findings-ledger.json')];
    const cases: string[][] = [
      ['--reviewer-agent'],
      ['--reviewer-agent', '--comment-file', comment],
      ['--reviewer-agent', '', '--comment-file', comment],
      ['--reviewer-agent', '   ', '--comment-file', comment],
      ['--reviewer-file', '--reviewer-agent', '--comment-file', comment],
    ];
    for (const extra of cases) {
      const r = await record(file, extra);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain(USAGE);
      expect(fs.existsSync(comment)).toBe(false);
      expect([read('queue.json'), read('findings-ledger.json')]).toEqual(before);
    }
  });

  test('valueless, empty, or whitespace --aggregate-file and empty/whitespace --comment-file exit 2 (#3703)', async () => {
    const file = aggFile({ status: 'approved', findings: [] });
    const before = [read('queue.json'), read('findings-ledger.json')];
    const aggCases: string[][] = [
      ['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file'],
      ['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', ''],
      ['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', '   '],
    ];
    for (const args of aggCases) {
      const r = await run(args);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('--aggregate-file');
      expect([read('queue.json'), read('findings-ledger.json')]).toEqual(before);
    }
    for (const bad of ['', '   ']) {
      const r = await record(file, ['--comment-file', bad]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('--comment-file');
      expect([read('queue.json'), read('findings-ledger.json')]).toEqual(before);
    }
  });

  test('importing scripts/record-review.ts has no side effects and main() returns exit codes directly (#3703)', () => {
    const imported = Bun.spawnSync(
      [process.execPath, '-e', `const mod = await import(${JSON.stringify(script)}); console.log(typeof mod.main);`],
      { stderr: 'pipe', stdout: 'pipe' },
    );
    expect(imported.exitCode).toBe(0);
    expect(imported.stdout.toString().trim()).toBe('function');
    expect(imported.stderr.toString()).toBe('');

    const file = aggFile({ status: 'approved', findings: [] });
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(main(['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', file, '--reviewer-agent'])).toBe(2);
      expect(main(['--campaign-dir', dir, '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', file])).toBe(0);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
