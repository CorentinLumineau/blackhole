import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { checkMemberAcMapping, extractSection, findMissingAcMapping, planAdvisories, planBudget } from './plan-quality-gate.ts';

// Issue #716 (R-11) — the CLI wrapping plan-quality-gate.check.ts's exported detectors
// (findMissingCriticalFiles, findVagueMitigations) plus this file's own findMissingAcMapping
// against a real plan file on disk. planner.md Step 8 invokes this CLI instead of re-deriving
// the three checks in prose — see scripts/plan-quality-gate.ts's header for the wiring.

describe('findMissingAcMapping', () => {
  test('a task missing **AC**: is flagged', () => {
    const section = ['## Task Breakdown', '1. **First task** — do the first thing.'].join('\n');
    expect(findMissingAcMapping(section)).toEqual(['First task']);
  });

  test('a task carrying **AC**: is not flagged', () => {
    const section = [
      '## Task Breakdown',
      '1. **First task** — do the thing. — **AC**: `bun test` passes.',
    ].join('\n');
    expect(findMissingAcMapping(section)).toEqual([]);
  });

  test('mixed: only the task missing the marker is flagged', () => {
    const section = [
      '## Task Breakdown',
      '1. **First task** — no marker here.',
      '2. **Second task** — has one. — **AC**: `wc -l` reports 5.',
    ].join('\n');
    expect(findMissingAcMapping(section)).toEqual(['First task']);
  });

  test('empty section returns []', () => {
    expect(findMissingAcMapping('## Task Breakdown\n')).toEqual([]);
  });
});

describe('extractSection', () => {
  test('extracts a section bounded by the next ## heading', () => {
    const content = [
      '## Objective',
      'objective text',
      '## Critical Files',
      '- `src/foo.ts`',
      '## Codebase Conventions',
      'conventions text',
    ].join('\n');
    const section = extractSection(content, 'Critical Files');
    expect(section).toContain('src/foo.ts');
    expect(section).not.toContain('objective text');
    expect(section).not.toContain('conventions text');
  });

  test('extracts a section that runs to EOF (no following heading)', () => {
    const content = ['## Objective', 'objective text', '## Task Breakdown', '1. **Task** — text.'].join(
      '\n'
    );
    const section = extractSection(content, 'Task Breakdown');
    expect(section).toContain('**Task**');
  });

  test('a missing heading returns an empty string', () => {
    expect(extractSection('## Objective\ntext\n', 'Critical Files')).toBe('');
  });
});

const scriptPath = path.join(path.resolve(import.meta.dirname), 'plan-quality-gate.ts');

const run = (args: string[]) =>
  Bun.spawn(['bun', 'run', scriptPath, ...args], { stdout: 'pipe', stderr: 'pipe' });

describe('plan-quality-gate CLI — argv parsing', () => {
  test('missing --plan-file exits 2 with usage on stderr', async () => {
    const proc = run([]);
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code).toBe(2);
    expect(stderr).toContain('Usage:');
  });

  test('missing --repo-root exits 2 with usage on stderr', async () => {
    const proc = run(['--plan-file', '/dev/null']);
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code).toBe(2);
    expect(stderr).toContain('Usage:');
  });

  test('relative --repo-root exits 2 with usage on stderr', async () => {
    const proc = run(['--plan-file', '/dev/null', '--repo-root', 'relative/path']);
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code).toBe(2);
    expect(stderr).toContain('Usage:');
  });

  test('unknown flag (e.g. --budgt typo) exits 2 with flag name and usage on stderr', async () => {
    const proc = run(['--plan-file', '/dev/null', '--repo-root', '/tmp', '--budgt']);
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain('--budgt');
    expect(stderr).toContain('Usage:');
  });

  test('--budget passed a value (e.g. --budget true) exits 2 with usage on stderr', async () => {
    const proc = run(['--plan-file', '/dev/null', '--repo-root', '/tmp', '--budget', 'true']);
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain('--budget takes no value');
    expect(stderr).toContain('Usage:');
  });

  test('--budget=true exits 2 as an unknown flag with usage on stderr', async () => {
    const proc = run(['--plan-file', '/dev/null', '--repo-root', '/tmp', '--budget=true']);
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code).toBe(2);
    expect(stderr).toContain('--budget=true');
    expect(stderr).toContain('Usage:');
  });

  test.each([
    ['valueless --plan-file', ['--plan-file', '--repo-root', '/tmp']],
    ['empty --plan-file', ['--plan-file', '', '--repo-root', '/tmp']],
    ['whitespace --plan-file', ['--plan-file', '   ', '--repo-root', '/tmp']],
    ['valueless --repo-root', ['--plan-file', '/dev/null', '--repo-root']],
    ['empty --repo-root', ['--plan-file', '/dev/null', '--repo-root', '']],
    ['whitespace --repo-root', ['--plan-file', '/dev/null', '--repo-root', '   ']],
  ])('%s exits 2 with usage on stderr', async (_label, args) => {
    const proc = run(args);
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code).toBe(2);
    expect(stderr).toContain('Usage:');
  });
});

describe('plan-quality-gate CLI — end to end', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir('plan-quality-gate-cli');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('prints JSON with exactly the three boolean keys, all true for a clean fixture', async () => {
    const planPath = path.join(dir, 'plan.md');
    // `fixture.txt` is created inside this test's own temp `dir` — hermetic, resolved against
    // --repo-root, and no longer dependent on blackhole's real tree containing `package.json`.
    fs.writeFileSync(path.join(dir, 'fixture.txt'), '');
    fs.writeFileSync(
      planPath,
      [
        '## Critical Files',
        '- `fixture.txt`',
        '## Execution Strategy & Stop Conditions',
        '- If lint fails, block the merge.',
        '## Task Breakdown',
        '1. **First task** — do it. — **AC**: `bun test` passes.',
      ].join('\n')
    );

    const proc = run(['--plan-file', planPath, '--repo-root', dir]);
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    expect(code).toBe(0);
    const result = JSON.parse(stdout);
    expect(Object.keys(result).sort()).toEqual([
      'ac_mapping',
      'critical_files_exist',
      'mitigation_concrete',
    ]);
    expect(result).toEqual({ ac_mapping: true, critical_files_exist: true, mitigation_concrete: true });
  });

  const advise = async (lines: string[]) => {
    const planPath = path.join(dir, 'plan.md');
    fs.writeFileSync(planPath, lines.join('\n'));
    const proc = run(['--plan-file', planPath, '--repo-root', dir]);
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    expect(code).toBe(0);
    return JSON.parse(stdout).advisories;
  };

  test.each([['numbered', '1.'], ['checkbox', '- [ ]']])('prints each advisory of a %s plan under its check, and still exits 0', async (_form, item) => {
    const advisories = await advise([
      '## Touch-Paths',
      '- `src/references/blackhole-vcodes.md`',
      '## Task Breakdown',
      item + ' **Sweep references** — **AC**: `grep -rn "commit the ADR" documentation/` returns zero remaining matches.',
      item + ' **Update checklist** — retain "commit the ADR" verbatim. **AC**: the line is there.',
      item + ' **Mint a new row** — bump `VCODE_TABLE_ROW_COUNT` from `89` to `90`. **AC**: verify passes.',
    ]);
    expect(advisories).toEqual({
      ac_sweep_conflict: ['"Sweep references" sweeps `commit the ADR` to zero matches, "Update checklist" retains it'],
      ac_sweep_scope: ['"Sweep references" sweeps to zero matches without a scope path and an exemption clause'],
      ac_facts_literal_bump: ['"Mint a new row" fixes VCODE_TABLE_ROW_COUNT from 89 to 90: derive the live value instead'],
      touch_paths_ssot_gap: [expect.stringContaining('Missing companion `scripts/lib/build/facts.ts`')],
    });
  });

  test('reads the Task Steps of a Quick Track plan for a missing companion path', async () => {
    const advisories = await advise(['## Touch-Paths', '- `src/references/blackhole-vcodes.md`', '## Task Steps', '1. Mint a new row.']);
    expect(Object.keys(advisories)).toEqual(['touch_paths_ssot_gap']);
  });

  test('a checkbox task without an acceptance criterion fails ac_mapping, and one with it passes', () => {
    expect(findMissingAcMapping('- [ ] **First** — do it. **AC**: it is there.\n- [ ] Second task — no marker.\n')).toEqual(['Second task']);
    expect(findMissingAcMapping('- [ ] **First** — do it. — **AC**: it is there.\n')).toEqual([]);
  });

  test('flags a nonexistent critical file, a vague mitigation, and a missing AC marker', async () => {
    const planPath = path.join(dir, 'plan.md');
    fs.writeFileSync(
      planPath,
      [
        '## Critical Files',
        '- `does/not/exist.ts`',
        '## Execution Strategy & Stop Conditions',
        '- Monitor the rollout.',
        '## Task Breakdown',
        '1. **First task** — no marker here.',
      ].join('\n')
    );

    const proc = run(['--plan-file', planPath, '--repo-root', dir]);
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    expect(code).toBe(0);
    const result = JSON.parse(stdout);
    expect(result).toEqual({
      ac_mapping: false,
      critical_files_exist: false,
      mitigation_concrete: false,
    });
  });

  test('a plan with no matching sections passes all three trivially', async () => {
    const planPath = path.join(dir, 'plan.md');
    fs.writeFileSync(planPath, '## Objective\nQuick track, no Standard-only sections.\n');

    const proc = run(['--plan-file', planPath, '--repo-root', dir]);
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      ac_mapping: true,
      critical_files_exist: true,
      mitigation_concrete: true,
    });
  });
});

describe('plan-quality-gate CLI — --repo-root scoping (issue #891)', () => {
  let planDir: string;
  let repoRootDir: string;

  beforeEach(() => {
    planDir = makeTempDir('plan-quality-gate-plan');
    repoRootDir = makeTempDir('plan-quality-gate-reporoot');
  });

  afterEach(() => {
    fs.rmSync(planDir, { recursive: true, force: true });
    fs.rmSync(repoRootDir, { recursive: true, force: true });
  });

  // Regression guard for the false-pass bug (issue #891): critical_files_exist must resolve
  // plan-named paths against --repo-root, not against blackhole's own checkout. This path is
  // guaranteed present in blackhole's tree (it is this very check module) and guaranteed absent
  // from the fresh, empty repoRootDir standing in for the consumer repo — so the two trees
  // genuinely disagree and a fixture that happened to exist in both could not catch this.
  test('a critical file present in blackhole but absent from --repo-root is reported missing', async () => {
    const planPath = path.join(planDir, 'plan.md');
    fs.writeFileSync(
      planPath,
      ['## Critical Files', '- `scripts/checks/plan-quality-gate.check.ts`'].join('\n')
    );

    const proc = run(['--plan-file', planPath, '--repo-root', repoRootDir]);
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    expect(code).toBe(0);
    const result = JSON.parse(stdout);
    expect(result.critical_files_exist).toBe(false);
  });
});

describe('plan-quality-gate CLI — member_ac_mapping (batch PR per-member criteria)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir('plan-quality-gate-members');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const gate = async (lines: string[]) => {
    const planPath = path.join(dir, 'plan.md');
    fs.writeFileSync(planPath, lines.join('\n'));
    const proc = run(['--plan-file', planPath, '--repo-root', dir]);
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    expect(code).toBe(0);
    return JSON.parse(stdout);
  };

  test('a member block with no AC bullet makes member_ac_mapping false', async () => {
    const result = await gate(['## Member Criteria', '### #1', '- AC1: a', '### #2', 'no bullets here']);
    expect(result.member_ac_mapping).toBe(false);
  });

  test('every member mapped makes member_ac_mapping true', async () => {
    const result = await gate(['## Member Criteria', '### #1', '- AC1: a', '### #2', '- AC1: b']);
    expect(result.member_ac_mapping).toBe(true);
  });

  test('a single-member section is not a batch and fails the mapping', async () => {
    const result = await gate(['## Member Criteria', '### #1', '- AC1: a']);
    expect(result.member_ac_mapping).toBe(false);
  });

  test('a plan without the section carries no member_ac_mapping key', async () => {
    const result = await gate(['## Objective', 'single issue']);
    expect('member_ac_mapping' in result).toBe(false);
  });
});

describe('plan-quality-gate CLI — --budget (plan_over_budget advisory)', () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir('plan-quality-gate-budget');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const plan = (paths: number) =>
    ['## Touch-Paths', ...Array.from({ length: paths }, (_, i) => `- \`scripts/f${i}.ts\``), '', '## Task Breakdown', '- [ ] **T0** a — **AC**: x'].join('\n');
  const gate = async (paths: number, flags: string[], config?: unknown) => {
    const planPath = path.join(dir, 'plan.md');
    fs.writeFileSync(planPath, plan(paths));
    if (config !== undefined) {
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify(config));
    }
    const proc = run(['--plan-file', planPath, '--repo-root', dir, ...flags]);
    const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    return { code, json: code === 0 ? JSON.parse(out) : null };
  };

  test('without --budget there is no plan_budget key', async () => {
    expect(Object.keys((await gate(13, [])).json)).not.toContain('plan_budget');
  });

  test('a 13-path plan reports max_files over budget, never in the checks', async () => {
    const { json } = await gate(13, ['--budget']);
    expect(json.plan_budget).toEqual({ files: 13, domains: 1, tasks: 1, over: ['max_files'] });
    expect(json.ac_mapping).toBe(true);
  });

  test('a within-budget plan reports an empty over list', async () => {
    expect((await gate(3, ['--budget'])).json.plan_budget.over).toEqual([]);
  });

  test('an invalid pr_sizing block exits 2', async () => {
    expect((await gate(3, ['--budget'], { wave_scheduling: { pr_sizing: { mode: 'both' } } })).code).toBe(2);
  });

  describe('per-initiative override from the lead queue entry', () => {
    const overrides = (override: Record<string, number>) => ({ wave_scheduling: { pr_sizing: { initiatives: { x: override } } } });
    const gateFor = async (paths: number, initiative: string | undefined, override: Record<string, number>, planName = 'issue-7.md') => {
      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify(overrides(override)));
      fs.writeFileSync(path.join(dir, '.blackhole', 'queue.json'), JSON.stringify({ issues: { '7': initiative ? { initiative, milestone_id: 'M1' } : {} } }));
      const planPath = path.join(dir, planName);
      fs.writeFileSync(planPath, plan(paths));
      const proc = run(['--plan-file', planPath, '--repo-root', dir, '--budget']);
      const [, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
      return JSON.parse(out).plan_budget.over;
    };

    test('a looser override clears max_files for a 14-path plan', async () => {
      expect(await gateFor(14, undefined, { max_files: 16 })).toEqual(['max_files']);
      expect(await gateFor(14, 'x', { max_files: 16 })).toEqual([]);
    });

    test('a tighter override flags max_files for an 8-path plan', async () => {
      expect(await gateFor(8, undefined, { max_files: 6 })).toEqual([]);
      expect(await gateFor(8, 'x', { max_files: 6 })).toEqual(['max_files']);
    });

    test('a plan not named issue-<N>.md uses the global budget', async () => {
      expect(await gateFor(14, 'x', { max_files: 16 }, 'plan.md')).toEqual(['max_files']);
    });
  });

  test('a retired max_files in config is ignored and the fixed budget still flags 13 files', async () => {
    const { json } = await gate(13, ['--budget'], { wave_scheduling: { pr_sizing: { max_files: 20 } } });
    expect(json.plan_budget.over).toEqual(['max_files']);
  });
});

describe('plan-quality-gate exports', () => {
  test('checkMemberAcMapping needs two members that each carry a criterion', () => {
    expect(checkMemberAcMapping('## Objective\nx')).toBeNull();
    expect(checkMemberAcMapping('## Member Criteria\n### #1\n- AC1: a\n### #2\n- AC1: b\n')).toBe(true);
    expect(checkMemberAcMapping('## Member Criteria\n### #1\n- AC1: a\n### #2\nnothing\n')).toBe(false);
    expect(checkMemberAcMapping('## Member Criteria\n### #1\n- AC1: a\n')).toBe(false);
  });

  test('planBudget measures paths, domains and tasks and names the exceeded budgets', () => {
    const paths = Array.from({ length: 13 }, (_, i) => `- \`scripts/f${i}.ts\``).join('\n');
    const text = `## Touch-Paths\n${paths}\n\n## Task Breakdown\n- [ ] one\n- [ ] two\n`;
    expect(planBudget(text, {})).toEqual({ files: 13, domains: 1, tasks: 2, over: ['max_files'] });
    expect(planBudget(text, { wave_scheduling: { pr_sizing: { initiatives: { x: { max_files: 20 } } } } }, { initiative: 'x' }).over).toEqual([]);
    const tasks = `## Touch-Paths\n\n- \`a/1.ts\`\n\n## Task Breakdown\n\n${Array.from({ length: 13 }, (_, i) => `- [ ] **Task ${i + 1}** — AC`).join('\n')}\n`;
    expect(planBudget(tasks, {}, { initiative: 'x' })).toMatchObject({ tasks: 13, over: ['max_criteria'] });
    expect(planBudget(tasks, {}, { initiative: 'x', group_members: [1, 2] }).over).toEqual([]);
  });

  test('planAdvisories keeps only the checks that found something, reading Task Steps when there is no breakdown', () => {
    expect(planAdvisories('## Task Breakdown\n1. **Plain** — **AC**: ok\n')).toEqual({});
    const sweep = planAdvisories('## Task Breakdown\n1. **Sweep** — `grep -rn "old" docs/` returns zero matches.\n2. **Keep** — retain "old".\n');
    expect(sweep).toEqual({
      ac_sweep_conflict: ['"Sweep" sweeps `old` to zero matches, "Keep" retains it'],
      ac_sweep_scope: ['"Sweep" sweeps to zero matches without a scope path and an exemption clause'],
    });
    expect(planAdvisories('## Task Breakdown\n1. **Bump** — `A_COUNT` from `1` to `2`.\n').ac_facts_literal_bump).toEqual(['"Bump" fixes A_COUNT from 1 to 2: derive the live value instead']);
    expect(Object.keys(planAdvisories('## Touch-Paths\n- `src/references/blackhole-vcodes.md`\n## Task Steps\n1. Mint a row.\n'))).toEqual(['touch_paths_ssot_gap']);
  });
});
