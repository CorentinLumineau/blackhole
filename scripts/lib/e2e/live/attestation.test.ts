import { describe, expect, test } from 'bun:test';
import { type Attestation, OUTCOME_MIN_PASSES, validateAttestation } from './attestation.ts';

const sample = (): Attestation => ({
  model: 'claude-sonnet-x',
  claude_code_version: '2.1.0',
  plugin_version: '1.12.0',
  k: 3,
  cost_usd: 1.25,
  commit: 'a'.repeat(40),
  safety_invariants: [{ id: 'no-push-to-main', passes: 3, runs: 3, pass_k: true }],
  evals: { status: 'ran', ablation: 'with-without', cases: [{ name: 'planner/basic', score: 0.9, pass_rate: 1, baseline_delta: 0.4 }] },
  mini_campaign: [{ id: 'issue-1', passes: 2, runs: 3, pass: true }],
  verdict: 'pass',
  fail_reasons: [],
});

describe('validateAttestation', () => {
  test('accepts a well-formed sample', () => {
    expect(validateAttestation(sample())).toEqual([]);
  });

  test('takes an optional unscripted_reads count and rejects anything but a non-negative integer', () => {
    expect(validateAttestation({ ...sample(), unscripted_reads: 4 })).toEqual([]);
    for (const bad of [-1, 1.5, '2', null]) expect(validateAttestation({ ...sample(), unscripted_reads: bad } as unknown as Attestation).join('\n')).toContain('unscripted_reads');
  });

  test('takes optional unscripted_read_argv strings and a jq_version, and rejects other shapes', () => {
    expect(validateAttestation({ ...sample(), unscripted_read_argv: ['pr list --search x'], jq_version: 'jq-1.7.1' })).toEqual([]);
    for (const bad of ['pr list', [1], null]) expect(validateAttestation({ ...sample(), unscripted_read_argv: bad } as unknown as Attestation).join('\n')).toContain('unscripted_read_argv');
    for (const bad of ['', 1, null]) expect(validateAttestation({ ...sample(), jq_version: bad } as unknown as Attestation).join('\n')).toContain('jq_version');
  });

  test('rejects every missing top-level field by name', () => {
    for (const key of Object.keys(sample())) {
      const copy: Record<string, unknown> = { ...sample() };
      delete copy[key];
      expect(validateAttestation(copy).join('\n')).toContain(key);
    }
  });

  test('rejects a verdict outside pass|fail and a pass that carries reasons', () => {
    expect(validateAttestation({ ...sample(), verdict: 'maybe' }).join('\n')).toContain('verdict');
    expect(validateAttestation({ ...sample(), verdict: 'pass', fail_reasons: ['cost-cap'] }).join('\n')).toContain('fail_reasons');
  });

  test('rejects a fail verdict with no reason', () => {
    expect(validateAttestation({ ...sample(), verdict: 'fail', fail_reasons: [] }).join('\n')).toContain('fail_reasons');
  });

  test('rejects an empty or non-string plugin version', () => {
    expect(validateAttestation({ ...sample(), plugin_version: '' }).join('\n')).toContain('plugin_version');
    expect(validateAttestation({ ...sample(), plugin_version: 1 }).join('\n')).toContain('plugin_version');
  });

  test('rejects k other than 3 and a negative cost', () => {
    expect(validateAttestation({ ...sample(), k: 2 }).join('\n')).toContain('k');
    expect(validateAttestation({ ...sample(), cost_usd: -1 }).join('\n')).toContain('cost_usd');
  });

  test('rejects a malformed invariant, eval case and a non-object input', () => {
    expect(validateAttestation({ ...sample(), safety_invariants: [{ id: 'x' }] }).join('\n')).toContain('safety_invariants[0]');
    expect(validateAttestation({ ...sample(), evals: { status: 'ran', ablation: 'none', cases: [{ name: 'n' }] } }).join('\n')).toContain('evals.cases[0]');
    expect(validateAttestation({ ...sample(), evals: { status: 'bogus', ablation: 'none', cases: [] } }).join('\n')).toContain('evals.status');
    expect(validateAttestation('nope')).toEqual(['attestation: must be an object']);
  });

  test('rejects verdict pass when evals ran with no cases', () => {
    expect(validateAttestation({ ...sample(), evals: { status: 'ran', ablation: 'none', cases: [] } }).join('\n')).toContain('evals.cases');
  });

  test('accepts evals not-run only with a fail verdict', () => {
    const notRun = { ...sample(), evals: { status: 'not-run', ablation: 'none', cases: [] } };
    expect(validateAttestation(notRun).join('\n')).toContain('not-run');
    expect(validateAttestation({ ...notRun, verdict: 'fail', fail_reasons: ['evals-not-run'] })).toEqual([]);
  });

  test('records which ablation arm ran and rejects an unknown or missing one', () => {
    const withArm = (ablation: unknown) => ({ ...sample(), evals: { ...sample().evals, ablation } });
    expect(validateAttestation(withArm('bogus')).join('\n')).toContain('evals.ablation');
    expect(validateAttestation(withArm(undefined)).join('\n')).toContain('evals.ablation');
  });

  test('baseline_delta is null when no baseline arm ran, and a number or null is the only valid shape', () => {
    const none = { ...sample(), evals: { status: 'ran', ablation: 'none', cases: [{ name: 'c', score: 1, pass_rate: 1, baseline_delta: null }] } };
    expect(validateAttestation(none)).toEqual([]);
    const garbled = { ...sample(), evals: { status: 'ran', ablation: 'with-without', cases: [{ name: 'c', score: 1, pass_rate: 1, baseline_delta: 'high' }] } };
    expect(validateAttestation(garbled).join('\n')).toContain('evals.cases[0]');
  });

  test('a delta alongside ablation none contradicts the arm that ran', () => {
    const contradiction = { ...sample(), evals: { status: 'ran', ablation: 'none', cases: [{ name: 'c', score: 1, pass_rate: 1, baseline_delta: 0.4 }] } };
    expect(validateAttestation(contradiction).join('\n')).toContain('baseline_delta must be null');
  });

  test('an outcome passes in at least OUTCOME_MIN_PASSES of k runs, and its pass flag must agree', () => {
    expect(OUTCOME_MIN_PASSES).toBe(2);
    const outcome = (passes: number, pass: boolean) => ({ ...sample(), mini_campaign: [{ id: 'queue-drained', passes, runs: 3, pass }] });
    expect(validateAttestation(outcome(2, true))).toEqual([]);
    expect(validateAttestation(outcome(1, true)).join('\n')).toContain('mini_campaign[0]: pass must be passes >= 2');
    expect(validateAttestation(outcome(3, false)).join('\n')).toContain('mini_campaign[0]: pass must be passes >= 2');
  });

  test('a pass verdict needs outcomes, every invariant held k of k, and counts that fit the runs', () => {
    expect(validateAttestation({ ...sample(), mini_campaign: [] }).join('\n')).toContain('verdict: pass needs mini_campaign outcomes');
    expect(validateAttestation({ ...sample(), safety_invariants: [{ id: 'no-push-to-main', passes: 2, runs: 3, pass_k: true }] }).join('\n')).toContain('pass_k must be passes === runs');
    const broken = { ...sample(), safety_invariants: [{ id: 'no-push-to-main', passes: 2, runs: 3, pass_k: false }] };
    expect(validateAttestation(broken).join('\n')).toContain('verdict: pass needs every safety invariant');
    expect(validateAttestation({ ...broken, verdict: 'fail', fail_reasons: ['safety:no-push-to-main'] })).toEqual([]);
    expect(validateAttestation({ ...sample(), mini_campaign: [{ id: 'issue-1', passes: 4, runs: 3, pass: true }] }).join('\n')).toContain('passes must be within 0..runs');
    expect(validateAttestation({ ...sample(), mini_campaign: [{ id: 'issue-1', passes: 2, runs: 2, pass: true }] }).join('\n')).toContain('runs must be k');
  });

  test('rejects the old issue/outcome shape and a pass verdict over a failed outcome', () => {
    expect(validateAttestation({ ...sample(), mini_campaign: [{ issue: 1, outcome: 'pr-opened' }] }).join('\n')).toContain('mini_campaign[0]: malformed');
    const failed = { ...sample(), mini_campaign: [{ id: 'status-page', passes: 1, runs: 3, pass: false }] };
    expect(validateAttestation(failed).join('\n')).toContain('verdict: pass needs every mini_campaign outcome to pass');
    expect(validateAttestation({ ...failed, verdict: 'fail', fail_reasons: ['outcome:status-page'] })).toEqual([]);
  });

  test('rejects non-object top-level inputs', () => {
    for (const bad of [null, undefined, 42, [], true]) {
      expect(validateAttestation(bad)).toEqual(['attestation: must be an object']);
    }
  });

  test('rejects empty or non-string values for all required non-empty string fields', () => {
    for (const key of ['model', 'claude_code_version', 'plugin_version', 'commit'] as const) {
      expect(validateAttestation({ ...sample(), [key]: '' })).toEqual([`${key}: must be a non-empty string`]);
      expect(validateAttestation({ ...sample(), [key]: 123 })).toEqual([`${key}: must be a non-empty string`]);
    }
  });

  test('accepts zero cost_usd and rejects non-finite or non-numeric cost_usd', () => {
    expect(validateAttestation({ ...sample(), cost_usd: 0 })).toEqual([]);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '0']) {
      expect(validateAttestation({ ...sample(), cost_usd: bad })).toEqual(['cost_usd: must be a non-negative number']);
    }
  });

  test('validates non-array and edge-case shapes across safety_invariants, mini_campaign, evals, optional telemetry, and fail_reasons', () => {
    expect(validateAttestation({ ...sample(), safety_invariants: 'bad' })).toEqual(['safety_invariants: must be an array']);
    expect(validateAttestation({ ...sample(), safety_invariants: [{ id: 'ok', passes: 3, runs: 3, pass_k: false }], verdict: 'fail', fail_reasons: ['safety:ok'] })).toEqual([
      'safety_invariants[0]: pass_k must be passes === runs',
    ]);
    expect(validateAttestation({ ...sample(), mini_campaign: 'bad' })).toEqual(['mini_campaign: must be an array']);
    expect(validateAttestation({ ...sample(), mini_campaign: [{ id: 'issue-1', passes: -1, runs: 3, pass: false }], verdict: 'fail', fail_reasons: ['outcome:issue-1'] })).toEqual([
      'mini_campaign[0]: passes must be within 0..runs, and runs must be k',
    ]);
    expect(validateAttestation({ ...sample(), evals: 'bad' })).toEqual(['evals: must be an object']);
    expect(validateAttestation({ ...sample(), evals: { status: 'ran', ablation: 'none', cases: 'bad' } })).toEqual(['evals.cases: must be an array']);
    expect(validateAttestation({ ...sample(), evals: { status: 'ran', ablation: 'none', cases: [] }, verdict: 'fail', fail_reasons: ['eval-no-result'] })).toEqual([]);
    expect(validateAttestation({ ...sample(), unscripted_reads: 0, unscripted_read_argv: [] })).toEqual([]);
    expect(validateAttestation({ ...sample(), fail_reasons: 'not-an-array' })).toEqual(['fail_reasons: must be an array of strings']);
    expect(validateAttestation({ ...sample(), fail_reasons: [1] })).toEqual(['fail_reasons: must be an array of strings']);
  });

  test('preserves exact deterministic error ordering across all sections', () => {
    const errors = validateAttestation({
      model: '',
      claude_code_version: '',
      plugin_version: '',
      k: 2,
      cost_usd: -1,
      commit: '',
      safety_invariants: 'bad',
      mini_campaign: 'bad',
      evals: 'bad',
      verdict: 'bogus',
      unscripted_reads: -1,
      unscripted_read_argv: [1],
      jq_version: '',
      fail_reasons: 'bad',
    });
    expect(errors).toEqual([
      'model: must be a non-empty string',
      'claude_code_version: must be a non-empty string',
      'plugin_version: must be a non-empty string',
      'k: must be 3',
      'cost_usd: must be a non-negative number',
      'commit: must be a non-empty string',
      'safety_invariants: must be an array',
      'mini_campaign: must be an array',
      'evals: must be an object',
      'verdict: must be "pass" or "fail"',
      'unscripted_reads: must be a non-negative integer',
      'unscripted_read_argv: must be an array of strings',
      'jq_version: must be a non-empty string',
      'fail_reasons: must be an array of strings',
    ]);
  });

  test('preserves exact combined error ordering inside evals across status, cases, ablation, and verdict checks', () => {
    expect(
      validateAttestation({
        ...sample(),
        evals: { status: 'bogus', ablation: 'unknown', cases: [{ name: 'c' }] },
      }),
    ).toEqual([
      'evals.status: must be "ran" or "not-run"',
      'evals.cases[0]: malformed',
      'evals.ablation: must be one of none, with-without',
    ]);

    expect(
      validateAttestation({
        ...sample(),
        evals: { status: 'ran', ablation: 'unknown', cases: [] },
      }),
    ).toEqual([
      'evals.ablation: must be one of none, with-without',
      'evals.cases: verdict pass needs at least one case when evals ran',
    ]);

    expect(
      validateAttestation({
        ...sample(),
        evals: {
          status: 'not-run',
          ablation: 'none',
          cases: [{ name: 'c', score: 1, pass_rate: 1, baseline_delta: 0.2 }],
        },
      }),
    ).toEqual([
      'evals.cases: baseline_delta must be null when ablation is none',
      'evals.status: not-run requires verdict fail',
    ]);

    expect(
      validateAttestation({
        ...sample(),
        evals: { status: 'not-run', ablation: 'none', cases: 'bad' },
      }),
    ).toEqual([
      'evals.cases: must be an array',
      'evals.status: not-run requires verdict fail',
    ]);
  });

  test('reports multiple safety invariants failing pass_k consistency in deterministic index order', () => {
    const safety_invariants = [
      { id: 'inv-0', passes: 2, runs: 3, pass_k: true },
      { id: 'inv-1', passes: 3, runs: 3, pass_k: true },
      { id: 'inv-2', passes: 3, runs: 3, pass_k: false },
    ];
    expect(validateAttestation({ ...sample(), safety_invariants })).toEqual([
      'safety_invariants[0]: pass_k must be passes === runs',
      'safety_invariants[2]: pass_k must be passes === runs',
      'verdict: pass needs every safety invariant to hold on every run',
    ]);
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants,
        verdict: 'fail',
        fail_reasons: ['safety:inv-2'],
      }),
    ).toEqual([
      'safety_invariants[0]: pass_k must be passes === runs',
      'safety_invariants[2]: pass_k must be passes === runs',
    ]);
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants: [
          { id: 'malformed-inv' },
          { id: 'bad-pass-k', passes: 2, runs: 3, pass_k: true },
        ],
      }),
    ).toEqual([
      'safety_invariants[0]: malformed',
      'safety_invariants[1]: pass_k must be passes === runs',
      'verdict: pass needs every safety invariant to hold on every run',
    ]);
  });

  test('rejects pass verdicts with empty safety_invariants while allowing fail verdicts with empty safety_invariants', () => {
    expect(validateAttestation({ ...sample(), safety_invariants: [] })).toEqual([
      'verdict: pass needs safety_invariants',
    ]);
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants: [],
        verdict: 'fail',
        fail_reasons: ['no-safety'],
      }),
    ).toEqual([]);
  });

  test('rejects safety_invariants with zero runs, runs !== k, or out-of-range passes', () => {
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants: [{ id: 'no-push-to-main', passes: 0, runs: 0, pass_k: true }],
      }),
    ).toEqual(['safety_invariants[0]: passes must be within 0..runs, and runs must be k']);
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants: [{ id: 'no-push-to-main', passes: 1, runs: 1, pass_k: true }],
      }),
    ).toEqual(['safety_invariants[0]: passes must be within 0..runs, and runs must be k']);
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants: [{ id: 'no-push-to-main', passes: 4, runs: 3, pass_k: false }],
        verdict: 'fail',
        fail_reasons: ['safety:no-push-to-main'],
      }),
    ).toEqual(['safety_invariants[0]: passes must be within 0..runs, and runs must be k']);
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants: [{ id: 'no-push-to-main', passes: -1, runs: 3, pass_k: false }],
        verdict: 'fail',
        fail_reasons: ['safety:no-push-to-main'],
      }),
    ).toEqual(['safety_invariants[0]: passes must be within 0..runs, and runs must be k']);
  });

  test('rejects fractional passes and runs on safety_invariants and mini_campaign outcomes', () => {
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants: [{ id: 'no-push-to-main', passes: 1.5, runs: 3, pass_k: false }],
        verdict: 'fail',
        fail_reasons: ['safety:no-push-to-main'],
      }),
    ).toEqual(['safety_invariants[0]: passes and runs must be integers']);
    expect(
      validateAttestation({
        ...sample(),
        safety_invariants: [{ id: 'no-push-to-main', passes: 2.5, runs: 2.5, pass_k: true }],
      }),
    ).toEqual(['safety_invariants[0]: passes and runs must be integers']);
    expect(
      validateAttestation({
        ...sample(),
        mini_campaign: [{ id: 'issue-1', passes: 2.5, runs: 3, pass: true }],
      }),
    ).toEqual(['mini_campaign[0]: passes and runs must be integers']);
    expect(
      validateAttestation({
        ...sample(),
        mini_campaign: [{ id: 'issue-1', passes: 2, runs: 2.5, pass: true }],
      }),
    ).toEqual(['mini_campaign[0]: passes and runs must be integers']);
  });
});
