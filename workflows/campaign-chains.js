export const meta = {
  name: 'campaign-chains',
  description: 'Rolling-wave campaign chains: decide routes, then gate, claim, implement and review one wave',
  whenToUse: 'Pattern C fan-out for one dependency wave; the orchestrator records routes serially between the two modes',
  phases: [
    { title: 'Decide', detail: 'route, investigate and plan each issue; return routes for the orchestrator to record' },
    { title: 'Resource', detail: 'host memory floor check before any spawn' },
    { title: 'Dispatch', detail: 'gate, claim, implement and review each recorded issue' },
  ],
}

// Invoked with args {mode: 'decide' | 'dispatch', campaignDir, pluginRoot, agentPrefix?, issues: [{issue, route, depends_on?}]}.
// `agentPrefix` (default 'blackhole:') namespaces the campaign roles: a plugin install registers them as
// `blackhole:router`, `blackhole:investigator` and so on. `general-purpose` is built in and never prefixed.
// `decide` outcomes carry `route` (the flags) and, when the router ran, `router` (its whole return, the
// file scripts/record-route.ts --route-file takes).
// `issues` is one wave as computeWaves cut it: this script never re-sorts it and never slices it, and it
// writes no campaign state. The only forge write is the claim label.

const ROUTE_FLAGS_INVESTIGATE = ['needs_research', 'needs_investigation', 'needs_analysis']
// Each investigate flag names the investigator sub-mode its contract requires.
const SUB_MODE_BY_FLAG = { needs_research: 'research', needs_investigation: 'investigate', needs_analysis: 'analyze' }
const DEFAULT_AGENT_PREFIX = 'blackhole:'
const ROUTE_FLAGS_DESIGN = ['needs_design', 'needs_brainstorm']
const ROUTE_FLAGS_PARK = ['needs_clarification', 'needs_split']

const OBJECT = { type: 'object' }
const STATUS_ENUM = ['complete', 'blocked', 'partial']
// The router's whole return: scripts/record-route.ts validates all four fields, so the outcome must carry them.
// `rationale` maxLength repeats ROUTER_RATIONALE_MAX_LENGTH (scripts/lib/worker-json/constants.ts, the SSOT): a parity test pins them.
const ROUTE_SCHEMA = {
  type: 'object',
  properties: { status: { type: 'string' }, route: OBJECT, trigger: { type: 'string' }, local_analyze: { type: ['object', 'null'] }, rationale: { type: 'string', maxLength: 500 } },
  required: ['status', 'route', 'trigger', 'local_analyze'],
}
const DONE_SCHEMA = { type: 'object', properties: { status: { type: 'string', enum: STATUS_ENUM } }, required: ['status'] }
const VERDICT_SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string' }, reasons: { type: 'array', items: { type: 'string' } } },
  required: ['verdict'],
}
// The gate result is a bare integer; a missing or non-integer value is a refusal (see passesGate).
const GATE_SCHEMA = { type: 'object', properties: { exit: { type: 'integer' } }, required: ['exit'] }
// The schemas are the structured-output contracts the harness enforces: a field they leave out is dropped
// from the agent return. Both carry the role's whole return (implementer-schemas.md, reviewer-schemas.md),
// loosely typed, so the outcome hands the orchestrator the same object a direct spawn would return.
const OBJECTS = { type: 'array', items: OBJECT }
const IMPL_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: STATUS_ENUM },
    pr_number: { type: 'integer' },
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

const flagged = (route, names) => names.some((name) => route[name] === true)

// A worker sometimes returns the whole return object as a JSON string in `status`; it reads as a
// failed worker although the work was done. Merge the parsed object over the result; any other
// A status that merely starts with an enum word ("complete: PR #12 opened") is cut to that word;
// any other string is left for the strict `=== 'complete'` comparison to refuse.
const unwrapStatus = (result) => {
  if (!result || typeof result.status !== 'string') return result
  try {
    const parsed = JSON.parse(result.status)
    if (parsed && typeof parsed === 'object' && typeof parsed.status === 'string') return { ...result, ...parsed }
  } catch {}
  const lead = /^(complete|blocked|partial)\b/.exec(result.status)
  return lead ? { ...result, status: lead[1] } : result
}

// The router sometimes puts its whole return ({status, route, trigger, local_analyze}) in `route`;
// classify would then read the flags on the wrapper and silently choose implement.
const unwrapRoute = (route) => (route && typeof route === 'object' && route.route && typeof route.route === 'object' ? route.route : route)

// Branch order: park flags, then investigation flags, then design flags, otherwise implement.
const classify = (route) => {
  if (!route || typeof route !== 'object') return 'park'
  if (flagged(route, ROUTE_FLAGS_PARK)) return 'park'
  if (flagged(route, ROUTE_FLAGS_INVESTIGATE)) return 'investigate'
  if (flagged(route, ROUTE_FLAGS_DESIGN)) return 'design-concept'
  return 'implement'
}

// Only an object whose `exit` is the integer 0 passes. null, a missing exit, a string, a fraction or
// any other integer is a refusal.
const passesGate = (gate) =>
  gate !== null && typeof gate === 'object' && Number.isInteger(gate.exit) && gate.exit === 0

const invalid = (reason) => ({ error: reason })

const failed = (it, reason) => ({ issue: it.issue, outcome: 'error', reason })

// A chain that threw or resolved to nothing is reported as an error outcome, never dropped.
const guarded = (chain) => async (it) => {
  try {
    return (await chain(it)) || failed(it, 'chain returned nothing')
  } catch (err) {
    return failed(it, err && err.message ? err.message : String(err))
  }
}

const validate = (input) => {
  if (!input || typeof input !== 'object') return 'args must be an object'
  if (input.mode !== 'decide' && input.mode !== 'dispatch') return 'mode must be decide or dispatch'
  if (typeof input.campaignDir !== 'string' || input.campaignDir === '') return 'campaignDir is required'
  if (typeof input.pluginRoot !== 'string' || input.pluginRoot === '') return 'pluginRoot is required'
  if (!Array.isArray(input.issues)) return 'issues must be an array'
  if (input.agentPrefix !== undefined && typeof input.agentPrefix !== 'string') return 'agentPrefix must be a string'
  const bad = input.issues.find((it) => !it || !Number.isInteger(it.issue) || it.issue < 1)
  if (bad !== undefined) return 'every issue needs a positive integer issue number'
  return null
}

const problem = validate(args)
if (problem) return invalid(problem)

const { mode, campaignDir, pluginRoot, issues } = args
const prefix = args.agentPrefix === undefined ? DEFAULT_AGENT_PREFIX : args.agentPrefix
const role = (name) => `${prefix}${name}`
const bun = (script) => `bun run --cwd ${pluginRoot} scripts/${script}`
const context = (it) => `issue #${it.issue}, campaign dir ${campaignDir}, plugin root ${pluginRoot}`
// The implementer works in a worktree, so it needs the main clone's paths to find the plan and staged manifest.
const stateDir = campaignDir.replace(/\/+$/, '')
const repoRoot = stateDir.replace(/\/\.blackhole$/, '')
const implementPaths = (it) =>
  `Repo root: ${repoRoot}. Plan file: ${stateDir}/plans/issue-${it.issue}.md. Staged manifest: ${stateDir}/staged/${it.issue}/manifest.json. ` +
  `Run the carry step with --staging-root ${repoRoot} from the worktree.`

const routeIssue = async (it) => {
  const got = await agent(
    `Route ${context(it)}. Follow the router role contract and return the complete route object.`,
    { agentType: role('router'), model: 'haiku', label: `route #${it.issue}`, phase: 'Decide', schema: ROUTE_SCHEMA },
  )
  if (!got) throw new Error('router returned nothing')
  const wrapped = unwrapRoute(got.route) !== got.route
  return { route: unwrapRoute(got.route), router: wrapped ? got.route : got }
}

// Returns a failed outcome, or null once the planner has staged the plan.
const planOne = async (it, route, source) => {
  const mode = route.plan_mode ? ` Plan mode: ${route.plan_mode}.` : ''
  const plan = unwrapStatus(await agent(
    `Write the plan for ${context(it)}${source}.${mode} Follow the planner role contract. The route is not recorded yet (the orchestrator runs record-route after you return), so skip the route-artifacts.ts --phase dispatch check; the orchestrator runs it once the route is recorded.`,
    { agentType: role('planner'), model: 'sonnet', label: `plan #${it.issue}`, phase: 'Decide', schema: DONE_SCHEMA },
  ))
  return plan && plan.status === 'complete' ? null : failed(it, `planner returned ${plan ? plan.status : 'nothing'}`)
}

// An issue that arrived with its route made no router call, so its outcome has no `router` key.
const withRouter = ({ router }) => (router === undefined ? {} : { router })

const planGateIssue = (it, route) =>
  agent(
    `Run \`${bun('plan-gate.ts')} --issue ${it.issue} --campaign-dir ${campaignDir} --ui ${route.ui === true} --security-review-required ${route.security_review_required === true}\` for issue #${it.issue}. ` +
      'Return its process exit code as the integer `exit`, exactly as the process reported it.',
    { agentType: 'general-purpose', model: 'haiku', label: `plan gate #${it.issue}`, phase: 'Decide', schema: GATE_SCHEMA },
  )

const decideOne = async (it) => {
  const routed = it.route ? { route: it.route } : await routeIssue(it)
  const { route } = routed
  const first = classify(route)
  if (first === 'park') return { issue: it.issue, outcome: 'park', route, ...withRouter(routed) }
  if (first === 'investigate') {
    for (const flag of ROUTE_FLAGS_INVESTIGATE.filter((name) => route[name] === true)) {
      const subMode = SUB_MODE_BY_FLAG[flag]
      const note = unwrapStatus(await agent(
        `Gather the evidence this route asks for, ${context(it)}. Sub-mode: ${subMode}. Follow the investigator role contract.`,
        { agentType: role('investigator'), model: 'haiku', label: `investigate #${it.issue} ${subMode}`, phase: 'Decide', schema: DONE_SCHEMA },
      ))
      if (!note || note.status !== 'complete') return failed(it, `investigator (${subMode}) returned ${note ? note.status : 'nothing'}`)
    }
    const failure = await planOne(it, route, ' from the investigator note')
    if (failure) return failure
    const rerouted = await routeIssue(it)
    return { issue: it.issue, outcome: 'investigate', route: rerouted.route, ...withRouter(rerouted) }
  }
  if (first === 'design-concept') {
    const staged = unwrapStatus(await agent(
      `Stage the design artifact for ${context(it)} with planner track design. Stage it only; the orchestrator parks the concept decision.`,
      { agentType: role('planner'), model: 'opus', label: `design #${it.issue}`, phase: 'Decide', schema: DONE_SCHEMA },
    ))
    if (!staged || staged.status !== 'complete') return failed(it, `planner (design) returned ${staged ? staged.status : 'nothing'}`)
    return { issue: it.issue, outcome: 'design-concept', route, ...withRouter(routed) }
  }
  const failure = await planOne(it, route, '')
  if (failure) return failure
  // The planner can report complete while skipping the UI or threat gate; plan-gate.ts reads the plan itself.
  if (route.ui === true || route.security_review_required === true) {
    const gate = await planGateIssue(it, route)
    if (!passesGate(gate)) {
      const gateExit = gate && Number.isInteger(gate.exit) ? gate.exit : undefined
      return { issue: it.issue, outcome: 'park', route, gate_exit: gateExit, ...withRouter(routed) }
    }
  }
  return { issue: it.issue, outcome: 'implement', route, ...withRouter(routed) }
}

const gateIssue = (it) =>
  agent(
    `Run \`${bun('route-artifacts.ts')} --issue ${it.issue} --campaign-dir ${campaignDir} --phase dispatch\` for issue #${it.issue}. ` +
      'Return its process exit code as the integer `exit`, exactly as the process reported it.',
    { agentType: 'general-purpose', model: 'haiku', label: `gate #${it.issue}`, phase: 'Dispatch', schema: GATE_SCHEMA },
  )

const dispatchOne = async (it) => {
  const route = it.route
  const branch = classify(route)
  if (branch === 'park') return { issue: it.issue, outcome: 'park', route }
  // A recorded route keeps its investigate flag after decide ran the investigation, so the flag
  // alone never means "still pending": the V-AUTO-03 gate refuses one whose artifact is missing.
  const gate = await gateIssue(it)
  const gateExit = gate && Number.isInteger(gate.exit) ? gate.exit : undefined
  if (!passesGate(gate)) {
    const refused = flagged(route, ROUTE_FLAGS_DESIGN) ? 'design-concept' : 'park'
    return { issue: it.issue, outcome: refused, route, gate_exit: gateExit }
  }
  await agent(
    `Run \`${bun('claim-labels.ts')} --issue ${it.issue} --campaign-dir ${campaignDir}\`. A failed label add is a warning.`,
    { agentType: 'general-purpose', model: 'haiku', label: `claim #${it.issue}`, phase: 'Dispatch', schema: DONE_SCHEMA },
  )
  const done = unwrapStatus(await agent(
    `Implement ${context(it)} in its own worktree and open the pull request. ${implementPaths(it)} Follow the implementer role contract.`,
    { agentType: role('implementer'), model: 'sonnet', label: `implement #${it.issue}`, phase: 'Dispatch', schema: IMPL_SCHEMA },
  ))
  if (!done || done.status !== 'complete' || !Number.isInteger(done.pr_number)) {
    return { issue: it.issue, outcome: 'park', route, gate_exit: 0 }
  }
  const review = await agent(
    `Review pull request #${done.pr_number} for ${context(it)}. Follow the reviewer role contract and return the shape in reviewer-schemas.md § Reviewer (\`status\`, \`findings\`, never \`verdict\`). Read every on-demand audit module from reviewer.md § On-demand audit modules whose \`Load when\` holds for the diff, and list each one's file name in \`loaded_modules\`.`,
    { agentType: role('reviewer'), model: 'sonnet', label: `review #${it.issue}`, phase: 'Dispatch', schema: REVIEW_SCHEMA },
  )
  return { issue: it.issue, outcome: 'implement', route, gate_exit: 0, pr_number: done.pr_number, review, implementer: done }
}

if (mode === 'decide') {
  phase('Decide')
  const outcomes = await pipeline(issues, guarded(decideOne))
  return { mode, outcomes: outcomes }
}

phase('Resource')
const host = await agent(
  `Run \`${bun('resource-gate.ts')} --requested ${issues.length} --config ${campaignDir}/config.json\` and return its verdict and reasons.`,
  { agentType: 'general-purpose', model: 'haiku', label: 'resource gate', phase: 'Resource', schema: VERDICT_SCHEMA },
)
if (host === null || host.verdict === 'defer') {
  const reasons = host === null ? ['resource gate returned nothing'] : host.reasons || []
  log(`memory floor: waiting, nothing spawned (${reasons.join('; ')})`)
  return { mode, outcomes: [], waiting: { reason: reasons.join('; ') } }
}

phase('Dispatch')
const outcomes = await pipeline(issues, guarded(dispatchOne))
return { mode, outcomes: outcomes }
