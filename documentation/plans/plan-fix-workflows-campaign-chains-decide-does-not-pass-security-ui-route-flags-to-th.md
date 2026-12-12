---
type: plan
summary: "Pass the route security, ui, docs_impact and task_type flags to the decide-mode planner prompt"
status: archived
outcome: implemented
review_trigger: "on issue-close #2283"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan - Issue #2283

## Objective
Decide mode's `planOne` (`workflows/campaign-chains.js:191`) tells the planner only `plan_mode`, so a freshly routed issue never gets its threat screen or UI gate on the first pass and `plan-gate.ts` parks it. Append the route's gating flags (`security_review_required`, `ui`, `docs_impact`, `task_type`) to the planner prompt, listing only the keys the route actually defines. Pareto: gain=6 effort=2 priority=54 (>= 30).

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`

## Documentation Impact
None — internal workflow prompt text; no documented contract changes.

## Task Steps
1. RED: in `workflows/campaign-chains.test.ts`, next to the "plan prompt skips the dispatch check" test (line 143), add a test with route `{ plan_mode: 'quick', security_review_required: true, ui: false }` asserting the planner prompt contains `security_review_required=true` and `ui=false`; add a second case asserting an absent flag (`docs_impact`) is not named. **AC**: both tests fail before the change and pass after; `bun test workflows/campaign-chains.test.ts` is green.
2. GREEN: in `workflows/campaign-chains.js` add a small `routeFlags(route)` helper that renders `Route flags: key=value, ...` for the four keys when defined (returns `""` otherwise), and append it to the prompt in `planOne` after `${mode}`, with one sentence telling the planner to apply the threat-screen and UI-gate paths from these flags. **AC**: the investigate-route planner prompt (also built by `planOne`) carries the flags too; existing prompt assertions (`record-route`, dispatch-check skip) still pass.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
