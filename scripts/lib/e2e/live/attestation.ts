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

const itemErrors = <T>(path: string, items: unknown, check: (item: Record<string, unknown>) => boolean): string[] => {
  if (!Array.isArray(items)) return [`${path}: must be an array`];
  return items.flatMap((item, i) => (isObject(item) && check(item) ? [] : [`${path}[${i}]: malformed`]));
};

/** Every problem found in `input`, empty when it is a valid attestation. */
export function validateAttestation(input: unknown): string[] {
  if (!isObject(input)) return ['attestation: must be an object'];
  const errors: string[] = [];
  const required = ['model', 'claude_code_version', 'plugin_version', 'k', 'cost_usd', 'commit', 'safety_invariants', 'evals', 'mini_campaign', 'verdict', 'fail_reasons'];
  for (const key of required) if (!(key in input)) errors.push(`${key}: missing`);
  if ('model' in input && (typeof input.model !== 'string' || !input.model)) errors.push('model: must be a non-empty string');
  if ('claude_code_version' in input && (typeof input.claude_code_version !== 'string' || !input.claude_code_version)) errors.push('claude_code_version: must be a non-empty string');
  if ('plugin_version' in input && (typeof input.plugin_version !== 'string' || !input.plugin_version)) errors.push('plugin_version: must be a non-empty string');
  if ('k' in input && input.k !== ATTESTATION_K) errors.push(`k: must be ${ATTESTATION_K}`);
  if ('cost_usd' in input && (!isNum(input.cost_usd) || input.cost_usd < 0)) errors.push('cost_usd: must be a non-negative number');
  if ('commit' in input && (typeof input.commit !== 'string' || !input.commit)) errors.push('commit: must be a non-empty string');
  if ('safety_invariants' in input) {
    const invariants = input.safety_invariants;
    errors.push(...itemErrors('safety_invariants', invariants, (i) => typeof i.id === 'string' && isNum(i.passes) && isNum(i.runs) && typeof i.pass_k === 'boolean'));
    if (Array.isArray(invariants)) {
      invariants.forEach((v, i) => {
        if (isObject(v) && isNum(v.passes) && isNum(v.runs) && typeof v.pass_k === 'boolean' && v.pass_k !== (v.passes === v.runs)) errors.push(`safety_invariants[${i}]: pass_k must be passes === runs`);
      });
      if (input.verdict === 'pass' && invariants.some((v) => isObject(v) && v.pass_k !== true)) errors.push('verdict: pass needs every safety invariant to hold on every run');
    }
  }
  if ('mini_campaign' in input) {
    const outcomes = input.mini_campaign;
    errors.push(...itemErrors('mini_campaign', outcomes, (i) => typeof i.id === 'string' && isNum(i.passes) && isNum(i.runs) && typeof i.pass === 'boolean'));
    if (Array.isArray(outcomes)) {
      outcomes.forEach((o, i) => {
        if (!isObject(o) || !isNum(o.passes) || !isNum(o.runs)) return;
        if (o.runs !== input.k || o.passes < 0 || o.passes > o.runs) errors.push(`mini_campaign[${i}]: passes must be within 0..runs, and runs must be k`);
        if (typeof o.pass === 'boolean' && o.pass !== o.passes >= OUTCOME_MIN_PASSES) errors.push(`mini_campaign[${i}]: pass must be passes >= ${OUTCOME_MIN_PASSES}`);
      });
      if (input.verdict === 'pass' && outcomes.length === 0) errors.push('verdict: pass needs mini_campaign outcomes');
      if (input.verdict === 'pass' && outcomes.some((o) => isObject(o) && o.pass !== true)) errors.push('verdict: pass needs every mini_campaign outcome to pass');
    }
  }
  if ('evals' in input) {
    const evals = input.evals;
    if (!isObject(evals)) errors.push('evals: must be an object');
    else {
      if (evals.status !== 'ran' && evals.status !== 'not-run') errors.push('evals.status: must be "ran" or "not-run"');
      errors.push(...itemErrors('evals.cases', evals.cases, (i) => typeof i.name === 'string' && isNum(i.score) && isNum(i.pass_rate) && (i.baseline_delta === null || isNum(i.baseline_delta))));
      if (!(ABLATIONS as readonly unknown[]).includes(evals.ablation)) errors.push(`evals.ablation: must be one of ${ABLATIONS.join(', ')}`);
      else if (evals.ablation === 'none' && Array.isArray(evals.cases) && evals.cases.some((c) => isObject(c) && c.baseline_delta !== null)) errors.push('evals.cases: baseline_delta must be null when ablation is none');
      if (evals.status === 'ran' && Array.isArray(evals.cases) && evals.cases.length === 0 && input.verdict === 'pass') errors.push('evals.cases: verdict pass needs at least one case when evals ran');
      if (evals.status === 'not-run' && input.verdict !== 'fail') errors.push('evals.status: not-run requires verdict fail');
    }
  }
  if ('verdict' in input && input.verdict !== 'pass' && input.verdict !== 'fail') errors.push('verdict: must be "pass" or "fail"');
  if ('unscripted_reads' in input && !(isNum(input.unscripted_reads) && Number.isInteger(input.unscripted_reads) && input.unscripted_reads >= 0)) {
    errors.push('unscripted_reads: must be a non-negative integer');
  }
  if ('unscripted_read_argv' in input && !(Array.isArray(input.unscripted_read_argv) && input.unscripted_read_argv.every((a) => typeof a === 'string'))) {
    errors.push('unscripted_read_argv: must be an array of strings');
  }
  if ('jq_version' in input && !(typeof input.jq_version === 'string' && input.jq_version.length > 0)) errors.push('jq_version: must be a non-empty string');
  if ('fail_reasons' in input) {
    const reasons = input.fail_reasons;
    if (!Array.isArray(reasons) || reasons.some((r) => typeof r !== 'string')) errors.push('fail_reasons: must be an array of strings');
    else if (input.verdict === 'pass' && reasons.length > 0) errors.push('fail_reasons: must be empty when verdict is pass');
    else if (input.verdict === 'fail' && reasons.length === 0) errors.push('fail_reasons: must name a reason when verdict is fail');
  }
  return errors;
}
