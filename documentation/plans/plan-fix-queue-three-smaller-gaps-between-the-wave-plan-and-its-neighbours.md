---
type: plan
summary: "fix(queue): three smaller gaps between the wave plan and its neighbours"
status: archived
outcome: implemented
review_trigger: "on issue-close #2911"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2911"
track: standard
supersedes_adr: null
---

# Plan - Issue #2911

## Objective
A merge-order cycle reaches the owner on return, work that someone already resolves gets no fix-round, and `wave-plan check-batch` honours the claims of live peers.

## Touch-Paths
- `scripts/lib/campaign-status/blocked-classes.ts`
- `scripts/lib/campaign-status/owner-gate.ts`
- `scripts/lib/campaign-status/owner-gate.test.ts`
- `scripts/lib/campaign-status/report.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/lib/pareto-order.ts`
- `scripts/lib/pareto-order.test.ts`
- `scripts/wave-plan.ts`
- `scripts/wave-plan.test.ts`
- `src/references/coordinator-dashboard.md`
- `src/references/decision-parking.md`
- `src/references/forge-sync.md`
- `src/references/queue-dag.md`

## Scope Amendments
- 2026-12-23 — widen — `scripts/lib/pr-drain.ts` — a drain milestone must not read a leftover cycle note as an owner hold, nor a note without a worker as a running one
- 2026-12-23 — widen — `scripts/lib/pr-drain.test.ts` — tests of that
- 2026-12-23 — widen — `src/references/orchestrator-dispatch.md` — the resume rule clears `investigator-escalated` too, since that note now holds the pull request

## Documentation Impact
The four references above: which notes wait on the owner, how a cycle is asked and answered, and when an entry is held as running.

## Critical Files
- `scripts/lib/campaign-status/blocked-classes.ts`
- `scripts/lib/forge-sync.ts`

## Codebase Conventions
- `waitReason` is the one classifier of an owner wait; the drain, the sync, the page and the decide round all read it.
- A note token is matched by one exported pattern, not by a copy per reader.

## Database/API Schema Changes
None. `waits_on` gains the value `merge-order-cycle`.

## Threat Model
| Threat | Mitigation |
|---|---|
| Spoofing: a comment by an outside account releases a cycle | The forge sync reads an owner decision from an owner, member or collaborator only, as for every owner wait |
| Tampering: a note names a wrong issue | The note only picks the options of a question; the owner's answer changes an edge, not the note |
| Repudiation: nobody can tell who broke a cycle | The answer is recorded with `campaign-record.ts decision` like the other cards |
| Information disclosure | None: the question holds the title and note it held before for other owner waits |
| Denial of service: notes that point at each other without end | the walk over a cycle only adds issues, and stops when a pass adds none |
| Elevation of privilege: a landed neighbour or a cycle answer opens another owner gate | Only an entry whose own wait is the cycle, with no owner label, is released or listed on the card |
| Elevation of privilege: a peer's claim hides an own pull request that needs work | Only live records of the same campaign directory and own-lane labels count, by the function `plan` and `check` already use |

## Execution Strategy & Stop Conditions
- An owner wait is not released by a landed blocker. A cycle must stay the exception, or a merged neighbour no longer frees it.
- If a cycle needs a generic Approve / Hold question, stop: Approve would not say which edge to break.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | `waitReason` reports a merge-order cycle as an owner wait, so an on-return question exists | `owner-gate.test.ts`, the three cycle tests |
| 2 | A blocked entry noted `investigator-escalated` or `dispatch-refused` gets no fix-round | `pareto-order.test.ts`, both notes |
| 3 | `check-batch` receives the peer claims | `wave-plan.test.ts`, a live peer record; `pareto-order.test.ts` |
| 4 | Each test failed before the fix | the old code run on the same inputs |

## Task Breakdown
- [ ] **Owner wait**: classify the cycle, ask once per cycle, keep the release on landing. — **AC**: row 1 holds, and a cycle whose other issue landed is released.
- [ ] **Running hold**: no fix-round while the note stands. — **AC**: row 2 holds.
- [ ] **Peer claims**: pass them to `checkBatch`. — **AC**: row 3 holds.

## Sprint Contract
Done means the acceptance criteria of the three tasks above.
