---
type: plan
summary: "A trunk or CI wait on one issue holds the pull request that closes several"
status: archived
outcome: implemented
review_trigger: "on issue-close #3198"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3198"
track: quick
supersedes_adr: null
---

# Plan - Issue #3198

## Objective
A wait that belongs to a pull request holds it, whichever of its issues carries the wait.

## Touch-Paths
- `scripts/lib/pareto-order.ts`, `scripts/lib/pareto-order.test.ts`
- `src/references/queue-dag.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`queue-dag.md` names the two waits where it says how far a hold on one issue reaches.

## Root cause
`prCarrier` picks the issue that carries a pull request. It lets an owner hold of a sibling stop the step, but not a trunk wait or a CI wait, so it takes the step of an issue without the wait.

- **Chosen**: ask `drainStep` of each sibling. One held for the trunk stops every step. One whose CI answer is pending stops the merge.
- **Rejected**: write the note on every issue of the pull request. A later writer or an issue that joins later would bring the gap back.
- **Harder alternative**: keep these facts once per pull request in the queue. It changes the queue schema and every writer.

## Task Breakdown
- [x] **Specs first**: a trunk wait next to each step, a CI wait and a stuck one next to a merge and next to a red head, a wait read on another pull request; both orders. — **AC**: the hold cases fail before the change.
- [x] **Change**: the two checks in `prCarrier`. — **AC**: a lane note or a missing route still stays with its own issue.
- [x] **Text**: `queue-dag.md`. — **AC**: it says which wait stops what.

## Scope Amendments
- 2026-12-25 — widen — `scripts/lib/ci-watch.ts` — the drain and the planner share one rule for the entries whose CI is still read (review round 1)
- 2026-12-25 — widen — `scripts/lib/merge-next.ts` — it exports the parser of the trunk wait note
- 2026-12-25 — widen — `src/references/merge-gate.md` — it lists the waits that stop a merge plan
