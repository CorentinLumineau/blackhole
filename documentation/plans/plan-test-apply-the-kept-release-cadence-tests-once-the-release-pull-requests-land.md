---
type: plan
summary: "test: apply the kept release-cadence tests once the release pull requests land"
status: archived
outcome: implemented
review_trigger: "on issue-close #2954"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2954"
---

# Plan - Issue #2954

Written after the tests, when the review of PR #2995 found that no route and no plan were recorded.

## Objective
The tests of `release-cadence.ts` and `release.ts` that were kept in the issue are in the suite, adapted to the code of today, and green.

## Touch-Paths
- `scripts/release-cadence.test.ts`
- `scripts/release.test.ts`

## Documentation Impact
None. No behaviour changes.

## Critical Files
- `scripts/release-cadence.test.ts`

## Codebase Conventions
- Stub programs come from `writeBunCliStub` and `prependPath` (`scripts/lib/test-fixtures.ts`). The two blocks here that put a stub on PATH are skipped on Windows.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- Wait for the open pull requests that change the same files, then apply the patch and adapt it.
- A test that repeats one in `release-cadence-recovery.test.ts` is left out.
- If a kept test only passes after a change to a source file, stop and file that as its own issue.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The patch is applied and adapted | the diff of the two test files; the four tests left out are named in the pull request |
| 2 | The tests are green | both files under `bun test`, and the Test Suite jobs of CI |
| 3 | About 95% of the lines of `release-cadence.ts` are covered | not measured: no CI job reports coverage, and coverage runs are not allowed on the shared machine |

## Task Breakdown
- [x] **Apply and adapt the patch**. — **AC**: rows 1 and 2 hold.
- [x] **Keep the stubs away from the real repository**. — **AC**: the tests of the default dependencies and of the command line do not run on Windows: the first stub `git`, which is not proven to win over the real one there, the second stub `gh`, which is not picked up there because it is started without a shell; and the tag used for refusals cannot exist.

## Sprint Contract
Done means the acceptance criteria of the two tasks above. Row 3 stays open and is named in the pull request.
