---
type: plan
summary: "Reland the parallel Verify test runner with the ubuntu --parallel hang root-caused and pass 1 bounded (issue #2568); skip-track record, plan is the issue acceptance criteria"
status: archived
outcome: implemented
review_trigger: "on issue-close #2568"
created: 2026-12-17
last_updated: 2026-12-17
---

# Plan - Issue #2568

## Objective

Keep the parallel Verify test runner (#2555) with the ubuntu `--parallel` hang understood: name the root cause, bound pass 1 so a hang fails fast naming the stuck worker's last file, and prove stability with at least 5 consecutive green ubuntu Verify runs.

Root cause: bun 1.4.2's `spawnSync` spin under `bun test --isolate` (oven-sh/bun#44581, fixed in bun 1.4.3). PR #2574 moved CI to bun 1.4.5, so the revert (#2567) was closed unmerged and the runner stays as merged; owner decision PD-56. This PR keeps only the hardening: the per-pass bound and the stall dump.

## Touch-Paths

- `scripts/lib/test-ci.ts`
- `scripts/lib/test-ci.test.ts`

## Acceptance Criteria

1. Root cause named: which test leaves a process or handle that keeps a parallel worker alive, or a bun `--parallel` defect with an upstream reference.
2. The relanded runner bounds pass 1, so a hang fails fast with the stuck worker's last file named, rather than eating the 25-minute job timeout.
3. At least 5 consecutive green ubuntu Verify runs on the reland PR (re-runs count) before merge.

## Why-no-plan

CI diagnostic; plan is the #2568 acceptance criteria. Route R-00371 records `plan_mode: skip`, `task_type: bugfix`; the implementation is PR #2569 and this record is retroactive.

## Rollback

N/A
