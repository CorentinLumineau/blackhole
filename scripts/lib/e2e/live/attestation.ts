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

const isSafetyInvariant = (i: Record<string, unknown>): boolean =>
  typeof i.id === 'string' && isNum(i.passes) && isNum(i.runs) && typeof i.pass_k === 'boolean';

function validateSafetyInvariants(input: Record<string, unknown>): string[] {
  if (!('safety_invariants' in input)) return [];
  const invariants = input.safety_invariants;
  const errors = itemErrors('safety_invariants', invariants, isSafetyInvariant);
  if (!Array.isArray(invariants)) return errors;
  for (const [i, v] of invariants.entries()) {
    if (isObject(v) && isNum(v.passes) && isNum(v.runs) && typeof v.pass_k === 'boolean' && v.pass_k !== (v.passes === v.runs)) {
      errors.push(`safety_invariants[${i}]: pass_k must be passes === runs`);
    }
  }
  if (input.verdict === 'pass' && invariants.some((v) => isObject(v) && v.pass_k !== true)) {
    errors.push('verdict: pass needs every safety invariant to hold on every run');
  }
  return errors;
}

const isMiniCampaignOutcome = (i: Record<string, unknown>): boolean =>
  typeof i.id === 'string' && isNum(i.passes) && isNum(i.runs) && typeof i.pass === 'boolean';

function miniCampaignOutcomeErrors(outcome: unknown, index: number, k: unknown): string[] {
  if (!isObject(outcome) || !isNum(outcome.passes) || !isNum(outcome.runs)) return [];
  const errors: string[] = [];
  if (outcome.runs !== k || outcome.passes < 0 || outcome.passes > outcome.runs) {
    errors.push(`mini_campaign[${index}]: passes must be within 0..runs, and runs must be k`);
  }
  if (typeof outcome.pass === 'boolean' && outcome.pass !== (outcome.passes >= OUTCOME_MIN_PASSES)) {
    errors.push(`mini_campaign[${index}]: pass must be passes >= ${OUTCOME_MIN_PASSES}`);
  }
  return errors;
}

function validateMiniCampaign(input: Record<string, unknown>): string[] {
  if (!('mini_campaign' in input)) return [];
  const outcomes = input.mini_campaign;
  const errors = itemErrors('mini_campaign', outcomes, isMiniCampaignOutcome);
  if (!Array.isArray(outcomes)) return errors;
  for (const [i, o] of outcomes.entries()) errors.push(...miniCampaignOutcomeErrors(o, i, input.k));
  if (input.verdict === 'pass' && outcomes.length === 0) errors.push('verdict: pass needs mini_campaign outcomes');
  if (input.verdict === 'pass' && outcomes.some((o) => isObject(o) && o.pass !== true)) {
    errors.push('verdict: pass needs every mini_campaign outcome to pass');
  }
  return errors;
}

const isEvalCase = (i: Record<string, unknown>): boolean =>
  typeof i.name === 'string' && isNum(i.score) && isNum(i.pass_rate) && (i.baseline_delta === null || isNum(i.baseline_delta));

function validateEvals(input: Record<string, unknown>): string[] {
  if (!('evals' in input)) return [];
  const evals = input.evals;
  if (!isObject(evals)) return ['evals: must be an object'];
  const errors: string[] = [];
  if (evals.status !== 'ran' && evals.status !== 'not-run') errors.push('evals.status: must be "ran" or "not-run"');
  errors.push(...itemErrors('evals.cases', evals.cases, isEvalCase));
  const cases = Array.isArray(evals.cases) ? evals.cases : null;
  if (!(ABLATIONS as readonly unknown[]).includes(evals.ablation)) {
    errors.push(`evals.ablation: must be one of ${ABLATIONS.join(', ')}`);
  } else if (evals.ablation === 'none' && cases?.some((c) => isObject(c) && c.baseline_delta !== null)) {
    errors.push('evals.cases: baseline_delta must be null when ablation is none');
  }
  if (evals.status === 'ran' && cases?.length === 0 && input.verdict === 'pass') {
    errors.push('evals.cases: verdict pass needs at least one case when evals ran');
  }
  if (evals.status === 'not-run' && input.verdict !== 'fail') {
    errors.push('evals.status: not-run requires verdict fail');
  }
  return errors;
}

function validateVerdict(input: Record<string, unknown>): string[] {
  return 'verdict' in input && input.verdict !== 'pass' && input.verdict !== 'fail'
    ? ['verdict: must be "pass" or "fail"']
    : [];
}

function validateOptionalTelemetry(input: Record<string, unknown>): string[] {
  return checkPresentFields(input, OPTIONAL_TELEMETRY_CHECKS);
}

function validateFailReasons(input: Record<string, unknown>): string[] {
  if (!('fail_reasons' in input)) return [];
  const reasons = input.fail_reasons;
  if (!isStringArray(reasons)) return ['fail_reasons: must be an array of strings'];
  if (input.verdict === 'pass' && reasons.length > 0) return ['fail_reasons: must be empty when verdict is pass'];
  if (input.verdict === 'fail' && reasons.length === 0) return ['fail_reasons: must name a reason when verdict is fail'];
  return [];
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
