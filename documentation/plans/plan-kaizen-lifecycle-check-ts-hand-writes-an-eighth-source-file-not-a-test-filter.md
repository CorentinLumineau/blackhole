---
type: plan
summary: "[Kaizen] lifecycle.check.ts hand-writes an eighth 'source file, not a test' filter"
status: archived
outcome: implemented
review_trigger: "on issue-close #3969"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3969"
track: quick
supersedes_adr: null
related: ["#3910"]
---

# Plan - Issue #3969

## Objective
`scripts/checks/lifecycle.check.ts` picks its source files with the shared `isSourceFile` helper instead of a filter of its own, with the same result.

## Touch-Paths
- `scripts/checks/lifecycle.check.ts`

The generated copies, if any, follow from `bun run build` and are committed with it.

## Documentation Impact
- None. No behaviour changes.

## Critical Files
- `scripts/checks/lifecycle.check.ts`

## Codebase Conventions
- `isSourceFile` (`scripts/lib/check-common.ts`) is the one "source file, not a test" test of the source checks; it takes the extensions as a list.

## Design Decisions
- **The helper for the `scripts` scan, `walkMdFilesAbs` for the `src` scan.** With `.md` the helper would also leave out a `.test.md` file, which the check reads today.

## Acceptance Criteria
- [ ] AC1: `lifecycle.check.ts` uses the shared helper and the V-LIFECYCLE-01 result on the current tree is unchanged - test: `scripts/verify.lifecycle.test.ts`

## Task Breakdown
- [ ] **T1 Use the helper** - replace the filter in `declaredOnly`. - **AC**: AC1.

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
