import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computePrSizingEscapeRate } from './lib/campaign-status/pr-sizing-escape.ts';
import { buildComparison, renderComparison, type PilotPrFact } from './lib/pilot-comparison.ts';
import { withTempDir } from './lib/test-fixtures.ts';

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

  test('escape column matches computePrSizingEscapeRate', () => {
    const merged = prs.map((p) => ({ number: p.number, title: p.title ?? '', mergedAt: p.mergedAt ?? '' }));
    expect(table.pr_sizing_escape).toEqual(computePrSizingEscapeRate(queue, ledger, merged, null));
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

  test('exit codes', () => {
    expect(run([]).exitCode).toBe(2);
    expect(run(['--prs', '/nonexistent/prs.json']).exitCode).toBe(1);
  });
});

describe('runbook contract', () => {
  test('initiative milestone section names the contract, command and untouched gate', () => {
    const doc = readFileSync(join(root, 'documentation/runbooks/pr-sizing-consumer-gate.md'), 'utf8');
    const start = doc.indexOf('## Initiative milestones');
    expect(start).toBeGreaterThan(-1);
    const body = doc.slice(start);
    for (const needle of ['pilot-comparison.ts', 'gh pr list', 'consumer_gate_ready', 'pr_sizing.mode']) expect(body).toContain(needle);
  });
});
