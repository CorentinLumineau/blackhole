---
type: plan
summary: "[Kaizen] sleep-choke-point.check.ts and stop-mode.check.ts scan src/references non-recursively, skipping 6 nested subdirectories"
status: archived
outcome: implemented
review_trigger: "on issue-close #3876"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3876"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3876

## Objective
Issue #3876 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] sleep-choke-point.check.ts and stop-mode.check.ts scan src/references non-recursively, skipping 6 nested subdirectories.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3891, branch `antigravity/issue-3876`, head `ca94f2b49887211e5c8ecbf83fe87c8ba2774e9b`. Another campaign lane wrote the code.
- **What it does**: The pull request makes the question-routing check (V-SLEEP-01) and the usage-gate wiring check (V-STOP-03) read src/agents and src/references recursively, using the shared markdown walker, so files in the six nested reference directories are now checked on their own. The file lists are sorted POSIX repo-relative paths. `playbookFiles`, the new `spawnSiteFiles` and `checkUsageGateWiring` take an optional repository root so tests can run them on a temporary tree, and two return statements in the stop-mode check are condensed to fit its line budget.
- **Source files**: `scripts/checks/sleep-choke-point.check.ts`, `scripts/checks/stop-mode.check.ts`.
- **Specs**: `scripts/verify.sleep-choke-point.test.ts`, `scripts/verify.stop-mode.test.ts`. The tests cover recursive discovery of all six nested reference directories on the live tree, and temporary-tree cases where an unrouted question-tool mention or a pace-gate block without the usage gate in a nested file is reported.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3891.
