---
type: plan
summary: "Claim ref of a stopped session blocks the same lane for 6 hours with the local state store"
status: archived
outcome: implemented
review_trigger: "on issue-close #2951"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2951"
track: standard
supersedes_adr: null
---

# Plan - Issue #2951

## Objective
With the local state store, the claim of a stopped session no longer blocks the next session of the same lane on the same machine for more than 2 hours.

## Touch-Paths
- `scripts/lib/claim-ref.ts`
- `scripts/lib/claim-ref.test.ts`
- `src/references/orchestrator-dispatch.md`
- `documentation/decisions/ADR-139-one-declared-lifecycle.md`
- Build outputs of the first and the third

## Documentation Impact
`src/references/orchestrator-dispatch.md` and ADR-139 § 5 say who takes an expired claim over without the 4 hours.

## Critical Files
- `scripts/lib/claim-ref.ts`

## Dependency Blast-Radius
The claim record is read by `scripts/claim.ts`, `scripts/initiative-claim.ts`, `scripts/record-group.ts`, `scripts/forge-sync.ts` and `scripts/lib/claim-sync.ts`. All pass the holder through and compare lane and holder only; `standingOf` alone reads the new field.

## Codebase Conventions
- `standingOf` is the only place that judges a claim.
- Claim refs of a public repository are public: host names and paths are stored as hashes only.
- A record field that this code cannot read is left out, and the longer wait applies.

## Database/API Schema Changes
The claim record gains the optional field `host`. A record without it, from an older version, keeps the 6-hour wait. An older version ignores the field.

## Execution Strategy & Stop Conditions
- Option 2 of the issue. Option 1, a command that frees the claim, does not help when a session crashes, and that is the common way to stop.
- The 2-hour lease stays for everyone. If a renewed claim could be taken over, stop.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | A stopped session blocks the same lane on the same host for at most 2 hours | `claim-ref.test.ts`, "a new worktree on the same host takes over the claim of a stopped session after the lease", on a real remote |
| 2 | A claim that is still renewed is never taken over | `claim-ref.test.ts`, "same lane and host, still renewed" |
| 3 | A holder on another host waits the full 6 hours | `claim-ref.test.ts`, "another host, in the grace" and "past the grace" |

## Task Breakdown
- [ ] **Host in the record**: a hash of host name, home directory, account and repository. — **AC**: two campaign folders have the same value only when all four are the same.
- [ ] **Takeover**: `standingOf` leaves out the grace for the same lane and host. — **AC**: rows 1 to 3 hold.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.
