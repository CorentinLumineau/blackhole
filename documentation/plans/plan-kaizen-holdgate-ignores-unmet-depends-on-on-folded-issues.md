---
type: plan
summary: "[Kaizen] holdGate ignores unmet depends_on on folded issues"
status: archived
outcome: implemented
review_trigger: "on issue-close #3982"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3982"
track: quick
supersedes_adr: null
related: ["#3934"]
---

# Plan - Issue #3982

## Objective
Gate 1 of the land dry run makes a pull request wait for an unmet `depends_on` of an issue folded into it, as it already does for `merge_after`.

## Touch-Paths
- `scripts/lib/land/gates-local.ts`
- `scripts/lib/land/gates-local.test.ts`

The generated copies follow from `bun run build` and are committed with it.

## Documentation Impact
- None. ADR-147 § 3 already gives gate 1 every wait of the merge order.

## Critical Files
- `scripts/lib/land/gates-local.ts`

## Codebase Conventions
- `unmetDependencies` (`scripts/lib/campaign-status/queue.ts`) is the one reading of an unmet `depends_on`, with `landed_deps`.

## Design Decisions
- **Judge folded issues in `holdGate`, not in `mergeNextOrder`.** The merge order groups entries by their own pull request and does not know `folded_into`; `merge_after` of a folded issue is judged at the same place.

## Acceptance Criteria
- [ ] AC1: an unmet `depends_on` of a folded issue answers `wait` with code `order` and names the issue - test: `scripts/lib/land/gates-local.test.ts`
- [ ] AC2: a dependency that merged, that the forge sync read as landed, or that lands with this pull request does not hold it - test: `scripts/lib/land/gates-local.test.ts`

## Task Breakdown
- [ ] **T1 Read both lists** - add the unmet dependencies of each folded issue to the wait, with tests. - **AC**: AC1, AC2.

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
