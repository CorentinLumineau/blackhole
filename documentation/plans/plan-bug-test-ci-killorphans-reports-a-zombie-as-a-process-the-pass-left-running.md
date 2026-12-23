---
type: plan
summary: "bug(test-ci): killOrphans reports a zombie as a process the pass left running"
status: archived
outcome: implemented
review_trigger: "on issue-close #2932"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2932"
track: quick
supersedes_adr: null
---

# Plan - Issue #2932

## Objective
`killOrphans` counts only processes that still run. A zombie in the dead leader's group is neither reported nor killed.

## Touch-Paths
- `scripts/lib/test-ci.ts`
- `scripts/lib/test-ci.process-table.test.ts`

## Documentation Impact
None: no command, flag or playbook changes.

## Critical Files
- `scripts/lib/test-ci.ts`

## Codebase Conventions
- `killTree` and `killOrphans` read the process table through `psRows`. `describeStall` reads its own, wider table, zombies included, since it only describes a stall.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- Root cause: `ps` is asked for `pid,ppid,pgid` only, and without the state column a zombie looks like a running process.
- Harder alternative: a subreaper that collects the orphans itself. It needs a native call for a wrong log line, so it is not worth it.
- If a zombie turns out to have live children, stop: leaving it out would then hide them. (It cannot: the kernel gives the children of an ended process a new parent.)

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | A zombie is not reported as something the pass left running | `test-ci.process-table.test.ts`: "a zombie is not a running process, unless other threads of it still run", and "the process table is read with the state that tells a zombie", which makes a real one |
| 2 | The test passes where orphans are reaped late | "a lost exit event with no recorded code fails the pass and says so", which row 1 makes independent of the reaping |

## Task Breakdown
- [x] **Read the state column** in `psRows` and leave zombies out. — **AC**: rows 1 and 2 hold.

## Sprint Contract
Done means the acceptance criteria of the task above.
