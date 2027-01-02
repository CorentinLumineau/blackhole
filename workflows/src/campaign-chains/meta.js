export const meta = {
  name: 'campaign-chains',
  description: 'Rolling-wave campaign chains: decide routes, then gate, claim, implement and review one wave',
  whenToUse: 'Pattern C fan-out for one dependency wave; the orchestrator records routes serially between the two modes',
  phases: [
    { title: 'Decide', detail: 'route, investigate, plan and critique each issue; return routes for the orchestrator to record' },
    { title: 'Resource', detail: 'host memory floor check before any spawn' },
    { title: 'Dispatch', detail: 'gate, claim, implement and review each recorded issue' },
  ],
}

// Assembled from workflows/src/campaign-chains/ by `bun run build`: edit a part there, never the assembled workflows/campaign-chains.js.
// Invoked with args {mode: 'decide' | 'dispatch', campaignDir, pluginRoot, agentPrefix?, issues: [{issue, route, depends_on?, milestone?, brief?}]}.
// `milestone` ({initiative, milestone, members}) marks the lead of a claimed initiative milestone unit (ADR-085): a
// milestone may span several disjoint units in one wave, and each unit's lead is the only entry for its members,
// because one chain plans and ships every member of its unit in one pull request.
// `brief` is the text initiative-claim.ts prints for the issue's initiative: its goals and not-goals.
// `design_approved` marks an issue whose design is promoted and owner-approved: decide plans it from the design note.
// `agentPrefix` (default 'blackhole:') namespaces the campaign roles: a plugin install registers them as
// `blackhole:router`, `blackhole:investigator` and so on. `general-purpose` is built in and never prefixed.
// `decide` outcomes carry `route` (the flags) and, when the router ran, `router` (its whole return, the
// file scripts/record-route.ts --route-file takes).
// They carry `planner`, the plan's whole return as worker-schemas.md § Planner words it, when a planner answered: the file
// scripts/validate-worker-json.ts --role planner takes. A design's planners never set it, so their ruling conflicts are not reported.
// `decide` outcomes of a standard or group plan also carry `plan_critic: {audits}`, the file scripts/plan-critic.ts record takes.
// `issues` is one wave as computeWaves cut it: this script never re-sorts it and never slices it, and it
// writes no campaign state. The only forge write is the claim label.

const ROUTE_FLAGS_INVESTIGATE = ['needs_research', 'needs_investigation', 'needs_analysis']
// Each investigate flag names the investigator sub-mode its contract requires.
const SUB_MODE_BY_FLAG = { needs_research: 'research', needs_investigation: 'investigate', needs_analysis: 'analyze' }
const DEFAULT_AGENT_PREFIX = 'blackhole:'
const ROUTE_FLAGS_DESIGN = ['needs_design', 'needs_brainstorm']
const ROUTE_FLAGS_PARK = ['needs_clarification', 'needs_split']
// Repeats ROUTER_CONFIDENCE_THRESHOLD (scripts/lib/config-defaults.ts, the SSOT): a parity test pins them.
const ROUTER_CONFIDENCE_THRESHOLD = 70
