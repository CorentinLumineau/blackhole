// Runs every committed e2e scenario (`e2e/scenarios/`) against its golden, and pins the behaviour of some.
import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { runCli } from './e2e.ts';
import { runCli as runInventoryCli } from './e2e-inventory.ts';
import { makeTempDir } from './lib/fs.ts';
import { cleanGitEnv } from './lib/git-env-guard.ts';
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

const committedRuns = new Map<string, ReturnType<typeof runScenario>>();
/** The one run of a committed scenario, for every test that only reads its output; a run takes 1 to 3 seconds. */
const committedRun = (id: string): ReturnType<typeof runScenario> => {
  const run = committedRuns.get(id) ?? runScenario(path.join(SCENARIOS_DIR, id));
  committedRuns.set(id, run);
  return run;
};

describe('committed scenarios match their goldens', () => {
  for (const id of listScenarios()) {
    test(id, async () => {
      expect(compareGolden(path.join(SCENARIOS_DIR, id), await committedRun(id))).toEqual([]);
    });
  }
});

describe('singleton-dispatch pins today\'s behaviour', () => {
  test('two issues of one epic get two PRs, each closing exactly one issue', async () => {
    const out = await committedRun('singleton-dispatch');
    const prs = out['forge-writes.jsonl'] as Array<{ op: string; body: string }>;
    expect(prs.map((p) => p.body)).toEqual(['Closes #11', 'Closes #12']);
    const issues = (out['queue.json'] as { issues: Record<string, { status: string; pr: number | null }> }).issues;
    expect([issues['11'].pr, issues['12'].pr]).toEqual([14, 15]);
    expect(issues['13']).toMatchObject({ status: 'ready', pr: null });
  });

  test('under mode issue, wave-plan dispatches #11 as a unit of its own, never grouped with #12 of the same epic', async () => {
    const out = await committedRun('singleton-dispatch');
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
      expect(compareGolden(path.join(root, 'singleton-dispatch'), await committedRun('singleton-dispatch'))).toEqual([]);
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

  test('--update rejects empty, whitespace, missing, repeated, or extra positional args with exit 2 without running scenarios', async () => {
    await withScenariosCopy(async (root) => {
      const damage = (id: string) => fs.writeFileSync(path.join(root, id, 'golden', 'trace.json'), '[]\n');
      damage('singleton-dispatch');
      damage('ingest-new-issue');

      const runCaptured = async (argv: string[]) => {
        const origErr = console.error;
        const errors: string[] = [];
        console.error = (...args: unknown[]) => void errors.push(args.join(' '));
        try {
          const { code, lines } = await captureLog(() => runCli(argv, root));
          return { code, lines, errors };
        } finally {
          console.error = origErr;
        }
      };

      for (const argv of [
        ['--update'],
        ['--update', ''],
        ['--update', '   '],
        ['--update', '--'],
        ['--update', '--update', 'singleton-dispatch'],
      ]) {
        const res = await runCaptured(argv);
        expect(res.code).toBe(2);
        expect(res.lines).toEqual([]);
        expect(res.errors.join('\n')).toContain('--update needs a scenario id');
      }

      for (const argv of [
        ['--update', 'singleton-dispatch', 'nonexistent-scenario'],
        ['ingest-new-issue', '--update', 'singleton-dispatch'],
        ['--update', 'singleton-dispatch', '--', 'extra'],
        ['--update', 'singleton-dispatch', '--update', 'ingest-new-issue'],
      ]) {
        const res = await runCaptured(argv);
        expect(res.code).toBe(2);
        expect(res.lines).toEqual([]);
        expect(res.errors.join('\n')).toContain('Usage:');
      }

      const afterDashDash = await runCaptured(['--', '--update', 'singleton-dispatch']);
      expect(afterDashDash.code).toBe(2);
      expect(afterDashDash.lines).toEqual([]);
      expect(afterDashDash.errors.join('\n')).toContain('No such scenario: --update');

      expect(fs.readFileSync(path.join(root, 'singleton-dispatch', 'golden', 'trace.json'), 'utf8')).toBe('[]\n');
      expect(fs.readFileSync(path.join(root, 'ingest-new-issue', 'golden', 'trace.json'), 'utf8')).toBe('[]\n');
    }, ['singleton-dispatch', 'ingest-new-issue']);
  });
});

// Justified conditional skip (#2550): Verify sets CI_SKIP_E2E_FALSIFIABLE=1 because
// `.github/workflows/e2e-falsifiable.yml` already runs `--prove-falsifiable` on every PR that
// touches e2e files, while local `bun run test` leaves the env var unset and runs it unchanged.
const skipE2eFalsifiable = process.env.CI_SKIP_E2E_FALSIFIABLE === '1';

describe('bun run scripts/e2e-inventory.ts --prove-falsifiable', () => {
  test.skipIf(skipE2eFalsifiable)('every committed tag is shown by its golden', async () => {
    const { code, lines } = await captureLog(() => runInventoryCli(['--prove-falsifiable']));
    expect(code).toBe(0);
    expect(lines.join('\n')).toMatch(/^falsifiable: [1-9]\d* assertion\(s\), [1-9]\d* tag\(s\) verified$/);
  }, 180_000);
});

describe('grouped-dispatch pins milestone-mode behaviour', () => {
  test('two issues of one epic open one PR closing both and wave-plan groups them', async () => {
    const out = await committedRun('grouped-dispatch');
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
});

describe('grouped dispatch and stacking lifecycle scenarios', () => {
  test('group-demotion-after-plan-rescore demotes over-budget group to singleton PRs', async () => {
    const out = await committedRun('group-demotion-after-plan-rescore');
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
    const out = await committedRun('epic-to-stacked-milestone-prs');
    const trace = out['trace.json'] as Array<{ name: string; stdout: string }>;
    const milestones = trace.find((t) => t.name === 'epic-milestones');
    expect(milestones?.stdout).toContain('"milestone_plan_id": "10-m1"');
    expect(milestones?.stdout).toContain('"stack_on": "10-m1"');
    const created = (out['forge-writes.jsonl'] as Array<{ op: string; head: string; base: string; body: string }>).filter((w) => w.op === 'pr-create');
    expect(created).toHaveLength(2);
    expect(created[0]).toMatchObject({ base: 'main', head: 'blackhole/issue-11' });
    expect(created[1]).toMatchObject({ base: 'blackhole/issue-11', head: 'blackhole/issue-13' });
  });

  test('review-missing-criterion-detaches-member splits the unmet member out and leaves the lead its PR', async () => {
    const dir = path.join(SCENARIOS_DIR, 'review-missing-criterion-detaches-member');
    const out = await committedRun('review-missing-criterion-detaches-member');
    const trace = out['trace.json'] as Array<{ name: string; args: string[]; stdout: string }>;
    const agg = JSON.parse(trace.find((t) => t.name === 'review-aggregate')!.stdout) as { lgtm: boolean; criteria_gaps: unknown[] };
    expect(agg.lgtm).toBe(false);
    expect(agg.criteria_gaps).toEqual([{ issue: 12, reason: 'unmet', criterion: 'AC1' }]);
    const issuesOf = (o: typeof out) => (o['queue.json'] as { issues: Record<string, Record<string, unknown>> }).issues;
    expect(issuesOf(out)['11']).toMatchObject({ phase: 'review', pr: 13 });
    expect(issuesOf(out)['12']).toMatchObject({ phase: 'plan', status: 'ready', pr: null, group_demoted: true });
    // Without the script the member keeps the shared PR, so the split is what detaches it.
    const without = issuesOf(await runScenario(dir, { stub: new Set(['record-group']) }));
    expect(without['12']).toMatchObject({ phase: 'review', pr: 13 });
  });

  test('mixed-concern-refusal refuses grouping across unrelated concerns and domains', async () => {
    const out = await committedRun('mixed-concern-refusal');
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

  test('stacked-child-replay-after-parent-merges replays the child onto main with stack-repair', async () => {
    const dir = path.join(SCENARIOS_DIR, 'stacked-child-replay-after-parent-merges');
    const out = await committedRun('stacked-child-replay-after-parent-merges');
    const writes = (o: typeof out) => o['forge-writes.jsonl'] as Array<{ op: string; number?: number; fields?: string[]; sha?: string; via?: string }>;
    const byScripts = writes(out).filter((w) => w.via === undefined);
    expect(byScripts).toEqual([{ op: 'pr-edit', number: 14, fields: ['base'] }]);
    const trace = out['trace.json'] as Array<{ name: string; args: string[]; exit: number; stdout: string }>;
    const runs = (sub: string) => trace.filter((t) => t.name === 'stack-repair' && t.args[0] === sub);
    expect(runs('parent-landed').map((t) => [t.exit, (JSON.parse(t.stdout) as { state: string }).state])).toEqual([[1, 'open'], [0, 'merged']]);
    const repaired = runs('repair')[0].stdout;
    expect(repaired).toContain('parent landing is "rewrite" — action replay');
    const pushed = /changed-file count 1 matches the pre-merge value; pushed (<sha:\d+>)/.exec(repaired)?.[1];
    expect(pushed).toBeDefined();
    // The check run lands on the child branch's tip in the origin, so it carries the pushed commit only if the push happened.
    expect(writes(out).filter((w) => w.op === 'check-run').at(-1)?.sha).toBe(pushed);
    const issues = (out['queue.json'] as { issues: Record<string, { status: string; pr: number | null }> }).issues;
    expect(issues['11']).toMatchObject({ status: 'merged', pr: 13 });
    expect(issues['12']).toMatchObject({ status: 'ready', pr: 14, stacked_on: null, parent_tip_sha: null });
    // Without the script nothing retargets the child, so the replay is what moves it to main.
    expect(writes(await runScenario(dir, { stub: new Set(['stack-repair']) })).filter((w) => w.op === 'pr-edit')).toEqual([]);
  });

  test('a run inside a git hook leaves the host repository and its origin alone', async () => {
    const root = makeTempDir('e2e-host');
    const git = (...args: string[]): string => {
      const ran = spawnSync('git', args, { encoding: 'utf8', env: cleanGitEnv() });
      if (ran.status !== 0) throw new Error(`git ${args.join(' ')}: ${ran.stderr}`);
      return ran.stdout;
    };
    const [host, origin] = [path.join(root, 'host'), path.join(root, 'origin.git')];
    const refs = () => [host, origin].map((repo) => git('-C', repo, 'for-each-ref'));
    const before = process.env.GIT_DIR;
    try {
      git('init', '-q', '--bare', origin);
      git('init', '-q', '-b', 'main', host);
      git('-C', host, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'host');
      for (const branch of ['blackhole/issue-11', 'blackhole/issue-12']) git('-C', host, 'branch', branch);
      git('-C', host, 'remote', 'add', 'origin', origin);
      git('-C', host, 'push', '-q', 'origin', '--all');
      const untouched = refs();
      process.env.GIT_DIR = path.join(host, '.git');
      const dir = path.join(SCENARIOS_DIR, 'stacked-child-replay-after-parent-merges');
      expect(compareGolden(dir, await runScenario(dir))).toEqual([]);
      expect(refs()).toEqual(untouched);
    } finally {
      if (before === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = before;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('hygiene-deps-and-train merges the one ready PR and gives each other PR its reason', async () => {
    const out = await committedRun('hygiene-deps-and-train');
    const trace = out['trace.json'] as Array<{ name: string; exit: number; stdout: string }>;
    const step = JSON.parse(trace.find((t) => t.name === 'merge-train' && t.exit === 0)!.stdout) as { action: string; pr: number; classes: Array<{ pr: number; class: string; reason: string }> };
    expect(step).toMatchObject({ action: 'merged', pr: 45 });
    expect(step.classes.map((c) => [c.pr, c.class, c.reason])).toEqual([
      [41, 'blocked', 'not-mergeable'],
      [42, 'waiting', 'draft'],
      [43, 'blocked', 'needs-chef'],
      [44, 'blocked', 'gate-failure'],
      [45, 'ready', 'gate passed'],
    ]);
    const merges = (out['forge-writes.jsonl'] as Array<{ op: string; number: number }>).filter((w) => w.op === 'pr-merge');
    expect(merges.map((w) => w.number)).toEqual([45]);
  });

  test('pr-readiness-and-cleanup reports a mergeable, a conflicted and a draft PR', async () => {
    const out = await committedRun('pr-readiness-and-cleanup');
    const trace = out['trace.json'] as Array<{ name: string; exit: number; stdout: string }>;
    const rows = trace
      .filter((t) => t.name === 'pr-readiness' && t.exit === 0)
      .flatMap((t) => t.stdout.trim().split('\n').map((line) => JSON.parse(line) as { pr: number; blocking_reasons: string[] }));
    expect(rows.map((r) => [r.pr, r.blocking_reasons])).toEqual([
      [33, ['mergeable-unknown']],
      [34, ['gate-failed:failure', 'mergeable-unknown']],
      [21, []],
      [22, ['not-mergeable']],
      [23, ['draft']],
    ]);
  });

  test('worker-return-per-role validates every role and rejects malformed decision_records', async () => {
    const out = await committedRun('worker-return-per-role');
    const trace = out['trace.json'] as Array<{ step: number; name: string; exit: number; stdout: string }>;
    expect(trace.slice(0, 6).every((t) => t.name === 'validate-worker-json' && t.exit === 0)).toBe(true);
    expect(trace[6]).toMatchObject({ name: 'validate-worker-json', exit: 1 });
    expect(trace[7]).toMatchObject({ name: 'validate-worker-json', exit: 1 });
    expect(trace[8]).toMatchObject({ name: 'decision-log-append', exit: 1 });
    expect(trace[9]).toMatchObject({ name: 'decision-log-append', exit: 0, stdout: 'appended=1 skipped=0\n' });
  });

  test('forge-sync-large-repo ingests > 1 MiB forge responses without ENOBUFS truncation', async () => {
    const out = await committedRun('forge-sync-large-repo');
    const issues = (out['queue.json'] as { issues: Record<string, { status: string; phase: string; pr: number }> }).issues;
    expect(Object.keys(issues).sort()).toEqual(['1', '2', '3', '4']);
    // Each issue is linked to its open PR (read from the > 1 MiB PR payload), silent for longer than `STALE_PR_HOURS`: the payload was parsed whole.
    expect(['1', '2', '3', '4'].map((n) => [issues[n].status, issues[n].phase, issues[n].pr])).toEqual(
      ['1', '2', '3', '4'].map((n) => ['ready', 'review', 100 + Number(n)]),
    );
  });

  test('red-ci-trunk-red fingerprints realistic job logs and separates trunk-red from per-pr', async () => {
    const out = await committedRun('red-ci-trunk-red');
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
