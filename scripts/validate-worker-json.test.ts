import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  extractFromHookInput,
  extractLastAssistantText,
  extractLastHandbackMessage,
  extractWorkerJson,
  readTranscriptTail,
  resolveRole,
  validateWorker,
  receiptErrors,
  reverifyDispatch,
  type Role,
} from './validate-worker-json';
import { receiptId } from './lib/wave-plan.ts';
import { formatReformulationComment } from './lib/reformulation-surface.ts';

const root = path.resolve(import.meta.dirname, '..');
const fixturesDir = path.join(root, 'fixtures/worker-json');

/** What a plan or design critic returns under the `planner` role, and the exit code its validation gives. */
const CRITIC_RETURNS: Array<[string, unknown, number]> = [
  ['a plan critic return', { findings: [] }, 0],
  ['a design critic return', { per_option_scores: { A: { fit: 4 } }, findings: [], adr_citations: [] }, 0],
  ['a malformed plan critic return', { findings: [{ lens: 'style' }] }, 1],
];

const readFixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(fixturesDir, name), 'utf-8'));

const expectValid = (role: Role, fixture: string) => {
  const data = readFixture(fixture);
  expect(validateWorker(role, data)).toEqual([]);
};

const expectInvalid = (role: Role, fixture: string) => {
  const data = readFixture(fixture);
  expect(validateWorker(role, data).length).toBeGreaterThan(0);
};

const makeBrainstormChildren = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    title: `Proposed child ${i + 1}`,
    body: `Body for proposed child ${i + 1}.`,
    acceptance_criteria: [`Criterion for child ${i + 1}`],
    size_estimate: 's',
    suggested_route: { task_type: 'feature', plan_mode: 'quick' },
    gain: 5,
    effort: 3,
  }));

const sampleReformulation = {
  understood: 'What the planner understood the issue requires.',
  assumed: 'Assumptions taken to proceed without live confirmation.',
  if_wrong: 'What would change if an assumption is wrong.',
};

describe('validateWorker planner', () => {
  test('valid ready', () => expectValid('planner', 'planner-ready.json'));
  test('valid blocked', () => expectValid('planner', 'planner-blocked.json'));
  test('invalid blocked track type confusion', () =>
    expectInvalid('planner', 'planner-blocked-track-type-confusion.json'));
  test('invalid missing plan_path on ready', () =>
    expectInvalid('planner', 'planner-ready-missing-plan-path.json'));
  test('invalid track enum', () =>
    expectInvalid('planner', 'planner-ready-invalid-track.json'));
  test('valid ready design: ADR-010 lets an accepted design return ready', () => expectValid('planner', 'planner-ready-design.json'));
  test.each(['plan_path', 'failing_checks', 'clarification_markers'])('invalid ready design without %s', (field) => {
    const design = readFixture('planner-ready-design.json');
    delete design[field];
    expect(validateWorker('planner', design)).toEqual([expect.stringContaining(field)]);
  });
  test('valid ready skip', () => expectValid('planner', 'planner-ready-skip.json'));
  test('invalid ready missing reformulation on standard track', () =>
    expectInvalid('planner', 'planner-ready-missing-reformulation.json'));
  test('valid blocked design', () => expectValid('planner', 'planner-blocked-design.json'));
  test('invalid blocked design missing plan_path', () =>
    expectInvalid('planner', 'planner-blocked-design-missing-plan-path.json'));
  test('valid ready brainstorm', () => expectValid('planner', 'planner-ready-brainstorm.json'));
  test('valid blocked brainstorm', () => expectValid('planner', 'planner-blocked-brainstorm.json'));
  test('invalid ready brainstorm missing children', () =>
    expectInvalid('planner', 'planner-ready-brainstorm-missing-children.json'));
  test('invalid ready brainstorm missing artifact_path', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298-brainstorm.md',
      track: 'brainstorm',
      children: [
        {
          title: 'Add CSV export',
          body: 'Users need to export the ledger as CSV.',
          acceptance_criteria: ['Export button present'],
          size_estimate: 's',
          suggested_route: { task_type: 'feature', plan_mode: 'quick' },
          gain: 6,
          effort: 3,
        },
      ],
      failing_checks: [],
      clarification_markers: 0,
    });
    expect(errors.some((e) => e.includes('artifact_path'))).toBe(true);
  });
  test('invalid ready brainstorm malformed child object', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298-brainstorm.md',
      track: 'brainstorm',
      artifact_path: 'documentation/brainstorms/cashflow-v3-idea.md',
      children: [
        {
          title: 'Add CSV export',
          // missing body, acceptance_criteria, size_estimate, suggested_route, gain, effort
        },
      ],
      failing_checks: [],
      clarification_markers: 0,
    });
    expect(errors.length).toBeGreaterThan(0);
  });
  test('valid ready brainstorm at exactly 5-children cap', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298-brainstorm.md',
      track: 'brainstorm',
      artifact_path: 'documentation/brainstorms/cashflow-v3-idea.md',
      children: makeBrainstormChildren(5),
      failing_checks: [],
      clarification_markers: 0,
    });
    expect(errors).toEqual([]);
  });
  test('invalid ready brainstorm exceeds 5-children cap', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298-brainstorm.md',
      track: 'brainstorm',
      artifact_path: 'documentation/brainstorms/cashflow-v3-idea.md',
      children: makeBrainstormChildren(6),
      failing_checks: [],
      clarification_markers: 0,
    });
    expect(errors.some((e) => e.includes('children') && e.includes('5'))).toBe(true);
  });
  test('invalid blocked brainstorm missing blocking_question', () => {
    const errors = validateWorker('planner', {
      status: 'blocked',
      track: 'brainstorm',
      failing_checks: ['brainstorm_confidence_below_threshold'],
      clarification_markers: 0,
    });
    expect(errors.some((e) => e.includes('blocking_question'))).toBe(true);
  });

  // Issue #422 — ruling watermark + phase-gate re-validation: rulings_checked_at + ruling_conflicts[]
  test('valid ready with rulings_checked_at and an explicit all-clear ruling_conflicts', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298.md',
      track: 'standard',
      failing_checks: [],
      clarification_markers: 0,
      reformulation: sampleReformulation,
      rulings_checked_at: 7,
      ruling_conflicts: [],
    });
    expect(errors).toEqual([]);
  });

  test('invalid rulings_checked_at present without ruling_conflicts', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298.md',
      track: 'standard',
      failing_checks: [],
      clarification_markers: 0,
      reformulation: sampleReformulation,
      rulings_checked_at: 7,
    });
    expect(errors.some((e) => e.includes('ruling_conflicts'))).toBe(true);
  });

  test('invalid ruling_conflicts[].ruling_id not matching ^R-\\d{3}$', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298.md',
      track: 'standard',
      failing_checks: [],
      clarification_markers: 0,
      reformulation: sampleReformulation,
      rulings_checked_at: 7,
      ruling_conflicts: [
        {
          ruling_id: 'R7',
          summary: 'Plan conflicts with ruling.',
          suggested_disposition: 'amend',
        },
      ],
    });
    expect(errors.some((e) => e.includes('ruling_id'))).toBe(true);
  });

  test('invalid ruling_conflicts[].suggested_disposition enum violation', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298.md',
      track: 'standard',
      failing_checks: [],
      clarification_markers: 0,
      reformulation: sampleReformulation,
      rulings_checked_at: 7,
      ruling_conflicts: [
        {
          ruling_id: 'R-007',
          summary: 'Plan conflicts with ruling.',
          suggested_disposition: 'ignore',
        },
      ],
    });
    expect(errors.some((e) => e.includes('suggested_disposition'))).toBe(true);
  });

  test('valid ready with neither rulings_checked_at nor ruling_conflicts', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298.md',
      track: 'standard',
      failing_checks: [],
      clarification_markers: 0,
      reformulation: sampleReformulation,
    });
    expect(errors).toEqual([]);
  });

  test('invalid ruling_conflicts not an array', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298.md',
      track: 'standard',
      failing_checks: [],
      clarification_markers: 0,
      reformulation: sampleReformulation,
      rulings_checked_at: 7,
      ruling_conflicts: 'not-an-array',
    });
    expect(errors.some((e) => e.includes('ruling_conflicts') && e.includes('array'))).toBe(true);
  });

  test('invalid ruling_conflicts[] entry not an object', () => {
    const errors = validateWorker('planner', {
      status: 'ready',
      plan_path: '.blackhole/plans/issue-298.md',
      track: 'standard',
      failing_checks: [],
      clarification_markers: 0,
      reformulation: sampleReformulation,
      rulings_checked_at: 7,
      ruling_conflicts: ['R-007'],
    });
    expect(errors.some((e) => e.includes('ruling_conflicts[0]') && e.includes('object'))).toBe(true);
  });

  // Issue #492 — stop --now leg B: status: partial (worker-schemas.md § Partial result)
  test('valid partial', () => expectValid('planner', 'planner-partial.json'));
});

describe('validateWorker implementer', () => {
  test('valid complete', () => expectValid('implementer', 'implementer-complete.json'));
  test('invalid tests_passed type', () =>
    expectInvalid('implementer', 'implementer-complete-bad-tests-passed.json'));
  test('valid complete with execution_mode', () =>
    expectValid('implementer', 'implementer-complete-execution-mode.json'));
  test('invalid execution_mode enum', () =>
    expectInvalid('implementer', 'implementer-complete-bad-execution-mode.json'));
  test('invalid execution_mode type confusion', () =>
    expectInvalid('implementer', 'implementer-complete-execution-mode-type-confusion.json'));
  test('valid complete with task_type', () =>
    expectValid('implementer', 'implementer-complete-task-type.json'));
  test('invalid task_type enum', () =>
    expectInvalid('implementer', 'implementer-complete-bad-task-type.json'));
  test('invalid task_type type confusion', () =>
    expectInvalid('implementer', 'implementer-complete-task-type-type-confusion.json'));
  test('valid blocked', () => expectValid('implementer', 'implementer-blocked.json'));
  test('valid blocked with escalation_trigger', () =>
    expectValid('implementer', 'implementer-blocked-escalation-trigger.json'));
  test('invalid escalation_trigger enum', () =>
    expectInvalid('implementer', 'implementer-blocked-bad-escalation-trigger.json'));
  test('invalid escalation_trigger type confusion', () =>
    expectInvalid('implementer', 'implementer-blocked-escalation-trigger-type-confusion.json'));
  test('valid blocked with merge_conflict_semantic', () =>
    expectValid('implementer', 'implementer-blocked-merge-conflict.json'));
  test('invalid merge_conflict_semantic missing conflict_hunks', () =>
    expectInvalid('implementer', 'implementer-blocked-merge-conflict-missing-hunks.json'));
  test('valid blocked with environmental_blocker', () =>
    expectValid('implementer', 'implementer-blocked-environmental-blocker.json'));
  test('valid blocked with environmental_blocker no blocked_step', () =>
    expectValid('implementer', 'implementer-blocked-environmental-blocker-no-step.json'));
  test.each(['dispatch_refused', 'claim_lost'])('valid blocked with %s escalation_trigger', (escalation_trigger) => {
    expect(validateWorker('implementer', { status: 'blocked', escalation_trigger })).toEqual([]);
  });
  test('invalid environmental_blocker blocked_step type confusion', () =>
    expectInvalid('implementer', 'implementer-blocked-environmental-blocker-bad-step-type.json'));
  test('invalid missing evidence on complete', () =>
    expectInvalid('implementer', 'implementer-complete-missing-evidence.json'));
  test('invalid empty evidence on complete', () =>
    expectInvalid('implementer', 'implementer-complete-empty-evidence.json'));

  // `pr_number` is the canonical top-level spelling; top-level `pr` is not an accepted alias
  // (implementer-schemas.md § `pr_number`).
  test('invalid top-level pr instead of pr_number', () =>
    expectInvalid('implementer', 'implementer-complete-legacy-pr-field.json'));
  test('top-level pr error names pr_number as the canonical spelling', () => {
    const errors = validateWorker('implementer', readFixture('implementer-complete-legacy-pr-field.json'));
    expect(errors.some((e) => e.startsWith('pr:') && e.includes('pr_number'))).toBe(true);
  });
  test('top-level pr is rejected even alongside a valid pr_number', () => {
    const data = { ...readFixture('implementer-complete.json'), pr: 42 };
    expect(validateWorker('implementer', data).some((e) => e.startsWith('pr:'))).toBe(true);
  });
  test('nested decision_records[].pr stays valid — the rejection is top-level only', () => {
    const data = {
      ...readFixture('implementer-complete.json'),
      decision_records: [
        {
          pr: 42,
          kind: 'reuse',
          touch_paths: ['scripts/lib/worker-json/validators/implementer.ts'],
          decision: 'Reused the existing predicate helpers.',
          why: 'No second variant of the same concern.',
        },
      ],
    };
    expect(validateWorker('implementer', data)).toEqual([]);
  });

  // Issue #492 — stop --now leg B: status: partial (worker-schemas.md § Partial result)
  test('valid partial', () => expectValid('implementer', 'implementer-partial.json'));
  test('invalid partial missing work_done', () =>
    expectInvalid('implementer', 'implementer-partial-missing-work-done.json'));
  test('invalid partial missing branch when worktree_disposition is pushed', () =>
    expectInvalid('implementer', 'implementer-partial-missing-branch-when-pushed.json'));
});

describe('validateWorker implementer decision_records[] (ADR-012 E4)', () => {
  const baseComplete = {
    status: 'complete',
    pr_number: 42,
    branch: 'blackhole/issue-42',
    tests_passed: true,
    touch_paths_honored: true,
    evidence: { command: 'bun test scripts/campaign-status.test.ts', result: '42 pass, 0 fail' },
  };

  test('accepts implementer JSON with decision_records[]', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      decision_records: [
        {
          pr: 42,
          kind: 'root-cause',
          touch_paths: ['src/db/client.ts'],
          decision: 'Use a prepared statement cache keyed by query shape',
          why: 'N+1 query was the actual regression, not the ORM',
        },
        {
          issue: 12,
          kind: 'reuse',
          touch_paths: ['scripts/lib/retry.ts'],
          decision: 'Reused existing retry() instead of a new backoff loop',
          why: 'Avoids a third retry implementation (V-INT-02)',
        },
      ],
    });
    expect(errors).toEqual([]);
  });

  test('accepts implementer JSON without decision_records[]', () => {
    const errors = validateWorker('implementer', { ...baseComplete });
    expect(errors).toEqual([]);
  });

  test.each([
    [
      'invalid kind',
      { pr: 1, kind: 'vibes', touch_paths: ['a.ts'], decision: 'd', why: 'w' },
      'decision_records[0].kind',
    ],
    [
      'both pr and issue absent',
      { kind: 'root-cause', touch_paths: ['a.ts'], decision: 'd', why: 'w' },
      'decision_records[0]',
    ],
    [
      'both pr and issue present',
      { pr: 1, issue: 2, kind: 'root-cause', touch_paths: ['a.ts'], decision: 'd', why: 'w' },
      'decision_records[0]',
    ],
    [
      'touch_paths not a string array',
      { pr: 1, kind: 'root-cause', touch_paths: 'src/x.ts', decision: 'd', why: 'w' },
      'touch_paths',
    ],
    [
      'missing decision',
      { pr: 1, kind: 'root-cause', touch_paths: ['a.ts'], why: 'w' },
      'decision',
    ],
    [
      'missing why',
      { pr: 1, kind: 'root-cause', touch_paths: ['a.ts'], decision: 'd' },
      'why',
    ],
  ])('rejects malformed decision_records[] rows: %s', (_label, row, expectedFragment) => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      decision_records: [row],
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes(expectedFragment))).toBe(true);
  });
});

describe('validateWorker implementer sprint_contract_status / ac_results[] (issue #309)', () => {
  const baseComplete = {
    status: 'complete',
    pr_number: 42,
    branch: 'blackhole/issue-42',
    tests_passed: true,
    touch_paths_honored: true,
    evidence: { command: 'bun test scripts/campaign-status.test.ts', result: '42 pass, 0 fail' },
  };

  test('valid complete with sprint_contract_status PASS and ac_results[]', () =>
    expectValid('implementer', 'implementer-complete-sprint-contract-pass.json'));

  test('valid complete with sprint_contract_status N/A and no ac_results[]', () =>
    expectValid('implementer', 'implementer-complete-sprint-contract-na.json'));

  test('accepts implementer JSON without sprint_contract_status/ac_results (backward compatible)', () => {
    const errors = validateWorker('implementer', { ...baseComplete });
    expect(errors).toEqual([]);
  });

  test('invalid sprint_contract_status enum value', () =>
    expectInvalid('implementer', 'implementer-complete-bad-sprint-contract-status.json'));

  test('invalid sprint_contract_status PASS with empty ac_results[]', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      sprint_contract_status: 'PASS',
      ac_results: [],
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('ac_results'))).toBe(true);
  });

  test('invalid sprint_contract_status PASS with ac_results absent', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      sprint_contract_status: 'PARTIAL',
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('ac_results'))).toBe(true);
  });

  test('valid sprint_contract_status N/A with ac_results absent', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      sprint_contract_status: 'N/A',
    });
    expect(errors).toEqual([]);
  });

  test.each([
    [
      'invalid verdict enum',
      { criterion: 'Export button renders', check: 'bun test -t export', result: '1 pass', verdict: 'MAYBE' },
      'ac_results[0].verdict',
    ],
    [
      'missing criterion',
      { check: 'bun test -t export', result: '1 pass', verdict: 'PASS' },
      'criterion',
    ],
    [
      'missing check',
      { criterion: 'Export button renders', result: '1 pass', verdict: 'PASS' },
      'check',
    ],
    [
      'missing result',
      { criterion: 'Export button renders', check: 'bun test -t export', verdict: 'PASS' },
      'result',
    ],
    [
      'missing verdict',
      { criterion: 'Export button renders', check: 'bun test -t export', result: '1 pass' },
      'verdict',
    ],
  ])('rejects malformed ac_results[] rows: %s', (_label, row, expectedFragment) => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      sprint_contract_status: 'PASS',
      ac_results: [row],
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes(expectedFragment))).toBe(true);
  });
});

describe('validateWorker implementer visual_evidence[] (issue #420)', () => {
  const baseComplete = {
    status: 'complete',
    pr_number: 42,
    branch: 'blackhole/issue-42',
    tests_passed: true,
    touch_paths_honored: true,
    evidence: { command: 'bun test scripts/campaign-status.test.ts', result: '42 pass, 0 fail' },
  };

  test('valid complete with visual_evidence[] (captured + unavailable)', () =>
    expectValid('implementer', 'implementer-complete-visual-evidence.json'));

  test('valid complete with visual_evidence[] all unavailable', () =>
    expectValid('implementer', 'implementer-complete-visual-evidence-unavailable.json'));

  test('invalid captured entry missing path', () =>
    expectInvalid('implementer', 'implementer-complete-bad-visual-evidence.json'));

  test('invalid unavailable entry missing note', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      visual_evidence: [{ target: 2560, capture_status: 'unavailable' }],
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('note'))).toBe(true);
  });

  test('invalid capture_status enum value', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      visual_evidence: [{ target: 1280, capture_status: 'maybe' }],
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('capture_status'))).toBe(true);
  });

  test('accepts implementer JSON without visual_evidence (backward compatible)', () => {
    const errors = validateWorker('implementer', { ...baseComplete });
    expect(errors).toEqual([]);
  });
});

describe('validateWorker implementer companion_repairs[] (issue #453)', () => {
  const baseComplete = {
    status: 'complete',
    pr_number: 453,
    branch: 'blackhole/issue-453',
    tests_passed: true,
    touch_paths_honored: true,
    evidence: { command: 'bun test scripts/companion-file-sync.test.ts', result: '8 pass, 0 fail' },
  };

  test('accepts valid companion_repairs[]', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      companion_repairs: [
        {
          vcode: 'V-ADA-01',
          file: 'ARCHITECTURE.md',
          action: 'created from templates/companion-files/ARCHITECTURE.md.template',
        },
      ],
    });
    expect(errors).toEqual([]);
  });

  test('rejects invalid vcode in companion_repairs[]', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      companion_repairs: [{ vcode: 'V-ADA-03', file: 'DESIGN.md', action: 'noop' }],
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('vcode'))).toBe(true);
  });

  test('accepts V-ADA-09 in companion_repairs[] (issue #728)', () => {
    const errors = validateWorker('implementer', {
      ...baseComplete,
      companion_repairs: [
        {
          vcode: 'V-ADA-09',
          file: 'documentation/INDEX.md',
          action: 'appended reference/journeys.md row to documentation/INDEX.md',
        },
      ],
    });
    expect(errors).toEqual([]);
  });

  test('accepts implementer JSON without companion_repairs (backward compatible)', () => {
    const errors = validateWorker('implementer', { ...baseComplete });
    expect(errors).toEqual([]);
  });
});

describe('validateWorker reviewer loaded_modules', () => {
  const base = { status: 'complete', findings: [] };
  test('accepts known on-demand module file names', () =>
    expect(validateWorker('reviewer', { ...base, loaded_modules: ['16-threat-model-audit.md'] })).toEqual([]));
  test('rejects an unknown module name', () =>
    expect(validateWorker('reviewer', { ...base, loaded_modules: ['nope.md'] })).toEqual(['loaded_modules: unknown audit module "nope.md"']));
  test('rejects a non-array value', () =>
    expect(validateWorker('reviewer', { ...base, loaded_modules: 'x' })).toEqual(['loaded_modules: expected string[]']));
});

describe('validateWorker reviewer', () => {
  test('valid empty findings', () =>
    expectValid('reviewer', 'reviewer-complete-empty.json'));
  test('invalid missing findings', () =>
    expectInvalid('reviewer', 'reviewer-missing-findings.json'));
  test('valid V-DOCSYNC-01 finding', () =>
    expectValid('reviewer', 'reviewer-complete-vdoc-finding.json'));
  test('valid V-ADA-01 finding', () =>
    expectValid('reviewer', 'reviewer-complete-vada-finding.json'));
  test('valid V-SPEC-01 finding', () =>
    expectValid('reviewer', 'reviewer-complete-vspec-block-finding.json'));

  // The reviewer contract declares no PR-number field; the canonical spelling is never the
  // thing that rejects a reviewer payload (implementer-schemas.md § `pr_number`).
  test('valid complete carrying the canonical pr_number spelling', () =>
    expectValid('reviewer', 'reviewer-complete-pr-number.json'));

  // Issue #492 — stop --now leg B: status: partial (worker-schemas.md § Partial result)
  test('valid partial', () => expectValid('reviewer', 'reviewer-partial.json'));

  // ADR-036 (issue #815) — verification_mode on the shared Finding shape.
  test('valid finding with verification_mode: executed', () =>
    expectValid('reviewer', 'reviewer-complete-verification-mode-executed.json'));
  test('invalid finding with verification_mode outside the enum', () =>
    expectInvalid('reviewer', 'reviewer-invalid-verification-mode-bad-enum.json'));
  test('finding with no verification_mode key still validates (backward compatible)', () =>
    expectValid('reviewer', 'reviewer-complete-vada-finding.json'));

  // ADR-134 — V-UX-09/10 citation fields on the shared Finding shape.
  test('valid finding with cited_value and declared_set_ref', () =>
    expectValid('reviewer', 'reviewer-complete-slop-citation.json'));
  test('invalid cited_value type', () => {
    const errors = validateWorker('reviewer', readFixture('reviewer-invalid-slop-citation-type.json'));
    expect(errors.some((e) => e.endsWith('.cited_value: expected string'))).toBe(true);
  });
  test('invalid declared_set_ref without #axis', () => {
    const errors = validateWorker('reviewer', readFixture('reviewer-invalid-slop-citation-ref.json'));
    expect(errors.some((e) => e.includes('.declared_set_ref: expected'))).toBe(true);
  });

  // ADR-036 (issue #815) — top-level verification_legs[] array.
  test('valid verification_legs entry', () =>
    expectValid('reviewer', 'reviewer-complete-verification-legs.json'));
  test('invalid verification_legs entry missing evidence', () =>
    expectInvalid('reviewer', 'reviewer-invalid-verification-legs-missing-evidence.json'));
  test('absence of verification_legs entirely still validates', () => {
    expectValid('reviewer', 'reviewer-complete-empty.json');
    expectValid('reviewer', 'reviewer-partial.json');
  });
});

describe('validateWorker router', () => {
  test('valid routed', () => expectValid('router', 'router-routed.json'));
  test('invalid task_type enum', () =>
    expectInvalid('router', 'router-routed-invalid-task-type.json'));
  test('invalid confidence out of 0-100 range', () =>
    expectInvalid('router', 'router-routed-invalid-confidence-range.json'));
  test('valid error', () => expectValid('router', 'router-error.json'));
  test('invalid error missing error field', () =>
    expectInvalid('router', 'router-error-missing-error-field.json'));
  test('valid routed with needs_analysis and analysis-landed trigger', () =>
    expectValid('router', 'router-routed-needs-analysis.json'));
  test('valid routed with adoption trigger', () =>
    expectValid('router', 'router-routed-adoption.json'));
  test('invalid missing ui field', () =>
    expectInvalid('router', 'router-routed-missing-ui.json'));
  test('valid routed with ui: true', () => expectValid('router', 'router-routed-ui-true.json'));

  // Issue #492 — stop --now leg B: status: partial (worker-schemas.md § Partial result)
  test('valid partial', () => expectValid('router', 'router-partial.json'));

  // Issue #613 — optional rationale on status: routed
  test('valid routed with optional rationale', () =>
    expectValid('router', 'router-routed-with-rationale.json'));
  test('valid routed without rationale (backward compatible)', () =>
    expectValid('router', 'router-routed.json'));
  test('invalid rationale exceeds maximum length', () =>
    expectInvalid('router', 'router-routed-rationale-too-long.json'));
  test('invalid rationale wrong type (number)', () =>
    expectInvalid('router', 'router-routed-rationale-type-confusion-number.json'));
  test('invalid rationale wrong type (null)', () =>
    expectInvalid('router', 'router-routed-rationale-type-confusion-null.json'));
  test('invalid rationale whitespace-only', () =>
    expectInvalid('router', 'router-routed-rationale-whitespace.json'));

  // Issue #885 — #868's real stored body_hash was 63 characters, the only
  // non-64-character value in the queue; validateRoute checked only isString
  // and let it through. This fixture carries that exact real value.
  test('invalid body_hash wrong length (issue #868 real corrupted value)', () =>
    expectInvalid('router', 'router-routed-invalid-body-hash-shape.json'));
});

describe('validateWorker hunter', () => {
  test('valid complete with empty findings', () => expectValid('hunter', 'hunter-complete.json'));
  test('valid complete with finding', () =>
    expectValid('hunter', 'hunter-complete-with-finding.json'));
  test('valid complete with populated findings', () =>
    expectValid('hunter', 'hunter-complete-with-findings.json'));
  test('valid error', () => expectValid('hunter', 'hunter-error.json'));
  test('invalid error missing error field', () =>
    expectInvalid('hunter', 'hunter-error-missing-error-field.json'));
  test('invalid severity enum', () =>
    expectInvalid('hunter', 'hunter-complete-invalid-severity.json'));
  test('invalid finding severity enum', () => {
    const data = readFixture('hunter-complete-invalid-severity.json');
    const errors = validateWorker('hunter', data);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('findings[0].severity'))).toBe(true);
  });
  test('invalid verification enum', () =>
    expectInvalid('hunter', 'hunter-complete-invalid-verification.json'));
  test('invalid complete missing territory', () =>
    expectInvalid('hunter', 'hunter-complete-missing-territory.json'));

  describe('a wave that could not run', () => {
    const degraded = (patch: object = {}) => ({
      status: 'complete', kind: 'coverage', wave: 1, degraded: true, territory: { bands_scanned: [], exhausted: false }, findings: [], ...patch,
    });
    test('is a valid complete return with nothing scanned', () => expect(validateWorker('hunter', degraded())).toEqual([]));
    test.each([
      ['a flag that is not a boolean', { degraded: 'yes' }, 'degraded'],
      ['a scanned band', { territory: { bands_scanned: ['src'], exhausted: false } }, 'territory.bands_scanned'],
      ['an exhausted territory', { territory: { bands_scanned: [], exhausted: true } }, 'territory.exhausted'],
      ['a finding', { findings: (readFixture('hunter-complete-with-finding.json') as { findings: unknown[] }).findings }, 'findings'],
    ])('refuses %s', (_, patch, field) => {
      expect(validateWorker('hunter', degraded(patch)).some((e) => e.startsWith(field))).toBe(true);
    });
  });

  // Issue #492 — stop --now leg B: status: partial (worker-schemas.md § Partial result)
  test('valid partial', () => expectValid('hunter', 'hunter-partial.json'));
});

describe('validateWorker investigator', () => {
  test('valid complete research', () =>
    expectValid('investigator', 'investigator-complete-research.json'));
  test('valid complete investigate', () =>
    expectValid('investigator', 'investigator-complete-investigate.json'));
  test('valid complete analyze', () =>
    expectValid('investigator', 'investigator-complete-analyze.json'));
  test('invalid sub_mode enum', () =>
    expectInvalid('investigator', 'investigator-complete-invalid-sub-mode.json'));
  test('invalid sub_mode enum still fails against three-value SUB_MODES (regression guard)', () => {
    const data = readFixture('investigator-complete-invalid-sub-mode.json');
    expect(data.sub_mode).toBe('diagnose');
    expect(validateWorker('investigator', data).length).toBeGreaterThan(0);
  });
  test('invalid confidence out of 0-100 range', () =>
    expectInvalid('investigator', 'investigator-complete-invalid-confidence-range.json'));
  test('valid error', () => expectValid('investigator', 'investigator-error.json'));
  test('invalid error missing error field', () =>
    expectInvalid('investigator', 'investigator-error-missing-error-field.json'));
  test('valid blocked with hypotheses_exhausted escalation_trigger', () =>
    expectValid('investigator', 'investigator-blocked-hypotheses-exhausted.json'));
  test('invalid blocked missing required escalation_trigger (always set on exhaustion, per investigator.md § Escalation)', () =>
    expectInvalid('investigator', 'investigator-blocked-missing-escalation-trigger.json'));
  test('invalid blocked escalation_trigger enum', () =>
    expectInvalid('investigator', 'investigator-blocked-invalid-escalation-trigger.json'));
  test('invalid blocked missing note_path', () =>
    expectInvalid('investigator', 'investigator-blocked-missing-note-path.json'));

  // Issue #492 — stop --now leg B: status: partial (worker-schemas.md § Partial result)
  test('valid partial', () => expectValid('investigator', 'investigator-partial.json'));
});

describe('extractWorkerJson', () => {
  test('extracts fenced json block', () => {
    const summary = `Done.\n\n\`\`\`json\n{"status":"ready","plan_path":"p.md","track":"quick","failing_checks":[],"clarification_markers":0}\n\`\`\``;
    const obj = extractWorkerJson(summary) as Record<string, unknown>;
    expect(obj.status).toBe('ready');
    expect(obj.track).toBe('quick');
  });

  test('extracts bare object via brace scan', () => {
    const summary = 'Result: {"status":"complete","pr_number":1,"branch":"b","tests_passed":true,"touch_paths_honored":true}';
    const obj = extractWorkerJson(summary) as Record<string, unknown>;
    expect(obj.status).toBe('complete');
    expect(obj.pr_number).toBe(1);
  });

  test('throws when no json found', () => {
    expect(() => extractWorkerJson('no structured output here')).toThrow();
  });

  test('returns the top-level object, not a nested one, from an unlabelled fence with trailing prose', () => {
    const routerJson = readFixture('router-routed.json');
    const text = '```\n' + JSON.stringify(routerJson, null, 2) + '\n```\n\nNotes: nothing else to {report}.';
    expect(extractWorkerJson(text)).toEqual(routerJson);
  });

  test('returns the top-level object from a bare nested object followed by prose', () => {
    const routerJson = readFixture('router-routed.json');
    const text = JSON.stringify(routerJson) + '\n\nThe route above was computed from the body only.';
    expect(extractWorkerJson(text)).toEqual(routerJson);
  });

  test('prefers the bare return over a trailing empty object in prose', () => {
    const routerJson = readFixture('router-routed.json');
    const text = JSON.stringify(routerJson) + '\n\nAn empty object {} would mean no route was computed.';
    expect(extractWorkerJson(text)).toEqual(routerJson);
  });

  test('a non-empty final object without status wins over an earlier example that has one', () => {
    const text = 'Example: {"status":"complete","pr":1}\nMy return:\n{"pr":42,"branch":"x"}';
    expect(extractWorkerJson(text)).toEqual({ pr: 42, branch: 'x' });
  });

  const fence = (body: string) => `\`\`\`json\n${body}\n\`\`\``;
  const example = fence('{"status":"complete","findings":[]}');
  const real = { status: 'complete', findings: [{ vcode: 'V-SCOPE-02' }] };

  test('the last fenced block is the return, not an example quoted before it', () => {
    expect(extractWorkerJson(`The contract is:\n${example}\nMy return:\n${fence(JSON.stringify(real))}`)).toEqual(real);
  });

  test('an empty fenced object after the return is skipped', () => {
    expect(extractWorkerJson(`${fence(JSON.stringify(real))}\nNo extra data:\n${fence('{}')}`)).toEqual(real);
  });

  test.each([
    ['a trailing comma', '{"status":"complete","findings":[{"vcode":"V-SCOPE-02"},]}'],
    ['a trailing comma and no nested object', '{"status":"complete","findings":[],}'],
    ['unescaped quotes', '{"status":"complete","summary":"calls "eval" on user input"}'],
  ])('a last fenced block with %s is an error, never the example before it', (_name, broken) => {
    expect(() => extractWorkerJson(`${example}\nMy return:\n${fence(broken)}`)).toThrow('fenced json block');
  });

  test('prose inside the only fenced block still leaves its object readable', () => {
    expect(extractWorkerJson(fence(`My return:\n${JSON.stringify(real)}`))).toEqual(real);
  });
});

describe('resolveRole', () => {
  test('maps bare subagent_type', () => {
    expect(resolveRole({ subagent_type: 'planner' })).toBe('planner');
    expect(resolveRole({ subagent_type: 'implementer' })).toBe('implementer');
    expect(resolveRole({ subagent_type: 'reviewer' })).toBe('reviewer');
    expect(resolveRole({ subagent_type: 'bc-synthesizer' })).toBeNull();
  });

  test('maps plugin-scoped subagent_type', () => {
    expect(resolveRole({ subagent_type: 'blackhole:planner' })).toBe('planner');
    expect(resolveRole({ subagent_type: 'blackhole:implementer' })).toBe('implementer');
    expect(resolveRole({ subagent_type: 'blackhole:reviewer' })).toBe('reviewer');
  });

  test('maps router subagent_type', () => {
    expect(resolveRole({ subagent_type: 'router' })).toBe('router');
    expect(resolveRole({ subagent_type: 'blackhole:router' })).toBe('router');
  });

  test('maps investigator subagent_type', () => {
    expect(resolveRole({ subagent_type: 'investigator' })).toBe('investigator');
    expect(resolveRole({ subagent_type: 'blackhole:investigator' })).toBe('investigator');
  });

  test('maps hunter subagent_type', () => {
    expect(resolveRole({ subagent_type: 'hunter' })).toBe('hunter');
    expect(resolveRole({ subagent_type: 'blackhole:hunter' })).toBe('hunter');
  });

  test('returns null for non-campaign subagents', () => {
    expect(resolveRole({ subagent_type: 'generic-agent' })).toBeNull();
    expect(resolveRole({ description: 'unrelated task' })).toBeNull();
  });

  test('falls back to description/task text', () => {
    expect(resolveRole({ description: 'implementer for issue #18' })).toBe('implementer');
    expect(resolveRole({ task: 'Run reviewer on PR 42' })).toBe('reviewer');
    expect(resolveRole({ description: 'hunter quickwins wave' })).toBe('hunter');
  });
});

describe('readTranscriptTail', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-worker-json-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('returns only the tail bytes when file exceeds maxBytes', () => {
    const filePath = path.join(tmpDir, 'transcript.txt');
    const marker = 'TAILMARKER1234567890';
    const content = 'x'.repeat(50) + marker;
    fs.writeFileSync(filePath, content, 'utf-8');

    const tail = readTranscriptTail(filePath, marker.length);

    expect(tail).toBe(marker);
    expect(tail?.length).toBe(marker.length);
  });

  test('returns null for a missing file', () => {
    const missingPath = path.join(tmpDir, 'does-not-exist.txt');

    expect(readTranscriptTail(missingPath)).toBeNull();
  });
});

describe('extractLastAssistantText', () => {
  const jsonlLine = (obj: unknown) => JSON.stringify(obj);

  test('returns the last assistant text block from a well-formed JSONL transcript', () => {
    const routeJson = { status: 'complete', route: { task_type: 'bugfix' } };
    const fencedText = '```json\n' + JSON.stringify(routeJson, null, 2) + '\n```';
    const tail = [
      jsonlLine({ type: 'user', message: { content: [{ type: 'text', text: 'go' }] } }),
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'thinking...' }] } }),
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }),
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: fencedText }] } }),
    ].join('\n');

    expect(extractLastAssistantText(tail)).toBe(fencedText);
  });

  test('skips a byte-tail-truncated leading line that fails JSON.parse', () => {
    const goodText = 'the real last assistant turn';
    const tail = [
      '"truncated": true, "message": {broken', // truncated leading line from a byte-tail read
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: goodText }] } }),
    ].join('\n');

    expect(extractLastAssistantText(tail)).toBe(goodText);
  });

  test('returns null when the transcript has no assistant lines', () => {
    const tail = [
      jsonlLine({ type: 'user', message: { content: [{ type: 'text', text: 'go' }] } }),
      jsonlLine({ type: 'system', message: { content: [] } }),
    ].join('\n');

    expect(extractLastAssistantText(tail)).toBeNull();
  });

  test('returns null when the last assistant line has only tool_use content (no text)', () => {
    const tail = [
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'earlier turn' }] } }),
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }),
    ].join('\n');

    expect(extractLastAssistantText(tail)).toBeNull();
  });
});

describe('extractLastHandbackMessage', () => {
  const jsonlLine = (obj: unknown) => JSON.stringify(obj);
  const handback = (message: unknown) =>
    jsonlLine({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'SubagentHandback', input: { message } }] },
    });

  test('returns the last SubagentHandback message input', () => {
    const tail = [
      handback('first'),
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'between' }] } }),
      handback('second'),
      jsonlLine({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    ].join('\n');

    expect(extractLastHandbackMessage(tail)).toBe('second');
  });

  test('returns null when no SubagentHandback tool call exists', () => {
    const tail = [
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } }),
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } }),
    ].join('\n');

    expect(extractLastHandbackMessage(tail)).toBeNull();
  });

  test('ignores a SubagentHandback call whose message is not a string', () => {
    expect(extractLastHandbackMessage(handback({ nested: true }))).toBeNull();
  });
});

describe('extractFromHookInput', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-worker-json-hook-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('extracts JSON directly from summary when present', () => {
    const input = {
      summary: '{"status":"complete","pr_number":1,"branch":"b","tests_passed":true,"touch_paths_honored":true}',
    };

    const result = extractFromHookInput(input) as Record<string, unknown>;

    expect(result.status).toBe('complete');
    expect(result.pr_number).toBe(1);
  });

  test('falls back to transcript tail when summary has no JSON', () => {
    const transcriptPath = path.join(tmpDir, 'transcript.txt');
    fs.writeFileSync(
      transcriptPath,
      'agent chatter before...\n{"status":"blocked","failing_checks":["x"],"clarification_markers":0}\nmore chatter',
      'utf-8',
    );
    const input = {
      summary: 'no structured output here',
      agent_transcript_path: transcriptPath,
    };

    const result = extractFromHookInput(input) as Record<string, unknown>;

    expect(result.status).toBe('blocked');
    expect(result.clarification_markers).toBe(0);
  });

  test('reads the worker JSON out of the last assistant envelope of a real-shaped JSONL transcript', () => {
    const transcriptPath = path.join(fixturesDir, 'transcripts/cli-subagent-text-return.jsonl');
    const input = { summary: 'no structured output here', agent_transcript_path: transcriptPath };

    expect(extractFromHookInput(input)).toEqual(readFixture('router-routed.json'));
  });

  test('reads the SubagentHandback input of a Claude desktop JSONL transcript', () => {
    const transcriptPath = path.join(fixturesDir, 'transcripts/desktop-subagent-handback.jsonl');
    const input = { summary: 'no structured output here', agent_transcript_path: transcriptPath };

    const result = extractFromHookInput(input) as Record<string, unknown>;

    expect(result.status).toBe('routed');
    expect(result.trigger).toBe('initial');
  });

  test('reads a final assistant line longer than 64 KB, the same tail budget as --recover-transcript', () => {
    const routerJson = readFixture('router-routed.json');
    const transcriptPath = path.join(tmpDir, 'long-final-line.jsonl');
    const text = 'x'.repeat(100_000) + '\n```json\n' + JSON.stringify(routerJson) + '\n```';
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }),
      'utf-8',
    );
    const input = { summary: 'no structured output here', agent_transcript_path: transcriptPath };

    expect(extractFromHookInput(input)).toEqual(routerJson);
  });

  test('does not fall back to raw JSONL envelopes when the last assistant turn carries no JSON', () => {
    const transcriptPath = path.join(tmpDir, 'no-json.jsonl');
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } }),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Nothing to report.' }] } }),
      ].join('\n'),
      'utf-8',
    );
    const input = { summary: 'no structured output here', agent_transcript_path: transcriptPath };

    expect(() => extractFromHookInput(input)).toThrow('no worker JSON found in summary or transcript');
  });

  test('throws when neither summary nor transcript contain JSON', () => {
    const input = { summary: 'no structured output here' };

    expect(() => extractFromHookInput(input)).toThrow(
      'no worker JSON found in summary or transcript',
    );
  });

  test('throws when transcript path is missing on disk', () => {
    const input = {
      summary: 'no structured output here',
      agent_transcript_path: path.join(tmpDir, 'missing-transcript.txt'),
    };

    expect(() => extractFromHookInput(input)).toThrow(
      'no worker JSON found in summary or transcript',
    );
  });
});

describe('finding shape', () => {
  test('requires gain/effort for V-PARETO-02', () => {
    const errors = validateWorker('reviewer', {
      status: 'complete',
      findings: [
        {
          vcode: 'V-PARETO-02',
          severity: 'WARN',
          file: 'a.ts',
          line: 1,
          summary: 'candidate',
        },
      ],
    });
    expect(errors.some((e) => e.includes('gain'))).toBe(true);
    expect(errors.some((e) => e.includes('effort'))).toBe(true);
  });

  test.each([['gain', 70], ['gain', 0], ['effort', 11], ['effort', 2.5]])('refuses a V-PARETO-02 %s of %p by name', (field, value) => {
    const errors = validateWorker('reviewer', {
      status: 'complete',
      findings: [{ vcode: 'V-PARETO-02', severity: 'WARN', file: 'a.ts', line: 1, summary: 'candidate', gain: 7, effort: 2, [field]: value }],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`findings[0].${field}`);
    expect(errors[0]).toContain('integer (1-10)');
  });

  test('accepts V-PARETO-02 with gain and effort', () => {
    const errors = validateWorker('reviewer', {
      status: 'complete',
      findings: [
        {
          vcode: 'V-PARETO-02',
          severity: 'WARN',
          file: 'a.ts',
          line: 1,
          summary: 'candidate',
          gain: 7,
          effort: 2,
        },
      ],
    });
    expect(errors).toEqual([]);
  });
});

const scriptPath = path.join(root, 'scripts/validate-worker-json.ts');

async function runValidateWorkerCli(args: string[], stdin?: string) {
  const proc = Bun.spawn({
    cmd: ['bun', 'run', scriptPath, ...args],
    stdin: stdin !== undefined ? new Blob([stdin]) : undefined,
    stdout: 'pipe',
    stderr: 'pipe',
    cwd: root,
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

const fencedJsonSummary = (payload: unknown) =>
  `\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``;

const plannerHookInput = (summary: string) =>
  JSON.stringify({
    subagent_type: 'planner',
    summary,
  });

const hunterHookInput = (summary: string) =>
  JSON.stringify({
    subagent_type: 'hunter',
    summary,
  });

describe('validate-worker-json hook CLI', () => {
  test('empty stdin exits 2 with empty payload message', async () => {
    const result = await runValidateWorkerCli(['--hook'], '');
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('empty payload');
  });

  test('malformed stdin JSON exits 2 with JSON parse failed message', async () => {
    const result = await runValidateWorkerCli(['--hook'], '{not json');
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('JSON parse failed');
  });

  test('status error pass-through exits 0', async () => {
    const result = await runValidateWorkerCli(['--hook'], JSON.stringify({ status: 'error' }));
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('status aborted pass-through exits 0', async () => {
    const result = await runValidateWorkerCli(['--hook'], JSON.stringify({ status: 'aborted' }));
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('non-campaign subagent exits 0 without validation', async () => {
    const result = await runValidateWorkerCli(
      ['--hook'],
      JSON.stringify({ subagent_type: 'generic-agent', summary: 'unrelated work' }),
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('valid planner stop exits 0', async () => {
    const plannerJson = readFixture('planner-ready.json');
    const result = await runValidateWorkerCli(
      ['--hook'],
      plannerHookInput(fencedJsonSummary(plannerJson)),
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test.each(CRITIC_RETURNS)('planner stop with %s', async (_, critic, exitCode) => {
    const result = await runValidateWorkerCli(['--hook'], plannerHookInput(fencedJsonSummary(critic as Record<string, unknown>)));
    expect(result.exitCode).toBe(exitCode);
  });

  test.each(CRITIC_RETURNS)('--role planner --json with %s', async (_, critic, exitCode) => {
    const result = await runValidateWorkerCli(['--role', 'planner', '--json', JSON.stringify(critic)]);
    expect(result.exitCode).toBe(exitCode);
  });

  test('valid hunter stop exits 0', async () => {
    const hunterJson = readFixture('hunter-complete.json');
    const result = await runValidateWorkerCli(
      ['--hook'],
      hunterHookInput(fencedJsonSummary(hunterJson)),
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('invalid hunter worker JSON exits 1 with validation error', async () => {
    const invalidHunter = readFixture('hunter-complete-missing-territory.json');
    const result = await runValidateWorkerCli(
      ['--hook'],
      hunterHookInput(fencedJsonSummary(invalidHunter)),
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('territory');
  });

  test('invalid planner worker JSON exits 1 with validation error', async () => {
    const invalidPlanner = {
      status: 'ready',
      track: 'standard',
      failing_checks: [],
      clarification_markers: 0,
    };
    const result = await runValidateWorkerCli(
      ['--hook'],
      plannerHookInput(fencedJsonSummary(invalidPlanner)),
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('plan_path');
  });

  test('no JSON in summary exits 1 with no worker JSON found', async () => {
    const result = await runValidateWorkerCli(
      ['--hook'],
      plannerHookInput('planning finished without structured output'),
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('no worker JSON found');
  });

  test('piped stdin without --hook flag auto-enters hook mode', async () => {
    const plannerJson = readFixture('planner-ready.json');
    const result = await runValidateWorkerCli(
      [],
      plannerHookInput(fencedJsonSummary(plannerJson)),
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('valid hunter resume-signal hook fixture exits 0', async () => {
    const hookFixturePath = path.join(root, 'fixtures/resume-signal/hook-hunter-stop.json');
    const hookInput = fs.readFileSync(hookFixturePath, 'utf-8');
    const result = await runValidateWorkerCli(['--hook'], hookInput);
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('invalid hunter missing kind exits 1 with validation error', async () => {
    const invalidHunter = {
      status: 'complete',
      wave: 1,
      territory: { bands_scanned: ['src/agents'], exhausted: false },
      findings: [],
    };
    const result = await runValidateWorkerCli(
      ['--hook'],
      hunterHookInput(fencedJsonSummary(invalidHunter)),
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('kind');
  });

  // readStdin catch (validate-worker-json.ts:709-714) is not reachable in subprocess
  // tests — Bun.stdin.stream() does not throw under normal piped/closed stdin.
});

describe('validate-worker-json CLI mode', () => {
  test('prints usage when no role or hook flags are given', async () => {
    // Subprocess stdin is non-TTY, so argv must be non-empty to avoid auto-hook mode.
    const result = await runValidateWorkerCli(['help']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Usage:');
  });

  test('--role without --file or --json exits 1', async () => {
    const result = await runValidateWorkerCli(['--role', 'planner']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('requires --file or --json');
  });

  test('--role planner --file valid fixture exits 0', async () => {
    const fixturePath = path.join(fixturesDir, 'planner-ready.json');
    const result = await runValidateWorkerCli(['--role', 'planner', '--file', fixturePath]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('--role planner --file invalid fixture exits 1 with validation error', async () => {
    const fixturePath = path.join(fixturesDir, 'planner-ready-missing-plan-path.json');
    const result = await runValidateWorkerCli(['--role', 'planner', '--file', fixturePath]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('plan_path');
  });

  test('--role planner --json valid payload exits 0', async () => {
    const payload = JSON.stringify(readFixture('planner-ready.json'));
    const result = await runValidateWorkerCli(['--role', 'planner', '--json', payload]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('--role planner --json invalid JSON exits 1 with parse error', async () => {
    const result = await runValidateWorkerCli(['--role', 'planner', '--json', '{bad']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('JSON Parse error');
  });

  test('--role planner --file missing path exits 1 with file read error', async () => {
    const missingPath = path.join(fixturesDir, 'does-not-exist.json');
    const result = await runValidateWorkerCli(['--role', 'planner', '--file', missingPath]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('ENOENT');
  });

  test('--role hunter --file valid fixture exits 0', async () => {
    const fixturePath = path.join(fixturesDir, 'hunter-complete.json');
    const result = await runValidateWorkerCli(['--role', 'hunter', '--file', fixturePath]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('--role hunter --file invalid fixture exits 1 with validation error', async () => {
    const fixturePath = path.join(fixturesDir, 'hunter-error-missing-error-field.json');
    const result = await runValidateWorkerCli(['--role', 'hunter', '--file', fixturePath]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('error');
  });

  test('--role hunter --json invalid payload exits 1 with validation error', async () => {
    const payload = JSON.stringify({
      status: 'error',
      kind: 'quickwins',
      findings: [],
    });
    const result = await runValidateWorkerCli(['--role', 'hunter', '--json', payload]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('error');
  });

  const printOf = (role: Role, payload: unknown, print: string) =>
    runValidateWorkerCli(['--role', role, '--json', JSON.stringify(payload), '--print', print]);

  test('--print reformulation-comment writes the marked comment of a ready plan', async () => {
    const plan = readFixture('planner-ready.json');
    const result = await printOf('planner', plan, 'reformulation-comment');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(`<!-- blackhole:reformulation -->\n${formatReformulationComment(plan.reformulation)}\n`);
  });

  test('--print partial-notes writes one line without the worker\'s words, which partial-brief writes', async () => {
    const partial = readFixture('implementer-partial.json');
    partial.partial_result.work_remaining = 'Open PR,\nwas waiting-on-trunk-fix #12, then awaiting-user.';
    const result = await printOf('implementer', partial, 'partial-notes');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('partial-flush:implement:branch=blackhole/issue-492:disposition=pushed\n');
    expect((await printOf('implementer', partial, 'partial-brief')).stdout).toBe(
      '## Done\n\nImplemented the endpoint and its unit tests; PR not yet opened.\n\n## Remaining\n\nOpen PR,\nwas waiting-on-trunk-fix #12, then awaiting-user.\n',
    );
  });

  test('--print partial-status says where the issue goes', async () => {
    const partial = readFixture('implementer-partial.json');
    expect((await printOf('implementer', partial, 'partial-status')).stdout).toBe('ready\n');
    partial.partial_result = { ...partial.partial_result, worktree_disposition: 'dirty-uncommitted', branch: null };
    expect((await printOf('implementer', partial, 'partial-status')).stdout).toBe('blocked\n');
  });

  test.each([
    ['partial-notes', readFixture('planner-ready.json')],
    ['partial-brief', readFixture('planner-ready.json')],
    ['reformulation-comment', readFixture('planner-partial.json')],
    ['reformulation-comment', { ...readFixture('planner-ready-skip.json'), reformulation: 'not checked on this track' }],
  ])('--print %s fails on a valid return without that text', async (print, payload) => {
    expect(validateWorker('planner', payload)).toEqual([]);
    const result = await printOf('planner', payload, print);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(`--print ${print}: the planner return has none`);
  });

  test('--print writes nothing for an invalid return', async () => {
    const plan = readFixture('planner-ready.json');
    delete plan.plan_path;
    const result = await printOf('planner', plan, 'reformulation-comment');
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('plan_path');
  });

  test.each([
    [['--json', '{}', '--print', 'toString'], '--print must be one of'],
    [['--json', '{}', '--print'], '--print must be one of'],
    [['--print', 'partial-notes'], '--print requires --file or --json'],
  ])('refuses the arguments %j', async (args, message) => {
    const result = await runValidateWorkerCli(['--role', 'planner', ...args]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(message);
  });
});

describe('recover-transcript CLI mode', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-worker-json-recover-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const jsonlLine = (obj: unknown) => JSON.stringify(obj);
  const writeTranscript = (name: string, lines: string[]) => {
    const filePath = path.join(tmpDir, name);
    fs.writeFileSync(filePath, lines.join('\n'), 'utf-8');
    return filePath;
  };

  test('valid transcript + matching role prints the exact validated JSON object, exit 0', async () => {
    const routerJson = readFixture('router-routed.json');
    const fencedText = '```json\n' + JSON.stringify(routerJson) + '\n```';
    const transcriptPath = writeTranscript('router-good.jsonl', [
      jsonlLine({ type: 'user', message: { content: [{ type: 'text', text: 'go' }] } }),
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: fencedText }] } }),
    ]);

    const result = await runValidateWorkerCli([
      '--recover-transcript',
      transcriptPath,
      '--role',
      'router',
    ]);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual(routerJson);
    expect(result.stderr.trim()).toBe('');
  });

  test.each(CRITIC_RETURNS)('a planner transcript ending with %s', async (_, critic, exitCode) => {
    const text = '```json\n' + JSON.stringify(critic) + '\n```';
    const transcriptPath = writeTranscript('critic.jsonl', [jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text }] } })]);

    const result = await runValidateWorkerCli(['--recover-transcript', transcriptPath, '--role', 'planner']);

    expect(result.exitCode).toBe(exitCode);
    if (exitCode === 0) expect(JSON.parse(result.stdout.trim())).toEqual(critic);
  });

  test('transcript path does not exist exits 1 with non-empty stderr', async () => {
    const missingPath = path.join(tmpDir, 'does-not-exist.jsonl');

    const result = await runValidateWorkerCli([
      '--recover-transcript',
      missingPath,
      '--role',
      'router',
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).not.toBe('');
  });

  test('transcript has no assistant JSON exits 1 with non-empty stderr', async () => {
    const transcriptPath = writeTranscript('router-no-json.jsonl', [
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'no structured output here' }] } }),
    ]);

    const result = await runValidateWorkerCli([
      '--recover-transcript',
      transcriptPath,
      '--role',
      'router',
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).not.toBe('');
  });

  test('Claude desktop transcript whose return is a SubagentHandback tool call recovers the JSON, exit 0', async () => {
    const transcriptPath = path.join(fixturesDir, 'transcripts/desktop-subagent-handback.jsonl');

    const result = await runValidateWorkerCli([
      '--recover-transcript',
      transcriptPath,
      '--role',
      'router',
    ]);

    expect(result.stderr.trim()).toBe('');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual(readFixture('router-routed.json'));
  });

  test('falls back to the SubagentHandback input when the last assistant text carries no JSON', async () => {
    const routerJson = readFixture('router-routed.json');
    const transcriptPath = writeTranscript('router-handback-then-text.jsonl', [
      jsonlLine({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'SubagentHandback', input: { message: JSON.stringify(routerJson) } },
          ],
        },
      }),
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'Handed back.' }] } }),
    ]);

    const result = await runValidateWorkerCli([
      '--recover-transcript',
      transcriptPath,
      '--role',
      'router',
    ]);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual(routerJson);
  });

  test('prefers the SubagentHandback input over assistant text in the same last assistant turn', async () => {
    const routerJson = readFixture('router-routed.json');
    const exampleText = '```json\n{"status":"routed","route":{"needs_split":false}}\n```';
    const transcriptPath = writeTranscript('router-text-and-handback.jsonl', [
      jsonlLine({
        type: 'assistant',
        message: {
          id: 'msg_last',
          content: [
            { type: 'text', text: 'Shape I am returning: ' + exampleText },
            { type: 'tool_use', name: 'SubagentHandback', input: { message: JSON.stringify(routerJson) } },
          ],
        },
      }),
    ]);

    const result = await runValidateWorkerCli([
      '--recover-transcript',
      transcriptPath,
      '--role',
      'router',
    ]);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual(routerJson);
  });

  test('treats consecutive lines of one assistant message id as the same last turn', async () => {
    const routerJson = readFixture('router-routed.json');
    const exampleText = '```json\n{"status":"routed","route":{"needs_split":false}}\n```';
    const transcriptPath = writeTranscript('router-split-turn.jsonl', [
      jsonlLine({
        type: 'assistant',
        message: {
          id: 'msg_last',
          content: [{ type: 'tool_use', name: 'SubagentHandback', input: { message: JSON.stringify(routerJson) } }],
        },
      }),
      jsonlLine({ type: 'assistant', message: { id: 'msg_last', content: [{ type: 'text', text: exampleText }] } }),
    ]);

    const result = await runValidateWorkerCli([
      '--recover-transcript',
      transcriptPath,
      '--role',
      'router',
    ]);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual(routerJson);
  });

  test('extracted JSON failing role-schema validation exits 1 and lists validation errors', async () => {
    const incompleteRoute = { status: 'routed', route: { needs_split: false } };
    const fencedText = '```json\n' + JSON.stringify(incompleteRoute) + '\n```';
    const transcriptPath = writeTranscript('router-invalid.jsonl', [
      jsonlLine({ type: 'assistant', message: { content: [{ type: 'text', text: fencedText }] } }),
    ]);

    const result = await runValidateWorkerCli([
      '--recover-transcript',
      transcriptPath,
      '--role',
      'router',
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('task_type');
  });
});

describe('--enum-source CLI flag', () => {
  const widenedVcode = 'V-ADA-99';
  const widenedFixture = path.join(
    fixturesDir,
    'implementer-complete-companion-repair-widened-vcode.json',
  );
  let widenedRoot: string;

  // Stands in for a PR worktree whose branch widens a worker-JSON enum: a real copy of the
  // validator tree, rewritten so `COMPANION_REPAIR_VCODES` carries a code the checked-in tree
  // does not know. Copied rather than checked in as a second static tree so it can never drift
  // from the validators it is supposed to mirror.
  beforeAll(() => {
    widenedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-worker-json-enum-source-'));
    fs.cpSync(path.join(root, 'scripts/lib'), path.join(widenedRoot, 'scripts/lib'), {
      recursive: true,
    });
    const constantsPath = path.join(widenedRoot, 'scripts/lib/worker-json/constants.ts');
    const original = fs.readFileSync(constantsPath, 'utf-8');
    const widened = original.replace(
      /export const COMPANION_REPAIR_VCODES = \[[^\]]*\]/,
      (match) => `${match.slice(0, -1)}, '${widenedVcode}']`,
    );
    expect(widened).not.toBe(original);
    expect(widened).toContain(widenedVcode);
    fs.writeFileSync(constantsPath, widened, 'utf-8');
  });

  afterAll(() => {
    fs.rmSync(widenedRoot, { recursive: true, force: true });
  });

  test('enum-widening payload is rejected against the default (validator-own) tree', async () => {
    const result = await runValidateWorkerCli(['--role', 'implementer', '--file', widenedFixture]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      `companion_repairs[0].vcode: invalid enum value "${widenedVcode}"`,
    );
  });

  test('same payload is accepted when --enum-source names the widened tree', async () => {
    const result = await runValidateWorkerCli([
      '--role',
      'implementer',
      '--file',
      widenedFixture,
      '--enum-source',
      widenedRoot,
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr.trim()).toBe('');
  });

  test('--enum-source naming the repo root itself rejects the same payload', async () => {
    const result = await runValidateWorkerCli([
      '--role',
      'implementer',
      '--file',
      widenedFixture,
      '--enum-source',
      root,
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      `companion_repairs[0].vcode: invalid enum value "${widenedVcode}"`,
    );
  });

  test('--enum-source does not waive non-enum validation errors', async () => {
    const result = await runValidateWorkerCli([
      '--role',
      'implementer',
      '--file',
      path.join(fixturesDir, 'implementer-complete-missing-evidence.json'),
      '--enum-source',
      widenedRoot,
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('evidence');
  });

  test('--enum-source naming a tree with no validator exits 2 and names the resolved path', async () => {
    const missingRoot = path.join(widenedRoot, 'no-such-worktree');
    const result = await runValidateWorkerCli([
      '--role',
      'implementer',
      '--file',
      widenedFixture,
      '--enum-source',
      missingRoot,
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(
      path.join(missingRoot, 'scripts/lib/worker-json/validate.ts'),
    );
  });

  // A flag whose value never arrived must not be indistinguishable from a run that never
  // named a tree at all: falling through to the local enums would accept-or-reject the
  // payload against the wrong tree while reporting nothing about the unusable flag.
  test('--enum-source with an empty value exits 2 instead of validating against the local tree', async () => {
    const result = await runValidateWorkerCli([
      '--role',
      'implementer',
      '--file',
      widenedFixture,
      '--enum-source',
      '',
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('--enum-source');
    expect(result.stderr).not.toContain(`invalid enum value "${widenedVcode}"`);
  });

  test('a trailing bare --enum-source exits 2 instead of validating against the local tree', async () => {
    const result = await runValidateWorkerCli([
      '--role',
      'implementer',
      '--file',
      widenedFixture,
      '--enum-source',
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('--enum-source');
    expect(result.stderr).not.toContain(`invalid enum value "${widenedVcode}"`);
  });
});

describe('reviewer finding convergence fields', () => {
  const reviewer = (finding: Record<string, unknown>) => ({
    status: 'complete',
    findings: [{ vcode: 'V-DRY-01', severity: 'BLOCK', file: 'a.ts', line: 3, summary: 's', ...finding }],
  });

  test('accepts origin and locations[]', () => {
    expect(
      validateWorker('reviewer', reviewer({ origin: 'pre-existing', locations: [{ file: 'a.ts', line: 3 }] })),
    ).toEqual([]);
  });

  test('rejects an unknown origin', () => {
    expect(validateWorker('reviewer', reviewer({ origin: 'old' })).length).toBeGreaterThan(0);
  });

  test('rejects a BLOCK finding without a line', () => {
    const payload = reviewer({});
    delete (payload.findings[0] as Record<string, unknown>).line;
    expect(validateWorker('reviewer', payload).length).toBeGreaterThan(0);
  });

  test('prefixes required-field errors with the finding path', () => {
    const errors = validateWorker('reviewer', {
      status: 'complete',
      findings: [{ vcode: 1, severity: 2, file: 3, line: 'x', summary: 5 }, {}, { vcode: 'V-DRY-01' }],
    });
    for (const [field, label] of [
      ['vcode', 'non-empty string'],
      ['severity', 'string'],
      ['file', 'string'],
      ['line', 'number'],
      ['summary', 'string'],
    ]) {
      expect(errors).toContain(`findings[0].${field}: expected ${label}`);
    }
    expect(errors).toContain('findings[1].vcode: required');
    expect(errors).toContain('findings[2].summary: required');
    expect(errors.filter((e) => /^(vcode|severity|file|line|summary):/.test(e))).toEqual([]);
  });

  test('rejects malformed locations[]', () => {
    expect(validateWorker('reviewer', reviewer({ locations: [{ file: 'a.ts' }] })).length).toBeGreaterThan(0);
  });
});

describe('implementer dispatch re-verification guard', () => {
  let tmpDir: string;
  let campaignDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-worker-json-dispatch-'));
    campaignDir = path.join(tmpDir, '.blackhole');
    fs.mkdirSync(campaignDir);
    fs.writeFileSync(path.join(campaignDir, 'config.json'), '{}', 'utf-8');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('--json implementer return with no recorded route is refused (issue 1849)', async () => {
    const payload = readFixture('implementer-complete.json');
    const result = await runValidateWorkerCli([
      '--role', 'implementer', '--json', JSON.stringify(payload),
      '--campaign-dir', campaignDir, '--issue', '1849',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('V-AUTO-03');
  });

  test('--recover-transcript implementer return with no recorded route is refused (issue 1849)', async () => {
    const payload = readFixture('implementer-complete.json');
    const transcriptPath = path.join(tmpDir, 'implementer.jsonl');
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: fencedJsonSummary(payload) }] } }),
      'utf-8',
    );
    const result = await runValidateWorkerCli([
      '--role', 'implementer', '--recover-transcript', transcriptPath,
      '--campaign-dir', campaignDir, '--issue', '1849',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('V-AUTO-03');
  });

  test('a non-implementer role is not dispatch-checked (issue 1849)', async () => {
    const payload = readFixture('router-routed.json');
    const result = await runValidateWorkerCli([
      '--role', 'router', '--json', JSON.stringify(payload),
      '--campaign-dir', campaignDir, '--issue', '1849',
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain('V-AUTO-03');
  });
});

describe('validate-worker-json --receipt (V-WAVE-02)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vwj-receipt-'));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeReceipt = (units: Array<{ id: string; step: string; chain: string[] }>, edit?: (r: Record<string, unknown>) => void) => {
    const body = { inputs_digest: 'digest', units, actions: [], held: [] };
    const receipt: Record<string, unknown> = { ...body, receipt_id: receiptId(body), slots: { slots: 4, test_slots: 1, light_only: false }, at: '2026-12-04T00:00:00.000Z' };
    edit?.(receipt);
    const file = path.join(dir, 'wave-receipt.json');
    fs.writeFileSync(file, JSON.stringify(receipt));
    return file;
  };
  const REVIEW_77 = { id: 'acme#77', step: 'review', chain: ['review'] };
  const IMPLEMENT_77 = { id: 'acme#77', step: 'implement', chain: ['plan', 'implement', 'review'] };
  const payload = JSON.stringify(readFixture('implementer-blocked.json'));
  const cli = (receipt: string, ...extra: string[]) =>
    runValidateWorkerCli(['--role', 'implementer', '--json', payload, '--receipt', receipt, ...extra]);

  test('a return the receipt holds under another role is refused with a V-WAVE-02 line', async () => {
    const result = await cli(writeReceipt([REVIEW_77]), '--issue', '77');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('V-WAVE-02');
    expect(result.stderr).toContain('#77');
  });

  test('a return the receipt holds for its role passes', async () => {
    const result = await cli(writeReceipt([IMPLEMENT_77]), '--issue', '77');
    expect(result.exitCode).toBe(0);
  });

  test('--receipt without --issue is a usage fault', async () => {
    const result = await cli(writeReceipt([IMPLEMENT_77]));
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('--receipt requires --issue');
  });

  test('an edited receipt refuses every return', async () => {
    const edited = writeReceipt([REVIEW_77], (r) => {
      r.units = [...(r.units as unknown[]), IMPLEMENT_77];
    });
    const result = await cli(edited, '--issue', '77');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('receipt_id does not match');
  });

  test('a config.json that does not parse refuses the return by name', async () => {
    const receipt = writeReceipt([IMPLEMENT_77]);
    fs.writeFileSync(path.join(dir, 'config.json'), '{not json');
    const result = await cli(receipt, '--issue', '77');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('V-WAVE-02: issue #77 return refused');
    expect(result.stderr).toContain('config.json');
  });

  test('a live dispatch stamp for the role passes after the receipt moved on', async () => {
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ issues: { '77': { status: 'in-flight', phase: 'implement', dispatch: { receipt_id: 'earlier', role: 'implementer', step: 'implement', at: 'then' } } } }),
    );
    const result = await cli(writeReceipt([REVIEW_77]), '--issue', '77', '--campaign-dir', dir);
    expect(result.exitCode).toBe(0);
  });

  test('a queue.json that does not parse is named in the refusal, since a live stamp may be in it', async () => {
    fs.writeFileSync(path.join(dir, 'queue.json'), '{not json');
    const result = await cli(writeReceipt([REVIEW_77]), '--issue', '77', '--campaign-dir', dir);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/holds no implementer unit for it, and a live stamp could not be looked up: .*queue\.json/);
  });

  const asRole = (role: Role, fixture: string, receipt: string, ...extra: string[]) =>
    runValidateWorkerCli(['--role', role, '--json', JSON.stringify(readFixture(fixture)), '--receipt', receipt, '--issue', '77', ...extra]);

  test('router and hunter returns are never bound, even against a receipt that holds no unit for them', async () => {
    const receipt = writeReceipt([REVIEW_77]);
    for (const [role, fixture] of [['router', 'router-routed.json'], ['hunter', 'hunter-complete.json']] as const) {
      const result = await asRole(role, fixture, receipt);
      expect(result.stderr).not.toContain('V-WAVE-02');
      expect(result.exitCode).toBe(0);
    }
  });

  test('an escalation investigator return passes without a receipt unit or an unreadable receipt; a wave-spawned one passes when its unit holds the step', async () => {
    const complete = 'investigator-complete-analyze.json';
    expect((await asRole('investigator', complete, writeReceipt([IMPLEMENT_77]))).exitCode).toBe(0);
    expect((await asRole('investigator', complete, path.join(dir, 'absent-receipt.json'))).exitCode).toBe(0);
    const investigating = { id: 'acme#77', step: 'investigate', chain: ['investigate', 'plan', 'implement', 'review'] };
    const wave = await asRole('investigator', 'investigator-complete-investigate.json', writeReceipt([investigating]));
    expect(wave.exitCode).toBe(0);
  });

  describe('receiptErrors and reverifyDispatch', () => {
    const queue = (dispatch: unknown) => fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '77': { dispatch } } }));

    test('accepts roles the receipt never binds and roles it holds', () => {
      const receipt = writeReceipt([IMPLEMENT_77]);
      expect(receiptErrors('router', path.join(dir, 'absent.json'), 77, dir)).toEqual([]);
      expect(receiptErrors('implementer', receipt, 77, dir)).toEqual([]);
      expect(receiptErrors('investigator', receipt, 77, dir)).toEqual([]);
    });

    test('refuses a missing receipt, but never an investigator', () => {
      const absent = path.join(dir, 'absent.json');
      expect(receiptErrors('implementer', absent, 77, dir)).toEqual([`V-WAVE-02: issue #77 return refused: no wave receipt at ${absent}`]);
      expect(receiptErrors('investigator', absent, 77, dir)).toEqual([]);
    });

    test('refuses when the campaign config cannot name the unit', () => {
      const receipt = writeReceipt([IMPLEMENT_77]);
      fs.writeFileSync(path.join(dir, 'config.json'), '{broken');
      const [message] = receiptErrors('implementer', receipt, 77, dir);
      expect(message).toStartWith('V-WAVE-02: issue #77 return refused:');
      expect(message).toContain('config.json');
    });

    test('a live queue stamp for the role covers a unit the receipt lacks', () => {
      const receipt = writeReceipt([REVIEW_77]);
      queue({ role: 'implementer' });
      expect(receiptErrors('implementer', receipt, 77, dir)).toEqual([]);
      queue({ role: 'planner' });
      expect(receiptErrors('implementer', receipt, 77, dir)).toEqual([
        `V-WAVE-02: issue #77 implementer return refused: the wave receipt ${receipt} holds no implementer unit for it`,
      ]);
      expect(receiptErrors('implementer', receipt, 77, null)).toHaveLength(1);
    });

    test('says why a live stamp could not be looked up', () => {
      const receipt = writeReceipt([REVIEW_77]);
      expect(receiptErrors('implementer', receipt, 77, dir)[0]).toContain(', and a live stamp could not be looked up: ');
    });

    test('reverifyDispatch only judges returns that claim completion or name a PR', () => {
      for (const payload of [null, [], 'x', { status: 'blocked' }, { status: 'blocked', pr_number: null }]) expect(reverifyDispatch(dir, 77, payload)).toEqual([]);
      for (const payload of [{ status: 'complete' }, { status: 'partial', pr_number: 4 }]) {
        const errors = reverifyDispatch(dir, 77, payload);
        expect(errors.length).toBeGreaterThan(0);
        for (const e of errors) expect(e).toStartWith('V-AUTO-03: issue #77 dispatch refused: ');
      }
    });
  });

  test('without --receipt the check does not run', async () => {
    const result = await runValidateWorkerCli(['--role', 'implementer', '--json', payload]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain('V-WAVE-02');
  });
});
