---
type: plan
summary: "fix(forge-sync): a failed read of the open pull requests overwrites open_agent_prs with a cut-off list"
status: archived
outcome: implemented
review_trigger: "on issue-close #3971"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3971"
track: quick
supersedes_adr: null
related: ["#3403"]
---

# Plan - Issue #3971

## Objective
A forge sync that cannot read the open pull request list no longer replaces the complete `open_agent_prs` of the sync before with the few rows its window shows.

## Touch-Paths
- `scripts/forge-sync.ts`
- `scripts/forge-sync.test.ts`
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/wave-plan.test.ts`
- `src/references/queue-dag.md`

The generated copies follow from `bun run build` and are committed with it.

## Documentation Impact
- `src/references/queue-dag.md`: the `open_agent_prs` row says what a failed read leaves.

## Critical Files
- `scripts/lib/forge-sync.ts`

## Codebase Conventions
- `syncQueue` is pure: the runner reads the forge and hands it the result.
- A queue without `open_agent_prs` makes the plan count the queue entries.

## Design Decisions
- **Keep the earlier entries the window does not show.** To remove the field instead would lose the pull requests of other lanes, which the queue entries do not carry.
- **Drop an earlier entry whose own landing read says it is closed or merged**, as the rest of the sync does.
- **Leave the field out when there is no earlier list**, so the plan falls back to the queue entries.

## Acceptance Criteria
- [ ] AC1: after a sync whose open read fails, `open_agent_prs` still holds the older open pull requests of the sync before - test: `scripts/forge-sync.test.ts`, `scripts/lib/forge-sync.test.ts`
- [ ] AC2: a pull request the window shows as merged or closed is dropped from it - test: `scripts/lib/forge-sync.test.ts`
- [ ] AC3: with no earlier list the field is left out - test: `scripts/lib/forge-sync.test.ts`

## Task Breakdown
- [ ] **T1 Sync** - `openPrsUnread` from the runner to `syncQueue`. - **AC**: AC1, AC2, AC3.
- [ ] **T2 Plan test** - pin why `heldPrs` (`scripts/wave-plan.ts`) leaves finished entries out. - **AC**: `scripts/wave-plan.test.ts`; the script itself does not change.
- [ ] **T3 Build** - the generated copies. - **AC**: no drift.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Sprint Contract
Done when the head is green in CI and an independent review found no open blocker.
