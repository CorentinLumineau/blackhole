---
type: plan
summary: "The planner validator accepts the ready return that the design track requires"
status: archived
outcome: implemented
review_trigger: "on issue-close #3187"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3187"
track: quick
supersedes_adr: null
---

# Plan - Issue #3187

## Objective
A planner that follows the design track is not told that its return is invalid.

## Touch-Paths
- `scripts/lib/worker-json/validators/planner.ts`
- `scripts/validate-worker-json.test.ts`
- `fixtures/worker-json/planner-ready-invalid-design-track.json` (renamed to `planner-ready-design.json`)
- `src/references/worker-schemas.md`
- `documentation/reference/decision-log.md` (the decision records)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`worker-schemas.md`, item `design_pending_approval`: "always blocked" holds only while `autonomy.design_autonomy` is off. Item `ui_pending_approval`: the recommended mode of `decision-parking.md` may approve too.

## Root cause
The refusal is from ADR-004. ADR-010 amended it: with `autonomy.design_autonomy` on, `design-aggregate.ts` may accept a design, and the planner returns `ready` with `track: design`. The resume after an owner approval returns the same. The track document and the dispatch section were changed, the validator and its fixture were not.

- **Chosen**: remove the refusal. A `ready` design has the checks of every `ready` return.
- **Rejected**: keep the refusal and let the caller pass the state of the switch. The validator sees one return and no config, and the resume is valid with the switch off.
- **Not lost**: the owner approval of ADR-069 is asked and recorded at the dispatch step, not here.

## Task Breakdown
- [ ] **Spec first**: the renamed fixture is valid; a `ready` design without `plan_path`, `failing_checks` or `clarification_markers` is still refused. — **AC**: the first case fails before the change.
- [ ] **Change**: the validator and the schema text. — **AC**: no text or message cites the replaced rule; typecheck passes.
