---
type: plan
summary: "test-ci: kill the rest of a pass when only its wrapper died"
status: archived
outcome: implemented
review_trigger: "on issue-close #2843"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2843"
track: quick
supersedes_adr: null
---

# Plan - Issue #2843

## Objective
When a pass ends without a recorded exit code, nothing it started keeps running.

## Root cause
The `sh` wrapper leads the process group. When only the wrapper dies, the group lives on, and nothing kills it. This happens on **both** ways out of `runBounded`: the exit event, which arrives normally in that case and returns at once, and the lost-event path.

## Design decisions
- **One rule after the race:** if the command was wrapped and no code is recorded, kill what is left, whichever way the pass ended. A command that was not wrapped (Windows, a missing command) never records, so it is left alone.
- **What is killed:** the processes of the pass's group and their descendants, so that workers leading groups of their own are included while their parent is still alive. The dead leader's descendants cannot be walked from its pid, so the list is read by group id from `ps`, before any signal.
- **Limit:** a worker whose parent already exited is no longer linked to the group and is not found.

## Touch-Paths
- `scripts/lib/test-ci.ts`
- `scripts/lib/test-ci.test.ts`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Issue acceptance criteria, red tests and mutations
Each process test is POSIX only and finds its processes by a unique marker.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | No recorded code leaves no process of the group | a command that starts a child in its group and one in its own group, then kills the wrapper: returns 1, neither is left; once with the exit event delivered and once with it lost | kill on the lost-event path only; signal the group id only |
| 2 | A command that outlives several polls returns its own code | lost exit event, `sleep 0.5; exit 3`, poll and grace of 50 ms: returns 3 | the "process is gone" check always answers yes |
| 3 | A code recorded before the bound wins, with a wider margin | the existing test with a bound of 4 s instead of 1 s, and its own test timeout above that | drop the read of the record after a stall |

## Task Breakdown
- [ ] **Failing tests**: rows 1 and 2, and the widened row 3. — **AC**: row 1 fails today; row 2 passes today and fails under its mutation; row 3 passes.
- [ ] **Kill the leftovers**: the rule after the race. — **AC**: row 1 passes and the other tests of the file pass unchanged.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Execution Strategy & Stop Conditions
- If a test kills anything outside its own marker or the test runner's group, stop: never signal a group id that was not the pass's.
- Run only `scripts/lib/test-ci.test.ts` locally, then read CI for both operating systems.
