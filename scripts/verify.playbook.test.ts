import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  findHarnessTokenLeaks,
  runChecks,
  validatePhaseNames,
  validatePlanArtifacts,
  validateSkillModes,
  validateVcodeReferences,
  vcodeCorpus,
} from './checks/playbook.check.ts';
import { PHASE_PLAYBOOK_FILES } from './lib/build/facts.ts';
import { makeTempDir } from './lib/fs.ts';

describe('findHarnessTokenLeaks (V-HARNESS-01 — #245)', () => {
  test('fail-closed: appendix marker absent treats the whole file as core — a stray token anywhere fails', () => {
    const content = [
      '# Claude Code-Native Orchestration (Pattern C)',
      '',
      '## Capability matrix (core — harness-neutral)',
      '',
      '| C1 | A fan-out mechanism with wave barriers |',
      '',
      'Some later prose that mentions the `Workflow tool` without any appendix marker present.',
    ].join('\n');

    const leaks = findHarnessTokenLeaks(content);
    expect(leaks.length).toBe(1);
    expect(leaks[0]).toContain('Workflow tool');
  });

  test('returns [] for a clean harness-neutral core with tokens confined to the appendix', () => {
    const content = [
      '# Claude Code-Native Orchestration (Pattern C)',
      '',
      '## Capability matrix (core — harness-neutral)',
      '',
      '| Capability | What it provides |',
      '| C1 | A fan-out mechanism with wave barriers |',
      '',
      '## Per-harness mapping appendix',
      '',
      '{{#claude}}',
      '### Claude Code',
      'C1 uses the `Workflow` tool (`parallel()` / `pipeline()`).',
      'C3 is the `AskUserQuestion` tool. Resume uses `resumeFromRunId` and `subagentStop`.',
      '{{/claude}}',
    ].join('\n');

    expect(findHarnessTokenLeaks(content)).toEqual([]);
  });

  test('returns one [token@context] entry per leaked token found before the appendix marker', () => {
    const content = [
      '# Claude Code-Native Orchestration (Pattern C)',
      '',
      '## Capability matrix (core — harness-neutral)',
      '',
      'C1 is the `Workflow tool` fan-out primitive with `parallel(` batches.',
      '',
      '## Per-harness mapping appendix',
      '',
      '{{#claude}}',
      'C3 is the `AskUserQuestion` tool.',
      '{{/claude}}',
    ].join('\n');

    const leaks = findHarnessTokenLeaks(content);
    expect(leaks).toEqual([
      'Workflow tool@C1 is the `Workflow tool` fan-out primitive with `parallel(` batches.',
      'parallel(@C1 is the `Workflow tool` fan-out primitive with `parallel(` batches.',
    ]);
  });

  test('returns [] when the appendix marker is absent but no leak tokens appear anywhere', () => {
    const content = '# Title\n\nHarness-neutral prose with no per-harness tool tokens.';
    expect(findHarnessTokenLeaks(content)).toEqual([]);
  });
});

describe('validatePhaseNames (V-PHASE-01 — #372)', () => {
  const phaseNames = ['handle', 'plan', 'implement', 'review', 'done'] as const;

  const passingPlaybooks = Object.fromEntries(
    PHASE_PLAYBOOK_FILES.map((file, i) => [file, `Phase playbook references ${phaseNames[i % phaseNames.length]}.`]),
  ) as Record<string, string>;

  const passingQueueDag = phaseNames.map((p) => `The \`${p}\` phase is documented here.`).join('\n');

  test('pass: every playbook cites a phase name and queue-dag wraps each phase in backticks', () => {
    const result = validatePhaseNames(passingPlaybooks, passingQueueDag, phaseNames);
    expect(result).toEqual({ id: 'V-PHASE-01', ok: true });
  });

  test('fail playbook: one file with zero phase-name hits cites that file', () => {
    const playbooks = {
      ...passingPlaybooks,
      'phase-handle.md': 'No phase vocabulary in this stub.',
    };
    const result = validatePhaseNames(playbooks, passingQueueDag, phaseNames);
    expect(result.ok).toBe(false);
    expect(result.id).toBe('V-PHASE-01');
    expect(result.detail).toContain('phase-handle.md');
    expect(result.detail).toContain('no phase name references');
  });

  test('fail queue-dag: playbooks pass but queue-dag omits one phase', () => {
    const queueDag = phaseNames
      .filter((p) => p !== 'review')
      .map((p) => `Phase \`${p}\` is listed.`)
      .join('\n');
    const result = validatePhaseNames(passingPlaybooks, queueDag, phaseNames);
    expect(result.ok).toBe(false);
    expect(result.id).toBe('V-PHASE-01');
    expect(result.detail).toContain('queue-dag.md');
    expect(result.detail).toContain('review');
  });
});

describe('validateVcodeReferences (V-VCODE-01 — #372)', () => {
  test('pass: corpus references most v-codes (under 50% unreferenced threshold)', () => {
    const vcodesContent = [
      '| Code | Rule | Severity | Primary enforcement site |',
      '| V-TEST-01 | First | WARN | reviewer.md |',
      '| V-TEST-02 | Second | WARN | reviewer.md |',
      '| V-TEST-03 | Third | WARN | reviewer.md |',
    ].join('\n');
    const corpus = 'Agents cite V-TEST-01 and V-TEST-02 in prose.';
    const result = validateVcodeReferences(vcodesContent, corpus);
    expect(result).toEqual({ id: 'V-VCODE-01', ok: true });
  });

  test('fail: bundled codes and a family with a digit count as unreferenced too', () => {
    const vcodesContent = ['| V-AAA-01 | a | WARN | reviewer.md |', '| V-E2E-01/02/03 | b | WARN | reviewer.md |'].join('\n');
    expect(validateVcodeReferences(vcodesContent, 'V-AAA-01')).toEqual({
      id: 'V-VCODE-01',
      ok: false,
      detail: 'Many unreferenced codes: V-E2E-01, V-E2E-02, V-E2E-03...',
    });
  });

  test('fail: many unreferenced codes when corpus is empty', () => {
    const vcodesContent = [
      '| Code | Rule | Severity | Primary enforcement site |',
      '| V-ALPHA-01 | Alpha | WARN | reviewer.md |',
      '| V-BETA-02 | Beta | WARN | reviewer.md |',
      '| V-GAMMA-03 | Gamma | WARN | reviewer.md |',
    ].join('\n');
    const result = validateVcodeReferences(vcodesContent, '');
    expect(result.ok).toBe(false);
    expect(result.id).toBe('V-VCODE-01');
    expect(result.detail).toMatch(/unreferenced/i);
  });
});

describe('vcodeCorpus (V-VCODE-01)', () => {
  test('a V-code that only the table names counts as unreferenced', () => {
    const srcDir = makeTempDir('playbook-vcodes-');
    try {
      const table = '| V-AAA-01 | rule | WARN | reviewer.md |\n| V-BBB-01 | rule | WARN | reviewer.md |\n| V-CCC-01 | rule | WARN | reviewer.md |';
      const write = (rel: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(srcDir, rel)), { recursive: true });
        fs.writeFileSync(path.join(srcDir, rel), text);
      };
      write('references/blackhole-vcodes.md', table);
      write('references/gate-modules/01-gate.md', 'cites V-AAA-01');
      write('agents/reviewer.md', 'cites V-BBB-01');

      const corpus = vcodeCorpus(srcDir);
      expect(['V-AAA-01', 'V-BBB-01', 'V-CCC-01'].filter((code) => corpus.includes(code))).toEqual(['V-AAA-01', 'V-BBB-01']);

      fs.rmSync(path.join(srcDir, 'agents'), { recursive: true });
      fs.mkdirSync(path.join(srcDir, 'agents'));
      expect(validateVcodeReferences(table, vcodeCorpus(srcDir))).toEqual({
        id: 'V-VCODE-01',
        ok: false,
        detail: 'Many unreferenced codes: V-BBB-01, V-CCC-01...',
      });
    } finally {
      fs.rmSync(srcDir, { recursive: true, force: true });
    }
  });
});

describe('validatePlanArtifacts (V-PLAN-01 — #372)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const makeTempCampaign = () => {
    const dir = makeTempDir('playbook-plan-');
    tempDirs.push(dir);
    return dir;
  };

  test('skip: absent queue file returns ok without scanning plans', () => {
    const campaignDir = makeTempCampaign();
    const queueFile = path.join(campaignDir, 'queue.json');
    const result = validatePlanArtifacts(campaignDir, queueFile, campaignDir);
    expect(result).toEqual({ id: 'V-PLAN-01', ok: true });
  });

  test('fail: malformed queue JSON cites invalid JSON', () => {
    const campaignDir = makeTempCampaign();
    const queueFile = path.join(campaignDir, 'queue.json');
    fs.writeFileSync(queueFile, '{ not valid json');
    const result = validatePlanArtifacts(campaignDir, queueFile, campaignDir);
    expect(result.ok).toBe(false);
    expect(result.id).toBe('V-PLAN-01');
    expect(result.detail).toContain('invalid JSON');
  });

  test('fail: in-flight plan entry without plans/issue-N.md cites issue id and path', () => {
    const campaignDir = makeTempCampaign();
    const queueFile = path.join(campaignDir, 'queue.json');
    fs.writeFileSync(
      queueFile,
      JSON.stringify({
        issues: {
          '42': { phase: 'plan', status: 'in-flight' },
        },
      }),
    );
    const result = validatePlanArtifacts(campaignDir, queueFile, campaignDir);
    expect(result.ok).toBe(false);
    expect(result.id).toBe('V-PLAN-01');
    expect(result.detail).toContain('issue #42');
    expect(result.detail).toContain('plans/issue-42.md');
  });

  const campaignWith = (issues: Record<string, object>, plans: number[]) => {
    const campaignDir = makeTempCampaign();
    fs.mkdirSync(path.join(campaignDir, 'plans'));
    for (const n of plans) fs.writeFileSync(path.join(campaignDir, 'plans', `issue-${n}.md`), `# Plan for issue ${n}`);
    const queueFile = path.join(campaignDir, 'queue.json');
    fs.writeFileSync(queueFile, JSON.stringify({ issues }));
    return validatePlanArtifacts(campaignDir, queueFile, campaignDir);
  };

  test('a grouped issue needs the plan of its lead, not one of its own', () => {
    const group = { group_id: 'g1', group_lead: 1, group_members: [1, 2] };
    const issues = { '1': { phase: 'implement', status: 'in-flight', ...group }, '2': { phase: 'implement', status: 'in-flight', ...group } };
    expect(campaignWith(issues, [1])).toEqual({ id: 'V-PLAN-01', ok: true });
    expect(campaignWith({ '2': issues['2'] }, [])).toEqual({
      id: 'V-PLAN-01',
      ok: false,
      detail: `issue #2 (implement): missing ${path.join('plans', 'issue-1.md')}`,
    });
  });

  test('a child of an epic milestone needs the plan its plan_path names', () => {
    const child = { phase: 'review', status: 'in-flight', milestone_plan_id: '5-m1', plan_path: '.blackhole/plans/issue-7.md' };
    expect(campaignWith({ '8': child }, [7])).toEqual({ id: 'V-PLAN-01', ok: true });
    expect(campaignWith({ '8': child }, [])).toEqual({ id: 'V-PLAN-01', ok: false, detail: `issue #8 (review): missing ${path.join('plans', 'issue-7.md')}` });
  });

  test('a plan_path stands in for no other missing plan', () => {
    const entry = { phase: 'implement', status: 'in-flight', plan_path: '.blackhole/plans/issue-7.md' };
    const missing = (own: object) => campaignWith({ '8': { ...entry, ...own } }, [7]).detail;
    expect(missing({})).toContain('issue-8.md');
    expect(missing({ group_id: 'g1', group_lead: 1, group_members: [1, 8], milestone_plan_id: '5-m1' })).toContain('issue-1.md');
    expect(missing({ group_demoted: true, milestone_plan_id: '5-m1' })).toContain('issue-8.md');
    expect(missing({ plan_path: 7, milestone_plan_id: '5-m1' })).toContain('issue-8.md');
  });

  test('a design note is not a plan', () => {
    const campaignDir = makeTempCampaign();
    fs.mkdirSync(path.join(campaignDir, 'plans'));
    fs.writeFileSync(path.join(campaignDir, 'plans', 'issue-8-design.md'), '# Design');
    const queueFile = path.join(campaignDir, 'queue.json');
    const design = { phase: 'plan', status: 'in-flight', milestone_plan_id: '5-m1', plan_path: '.blackhole/plans/issue-8-design.md' };
    fs.writeFileSync(queueFile, JSON.stringify({ issues: { '8': design } }));
    expect(validatePlanArtifacts(campaignDir, queueFile, campaignDir).detail).toContain(path.join('plans', 'issue-8.md'));
  });

  test('pass: in-flight review entry with matching plan artifact on disk', () => {
    const campaignDir = makeTempCampaign();
    const queueFile = path.join(campaignDir, 'queue.json');
    const plansDir = path.join(campaignDir, 'plans');
    fs.mkdirSync(plansDir);
    fs.writeFileSync(path.join(plansDir, 'issue-99.md'), '# Plan for issue 99');
    fs.writeFileSync(
      queueFile,
      JSON.stringify({
        issues: {
          '99': { phase: 'review', status: 'in-flight' },
        },
      }),
    );
    const result = validatePlanArtifacts(campaignDir, queueFile, campaignDir);
    expect(result).toEqual({ id: 'V-PLAN-01', ok: true });
  });
});

describe('validateSkillModes (V-SKILL-01 — #372)', () => {
  const passingSkill = [
    'Modes: run, status, handle, plan, implement, review, campaign-audit.',
    'Phases: phase-handle, phase-plan, phase-implement, phase-review, phase-loop.',
  ].join('\n');

  test('pass: all required modes and phase refs present', () => {
    const result = validateSkillModes(passingSkill);
    expect(result).toEqual({ id: 'V-SKILL-01', ok: true });
  });

  test('fail: missing mode and phase ref are listed in detail', () => {
    const skill = 'Only run and phase-handle are mentioned.';
    const result = validateSkillModes(skill);
    expect(result.ok).toBe(false);
    expect(result.id).toBe('V-SKILL-01');
    expect(result.detail).toMatch(/missing modes/i);
    expect(result.detail).toMatch(/missing phase refs/i);
    expect(result.detail).toContain('status');
    expect(result.detail).toContain('phase-plan');
  });
});

describe('campaign-audit mode (#2960)', () => {
  const read = (rel: string) => fs.readFileSync(path.join(path.resolve(import.meta.dirname, '..'), rel), 'utf-8');

  test('SKILL.md points at the on-demand reference instead of carrying the F-code table', () => {
    const skill = read('src/SKILL.md');
    expect(skill).toContain('references/campaign-audit.md');
    expect(skill).not.toContain('| F-code |');
  });

  test('the reference never runs a consumer verify script and marks its checkout-only check', () => {
    const audit = read('src/references/campaign-audit.md');
    expect(audit).not.toContain('bun run verify');
    expect(audit).not.toContain('fixtures/');
    expect(audit).toContain('blackhole checkout only');
  });
});

describe('playbook runChecks() against the real tree', () => {
  test('returns five CheckResult entries in expected order', () => {
    const results = runChecks();
    expect(results).toHaveLength(5);
    expect(results.map((r) => r.id)).toEqual([
      'V-PHASE-01',
      'V-VCODE-01',
      'V-PLAN-01',
      'V-SKILL-01',
      'V-HARNESS-01',
    ]);
  });

  test('all checks pass against the current tree', () => {
    const results = runChecks();
    for (const result of results) {
      expect(result.detail ?? '').toBe('');
      expect(result.ok).toBe(true);
    }
  });
});
