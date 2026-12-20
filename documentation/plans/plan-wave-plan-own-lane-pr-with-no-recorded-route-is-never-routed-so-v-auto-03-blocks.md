---
type: plan
status: archived
outcome: implemented
summary: "Retroactive plan for #2617: wave-plan schedules a router step for an own-lane PR with no recorded route, ahead of review and the merge gate, with the recovery documented once"
review_trigger: "on issue-close #2617"
created: 2026-12-20
last_updated: 2026-12-20
---

# Plan - Issue #2617

## Objective
Retroactive plan describing PR #2621 (adopted, already implemented). `drainStep` / wave-plan schedules a router step for an own-lane PR entry with no recorded route, ahead of review and the merge gate, so `route-artifacts.ts --phase pr` no longer blocks with `V-AUTO-03`. The recovery (router with `gh pr diff --name-only` evidence, `record-route.ts`, park on any park/thinking flag) is documented once in `phase-review.md`.

## Touch-Paths
- `scripts/lib/pareto-order.ts`
- `scripts/lib/wave-receipt.ts`
- `scripts/lib/wave-shape.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/lib/wave-plan.test.ts`
- `scripts/lib/wave-shape.test.ts`
- `scripts/wave-plan.test.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/lib/campaign-status/roadmap-row.test.ts`
- `scripts/lib/roadmap/render.test.ts`
- `fixtures/campaign-status/full/launch-summary.catchup.expected.md`
- `fixtures/campaign-status/full/launch-summary.expected.md`
- `src/references/phase-review.md`
- `src/references/queue-dag.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/phase-review.md` carries the single recovery procedure; `src/references/queue-dag.md` updated for the new step.

## Task Steps
1. Add the no-route own-lane PR case to wave planning (`pareto-order.ts`, `wave-shape.ts`, `wave-receipt.ts`) so a router step precedes review and the merge gate. **AC**: `scripts/lib/wave-plan.test.ts` / `scripts/wave-plan.test.ts` cover a no-route own-lane PR and assert the router step ordering.
2. Document the recovery once in `src/references/phase-review.md`; align `queue-dag.md`. **AC**: reference build output regenerates clean; recovery text appears in exactly one reference.
3. Update dependent test and fixture expectations. **AC**: affected specs and fixtures pass in CI.
