---
type: plan
summary: "perf(ci): balance the test shards and cut the six slowest test files"
status: archived
outcome: implemented
review_trigger: "on issue-close #2935"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2935"
track: standard
supersedes_adr: null
---

# Plan - Issue #2935

## Objective
The two test shards take about the same time, and the slowest test file does no work twice.

## Touch-Paths
- `scripts/lib/test-ci.ts`
- `scripts/lib/test-ci.test.ts`
- `scripts/e2e.test.ts`
- `fixtures/test-timings.json`

## Documentation Impact
None: the comment on `TIMINGS_FILE` says what the list is for and how to measure it again.

## Critical Files
- `scripts/lib/test-ci.ts`

## Codebase Conventions
- `test-ci.ts` is the only place that builds the `bun test` command of CI.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- **Profile of `scripts/e2e.test.ts`**, mean of three CI runs: 60.5 s for 73 tests, one after the other. 18.4 s of it are second runs of scenarios that the golden tests already ran. The rest is one run per scenario, up to 3 s each.
- **Why the shards differ**: the shard with this file took 27 to 37 s longer than its work divided by four workers, because the file starts late and then runs alone. The other shard took 6 to 10 s longer.
- The timings are committed. A list in a cache could differ between the shards of one run, and then a file could run in neither.
- If the two shards together do not run every file once, stop.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The shards differ by less than 10 s of test time | the "Run test suite" step of both shards in the CI run of the pull request |
| 2 | One of the six files has a profile that says where its time goes | the profile above |

## Task Breakdown
- [ ] **Split by time**: a committed list of durations, passed as `--timings`. — **AC**: row 1 holds, and a list that is out of date still gives a complete split.
- [ ] **One run per scenario** in `scripts/e2e.test.ts`. — **AC**: every test keeps its assertions.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.
