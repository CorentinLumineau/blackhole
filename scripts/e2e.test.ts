// Runs every committed e2e scenario (`e2e/scenarios/`) against its golden, and holds the placeholders for the
// grouping behaviour later milestones deliver. A milestone that makes a placeholder true must flip it to a plain
// `test`: bun reports an unexpectedly passing `test.failing` as a failure, which forces that edit.
import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runCli } from './e2e.ts';
import { runCli as runInventoryCli } from './e2e-inventory.ts';
import { makeTempDir } from './lib/fs.ts';
import { compareGolden } from './lib/e2e/golden.ts';
import { listScenarios, runScenario, SCENARIOS_DIR } from './lib/e2e/runner.ts';

const withScenariosCopy = async (fn: (root: string) => Promise<void>, ids?: string[]) => {
  const root = makeTempDir('e2e-cli');
  try {
    if (ids) for (const id of ids) fs.cpSync(path.join(SCENARIOS_DIR, id), path.join(root, id), { recursive: true });
    else fs.cpSync(SCENARIOS_DIR, root, { recursive: true });
    await fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

const captureLog = async (fn: () => Promise<number>): Promise<{ code: number; lines: string[] }> => {
  const original = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => void lines.push(args.join(' '));
  try {
    return { code: await fn(), lines };
  } finally {
    console.log = original;
  }
};

describe('committed scenarios match their goldens', () => {
  for (const id of listScenarios()) {
    test(id, async () => {
      const dir = path.join(SCENARIOS_DIR, id);
      expect(compareGolden(dir, await runScenario(dir))).toEqual([]);
    });
  }
});

describe('singleton-dispatch pins today\'s behaviour', () => {
  test('two issues of one epic get two PRs, each closing exactly one issue', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'singleton-dispatch'));
    const prs = out['forge-writes.jsonl'] as Array<{ op: string; body: string }>;
    expect(prs.map((p) => p.body)).toEqual(['Closes #11', 'Closes #12']);
    const issues = (out['queue.json'] as { issues: Record<string, { status: string; pr: number | null }> }).issues;
    expect([issues['11'].pr, issues['12'].pr]).toEqual([14, 15]);
    expect(issues['13']).toMatchObject({ status: 'ready', pr: null });
  });

  test('under mode issue, wave-plan dispatches #11 as a unit of its own, never grouped with #12 of the same epic', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'singleton-dispatch'));
    const trace = out['trace.json'] as Array<{ name: string; stdout: string }>;
    const plan = JSON.parse(trace.find((t) => t.name === 'wave-plan')?.stdout ?? '{}') as { units: Array<{ issue: number; members?: number[] }> };
    expect(plan.units.map((u) => [u.issue, u.members])).toEqual([[11, undefined]]);
  });
});

describe('bun run e2e', () => {
  // Over a two-scenario copy: the per-scenario tests above already run every committed scenario once, so a
  // whole-suite run here would only repeat them and grow with the suite past any fixed timeout.
  test('prints one ok line per scenario and exits 0', async () => {
    await withScenariosCopy(async (root) => {
      const { code, lines } = await captureLog(() => runCli([], root));
      expect(code).toBe(0);
      expect(lines).toEqual(['ok ingest-new-issue', 'ok singleton-dispatch']);
    }, ['singleton-dispatch', 'ingest-new-issue']);
  });

  test('a changed golden value fails the matching scenario with a diff naming the field', async () => {
    await withScenariosCopy(async (root) => {
      const file = path.join(root, 'singleton-dispatch', 'golden', 'queue.json');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"pr": 14', '"pr": 99'));
      const { code, lines } = await captureLog(() => runCli(['singleton-dispatch'], root));
      expect(code).toBe(1);
      expect(lines.join('\n')).toContain('queue.json: $.issues.11.pr: expected 99, got 14');
    });
  });

  test('--update rewrites only the named scenario\'s golden', async () => {
    await withScenariosCopy(async (root) => {
      const damage = (id: string) => fs.writeFileSync(path.join(root, id, 'golden', 'trace.json'), '[]\n');
      damage('singleton-dispatch');
      damage('ingest-new-issue');
      const { code } = await captureLog(() => runCli(['--update', 'singleton-dispatch'], root));
      expect(code).toBe(0);
      expect(compareGolden(path.join(root, 'singleton-dispatch'), await runScenario(path.join(root, 'singleton-dispatch')))).toEqual([]);
      expect(fs.readFileSync(path.join(root, 'ingest-new-issue', 'golden', 'trace.json'), 'utf8')).toBe('[]\n');
    });
  });

  test('an unknown scenario id exits 2', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      expect(await runCli(['no-such-scenario'])).toBe(2);
    } finally {
      console.error = original;
    }
  });
});

// Justified conditional skip (#2550): Verify sets CI_SKIP_E2E_FALSIFIABLE=1 because
// `.github/workflows/e2e-falsifiable.yml` already runs `--prove-falsifiable` on every PR that
// touches e2e files, while local `bun run test` leaves the env var unset and runs it unchanged.
const skipE2eFalsifiable = process.env.CI_SKIP_E2E_FALSIFIABLE === '1';

describe('bun run scripts/e2e-inventory.ts --prove-falsifiable', () => {
  test.skipIf(skipE2eFalsifiable)('every committed tagged assertion fails when its golden is perturbed', async () => {
    const { code, lines } = await captureLog(() => runInventoryCli(['--prove-falsifiable']));
    expect(code).toBe(0);
    expect(lines.join('\n')).toMatch(/^falsifiable: [1-9]\d* assertion\(s\), [1-9]\d* tag\(s\) verified$/);
  }, 60_000);
});

// Placeholders: each names behaviour a later milestone of the grouping epic makes true.
describe('grouped-dispatch pins milestone-mode behaviour', () => {
  test('two issues of one epic open one PR closing both and wave-plan groups them', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'grouped-dispatch'));
    const created = (out['forge-writes.jsonl'] as Array<{ op: string; body: string }>).filter((w) => w.op === 'pr-create');
    expect(created).toHaveLength(1);
    expect(created[0].body).toMatch(/Closes #11/);
    expect(created[0].body).toMatch(/Closes #12/);
    const issues = (out['queue.json'] as { issues: Record<string, { pr: number | null }> }).issues;
    expect(issues['11'].pr).toBe(issues['12'].pr);
    const trace = out['trace.json'] as Array<{ name: string; stdout: string }>;
    const plan = trace.find((t) => t.name === 'wave-plan');
    expect(plan?.stdout).toContain('"members":[11,12]');
  });

  test('singleton-dispatch stays byte-identical with explicit mode issue rollback', async () => {
    expect(compareGolden(path.join(SCENARIOS_DIR, 'singleton-dispatch'), await runScenario(path.join(SCENARIOS_DIR, 'singleton-dispatch')))).toEqual([]);
  });
});

describe('grouped dispatch and stacking lifecycle scenarios', () => {
  test('group-demotion-after-plan-rescore demotes over-budget group to singleton PRs', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'group-demotion-after-plan-rescore'));
    const trace = out['trace.json'] as Array<{ name: string; exit: number; stdout: string }>;
    const check = trace.find((t) => t.name === 'group-check');
    expect(check?.exit).toBe(1);
    expect(check?.stdout).toContain('"code": "over-budget"');
    const created = (out['forge-writes.jsonl'] as Array<{ op: string; body: string }>).filter((w) => w.op === 'pr-create');
    expect(created.map((p) => p.body)).toEqual(['Closes #11', 'Closes #12']);
    const issues = (out['queue.json'] as { issues: Record<string, { pr: number | null }> }).issues;
    expect(issues['11'].pr).not.toBe(issues['12'].pr);
  });

  test('epic-to-stacked-milestone-prs stacks milestone 2 PR on milestone 1 branch', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'epic-to-stacked-milestone-prs'));
    const trace = out['trace.json'] as Array<{ name: string; stdout: string }>;
    const milestones = trace.find((t) => t.name === 'epic-milestones');
    expect(milestones?.stdout).toContain('"milestone_plan_id": "10-m1"');
    expect(milestones?.stdout).toContain('"stack_on": "10-m1"');
    const created = (out['forge-writes.jsonl'] as Array<{ op: string; head: string; base: string; body: string }>).filter((w) => w.op === 'pr-create');
    expect(created).toHaveLength(2);
    expect(created[0]).toMatchObject({ base: 'main', head: 'blackhole/issue-11' });
    expect(created[1]).toMatchObject({ base: 'blackhole/issue-11', head: 'blackhole/issue-13' });
  });

  test('review-missing-criterion-detaches-member flags criteria_gaps and edits PR body', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'review-missing-criterion-detaches-member'));
    const trace = out['trace.json'] as Array<{ name: string; stdout: string }>;
    const agg = trace.find((t) => t.name === 'review-aggregate');
    expect(agg?.stdout).toContain('"lgtm": false');
    expect(agg?.stdout).toContain('"criteria_gaps"');
    const writes = out['forge-writes.jsonl'] as Array<{ op: string; state?: string; fields?: string[] }>;
    expect(writes.map((w) => w.op)).toEqual(['pr-create', 'pr-review', 'pr-edit']);
    expect(writes[1].state).toBe('CHANGES_REQUESTED');
    expect(writes[2].fields).toEqual(['body']);
  });

  test('mixed-concern-refusal refuses grouping across unrelated concerns and domains', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'mixed-concern-refusal'));
    const trace = out['trace.json'] as Array<{ name: string; exit: number; stdout: string }>;
    const plan = trace.find((t) => t.name === 'wave-plan');
    const wave = JSON.parse(plan!.stdout) as { units: Array<{ issue: number; members?: number[] }> };
    expect(wave.units.map((u) => u.issue)).toEqual([11, 12]);
    expect(wave.units.every((u) => u.members === undefined)).toBe(true);
    const check = trace.find((t) => t.name === 'group-check');
    expect(check?.exit).toBe(1);
    const verdict = JSON.parse(check!.stdout) as { ok: boolean; findings: Array<{ code: string; message: string }> };
    expect(verdict.ok).toBe(false);
    expect(verdict.findings).toEqual([{ code: 'over-budget', message: 'domains 4 exceeds 3 (max_domains)' }]);
    const created = (out['forge-writes.jsonl'] as Array<{ op: string; body: string }>).filter((w) => w.op === 'pr-create');
    expect(created.map((p) => p.body)).toEqual(['Closes #11', 'Closes #12']);
  });

  test('stacked-child-replay-after-parent-merges merges parent and rebases child onto main', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'stacked-child-replay-after-parent-merges'));
    const writes = out['forge-writes.jsonl'] as Array<{ op: string; number?: number }>;
    expect(writes.map((w) => w.op)).toEqual(['pr-create', 'pr-create', 'check-run', 'pr-review', 'pr-merge', 'pr-edit', 'pr-update-branch']);
    const trace = out['trace.json'] as Array<{ name: string; exit: number; stdout: string }>;
    const checks = trace.filter((t) => t.name === 'stack-repair');
    expect(checks).toHaveLength(2);
    expect(checks[0].exit).toBe(1);
    expect(JSON.parse(checks[0].stdout)).toMatchObject({ parentPr: 13, state: 'open', landed: false });
    expect(checks[1].exit).toBe(0);
    expect(JSON.parse(checks[1].stdout)).toMatchObject({ parentPr: 13, state: 'merged', landed: true });
    const issues = (out['queue.json'] as { issues: Record<string, { status: string; pr: number | null }> }).issues;
    expect(issues['11']).toMatchObject({ status: 'merged', pr: 13 });
    expect(issues['12']).toMatchObject({ status: 'ready', pr: 14 });
  });

  test('worker-return-per-role validates every role and rejects malformed decision_records', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'worker-return-per-role'));
    const trace = out['trace.json'] as Array<{ step: number; name: string; exit: number; stdout: string }>;
    expect(trace.slice(0, 6).every((t) => t.name === 'validate-worker-json' && t.exit === 0)).toBe(true);
    expect(trace[6]).toMatchObject({ name: 'validate-worker-json', exit: 1 });
    expect(trace[7]).toMatchObject({ name: 'validate-worker-json', exit: 1 });
    expect(trace[8]).toMatchObject({ name: 'decision-log-append', exit: 1 });
    expect(trace[9]).toMatchObject({ name: 'decision-log-append', exit: 0, stdout: 'appended=1 skipped=0\n' });
  });

  test('forge-sync-large-repo ingests > 1 MiB forge responses without ENOBUFS truncation', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'forge-sync-large-repo'));
    const issues = (out['queue.json'] as { issues: Record<string, { status: string; phase: string; pr: number }> }).issues;
    expect(Object.keys(issues).sort()).toEqual(['1', '2', '3', '4']);
    // Each issue is linked to its open PR (read from the > 1 MiB PR payload), silent for longer than `STALE_PR_HOURS`: the payload was parsed whole.
    expect(['1', '2', '3', '4'].map((n) => [issues[n].status, issues[n].phase, issues[n].pr])).toEqual(
      ['1', '2', '3', '4'].map((n) => ['ready', 'review', 100 + Number(n)]),
    );
  });

  test('red-ci-trunk-red fingerprints realistic job logs and separates trunk-red from per-pr', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'red-ci-trunk-red'));
    const trace = out['trace.json'] as Array<{ step: number; name: string; exit: number; stdout: string }>;
    const diag13 = JSON.parse(trace[0].stdout) as { classification: string; failing_checks: Array<{ fingerprint: string; failingPaths: string[] }> };
    const diag14 = JSON.parse(trace[1].stdout) as { classification: string; failing_checks: Array<{ fingerprint: string; failingPaths: string[] }> };
    expect(diag13.classification).toBe('genuine');
    expect(diag13.failing_checks[0].fingerprint).toBe(diag14.failing_checks[0].fingerprint);
    expect(diag13.failing_checks[0].failingPaths).toEqual(['src/shared.test.ts', 'src/shared.ts']);
    expect(trace[2].exit).toBe(1);
    expect(JSON.parse(trace[2].stdout)).toMatchObject({ classification: 'trunk-red' });
    expect(trace[3].exit).toBe(0);
    expect(JSON.parse(trace[3].stdout)).toMatchObject({ classification: 'per-pr' });
  });
});
