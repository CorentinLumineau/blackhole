const OBJECT = { type: 'object' }
const STATUS_ENUM = ['complete', 'blocked', 'partial']
// The router's whole return: scripts/record-route.ts validates all four fields, so the outcome must carry them.
// A router that could not route returns `status: error`, `route: null` and its `error` text (worker-schemas.md § Router).
// The `status` enum and the `rationale` maxLength repeat ROUTE_STATUSES and ROUTER_RATIONALE_MAX_LENGTH (scripts/lib/worker-json/constants.ts, the SSOT): parity tests pin them.
const ROUTE_SCHEMA = {
  type: 'object',
  properties: { status: { type: 'string', enum: ['routed', 'error', 'partial'] }, error: { type: 'string' }, route: { type: ['object', 'null'] }, trigger: { type: 'string' }, local_analyze: { type: ['object', 'null'] }, rationale: { type: 'string', maxLength: 500 } },
  required: ['status', 'route', 'trigger', 'local_analyze'],
  if: { properties: { status: { const: 'error' } }, required: ['status'] },
  then: { required: ['error'], properties: { error: { type: 'string', pattern: '\\S' } } },
  else: { properties: { route: OBJECT } },
}
const DONE_SCHEMA = { type: 'object', properties: { status: { type: 'string', enum: STATUS_ENUM } }, required: ['status'] }
// Planner return: `status: blocked` requires a non-empty `failing_checks` (worker-schemas.md § Planner)
// so a bare `{status: "blocked"}` fails StructuredOutput validation and makes the agent retry with a reason.
const PLANNER_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: STATUS_ENUM },
    failing_checks: { type: 'array', items: { type: 'string', minLength: 1 } },
  },
  required: ['status'],
  if: { properties: { status: { const: 'blocked' } }, required: ['status'] },
  then: {
    required: ['failing_checks'],
    properties: {
      failing_checks: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 },
    },
  },
}
const TEXT = { type: 'string', pattern: '\\S' }
// The tracks whose plan the owner can veto through its posted reformulation (scripts/lib/reformulation-surface.ts, the SSOT: a parity test pins them).
const REFORMULATION_TRACKS = ['quick', 'standard']
// A plan's return also names its track: only a standard or a group plan gets the plan critic. A complete one holds what
// validatePlanner (scripts/lib/worker-json/validators/planner.ts) asks of a ready return. The conditions nest in `then` and `else`,
// because a tool schema takes no `allOf` at its top level.
const RULINGS_PAIRED = { if: { required: ['rulings_checked_at'] }, then: { required: ['ruling_conflicts'] } }
const PLAN_SCHEMA = {
  ...PLANNER_SCHEMA,
  properties: {
    ...PLANNER_SCHEMA.properties,
    track: { type: 'string', enum: ['quick', 'standard', 'skip', 'design', 'brainstorm'] },
    plan_path: { type: 'string' },
    clarification_markers: { type: 'number' },
    reformulation: { type: 'object', properties: { understood: TEXT, assumed: TEXT, if_wrong: TEXT }, required: ['understood', 'assumed', 'if_wrong'] },
    rulings_checked_at: { type: 'number' },
    ruling_conflicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ruling_id: { type: 'string', pattern: '^R-\\d{3}$' }, summary: TEXT, suggested_disposition: { type: 'string', enum: ['close', 'amend', 'proceed'] } },
        required: ['ruling_id', 'summary', 'suggested_disposition'],
      },
    },
  },
  required: ['status', 'track'],
  then: { ...PLANNER_SCHEMA.then, ...RULINGS_PAIRED },
  else: {
    if: { properties: { status: { const: 'complete' } } },
    then: {
      required: ['plan_path', 'clarification_markers'],
      allOf: [
        { if: { properties: { track: { enum: REFORMULATION_TRACKS } } }, then: { required: ['reformulation'] } },
        RULINGS_PAIRED,
      ],
    },
  },
}
const DUE_SCHEMA = { type: 'object', properties: { exit: { type: 'integer' }, due: { type: 'boolean' }, reason: { type: 'string' } }, required: ['exit'] }
// The plan critic's return (worker-schemas.md § Plan Critic). The enums repeat PLAN_CRITIC_LENSES / PLAN_CRITIC_SEVERITIES (a parity test pins them).
const PLAN_CRITIC_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          lens: { type: 'string', enum: ['comprehension', 'implementation-readiness', 'reuse'] },
          severity: { type: 'string', enum: ['blocker', 'major', 'nit'] },
          plan_section: { type: 'string', pattern: '\\S' },
          evidence: { type: 'string', pattern: '\\S' },
          note: { type: 'string', pattern: '\\S' },
        },
        required: ['lens', 'severity', 'plan_section', 'evidence', 'note'],
      },
    },
    not_read: { type: 'string' },
  },
  required: ['findings'],
}
// One blind design critic's return (worker-schemas.md § Design Track Critic), as strict as
// design-aggregate.ts `isCriticScore`: a looser schema lets a critic return a shape the aggregate
// refuses as malformed-input. The enums repeat DESIGN_FINDING_TAGS / DESIGN_FINDING_SEVERITIES (a parity test pins them).
const CRITIC_SCHEMA = {
  type: 'object',
  properties: {
    per_option_scores: { type: 'object', additionalProperties: { type: 'object', additionalProperties: { type: 'number' } } },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          option: { type: 'string' },
          tag: { type: 'string', enum: ['discriminating', 'domain-inherent'] },
          severity: { type: 'string', enum: ['CRITICAL', 'NOTABLE', 'MINOR'] },
          note: { type: 'string' },
        },
        required: ['option', 'tag', 'severity', 'note'],
      },
    },
    adr_citations: {
      type: 'array',
      items: {
        type: 'object',
        properties: { adr: { type: 'string' }, option: { type: 'string' }, amendment_acknowledged: { type: 'boolean' }, has_amendment: { type: 'boolean' } },
        required: ['adr', 'option', 'amendment_acknowledged'],
      },
    },
  },
  required: ['per_option_scores', 'findings'],
}
// The design-aggregate.ts verdict (DesignAggregateOutput); `detail` is set only for a malformed-input refusal.
const AGGREGATE_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['ready', 'blocked'] },
    winner: { type: ['string', 'null'] },
    reasons: { type: 'array', items: { type: 'string' } },
    scorer_results: { type: 'array' },
    detail: { type: 'string' },
  },
  required: ['status', 'reasons'],
}
const VERDICT_SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string' }, reasons: { type: 'array', items: { type: 'string' } } },
  required: ['verdict'],
}
// The gate result is a bare integer; a missing or non-integer value is a refusal (see passesGate).
const GATE_SCHEMA = { type: 'object', properties: { exit: { type: 'integer' } }, required: ['exit'] }
// The audit-context.ts --required-modules return: on-demand reviewer audit modules whose trigger holds for the PR diff.
const AUDIT_MODULES_SCHEMA = {
  type: 'object',
  properties: { required_modules: { type: 'array', items: { type: 'string' } } },
  required: ['required_modules'],
}
// The schemas are the structured-output contracts the harness enforces: a field they leave out is dropped
// from the agent return. Both carry the role's whole return (implementer-schemas.md, reviewer-schemas.md),
// loosely typed, so the outcome hands the orchestrator the same object a direct spawn would return.
const OBJECTS = { type: 'array', items: OBJECT }
const IMPL_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: STATUS_ENUM },
    pr_number: { type: 'integer', minimum: 1 },
    branch: { type: 'string' },
    tests_passed: { type: 'boolean' },
    touch_paths_honored: { type: 'boolean' },
    execution_mode: { type: 'string' },
    task_type: { type: 'string' },
    escalation_trigger: { type: 'string' },
    blocked_step: { type: 'string' },
    evidence: OBJECT,
    new_findings: OBJECTS,
    filed_issues: { type: 'array' },
    decision_records: OBJECTS,
    sprint_contract_status: { type: 'string' },
    ac_results: OBJECTS,
    visual_evidence: OBJECTS,
    companion_repairs: OBJECTS,
    conflict_hunks: OBJECTS,
  },
  required: ['status'],
}
// The reviewer's whole return: scripts/review-aggregate.ts --reviewer-file takes it as is.
const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['complete', 'error'] },
    findings: OBJECTS,
    error: { type: 'string' },
    recheck: OBJECTS,
    verification: OBJECTS,
    verification_legs: OBJECTS,
    criteria: OBJECTS,
    loaded_modules: { type: 'array', items: { type: 'string' } },
  },
  required: ['status', 'findings'],
}
