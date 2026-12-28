/** The issues one entry plans and ships: every member of its milestone, or itself. */
const membersOf = (it) => (it.milestone ? it.milestone.members : [it.issue])

const nonEmpty = (v) => typeof v === 'string' && v !== ''

const argsProblem = (input) => {
  if (!input || typeof input !== 'object') return 'args must be an object'
  if (input.mode !== 'decide' && input.mode !== 'dispatch') return 'mode must be decide or dispatch'
  if (!nonEmpty(input.campaignDir)) return 'campaignDir is required'
  if (!nonEmpty(input.pluginRoot)) return 'pluginRoot is required'
  if (!Array.isArray(input.issues)) return 'issues must be an array'
  if (input.agentPrefix !== undefined && typeof input.agentPrefix !== 'string') return 'agentPrefix must be a string'
  return null
}

const issuesProblem = (entries) => {
  const bad = entries.find((it) => !it || !Number.isInteger(it.issue) || it.issue < 1)
  if (bad !== undefined) return 'every issue needs a positive integer issue number'
  if (!entries.every((it) => it.brief === undefined || nonEmpty(it.brief))) return 'brief must be a non-empty string'
  if (!entries.every((it) => it.design_approved === undefined || typeof it.design_approved === 'boolean')) return 'design_approved must be a boolean'
  return null
}

const wellFormedMilestone = ({ issue, milestone: m }) =>
  m && nonEmpty(m.initiative) && nonEmpty(m.milestone) && Array.isArray(m.members) && m.members.every((n) => Number.isInteger(n) && n > 0) && m.members.includes(issue)

const milestonesProblem = (entries) => {
  const led = entries.filter((it) => it.milestone !== undefined)
  if (!led.every(wellFormedMilestone)) return 'milestone must be {initiative, milestone, members}: two non-empty strings and the issue numbers of the unit, the lead included'
  const units = led.map((it) => JSON.stringify([it.milestone.initiative, it.milestone.milestone]))
  if (new Set(units).size !== units.length) return 'a milestone has one entry: its lead'
  const covered = entries.flatMap(membersOf)
  const doubled = covered.find((n, i) => covered.indexOf(n) !== i)
  if (doubled !== undefined) return `issue #${doubled} is named twice: pass a milestone member through its lead only`
  return null
}

// The first broken rule is the answer, and each group may rely on what the group before it checked.
const validate = (input) => argsProblem(input) || issuesProblem(input.issues) || milestonesProblem(input.issues)

const problem = validate(args)
if (problem) return invalid(problem)
