---
type: plan
status: archived
outcome: implemented
summary: "Retroactive plan for #2615: decide-mode investigator prompt names computed_at_revision and shares one route-not-recorded constant with the planner prompt"
review_trigger: "on issue-close #2615"
created: 2026-12-20
last_updated: 2026-12-20
---

# Plan - Issue #2615

## Objective
Retroactive plan describing PR #2620 (adopted, already implemented). The decide-mode investigator prompt in `workflows/campaign-chains.js` names the `computed_at_revision` value to stamp (accepted by `scripts/lib/worker-json/validators/investigator.ts`), and the planner and investigator prompts share one "route not recorded yet" constant. A test covers both prompts' text.

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- `src/agents/investigator.md`
- `src/references/worker-schemas.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/worker-schemas.md` and `src/agents/investigator.md` updated for the `computed_at_revision` contract; no other docs.

## Task Steps
1. Extract the shared "route is not recorded yet" sentence into one constant used by the planner prompt and `INVESTIGATOR_UNRECORDED_ROUTE`. **AC**: `workflows/campaign-chains.test.ts` asserts both prompts contain the shared constant text.
2. Make the investigator decide-mode prompt state the `computed_at_revision` value to stamp, matching the validator and `worker-schemas.md`. **AC**: the test asserts the prompt names `computed_at_revision` and the validator accepts the stated value.
3. Update `src/agents/investigator.md` and `src/references/worker-schemas.md` for the same contract, then `bun run build`. **AC**: generated trees match source (build clean).
