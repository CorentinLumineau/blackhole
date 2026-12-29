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
const missing = !host || typeof host !== 'object' || Array.isArray(host)
if (missing || host.verdict === 'defer') {
  const reasons = missing
    ? ['resource gate returned nothing']
    : Array.isArray(host.reasons)
      ? host.reasons
      : []
  log(`memory floor: waiting, nothing spawned (${reasons.join('; ')})`)
  return { mode, outcomes: [], waiting: { reason: reasons.join('; ') } }
}

phase('Dispatch')
const outcomes = await pipeline(issues, guarded(dispatchOne))
return { mode, outcomes: outcomes }
