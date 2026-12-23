---
type: plan
summary: "test-ci: a pass whose exit event is lost is reported as a 10-minute stall"
status: archived
outcome: implemented
review_trigger: "on issue-close #2839"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2839"
track: quick
supersedes_adr: null
---

# Plan - Issue #2839

## Objective
`spawnBounded` in `scripts/lib/test-ci.ts` learns that a test pass ended only from the child's `exit` event. On the macOS runner that event can be lost after the process is gone and reaped, so a pass that finished is declared stalled after `PASS_TIMEOUT_MS` (10 minutes) and its result is dropped. Make the end of a pass observable without the event, and keep its real exit code.

Why the runtime loses the event is not known; this plan does not fix the runtime.

## Design
- On POSIX, run the pass through a small `sh` wrapper that runs the command and then writes its exit code to a file in a fresh temporary directory: `sh -c '"$@"; code=$?; printf "%s\n" "$code" > "$0"; exit "$code"' <record> <cmd...>`. On Windows, spawn the command directly, as today.
- The record is the first completion signal after the event. Once a second, read it. A complete record (digits and a newline) is returned if no `exit` event arrives within a short grace.
- Only when there is no record, test the process with `process.kill(pid, 0)`. `ESRCH` after the same grace, and still no record, means the event was lost and the result is unknown: return 1 and log that the exit event was lost. `EPERM` counts as alive.
- Before declaring a stall, read the record once more.
- A pass is reported as passed only for an `exit` event with code 0 or a complete record of 0.

Alternatives considered. Polling the process alone, without a wrapper, notices the loss but can never recover the code, so every lost event would still fail a pass that succeeded and cost the rerun the issue is about. Reading the record before polling also covers a process that ended but was not reaped, which `kill(pid, 0)` reports as alive. Switching to another spawn API is not chosen because nothing shows that it delivers the event.

Effects to keep in view:
- The wrapper is now the process group leader. `killTree` signals `-pgid` and the descendants, so the command and its workers are still covered.
- A command ended by signal N is recorded by `sh` as 128+N instead of the 1 returned today. It stays a failure.
- `sh` starts even when the command does not exist. Resolve the command with `Bun.which` first and, when it is not found, spawn it directly so the existing "could not run" path still applies.
- An interrupted run exits from the signal handler and can leave the temporary directory behind.

## Touch-Paths
- `scripts/lib/test-ci.ts`
- `scripts/lib/test-ci.test.ts`

## Documentation Impact
None — internal behavior of the test runner; the comments in the file carry it.

## Acceptance criteria, red tests and mutations
Every case uses a short `pollMs` and grace, and where it needs a lost event a real child whose `exit` listener is swallowed, as the existing deaf-child case does.

| # | criterion | red test (in `scripts/lib/test-ci.test.ts`) | mutation it must kill |
|---|---|---|---|
| 1 | A pass that ended with no `exit` event is noticed long before the bound | deaf child `sh -c 'exit 3'`, bound 10 s: returns in under 5 s, no "still running" line. Today: waits the bound and returns 124 | remove the poll |
| 2 | Its real exit code is returned | the same case expects 3, and a deaf `exit 0` expects 0 | ignore the record and return a constant |
| 3 | With no record, the pass fails and the log says the exit event was lost | deaf child `sh -c 'kill -9 $PPID'` (kills the wrapper): returns 1, the log matches `exit event` and `lost`, and not `still running`. Today: 124 after the bound | treat a missing record as 0 |
| 4 | An incomplete record is not a result | `readRecordedExit` returns nothing for `''`, `'0'` with no newline and `'x\n'`, and 3 for `'3\n'` | parse with `Number()` |
| 5 | A record written just before the bound wins over the stall | `pollMs` longer than the bound, deaf `exit 3`: returns 3, not 124 | remove the read before the stall branch |
| 6 | Arguments reach the command unchanged | `['sh','-c','test "$1" = "a b"','x','a b']` returns 0 | write `$@` unquoted in the wrapper |
| 7 | Windows gets no wrapper | `wrapCommand(cmd, record, 'win32')` returns `cmd`; for `linux` it starts with `sh` | drop the platform branch |

Criteria 1 to 3 are the issue's three; 4 to 7 protect the design.

## Task Steps
1. Write the tests of the table first, with `pollMs` and `lostGraceMs` as new options of `spawnBounded` beside `start` and `graceMs`. **AC**: the cases for criteria 1 to 5 and 7 fail on the current code; 6 passes and must stay green.
2. Add the pure `wrapCommand` and `readRecordedExit`, the constants for the poll and the grace, and the poll as a third outcome of the race beside `exit`, `error` and the bound. Clear the timers and remove the temporary directory on every return path; `unref` a child that is given up. **AC**: all cases pass, including "returns 1 with a named error when the command cannot start".
3. Update the existing stall case: the process tree now holds the wrapper too, so its pattern expects three descendants. **AC**: the case passes and still finds no `sleep 30` process left.
4. Apply each mutation of the table once and revert it. **AC**: each makes its named test fail; the pull request body lists them.

Run only `bun test scripts/lib/test-ci.test.ts` locally; the macOS job is the proof for that platform. The Windows branch is covered by the pure test only.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand; `test-ci` has no generated copy among tracked files)
- schema_baseline: PASS (judged by hand: no database or API schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`; it reads `## Task Breakdown`, which a quick plan does not have, so the check had nothing to test)
- critical_files_exist: PASS (`plan-quality-gate.ts`; no `## Critical Files` section, nothing to test)
- mitigation_concrete: PASS (`plan-quality-gate.ts`; no stop-conditions section, nothing to test)
