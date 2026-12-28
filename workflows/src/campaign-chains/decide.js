// Gathers the evidence of every investigate flag, each once, and re-routes on it: the later steps follow the new route, and a
// flag that a re-route raises is investigated too, because the dispatch gate refuses one without its note.
const investigated = async (it, routed, done = []) => {
  const { route } = routed
  const due = classify(route) === 'park' ? [] : ROUTE_FLAGS_INVESTIGATE.filter((name) => route[name] === true && !done.includes(name))
  if (due.length === 0) return routed
  for (const flag of due) {
    const subMode = SUB_MODE_BY_FLAG[flag]
    const note = unwrapStatus(await agent(
      `Gather the evidence this route asks for, ${context(it)}. Sub-mode: ${subMode}. Follow the investigator role contract. ` +
        `If your note for this sub-mode exists and still answers the issue as it reads now, keep the note and its staged copy and return complete. ${INVESTIGATOR_UNRECORDED_ROUTE}`,
      { agentType: role('investigator'), model: 'haiku', label: `investigate #${it.issue} ${subMode}`, phase: 'Decide', schema: DONE_SCHEMA },
    ))
    if (!note || note.status !== 'complete') throw new Error(`investigator (${subMode}) returned ${note ? note.status : 'nothing'}`)
  }
  return investigated(it, await routeIssue(it, route), [...done, ...due])
}

const decideOne = async (it) => {
  const first = it.route ? { route: it.route } : await routeIssue(it)
  if (classify(first.route) !== 'park' && it.design_approved === true) {
    return planAndGate(it, first, 'implement', ` from the approved design note ${stateDir}/plans/issue-${it.issue}-design.md`)
  }
  const routed = await investigated(it, first)
  const { route } = routed
  const branch = classify(route)
  if (branch === 'park') return { issue: it.issue, outcome: 'park', route, ...withRouter(routed) }
  const source = routed === first ? '' : ` from the investigator notes (${investigatorNotes(it)}, those that exist)`
  if (branch === 'design-concept') return designOne(it, route, routed, source)
  return planAndGate(it, routed, routed === first ? 'implement' : 'investigate', source)
}

// The plan, its audits and the plan-time gates: `outcome` unless one of them stops it.
const planAndGate = async (it, routed, outcome, source) => {
  const { route } = routed
  const planned = await planOne(it, route, source)
  return afterPlan(it, planned, async () => {
    // The planner can report complete while skipping the UI or threat gate; plan-gate.ts reads the plan itself.
    if (route.ui === true || route.security_review_required === true) {
      const gate = await planGateIssue(it, route)
      if (gateUnrunnable(gate)) return gateUnrunnableError(it, gate)
      if (!passesGate(gate)) {
        const gateExit = gate && Number.isInteger(gate.exit) ? gate.exit : undefined
        return { issue: it.issue, outcome: 'park', route, gate_exit: gateExit, ...withRouter(routed) }
      }
    }
    // Last, so that a plan the owner lets proceed has passed every other check.
    const rulings = (planned.plan.ruling_conflicts || []).map((conflict) => conflict.ruling_id)
    if (rulings.length > 0) {
      return { issue: it.issue, outcome: 'park', route, reason: `the plan conflicts with owner rulings: ${rulings.join(', ')}`, ...withRouter(routed) }
    }
    return { issue: it.issue, outcome, route, ...withRouter(routed) }
  })
}
