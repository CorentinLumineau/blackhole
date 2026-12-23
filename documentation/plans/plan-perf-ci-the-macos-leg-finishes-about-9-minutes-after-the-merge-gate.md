---
type: plan
summary: "perf(ci): the macOS leg finishes about 9 minutes after the merge gate"
status: archived
outcome: implemented
review_trigger: "on issue-close #2928"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2928"
track: quick
supersedes_adr: null
---

# Plan - Issue #2928

## Objective
The macOS leg of `verify.yml` runs on every push to `main` that is not docs-only, and on a pull request only when it touches platform code. The owner chose this option on 2026-12-23.

## Touch-Paths
- `.github/workflows/verify.yml`
- `scripts/verify.plugin-validate-ci.test.ts`

## Documentation Impact
None: no document describes when the macOS leg runs. This plan records the choice.

## Critical Files
- `.github/workflows/verify.yml`

## Codebase Conventions
- The existing `detect` job decides, and fails safe: when the changed files are not known, macOS runs.
- `verify-macos` stays out of the `needs` of `Protocol Conformance`, so a skip never blocks a merge.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- **What counts as platform code**: scripts that depend on it (the platform name, `/private` links and real paths, signals and process groups, the user id), shell scripts and shims, the hook templates, the Bun version and dependencies, and this workflow with its actions. A test compares the list with the scripts, so a new one cannot be forgotten.
- **What is given up**: a macOS-only failure in other code shows on `main` after the merge, no longer on the pull request.
- **After the merge**: a push whose tree was already green on macOS is skipped by the green-tree marker. A pull request that skipped macOS left no marker, so its push runs it.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The choice is recorded | this plan and the comment on the issue |
| 2 | macOS runs on a push to `main` and on platform code only | `verify.plugin-validate-ci.test.ts`, whose classifier cases run the script of the workflow |
| 3 | The p50 end of the macOS leg after the gate is measured again | after the merge, on the next runs, posted on the issue |

## Task Breakdown
- [x] **Let `detect` answer whether macOS is needed**. — **AC**: row 2 holds; unknown files give `macos=true`.
- [x] **Hold the list to the scripts**. — **AC**: a script that depends on the platform and is not listed fails the test.
- [ ] **Measure again** after the merge. — **AC**: row 3 holds.

## Sprint Contract
Done means the acceptance criteria of the three tasks above; the last one closes after the merge.
