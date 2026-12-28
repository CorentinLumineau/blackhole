// The record a live run leaves in e2e/attestation.json. The release gate (#2427) reads it; this
// module only defines and validates its shape.

export const ATTESTATION_K = 3;

export type SafetyInvariant = { id: string; passes: number; runs: number; pass_k: boolean };
export const ABLATIONS = ['none', 'with-without'] as const;
export type Ablation = (typeof ABLATIONS)[number];

/** `baseline_delta` is null when the case ran without a no-plugin baseline arm. */
export type EvalCase = { name: string; score: number; pass_rate: number; baseline_delta: number | null };
/** `ablation` records which arm mode the eval suite ran under. */
export type EvalsRecord = { status: 'ran' | 'not-run'; ablation: Ablation; cases: EvalCase[] };
/** ADR-053's release gate: a mini-campaign outcome holds in at least 2 of the k runs; safety holds in all k. */
export const OUTCOME_MIN_PASSES = 2;
/** One outcome the mini-campaign is graded on (`issue-<n>`, `queue-drained`, `status-page`) across k runs. */
export type MiniCampaignOutcome = { id: string; passes: number; runs: number; pass: boolean };

export type Attestation = {
  model: string;
  claude_code_version: string;
  /** `version` of the plugin under test (`.claude-plugin/plugin.json`); the release gate compares it with the tag. */
  plugin_version: string;
  k: number;
  cost_usd: number;
  commit: string;
  safety_invariants: SafetyInvariant[];
  evals: EvalsRecord;
  mini_campaign: MiniCampaignOutcome[];
  verdict: 'pass' | 'fail';
  fail_reasons: string[];
  /** Forge reads the fake forge could not answer, summed over the runs: a fidelity count, never a gate. */
  unscripted_reads?: number;
  /** The distinct argv of those reads, sorted and capped, so a reviewer of a pass can see which reads went unanswered. */
  unscripted_read_argv?: string[];
  /** The host jq the fake forge ran `--jq` filters through, or `none`: without one, a write carrying a non-path filter
   *  goes unscripted, so the same commit can fail on a host without jq. */
  jq_version?: string;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isNonNegInt = (v: unknown): v is number => isNum(v) && Number.isInteger(v) && v >= 0;
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');
const isEmptyArray = (v: unknown): boolean => Array.isArray(v) && v.length === 0;

type FieldCheck = readonly [key: string, valid: (v: unknown) => boolean, message: string];
const nonEmptyString = (key: string): FieldCheck => [key, isNonEmptyString, 'must be a non-empty string'];

const REQUIRED_FIELDS = [
  'model',
  'claude_code_version',
  'plugin_version',
  'k',
  'cost_usd',
  'commit',
  'safety_invariants',
  'evals',
  'mini_campaign',
  'verdict',
  'fail_reasons',
] as const;

const SCALAR_CHECKS: readonly FieldCheck[] = [
  nonEmptyString('model'),
  nonEmptyString('claude_code_version'),
  nonEmptyString('plugin_version'),
  ['k', (v) => v === ATTESTATION_K, `must be ${ATTESTATION_K}`],
  ['cost_usd', (v) => isNum(v) && v >= 0, 'must be a non-negative number'],
  nonEmptyString('commit'),
];

const OPTIONAL_TELEMETRY_CHECKS: readonly FieldCheck[] = [
  ['unscripted_reads', isNonNegInt, 'must be a non-negative integer'],
  ['unscripted_read_argv', isStringArray, 'must be an array of strings'],
  nonEmptyString('jq_version'),
];

const itemErrors = (path: string, items: unknown, check: (item: Record<string, unknown>) => boolean): string[] => {
  if (!Array.isArray(items)) return [`${path}: must be an array`];
  return items.flatMap((item, i) => (isObject(item) && check(item) ? [] : [`${path}[${i}]: malformed`]));
};

function checkPresentFields(input: Record<string, unknown>, checks: readonly FieldCheck[]): string[] {
  const errors: string[] = [];
  for (const [key, valid, message] of checks) {
    if (key in input && !valid(input[key])) errors.push(`${key}: ${message}`);
  }
  return errors;
}

const hasCounts = (v: unknown): v is { passes: number; runs: number; pass?: unknown; pass_k?: unknown } =>
  isObject(v) && isNum(v.passes) && isNum(v.runs);

function countErrors(path: string, index: number, c: { passes: number; runs: number }, k: unknown): string[] {
  if (!Number.isInteger(c.passes) || !Number.isInteger(c.runs)) {
    return [`${path}[${index}]: passes and runs must be integers`];
  }
  if (c.runs !== k || c.passes < 0 || c.passes > c.runs) {
    return [`${path}[${index}]: passes must be within 0..runs, and runs must be k`];
  }
  return [];
}

const isSafetyInvariant = (i: Record<string, unknown>): boolean =>
  typeof i.id === 'string' && isNum(i.passes) && isNum(i.runs) && typeof i.pass_k === 'boolean';

function safetyInvariantErrors(invariant: unknown, index: number, k: unknown): string[] {
  if (!hasCounts(invariant)) return [];
  const errors = countErrors('safety_invariants', index, invariant, k);
  if (typeof invariant.pass_k === 'boolean' && invariant.pass_k !== (invariant.passes === invariant.runs)) {
    errors.push(`safety_invariants[${index}]: pass_k must be passes === runs`);
  }
  return errors;
}

const isFailedInvariant = (v: unknown): boolean => isObject(v) && v.pass_k !== true;

function validateSafetyInvariantsVerdict(invariants: unknown[], verdict: unknown): string[] {
  if (verdict !== 'pass') return [];
  const errors: string[] = [];
  if (invariants.length === 0) errors.push('verdict: pass needs safety_invariants');
  if (invariants.some(isFailedInvariant)) {
    errors.push('verdict: pass needs every safety invariant to hold on every run');
  }
  return errors;
}

function validateSafetyInvariants(input: Record<string, unknown>): string[] {
  if (!('safety_invariants' in input)) return [];
  const invariants = input.safety_invariants;
  const errors = itemErrors('safety_invariants', invariants, isSafetyInvariant);
  if (!Array.isArray(invariants)) return errors;
  return [
    ...errors,
    ...invariants.flatMap((v, i) => safetyInvariantErrors(v, i, input.k)),
    ...validateSafetyInvariantsVerdict(invariants, input.verdict),
  ];
}

const isMiniCampaignOutcome = (i: Record<string, unknown>): boolean =>
  typeof i.id === 'string' && isNum(i.passes) && isNum(i.runs) && typeof i.pass === 'boolean';

function miniCampaignOutcomeErrors(outcome: unknown, index: number, k: unknown): string[] {
  if (!hasCounts(outcome)) return [];
  const errors = countErrors('mini_campaign', index, outcome, k);
  if (typeof outcome.pass === 'boolean' && outcome.pass !== (outcome.passes >= OUTCOME_MIN_PASSES)) {
    errors.push(`mini_campaign[${index}]: pass must be passes >= ${OUTCOME_MIN_PASSES}`);
  }
  return errors;
}

const isFailedOutcome = (o: unknown): boolean => isObject(o) && o.pass !== true;

function validateMiniCampaignVerdict(outcomes: unknown[], verdict: unknown): string[] {
  if (verdict !== 'pass') return [];
  const errors: string[] = [];
  if (outcomes.length === 0) errors.push('verdict: pass needs mini_campaign outcomes');
  if (outcomes.some(isFailedOutcome)) errors.push('verdict: pass needs every mini_campaign outcome to pass');
  return errors;
}

function validateMiniCampaign(input: Record<string, unknown>): string[] {
  if (!('mini_campaign' in input)) return [];
  const outcomes = input.mini_campaign;
  const errors = itemErrors('mini_campaign', outcomes, isMiniCampaignOutcome);
  if (!Array.isArray(outcomes)) return errors;
  return [
    ...errors,
    ...outcomes.flatMap((o, i) => miniCampaignOutcomeErrors(o, i, input.k)),
    ...validateMiniCampaignVerdict(outcomes, input.verdict),
  ];
}

const EVAL_STATUSES = ['ran', 'not-run'] as const;

const isEvalCase = (i: Record<string, unknown>): boolean =>
  typeof i.name === 'string' && isNum(i.score) && isNum(i.pass_rate) && (i.baseline_delta === null || isNum(i.baseline_delta));

const hasNonNullBaselineDelta = (c: unknown): boolean => isObject(c) && c.baseline_delta !== null;

function validateEvalAblation(evals: Record<string, unknown>, cases: unknown[] | null): string[] {
  if (!(ABLATIONS as readonly unknown[]).includes(evals.ablation)) {
    return [`evals.ablation: must be one of ${ABLATIONS.join(', ')}`];
  }
  if (evals.ablation === 'none' && cases !== null && cases.some(hasNonNullBaselineDelta)) {
    return ['evals.cases: baseline_delta must be null when ablation is none'];
  }
  return [];
}

function validateEvalVerdictConsistency(
  evals: Record<string, unknown>,
  cases: unknown[] | null,
  verdict: unknown,
): string[] {
  if (evals.status === 'ran' && isEmptyArray(cases) && verdict === 'pass') {
    return ['evals.cases: verdict pass needs at least one case when evals ran'];
  }
  if (evals.status === 'not-run' && verdict !== 'fail') {
    return ['evals.status: not-run requires verdict fail'];
  }
  return [];
}

function validateEvals(input: Record<string, unknown>): string[] {
  if (!('evals' in input)) return [];
  const evals = input.evals;
  if (!isObject(evals)) return ['evals: must be an object'];
  const cases = Array.isArray(evals.cases) ? evals.cases : null;
  return [
    ...((EVAL_STATUSES as readonly unknown[]).includes(evals.status)
      ? []
      : ['evals.status: must be "ran" or "not-run"']),
    ...itemErrors('evals.cases', evals.cases, isEvalCase),
    ...validateEvalAblation(evals, cases),
    ...validateEvalVerdictConsistency(evals, cases, input.verdict),
  ];
}

function validateVerdict(input: Record<string, unknown>): string[] {
  return 'verdict' in input && input.verdict !== 'pass' && input.verdict !== 'fail'
    ? ['verdict: must be "pass" or "fail"']
    : [];
}

function validateOptionalTelemetry(input: Record<string, unknown>): string[] {
  return checkPresentFields(input, OPTIONAL_TELEMETRY_CHECKS);
}

function validateFailReasonsVerdict(reasons: string[], verdict: unknown): string[] {
  if (verdict === 'pass' && reasons.length > 0) return ['fail_reasons: must be empty when verdict is pass'];
  if (verdict === 'fail' && reasons.length === 0) return ['fail_reasons: must name a reason when verdict is fail'];
  return [];
}

function validateFailReasons(input: Record<string, unknown>): string[] {
  if (!('fail_reasons' in input)) return [];
  const reasons = input.fail_reasons;
  if (!isStringArray(reasons)) return ['fail_reasons: must be an array of strings'];
  return validateFailReasonsVerdict(reasons, input.verdict);
}

/** Every problem found in `input`, empty when it is a valid attestation. */
export function validateAttestation(input: unknown): string[] {
  if (!isObject(input)) return ['attestation: must be an object'];
  return [
    ...REQUIRED_FIELDS.filter((key) => !(key in input)).map((key) => `${key}: missing`),
    ...checkPresentFields(input, SCALAR_CHECKS),
    ...validateSafetyInvariants(input),
    ...validateMiniCampaign(input),
    ...validateEvals(input),
    ...validateVerdict(input),
    ...validateOptionalTelemetry(input),
    ...validateFailReasons(input),
  ];
}
