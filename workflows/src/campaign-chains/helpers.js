const isLowConfidence = (value) => typeof value === 'number' && value < ROUTER_CONFIDENCE_THRESHOLD
// Repeats needsDesign (scripts/lib/route-flags.ts): a low-confidence `false` counts as `true`. The spec runs both on one table.
const lowDesignConfidence = (route) => isLowConfidence(route.confidence?.design)
const flagged = (route, names) => names.some((name) => route[name] === true || (name === 'needs_design' && lowDesignConfidence(route)))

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

// Where a route leads once its evidence is gathered. Investigate flags are no branch of their own: they stay set after the investigation.
const classify = (route) => {
  if (!route || typeof route !== 'object') return 'park'
  if (flagged(route, ROUTE_FLAGS_PARK)) return 'park'
  return flagged(route, ROUTE_FLAGS_DESIGN) ? 'design-concept' : 'implement'
}

// Only an object whose `exit` is the integer 0 passes. null, a missing exit, a string, a fraction or
// any other integer is a refusal.
const passesGate = (gate) =>
  gate !== null && typeof gate === 'object' && Number.isInteger(gate.exit) && gate.exit === 0

// Exit 126 (not executable) and 127 (command not found) mean the shell could not run the gate command: an
// environment failure, not a V-AUTO-03 verdict.
const gateUnrunnable = (gate) => gate !== null && typeof gate === 'object' && (gate.exit === 126 || gate.exit === 127)

const MODULE_FILE_RE = /^[a-z0-9][a-z0-9._-]*\.md$/i

// Validates `required_modules` from the audit-modules helper. Returns the list when every entry is a
// plain `.md` module filename, or null when missing/malformed so arbitrary text never enters the reviewer prompt.
const parseRequiredModules = (audit) => {
  if (!audit || !Array.isArray(audit.required_modules)) return null
  if (!audit.required_modules.every((m) => typeof m === 'string' && MODULE_FILE_RE.test(m))) return null
  return audit.required_modules
}

const invalid = (reason) => ({ error: reason })

const failed = (it, reason) => ({ issue: it.issue, outcome: 'error', reason })

const gateUnrunnableError = (it, gate) => failed(it, `gate command could not run (exit ${gate.exit}); check that bun is on PATH`)

const failingChecksOf = (result) =>
  result && Array.isArray(result.failing_checks)
    ? result.failing_checks.map((c) => (typeof c === 'string' ? c.trim() : '')).filter(Boolean)
    : []

const plannerFailed = (it, label, result) => {
  const status = result ? result.status : 'nothing'
  const checks = failingChecksOf(result)
  const reason = checks.length > 0 ? `${label} returned ${status}: ${checks.join('; ')}` : `${label} returned ${status}`
  return checks.length > 0 ? { ...failed(it, reason), failing_checks: checks } : failed(it, reason)
}

const messageOf = (err) => (err && err.message ? err.message : String(err))

// A chain that threw or resolved to nothing is reported as an error outcome, never dropped.
const guarded = (chain) => async (it) => {
  try {
    return (await chain(it)) || failed(it, 'chain returned nothing')
  } catch (err) {
    return failed(it, messageOf(err))
  }
}
