import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computePrSizingEscapeRate } from './lib/campaign-status/pr-sizing-escape.ts';
import type { ForgeAdapter, ForgeCheck, ForgePr } from './lib/forge-adapter/types.ts';
import { buildComparison, pilotFactsFromForge, renderComparison, scopePrs, type PilotPrFact } from './lib/pilot-comparison.ts';
import { withTempDir, withTempDirAsync } from './lib/test-fixtures.ts';
import { runForgeMode } from './pilot-comparison.ts';

const root = join(import.meta.dir, '..');
const pr = (over: Partial<PilotPrFact> & { number: number }): PilotPrFact => ({
  title: 't',
  headRefName: 'blackhole/issue-1',
  additions: 10,
  deletions: 5,
  changedFiles: 3,
  mergedAt: '2026-12-01T00:00:00Z',
  body: 'Closes #1',
  statusCheckRollup: [{ conclusion: 'SUCCESS' }],
  ...over,
});
const queue = {
  issues: {
    '10': { status: 'merged', pr: 100, initiative: 'burn', milestone_id: 'M1', rounds_to_lgtm: 2 },
    '11': { status: 'merged', pr: 100, initiative: 'burn', milestone_id: 'M1', rounds_to_lgtm: 2 },
    '20': { status: 'merged', pr: 200, review_iteration: 1 },
    '30': { status: 'merged', pr: 300 },
  },
};
const ledger = {
  findings: [
    { severity: 'BLOCK', created_at: '2026-12-02T00:00:00Z', issue_ref: 10 },
    { severity: 'WARN', created_at: '2026-12-02T00:00:00Z', issue_ref: 20 },
  ],
};
const prs = [
  pr({ number: 100, headRefName: 'initiative/burn-m1', additions: 100, deletions: 20, changedFiles: 8, body: 'Closes #10\nCloses #11', statusCheckRollup: [{ conclusion: 'FAILURE' }, { conclusion: 'SUCCESS' }] }),
  pr({ number: 200, body: 'Closes #20' }),
  pr({ number: 300, body: 'Closes #30', statusCheckRollup: undefined }),
];

describe('buildComparison', () => {
  const table = buildComparison({ prs, queue, ledger });

  test('counts closes, closed and fixed references and ignores a cross-repo one', () => {
    const body = 'Closes #1\nClosed #2\nFixed #3\nFixes other/repo#4';
    const c = buildComparison({ prs: [pr({ number: 500, body })], queue: { issues: {} }, ledger: { findings: [] } });
    expect(c.singleton.issues).toBe(3);
  });

  test('aggregates both groups', () => {
    expect(table.initiative).toMatchObject({ prs: 1, lines: 120, files: 8, issues: 2, review_rounds: 2, ci_reds: 1, post_merge_block: 1 });
    expect(table.singleton).toMatchObject({ prs: 2, lines: 30, files: 6, issues: 2, review_rounds: 1, ci_reds: 0, post_merge_block: 0 });
  });

  test('classifies by queue initiative field and branch', () => {
    const byQueue = buildComparison({ prs: [pr({ number: 100 })], queue, ledger });
    expect(byQueue.initiative.prs).toBe(1);
    const byBranch = buildComparison({ prs: [pr({ number: 7, headRefName: 'initiative/x-m2' })], queue: { issues: {} }, ledger: { findings: [] } });
    expect(byBranch.initiative.prs).toBe(1);
  });

  test('the escape footer counts the PRs of the table only, not the other done entries of the queue', () => {
    const prs = [{ number: 900, body: 'Closes #900', mergedAt: '2026-11-20T00:00:00Z' }];
    const others = { '901': { status: 'merged', pr: 901 }, '902': { status: 'merged', pr: 902 } };
    const table = buildComparison({ prs, queue: { issues: others }, ledger: { findings: [] } });
    expect(table.pr_sizing_escape.singleton.merged_prs).toBe(1);
  });

  test('escape column matches computePrSizingEscapeRate', () => {
    const merged = prs.map((p) => ({ number: p.number, title: p.title ?? '', mergedAt: p.mergedAt ?? '' }));
    expect(table.pr_sizing_escape).toEqual(computePrSizingEscapeRate(queue, ledger, merged, null));
  });

  test('counts issue_ref post-merge BLOCK regressions when PR body omits Closes #N and links only via queue.issues', () => {
    const noBodyPrs = [
      pr({ number: 100, headRefName: 'initiative/burn-m1', body: undefined }),
      pr({ number: 200, body: 'Refactored without closing keyword' }),
    ];
    const blockLedger = {
      findings: [
        { severity: 'BLOCK', created_at: '2026-12-02T00:00:00Z', issue_ref: 10 },
        { severity: 'BLOCK', created_at: '2026-12-02T00:00:00Z', issue_ref: 20 },
      ],
    };
    const result = buildComparison({ prs: noBodyPrs, queue, ledger: blockLedger });
    expect(result.initiative.post_merge_block).toBe(1);
    expect(result.singleton.post_merge_block).toBe(1);
    expect(result.pr_sizing_escape.grouped.post_merge_regressions).toBe(1);
    expect(result.pr_sizing_escape.singleton.post_merge_regressions).toBe(1);
  });

  test('unread facts are n/a', () => {
    const md = renderComparison(table);
    expect(table.singleton.ci_reds).toBe(0);
    const bare = buildComparison({ prs: [{ number: 5 }], queue: { issues: {} }, ledger: { findings: [] } });
    expect(bare.singleton).toMatchObject({ lines: null, files: null, ci_reds: null, review_rounds: null });
    expect(renderComparison(bare)).toContain('n/a');
    expect(md).not.toContain('undefined');
  });

  test('a queue without initiative PRs prints an explicit row', () => {
    const none = buildComparison({ prs: [pr({ number: 200 })], queue, ledger });
    expect(renderComparison(none)).toContain('no initiative PRs');
  });
});

describe('CLI', () => {
  const run = (args: string[]) =>
    Bun.spawnSync(['bun', join(root, 'scripts/pilot-comparison.ts'), ...args], { cwd: root });

  test('leaves inputs untouched', () => {
    withTempDir('pilot-', (dir) => {
      const files = { prs: join(dir, 'prs.json'), queue: join(dir, 'queue.json'), ledger: join(dir, 'ledger.json') };
      writeFileSync(files.prs, JSON.stringify(prs));
      writeFileSync(files.queue, JSON.stringify(queue));
      writeFileSync(files.ledger, JSON.stringify(ledger));
      const before = readdirSync(dir).sort().map((f) => readFileSync(join(dir, f), 'utf8'));
      const res = run(['--prs', files.prs, '--queue', files.queue, '--ledger', files.ledger]);
      expect(res.exitCode).toBe(0);
      expect(res.stdout.toString()).toContain('initiative');
      expect(readdirSync(dir).sort().map((f) => readFileSync(join(dir, f), 'utf8'))).toEqual(before);
      const json = run(['--prs', files.prs, '--queue', files.queue, '--ledger', files.ledger, '--json']);
      expect(JSON.parse(json.stdout.toString()).initiative.prs).toBe(1);
    });
  });

  const runAsync = async (args: string[]) => {
    const proc = Bun.spawn(['bun', join(root, 'scripts/pilot-comparison.ts'), ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    const [exitCode, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { exitCode, stdout, stderr };
  };

  test('exit codes', () => {
    expect(run(['--queue']).exitCode).toBe(2);
    expect(run(['--prs', '/nonexistent/prs.json']).exitCode).toBe(1);
  });

  test('rejects --json with a value via booleanFlag', async () => {
    await withTempDirAsync('pilot-json-val-', async (dir) => {
      const files = { prs: join(dir, 'prs.json'), queue: join(dir, 'queue.json'), ledger: join(dir, 'ledger.json') };
      writeFileSync(files.prs, JSON.stringify(prs));
      writeFileSync(files.queue, JSON.stringify(queue));
      writeFileSync(files.ledger, JSON.stringify(ledger));
      const base = ['--prs', files.prs, '--queue', files.queue, '--ledger', files.ledger];
      const results = await Promise.all(['true', 'false', ''].map((bad) => runAsync([...base, '--json', bad])));
      for (const res of results) {
        expect(res.exitCode).toBe(2);
        expect(res.stdout).toBe('');
        expect(res.stderr).toContain('--json takes no value');
      }
    });
  });

  test('rejects unknown flags with exit 2', async () => {
    await withTempDirAsync('pilot-unknown-', async (dir) => {
      const files = { prs: join(dir, 'prs.json'), queue: join(dir, 'queue.json'), ledger: join(dir, 'ledger.json') };
      writeFileSync(files.prs, JSON.stringify(prs));
      writeFileSync(files.queue, JSON.stringify(queue));
      writeFileSync(files.ledger, JSON.stringify(ledger));
      const base = ['--prs', files.prs, '--queue', files.queue, '--ledger', files.ledger];
      const cases = [['--initative', ['sweep']], ['--read_cap', ['10']], ['--bogus', []]] as const;
      const results = await Promise.all(cases.map(([flag, extra]) => runAsync([...base, flag, ...extra]).then((res) => ({ flag, res }))));
      for (const { flag, res } of results) {
        expect(res.exitCode).toBe(2);
        expect(res.stdout).toBe('');
        expect(res.stderr).toContain('unknown flag(s):');
        expect(res.stderr).toContain(flag);
      }
    });
  });

  test('rejects empty or whitespace-only --initiative and scope/cap values with exit 2', async () => {
    await withTempDirAsync('pilot-empty-scope-', async (dir) => {
      const files = { prs: join(dir, 'prs.json'), queue: join(dir, 'queue.json'), ledger: join(dir, 'ledger.json') };
      writeFileSync(files.prs, JSON.stringify(prs));
      writeFileSync(files.queue, JSON.stringify(queue));
      writeFileSync(files.ledger, JSON.stringify(ledger));
      const base = ['--prs', files.prs, '--queue', files.queue, '--ledger', files.ledger];
      const flags = ['initiative', 'since', 'until', 'read-cap'] as const;
      const cases = flags.flatMap((flag) => ['', '   '].map((bad) => ({ flag, args: [...base, `--${flag}`, bad] })));
      const results = await Promise.all(cases.map(({ flag, args }) => runAsync(args).then((res) => ({ flag, res }))));
      for (const { flag, res } of results) {
        expect(res.exitCode).toBe(2);
        expect(res.stdout).toBe('');
        expect(res.stderr).toContain(`--${flag} requires a value`);
      }
    });
  });

  test('rejects empty or whitespace-only path flag values with exit 2', async () => {
    const flags = ['prs', 'queue', 'ledger', 'campaign-dir'] as const;
    const cases = flags.flatMap((flag) => ['', '   '].map((bad) => ({ flag, args: [`--${flag}`, bad] })));
    const results = await Promise.all(cases.map(({ flag, args }) => runAsync(args).then((res) => ({ flag, res }))));
    for (const { flag, res } of results) {
      expect(res.exitCode).toBe(2);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain(`--${flag} requires a value`);
    }
  });
});

const forgePr = (over: Partial<ForgePr> & { number: number }): ForgePr => ({
  title: 't',
  body: 'Closes #1',
  headRefName: 'blackhole/issue-1',
  state: 'MERGED',
  mergedAt: '2026-12-01T00:00:00Z',
  ...over,
});
type StubReads = { view?: (n: number) => Promise<ForgePr>; checks?: (n: number) => Promise<ForgeCheck[]> };
const stubAdapter = (list: () => Promise<ForgePr[]>, reads: StubReads = {}): ForgeAdapter =>
  ({
    prList: list,
    prView: reads.view ?? (async (number: number) => forgePr({ number })),
    prChecks: reads.checks ?? (async () => []),
  }) as unknown as ForgeAdapter;

describe('pilotFactsFromForge', () => {
  test('keeps merged PRs only and maps the adapter fields', async () => {
    const adapter = stubAdapter(async () => [
      forgePr({ number: 1, title: 'merged one', body: 'Closes #10', headRefName: 'blackhole/issue-10' }),
      forgePr({ number: 2, state: 'OPEN', mergedAt: null }),
      forgePr({ number: 3, state: 'CLOSED', mergedAt: null }),
    ]);
    expect(await pilotFactsFromForge(adapter)).toEqual([
      { number: 1, title: 'merged one', headRefName: 'blackhole/issue-10', mergedAt: '2026-12-01T00:00:00Z', body: 'Closes #10', statusCheckRollup: [] },
    ]);
  });

  test('a rejecting prList propagates instead of yielding an empty table', async () => {
    await expect(pilotFactsFromForge(stubAdapter(async () => Promise.reject(new Error('forge down'))))).rejects.toThrow('forge down');
  });

  test('size facts come from prView and CI reds from the FAILURE conclusions of prChecks', async () => {
    const adapter = stubAdapter(async () => [forgePr({ number: 200 })], {
      view: async (number) => forgePr({ number, additions: 30, deletions: 12, changedFiles: 5 }),
      checks: async () => [
        { name: 'a', status: 'COMPLETED', conclusion: 'FAILURE' },
        { name: 'b', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { name: 'c', status: 'COMPLETED', conclusion: 'FAILURE' },
      ],
    });
    const facts = await pilotFactsFromForge(adapter);
    expect(facts[0]).toMatchObject({ number: 200, additions: 30, deletions: 12, changedFiles: 5 });
    expect(buildComparison({ prs: facts, queue, ledger }).singleton).toMatchObject({ lines: 42, files: 5, ci_reds: 2 });
  });

  test('a backend that reports no size facts keeps lines and files n/a while CI reds are still read', async () => {
    const facts = await pilotFactsFromForge(stubAdapter(async () => [forgePr({ number: 200 })]));
    const table = buildComparison({ prs: facts, queue, ledger });
    expect(table.singleton).toMatchObject({ lines: null, files: null, ci_reds: 0 });
    expect(renderComparison(table)).toContain('n/a');
  });

  test('a failed per-PR read leaves that fact n/a instead of failing the table or reading zero', async () => {
    const adapter = stubAdapter(async () => [forgePr({ number: 200 })], {
      view: async () => Promise.reject(new Error('view down')),
      checks: async () => Promise.reject(new Error('checks down')),
    });
    const table = buildComparison({ prs: await pilotFactsFromForge(adapter), queue, ledger });
    expect(table.singleton).toMatchObject({ lines: null, files: null, ci_reds: null });
  });

  test('failed per-PR reads are reported once, so partial sums are never silent', async () => {
    const adapter = stubAdapter(async () => [forgePr({ number: 200 }), forgePr({ number: 201 }), forgePr({ number: 202 })], {
      view: async (number) => (number === 201 ? Promise.reject(new Error('403 rate limit')) : forgePr({ number })),
      checks: async (number) => (number === 202 ? Promise.reject(new Error('checks down')) : []),
    });
    const reports: [number, number][] = [];
    await pilotFactsFromForge(adapter, 300, (failed, total) => reports.push([failed, total]));
    expect(reports).toEqual([[2, 3]]);
  });

  test('no report when every per-PR read succeeds', async () => {
    const reports: [number, number][] = [];
    await pilotFactsFromForge(stubAdapter(async () => [forgePr({ number: 200 })]), 300, (failed, total) => reports.push([failed, total]));
    expect(reports).toEqual([]);
  });

  test('only merged PRs are read per PR', async () => {
    const viewed: number[] = [];
    const adapter = stubAdapter(async () => [forgePr({ number: 1 }), forgePr({ number: 2, state: 'OPEN', mergedAt: null })], {
      view: async (number) => (viewed.push(number), forgePr({ number })),
    });
    await pilotFactsFromForge(adapter);
    expect(viewed).toEqual([1]);
  });
});

describe('forge mode', () => {
  const seed = (dir: string, config: unknown) => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
    writeFileSync(join(dir, 'queue.json'), JSON.stringify(queue));
    writeFileSync(join(dir, 'findings-ledger.json'), JSON.stringify(ledger));
  };
  const snapshot = (dir: string) => readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')]);

  test('prints the table and the pr_sizing_escape footer and writes nothing', async () => {
    await withTempDirAsync('pilot-forge-', async (dir) => {
      seed(dir, { repo: 'o/r' });
      const before = snapshot(dir);
      const adapter = stubAdapter(async () => [forgePr({ number: 100, body: 'Closes #10' }), forgePr({ number: 200, body: 'Closes #20' })]);
      const out = await runForgeMode(dir, { adapter });
      expect(out).toContain('initiative');
      expect(out).toContain('pr_sizing_escape:');
      expect(snapshot(dir)).toEqual(before);
    });
  });

  test('--queue and --ledger override the campaign-dir defaults', async () => {
    await withTempDirAsync('pilot-forge-', async (dir) => {
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ repo: 'o/r' }));
      writeFileSync(join(dir, 'q.json'), JSON.stringify(queue));
      writeFileSync(join(dir, 'l.json'), JSON.stringify(ledger));
      const out = await runForgeMode(dir, { adapter: stubAdapter(async () => [forgePr({ number: 100 })]), queue: join(dir, 'q.json'), ledger: join(dir, 'l.json') });
      expect(out).toContain('pr_sizing_escape:');
    });
  });
});

describe('forge mode errors', () => {
  const run = (args: string[]) => Bun.spawnSync(['bun', join(root, 'scripts/pilot-comparison.ts'), ...args], { cwd: root });

  test('a campaign dir without config.json exits 1 with a pilot-comparison message', () => {
    withTempDir('pilot-forge-', (dir) => {
      const res = run(['--campaign-dir', dir]);
      expect(res.exitCode).toBe(1);
      expect(res.stderr.toString()).toContain('pilot-comparison:');
    });
  });

  test('a config.json without repo exits 1 with a pilot-comparison message', () => {
    withTempDir('pilot-forge-', (dir) => {
      writeFileSync(join(dir, 'config.json'), '{}');
      writeFileSync(join(dir, 'queue.json'), JSON.stringify(queue));
      writeFileSync(join(dir, 'findings-ledger.json'), JSON.stringify(ledger));
      const res = run(['--campaign-dir', dir]);
      expect(res.exitCode).toBe(1);
      expect(res.stderr.toString()).toContain('pilot-comparison:');
      expect(res.stderr.toString()).toContain('repo');
    });
  });
});

describe('runbook contract', () => {
  test('initiative milestone section names the contract, command and untouched gate', () => {
    const doc = readFileSync(join(root, 'documentation/runbooks/pr-sizing-consumer-gate.md'), 'utf8');
    const start = doc.indexOf('## Initiative milestones');
    expect(start).toBeGreaterThan(-1);
    const body = doc.slice(start);
    for (const needle of ['pilot-comparison.ts', 'gh pr list', 'consumer_gate_ready', 'pr_sizing.mode', 'campaign-dir']) expect(body).toContain(needle);
  });
});

describe('initiative scope', () => {
  const emptyInputs = { queue: { issues: {} }, ledger: { findings: [] } };
  const scopedPrs = [
    pr({ number: 1, headRefName: 'claude/sweep-m1', mergedAt: '2026-12-02T00:00:00Z', additions: 40, deletions: 0 }),
    pr({ number: 2, headRefName: 'initiative/sweep-m2', mergedAt: '2026-12-04T00:00:00Z', additions: 60, deletions: 0 }),
    pr({ number: 3, headRefName: 'sweep-m3', mergedAt: '2026-12-05T00:00:00Z', additions: 20, deletions: 0 }),
    pr({ number: 4, headRefName: 'blackhole/issue-4', mergedAt: '2026-12-03T00:00:00Z', additions: 5, deletions: 0 }),
    pr({ number: 5, headRefName: 'blackhole/issue-5', mergedAt: '2026-11-01T00:00:00Z', additions: 900, deletions: 0 }),
    pr({ number: 6, headRefName: 'initiative/other-m1', mergedAt: '2026-12-03T00:00:00Z' }),
    pr({ number: 7, headRefName: 'claude/sweep-m1-extra', mergedAt: '2026-12-03T00:00:00Z', additions: 7, deletions: 0 }),
    pr({ number: 8, headRefName: 'claude/sweep-milestone', mergedAt: '2026-12-03T00:00:00Z' }),
  ];

  test('matches lane-prefixed, initiative/ and bare milestone heads, defaulting the window to the pilot span', () => {
    const t = buildComparison({ prs: scopedPrs, ...emptyInputs, scope: { initiative: 'sweep' } });
    expect(t.initiative).toMatchObject({ prs: 3, lines: 120 });
    expect(t.singleton).toMatchObject({ prs: 3, lines: 27 });
    expect(t.scope).toEqual({ initiative: 'sweep', since: '2026-12-02T00:00:00Z', until: '2026-12-05T00:00:00Z' });
    expect(buildComparison({ prs: scopedPrs, ...emptyInputs, scope: { since: '2026-12-04T00:00:00Z' } }).scope).toEqual({ initiative: null, since: '2026-12-04T00:00:00Z', until: null });
  });

  test('a queue entry naming the initiative counts as the pilot, and another initiative is excluded from singletons', () => {
    const q = { issues: { '9': { status: 'merged', pr: 4, initiative: 'sweep', milestone_id: 'M4' } } };
    const t = buildComparison({ prs: scopedPrs, queue: q, ledger: emptyInputs.ledger, scope: { initiative: 'sweep' } });
    expect(t.initiative.prs).toBe(4);
    expect(t.singleton.prs).toBe(2);
  });

  test('an explicit window overrides the pilot span and filters on mergedAt', () => {
    const t = buildComparison({ prs: scopedPrs, ...emptyInputs, scope: { initiative: 'sweep', since: '2026-12-04T00:00:00Z', until: '2026-12-31T00:00:00Z' } });
    expect(t.initiative.prs).toBe(2);
    expect(t.singleton.prs).toBe(0);
    const w = buildComparison({ prs: scopedPrs, ...emptyInputs, scope: { since: '2026-11-01T00:00:00Z', until: '2026-11-30T00:00:00Z' } });
    expect(w.singleton).toMatchObject({ prs: 1, lines: 900 });
  });

  test('the slug is matched literally, not as a pattern', () => {
    const t = buildComparison({ prs: [pr({ number: 1, headRefName: 'claude/swXep-m1' })], ...emptyInputs, scope: { initiative: 'sw.ep' } });
    expect(t.initiative.prs).toBe(0);
  });

  test('without a scope the output is unchanged and carries no scope', () => {
    const t = buildComparison({ prs: scopedPrs, ...emptyInputs });
    expect('scope' in t).toBe(false);
    expect(t.initiative.prs).toBe(2);
    expect(renderComparison(t).startsWith('| group |')).toBe(true);
  });

  test('the table header names the initiative, the window and the read cap', () => {
    const t = buildComparison({ prs: scopedPrs, ...emptyInputs, scope: { initiative: 'sweep', readCap: 300 } });
    const md = renderComparison(t);
    expect(md.split('\n')[0]).toBe('initiative sweep, merged 2026-12-02T00:00:00Z .. 2026-12-05T00:00:00Z, newest 300 PRs read and filtered client-side');
    expect(md.split('\n')[1]).toBe('');
  });

  test('scopePrs works on listed PRs before any per-PR read', () => {
    const { prs: kept } = scopePrs(scopedPrs, emptyInputs.queue, { initiative: 'sweep' });
    expect(kept.map((p) => p.number)).toEqual([1, 2, 3, 4, 7, 8]);
  });

  test('forge mode reads views only for PRs inside the window', async () => {
    const viewed: number[] = [];
    const adapter = stubAdapter(async () => [forgePr({ number: 1, headRefName: 'claude/sweep-m1', mergedAt: '2026-12-02T00:00:00Z' }), forgePr({ number: 2, mergedAt: '2026-10-01T00:00:00Z' })], {
      view: async (n) => (viewed.push(n), forgePr({ number: n })),
    });
    await withTempDirAsync('pilot-scope-', async (dir) => {
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ repo: 'o/r' }));
      writeFileSync(join(dir, 'queue.json'), JSON.stringify({ issues: {} }));
      writeFileSync(join(dir, 'findings-ledger.json'), JSON.stringify({ findings: [] }));
      const out = await runForgeMode(dir, { adapter, scope: { initiative: 'sweep' } });
      expect(viewed).toEqual([1]);
      expect(out).toContain('initiative sweep');
      expect(out).toContain('newest 300 PRs');
    });
  });

  test('CLI --initiative with --prs prints the scoped header and JSON scope', () => {
    withTempDir('pilot-scope-cli-', (dir) => {
      const files = { prs: join(dir, 'prs.json'), queue: join(dir, 'queue.json'), ledger: join(dir, 'ledger.json') };
      writeFileSync(files.prs, JSON.stringify(scopedPrs));
      writeFileSync(files.queue, JSON.stringify({ issues: {} }));
      writeFileSync(files.ledger, JSON.stringify({ findings: [] }));
      const base = ['--prs', files.prs, '--queue', files.queue, '--ledger', files.ledger, '--initiative', 'sweep'];
      const run = (args: string[]) => Bun.spawnSync(['bun', join(root, 'scripts/pilot-comparison.ts'), ...args], { cwd: root });
      const text = run(base);
      expect(text.exitCode).toBe(0);
      expect(text.stdout.toString().split('\n')[0]).toBe('initiative sweep, merged 2026-12-02T00:00:00Z .. 2026-12-05T00:00:00Z');
      const json = JSON.parse(run([...base, '--since', '2026-12-04T00:00:00Z', '--json']).stdout.toString());
      expect(json.scope).toEqual({ initiative: 'sweep', since: '2026-12-04T00:00:00Z', until: null });
      expect(json.initiative.prs).toBe(2);
      expect(run([...base, '--since', 'not-a-date']).exitCode).toBe(2);
      expect(run(['--prs', files.prs, '--initiative']).exitCode).toBe(2);
      for (const bad of ['0', '-3', '1.5', 'x']) expect(run([...base, '--read-cap', bad]).exitCode).toBe(2);
    });
  });
});

describe('truncated listing fails closed', () => {
  const merged = (number: number, mergedAt: string, headRefName = 'blackhole/issue-1') => forgePr({ number, mergedAt, headRefName });
  const seedDir = (dir: string) => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ repo: 'o/r' }));
    writeFileSync(join(dir, 'queue.json'), JSON.stringify({ issues: {} }));
    writeFileSync(join(dir, 'findings-ledger.json'), JSON.stringify({ findings: [] }));
  };
  const listing = [merged(2, '2026-12-06T00:00:00Z'), merged(1, '2026-12-05T00:00:00Z')];

  test('a full listing whose oldest PR is newer than --since is refused and names --read-cap', async () => {
    await withTempDirAsync('pilot-trunc-', async (dir) => {
      seedDir(dir);
      const adapter = stubAdapter(async () => listing);
      await expect(runForgeMode(dir, { adapter, readCap: 2, scope: { since: '2026-12-01T00:00:00Z' } })).rejects.toThrow(/--read-cap/);
    });
  });

  test('a larger --read-cap that the listing does not fill prints the table with the cap used', async () => {
    await withTempDirAsync('pilot-trunc-', async (dir) => {
      seedDir(dir);
      const out = await runForgeMode(dir, { adapter: stubAdapter(async () => listing), readCap: 3, scope: { since: '2026-12-01T00:00:00Z' } });
      expect(out).toContain('newest 3 PRs read');
      const json = JSON.parse(await runForgeMode(dir, { adapter: stubAdapter(async () => listing), readCap: 3, json: true, scope: { since: '2026-12-01T00:00:00Z' } }));
      expect(json.scope.readCap).toBe(3);
    });
  });

  test('a full listing that reaches the window start is accepted', async () => {
    await withTempDirAsync('pilot-trunc-', async (dir) => {
      seedDir(dir);
      const out = await runForgeMode(dir, { adapter: stubAdapter(async () => listing), readCap: 2, scope: { since: '2026-12-05T00:00:00Z' } });
      expect(out).toContain('| singleton | 2 |');
    });
  });

  test('a pilot-derived window at the cap boundary is refused, and accepted once an older PR was listed', async () => {
    await withTempDirAsync('pilot-trunc-', async (dir) => {
      seedDir(dir);
      const pilotOldest = [merged(2, '2026-12-06T00:00:00Z'), merged(1, '2026-12-05T00:00:00Z', 'claude/sweep-m1')];
      await expect(runForgeMode(dir, { adapter: stubAdapter(async () => pilotOldest), readCap: 2, scope: { initiative: 'sweep' } })).rejects.toThrow(/--read-cap/);
      const older = [...pilotOldest, merged(0, '2026-12-01T00:00:00Z')];
      const out = await runForgeMode(dir, { adapter: stubAdapter(async () => older), readCap: 3, scope: { initiative: 'sweep' } });
      expect(out).toContain('| initiative | 1 |');
    });
  });

  test('a campaign whose forge cannot be resolved is refused with the reason', async () => {
    await withTempDirAsync('pilot-forge-', async (dir) => {
      seedDir(dir);
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'svn' }));
      await expect(runForgeMode(dir, {})).rejects.toThrow('invalid forge "svn"');
    });
  });
});
