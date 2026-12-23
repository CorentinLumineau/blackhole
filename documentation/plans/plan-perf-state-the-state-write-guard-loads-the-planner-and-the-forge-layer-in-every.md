---
type: plan
summary: "perf(state): the state write guard loads the planner and the forge layer in every CLI that writes state"
status: archived
outcome: implemented
review_trigger: "on issue-close #2929"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2929"
track: quick
supersedes_adr: null
---

# Plan - Issue #2929

Retroactive plan for pull request #2930, which was written before a route was recorded.

## Objective
The state write guard loads neither the planner nor a forge module, so every CLI that writes state starts faster. No behaviour changes.

## Touch-Paths
- `scripts/lib/drain-shape.ts`
- `scripts/lib/drain-shape.test.ts`
- `scripts/lib/pr-drain.ts`
- `scripts/lib/pr-drain.test.ts`
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/state-write-guard.test.ts`
- `scripts/lib/wave-plan.ts`
- `scripts/lib/wave-receipt.ts`
- `.cursor/scripts/lib/**` (generated)
- `plugins/blackhole/scripts/lib/**` (generated)
- `plugins/blackhole-claude/scripts/lib/**` (generated)

## Documentation Impact
None: no command, flag, state field or playbook changes.

## Critical Files
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/wave-receipt.ts`

## Codebase Conventions
- `receiptId` keeps one definition, which the writer and every verifier call.
- Generated copies come from `bun run build`, never from a hand edit.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- Move the two functions unchanged. If either needs another module of the planner, stop: the split is then in the wrong place.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The guard loads neither the planner nor a forge module, and a test holds that | `state-write-guard.test.ts`: "the guard loads no planner and no forge module" |
| 2 | Start-up CPU time is measured before and after | the Performance table of pull request #2930 |

## Task Breakdown
- [x] **Move `drainError`** to `drain-shape.ts`, with its tests. — **AC**: `pr-drain.ts` and the guard import one definition.
- [x] **Move `receiptId`** to `wave-receipt.ts`. — **AC**: `wave-plan.ts` still exports it, so no importer changes.
- [x] **Hold it** with a test that follows the guard's run-time imports. — **AC**: row 1 holds.

## Sprint Contract
Done means the acceptance criteria of the three tasks above.
