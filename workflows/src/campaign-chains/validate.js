/** The issues one entry plans and ships: every member of its milestone, or itself. */
const membersOf = (it) => (it.milestone ? it.milestone.members : [it.issue])

const validate = (input) => {
  if (!input || typeof input !== 'object') return 'args must be an object'
  if (input.mode !== 'decide' && input.mode !== 'dispatch') return 'mode must be decide or dispatch'
  if (typeof input.campaignDir !== 'string' || input.campaignDir === '') return 'campaignDir is required'
  if (typeof input.pluginRoot !== 'string' || input.pluginRoot === '') return 'pluginRoot is required'
  if (!Array.isArray(input.issues)) return 'issues must be an array'
  if (input.agentPrefix !== undefined && typeof input.agentPrefix !== 'string') return 'agentPrefix must be a string'
  const bad = input.issues.find((it) => !it || !Number.isInteger(it.issue) || it.issue < 1)
  if (bad !== undefined) return 'every issue needs a positive integer issue number'
  const nonEmpty = (v) => typeof v === 'string' && v !== ''
  if (!input.issues.every((it) => it.brief === undefined || nonEmpty(it.brief))) return 'brief must be a non-empty string'
  if (!input.issues.every((it) => it.design_approved === undefined || typeof it.design_approved === 'boolean')) return 'design_approved must be a boolean'
  const led = input.issues.filter((it) => it.milestone !== undefined)
  const wellFormed = ({ issue, milestone: m }) =>
    m && nonEmpty(m.initiative) && nonEmpty(m.milestone) && Array.isArray(m.members) && m.members.every((n) => Number.isInteger(n) && n > 0) && m.members.includes(issue)
  if (!led.every(wellFormed)) return 'milestone must be {initiative, milestone, members}: two non-empty strings and the issue numbers of the unit, the lead included'
  const units = led.map((it) => JSON.stringify([it.milestone.initiative, it.milestone.milestone]))
  if (new Set(units).size !== units.length) return 'a milestone has one entry: its lead'
  const covered = input.issues.flatMap(membersOf)
  const doubled = covered.find((n, i) => covered.indexOf(n) !== i)
  if (doubled !== undefined) return `issue #${doubled} is named twice: pass a milestone member through its lead only`
  return null
}

const problem = validate(args)
if (problem) return invalid(problem)
