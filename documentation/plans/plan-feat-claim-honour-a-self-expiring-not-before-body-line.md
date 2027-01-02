---
type: plan
status: archived
outcome: implemented
summary: "A 'Not before:' body line keeps an issue out of claims and waves until its time, then expires on its own"
review_trigger: "on issue-close #4150"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan - Issue #4150

## Objective
An issue that only waits for a later run or deploy names the time in its body. Until then no claim takes it and no wave plans it; afterwards it is free with no edit. Pareto: gain=6 effort=3 priority=48 (>= 30, passes).

## Touch-Paths
- `scripts/lib/not-before.ts`, `scripts/lib/not-before.test.ts` (new)
- `scripts/lib/forge-sync.ts`, `scripts/lib/state-write-guard.ts`, `scripts/lib/campaign-status/types.ts`, `scripts/lib/campaign-status/queue.ts`
- `scripts/claim.ts`, `scripts/initiative-claim.ts`, `scripts/lib/initiative-claim.ts`, `scripts/lib/pareto-order.ts`
- The test files beside them
- `schemas/queue.json`
- `src/references/forge-sync.md`, `src/references/queue-dag.md`, `src/references/orchestrator-dispatch.md`, `src/references/phase-loop.md`, `src/references/phase-catchup.md`
- Generated mirrors

## Documentation Impact
`queue-dag.md` holds the format, its rules and the `not_before` field. `forge-sync.md` says that the sync reads the line, and `orchestrator-dispatch.md` names the new `held_by` value. `phase-loop.md` and `phase-catchup.md` say what to do on `rest: wait-time`.

## Design
- The sync records the time, and each reader compares it with its own clock. Storing a yes/no instead would keep an issue held until the next sync.
- The 14-day limit is applied when the line is read. A line further ahead is picked up by a later sync, once it is within the limit.
- The hold covers only work nobody started (`isWorked`): a line added later does not stop an open pull request. A merged one is finished work, so the part it left open waits.
- A wave with nothing left but such waits prints `rest: wait-time` and the earliest time as `wakeAt`. Under `parked` the run would end on an owner decision that does not exist, and nothing would plan the issue again.
- Rejected: reading the issue body in `claim.ts`. It costs one forge call per claim, and the wave plan reads the queue alone, so the two could disagree.

## Task Breakdown
1. Parse the line (`parseNotBefore`) and decide the hold (`notBeforeHold`). Done when every format rule of the issue has a test.
2. Record and drop `not_before` in the sync, and let the state write guard accept it beside a pull request link. Done when an untrusted text never sets it.
3. Refuse in `claim.ts` before any ref or label, list as `held` in the milestone claim, hold as `not-before` in the wave plan. Done when each is free from the named minute on with the same queue, and a wave with only such waits names the time to wake up.
