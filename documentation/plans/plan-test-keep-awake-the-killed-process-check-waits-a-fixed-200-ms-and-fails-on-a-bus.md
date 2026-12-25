---
type: plan
summary: "The keep-awake specs wait for the process state instead of a fixed time"
status: archived
outcome: implemented
review_trigger: "on issue-close #3202"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3202"
track: quick
supersedes_adr: null
---

# Plan - Issue #3202

## Objective
The keep-awake specs on real processes pass on a busy machine, and still fail when a process survives the kill.

## Touch-Paths
- `scripts/lib/campaign-status/keep-awake.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None: only a spec changes.

## Root cause
Two specs ask for the state of a real process once, 200 or 300 ms after the action. A busy machine needs longer, so the spec reads the state too early.

- **Chosen**: ask again every 50 ms until the state is there, for 3 s at most, then assert as before. The limit stays under Bun's 5 s test timeout.
- **Rejected**: a longer fixed wait. It makes every run slower and only moves the limit.
- **Rejected**: retry the whole spec. It hides a kill that really does not work.

## Task Breakdown
- [ ] **Change**: one helper in the spec file, used at the three waits for a real process. — **AC**: the assertions are unchanged; a process that is not killed is still reported as running after the limit; the spec passes.
