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

// Invoked with args {mode: 'decide' | 'dispatch', campaignDir, pluginRoot, issues: [{issue, route, depends_on?}]}.
// `issues` is one wave as computeWaves cut it: this script never re-sorts it and never slices it, and it
// writes no campaign state. The only forge write is the claim label.

const ROUTE_FLAGS_INVESTIGATE = ['needs_research', 'needs_investigation', 'needs_analysis']
const ROUTE_FLAGS_DESIGN = ['needs_design', 'needs_brainstorm']
const ROUTE_FLAGS_PARK = ['needs_clarification', 'needs_split']

const OBJECT = { type: 'object' }
const ROUTE_SCHEMA = { type: 'object', properties: { route: OBJECT }, required: ['route'] }
const DONE_SCHEMA = { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] }
const VERDICT_SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string' }, reasons: { type: 'array', items: { type: 'string' } } },
  required: ['verdict'],
}
// The gate result is a bare integer; a missing or non-integer value is a refusal (see passesGate).
const GATE_SCHEMA = { type: 'object', properties: { exit: { type: 'integer' } }, required: ['exit'] }
const IMPL_SCHEMA = {
  type: 'object',
  properties: { status: { type: 'string' }, pr_number: { type: 'integer' } },
  required: ['status'],
}
// `findings` is passed through untouched so the orchestrator can feed review-aggregate.ts and the ledger.
const REVIEW_SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string' }, findings: { type: 'array', items: { type: 'object' } } },
  required: ['verdict'],
}

const flagged = (route, names) => names.some((name) => route[name] === true)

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

// A chain that threw resolves to null; report it instead of dropping it silently.
const settled = (results, wave) => {
  const kept = results.filter(Boolean)
  if (kept.length < wave.length) log(`${wave.length - kept.length} chain(s) returned nothing and are absent from outcomes`)
  return kept
}

const validate = (input) => {
  if (!input || typeof input !== 'object') return 'args must be an object'
  if (input.mode !== 'decide' && input.mode !== 'dispatch') return 'mode must be decide or dispatch'
  if (typeof input.campaignDir !== 'string' || input.campaignDir === '') return 'campaignDir is required'
  if (typeof input.pluginRoot !== 'string' || input.pluginRoot === '') return 'pluginRoot is required'
  if (!Array.isArray(input.issues)) return 'issues must be an array'
  const bad = input.issues.find((it) => !it || !Number.isInteger(it.issue) || it.issue < 1)
  if (bad !== undefined) return 'every issue needs a positive integer issue number'
  return null
}

const problem = validate(args)
if (problem) return invalid(problem)

const { mode, campaignDir, pluginRoot, issues } = args
const bun = (script) => `bun run --cwd ${pluginRoot} scripts/${script}`
const context = (it) => `issue #${it.issue}, campaign dir ${campaignDir}, plugin root ${pluginRoot}`

const routeIssue = async (it) => {
  const got = await agent(
    `Route ${context(it)}. Follow the router role contract and return the complete route object.`,
    { agentType: 'router', model: 'haiku', label: `route #${it.issue}`, phase: 'Decide', schema: ROUTE_SCHEMA },
  )
  return got ? got.route : null
}

const decideOne = async (it) => {
  const route = it.route || (await routeIssue(it))
  const first = classify(route)
  if (first === 'park') return { issue: it.issue, outcome: 'park', route }
  if (first === 'investigate') {
    await agent(
      `Gather the evidence this route asks for, ${context(it)}. Follow the investigator role contract.`,
      { agentType: 'investigator', model: 'haiku', label: `investigate #${it.issue}`, phase: 'Decide', schema: DONE_SCHEMA },
    )
    await agent(
      `Write the plan for ${context(it)} from the investigator note. Follow the planner role contract.`,
      { agentType: 'planner', model: 'sonnet', label: `plan #${it.issue}`, phase: 'Decide', schema: DONE_SCHEMA },
    )
    return { issue: it.issue, outcome: 'investigate', route: await routeIssue(it) }
  }
  if (first === 'design-concept') {
    await agent(
      `Stage the design artifact for ${context(it)} with planner track design. Stage it only; the orchestrator parks the concept decision.`,
      { agentType: 'planner', model: 'opus', label: `design #${it.issue}`, phase: 'Decide', schema: DONE_SCHEMA },
    )
    return { issue: it.issue, outcome: 'design-concept', route }
  }
  return { issue: it.issue, outcome: 'implement', route }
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
  if (branch === 'investigate') return { issue: it.issue, outcome: 'investigate', route }
  const gate = await gateIssue(it)
  const gateExit = gate && Number.isInteger(gate.exit) ? gate.exit : undefined
  if (!passesGate(gate)) {
    const refused = branch === 'design-concept' ? 'design-concept' : 'park'
    return { issue: it.issue, outcome: refused, route, gate_exit: gateExit }
  }
  await agent(
    `Run \`${bun('claim-labels.ts')} --issue ${it.issue} --campaign-dir ${campaignDir}\`. A failed label add is a warning.`,
    { agentType: 'general-purpose', model: 'haiku', label: `claim #${it.issue}`, phase: 'Dispatch', schema: DONE_SCHEMA },
  )
  const done = await agent(
    `Implement ${context(it)} in its own worktree and open the pull request. Follow the implementer role contract.`,
    { agentType: 'implementer', model: 'sonnet', label: `implement #${it.issue}`, phase: 'Dispatch', schema: IMPL_SCHEMA },
  )
  if (!done || done.status !== 'complete' || !Number.isInteger(done.pr_number)) {
    return { issue: it.issue, outcome: 'park', route, gate_exit: 0 }
  }
  const review = await agent(
    `Review pull request #${done.pr_number} for ${context(it)}. Follow the reviewer role contract.`,
    { agentType: 'reviewer', model: 'sonnet', label: `review #${it.issue}`, phase: 'Dispatch', schema: REVIEW_SCHEMA },
  )
  return { issue: it.issue, outcome: 'implement', route, gate_exit: 0, pr_number: done.pr_number, review }
}

if (mode === 'decide') {
  phase('Decide')
  const outcomes = await pipeline(issues, (it) => decideOne(it))
  return { mode, outcomes: settled(outcomes, issues) }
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
const outcomes = await pipeline(issues, (it) => dispatchOne(it))
return { mode, outcomes: settled(outcomes, issues) }
