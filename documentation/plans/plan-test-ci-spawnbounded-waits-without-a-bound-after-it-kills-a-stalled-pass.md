---
type: plan
summary: "test-ci: spawnBounded waits without a bound after it kills a stalled pass"
status: archived
outcome: implemented
review_trigger: "on issue-close #2814"
created: 2026-12-22
last_updated: 2026-12-22
issue: "#2814"
track: quick
supersedes_adr: null
adopted_pr: 2815
---

# Plan - Issue #2814

## Objective
This plan is retroactive: it was written on 2026-12-23, after PR #2815 was implemented, and it describes the diff of that pull request rather than a plan that preceded it.

`spawnBounded` in `scripts/lib/test-ci.ts` kills a stalled test pass and then waited for the child's `exit` event with no bound, so a missed event could hold the job until its time limit. The pull request waits at most five seconds after the kill, logs that it gave up, and returns the timeout exit code. The test that hung on macOS now prints the stall report as it comes.

Why the `exit` event is missed on macOS is not explained. This change bounds the damage and records evidence; it does not claim to stop the first miss.

## Touch-Paths
- `scripts/lib/test-ci.ts`
- `scripts/lib/test-ci.test.ts`

## Documentation Impact
None — internal behavior of the test runner; the documented timeout exit code is unchanged.

## Issue acceptance criteria
- `spawnBounded` returns within its bound plus a fixed grace when the `exit` event never comes: the new withheld-event case in `scripts/lib/test-ci.test.ts`.
- The first test prints the stall report when it fails: that test now passes `console.error` to `spawnBounded`, so the report prints as it comes. No separate test.

## Task Steps
1. In `scripts/lib/test-ci.ts`, add `KILL_GRACE_MS` and race `exited` against it after `killTree`; on expiry log the pid and return `PASS_TIMEOUT_EXIT`. `start` and `graceMs` are optional parameters for the test. **AC**: with the `exit` event withheld, `spawnBounded` returns `PASS_TIMEOUT_EXIT` within its bound plus the grace.
2. In `scripts/lib/test-ci.test.ts`, pass `console.error` as the report sink of the first `spawnBounded` test, and add the case that withholds the `exit` event. **AC**: `bun test scripts/lib/test-ci.test.ts` passes, and the new case fails without the bound.

The pull request body reports the spec and `bun run verify` passing and two mutations failing the new case; the full suite and e2e, macOS included, are left to CI. Those runs were not repeated while writing this plan.

## Quality Gate Results
Checked on 2026-12-23, after implementation.

- touch_paths_declared: PASS (path comparison: all 2 paths of the pull request diff match an entry above)
- schema_baseline: PASS (judged by hand: no database or API schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`; it reads `## Task Breakdown`, which a quick plan does not have, so the check had nothing to test)
- critical_files_exist: PASS (`plan-quality-gate.ts`; no `## Critical Files` section, nothing to test)
- mitigation_concrete: PASS (`plan-quality-gate.ts`; no stop-conditions section, nothing to test)
