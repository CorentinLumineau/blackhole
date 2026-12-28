---
type: plan
summary: "fix(merge-train): a PR the step does not read can be reported stuck too early, or waiting although it is blocked"
status: archived
outcome: implemented
review_trigger: "on issue-close #3918"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3918"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3918

## Objective
A merge-train step reports a PR it does not read truthfully: `stuck` counts only time in which the PR was read, and a PR last classified `blocked` keeps that class and its reason. Which PR merges does not change.

## Touch-Paths
- `scripts/merge-train.ts`
- `scripts/merge-train.test.ts`
- `src/references/merge-gate.md`

The generated copies follow from `bun run build` and are committed with it.

## Critical Files
- `scripts/merge-train.ts`

## Codebase Conventions
- `step()` changes an entry with `setEntry` and writes the queue once per path through `persist`. The skip branch uses the same two, no write of its own.
- An unread PR costs no forge call. The fix keeps that: no landing read, no readiness read.
- Never edit a generated copy; edit `scripts/` and `src/` and build.

## Database/API Schema Changes
None. The queue file keeps its fields.

## Design Decisions
- **A step that skips a PR clears its `gate_absent_since`.** The next read starts the timer again, so unread time never counts. Pending time from before the skip is lost and `stuck` can come later than before; the issue accepts a later report.
- **A PR already reported `stuck` keeps its timer and its report**, as the issue asks.
- **`blocked` follows `stuck`**: the last class decides, next to the status, and the stored reason is shown.
- **Rejected: move the timer forward by the unread time.** The entry does not record when it was last read, so this needs a new field in the queue schema, for a report that may come later anyway.

## Acceptance Criteria
- [ ] AC1: a PR that was pending, turned green while it was not read and is pending again when it is read is reported `waiting`, not `stuck` - test: `scripts/merge-train.test.ts::time in which a PR was not read does not count for its stuck report (#3918)`
- [ ] AC2: an unread PR last classified `blocked` keeps that class with its reason - test: `scripts/merge-train.test.ts::a PR that is not read keeps a blocked class with its stored reason (#3918)`

## Task Breakdown
- [ ] **T1 Tests** - the two tests above. - **AC**: each fails on the base commit.
- [ ] **T2 Step** - the skip branch of `step()`. - **AC**: AC1, AC2; no existing test changes its expectation.
- [ ] **T3 Page** - the "Reads stop at the PR it merges" item of `merge-gate.md`. - **AC**: it says when the timer runs.
- [ ] **T4 Build** - `bun run build`. - **AC**: a second build changes no file.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |

## Sprint Contract
Done when the head is green in CI, an independent review found no open blocker, and the order in which the train merges is unchanged.
