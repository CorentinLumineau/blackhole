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
