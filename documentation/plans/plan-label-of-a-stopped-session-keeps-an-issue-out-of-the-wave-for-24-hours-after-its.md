---
type: plan
summary: "Label of a stopped session keeps an issue out of the wave for 24 hours after its claim ref is free"
status: archived
outcome: implemented
review_trigger: "on issue-close #2992"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2992"
track: standard
supersedes_adr: null
---

# Plan - Issue #2992

## Objective
The label of a session that stopped keeps an issue out of the wave only as long as its claim.

## Touch-Paths
- `scripts/wave-plan.ts`
- `scripts/wave-plan.test.ts`
- `scripts/lib/claim-ref.ts`
- `scripts/lib/claim-ref.test.ts`
- `scripts/lib/peer-campaigns.ts`
- `src/references/orchestrator-runtime.md`
- `src/references/orchestrator-dispatch.md`

## Documentation Impact
The two playbook sentences on `peer-claim` name the exception.

## Dependency Blast-Radius
- `peerView` serves `plan`, `check` and `check-batch`; the first two see the same holds.
- `labelClaims` itself is unchanged; `wave-plan.ts` is its only caller.
- `wave-plan` now makes one `git ls-remote` for the labelled issues, only when a label holds something. `check-batch` makes none, because no label hold changes its verdict.

## Critical Files
- `scripts/wave-plan.ts`

## Codebase Conventions
- Claim refs are read through `gitClaimStore` and judged in `scripts/lib/claim-ref.ts`.
- The peer view never fails the plan: what it cannot read keeps its hold and is named on stderr.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- **Root cause**: `labelClaims` reads a label as a live claim. The label has a 24-hour lease, the claim behind it 2 hours.
- **Chosen**: drop a label hold when the claim is still held, past its lease and open to this session.
- **A free claim keeps the hold**, other than the issue proposed: a release takes the label off, so a label beside a released claim was put there later, by a tool that writes no claim ref.
- **Not enough**: "the claim is mine". Two sessions of one campaign folder are the same holder, and one of them may publish no record. An own claim inside the lease therefore still holds.
- **Rejected**: shorten the label lease. Campaigns without claim refs depend on it.
- If an issue with a live claim is offered, stop.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | A label whose claim was left behind holds nothing | "the label of a stopped session holds its unit only as long as its claim" |
| 2 | A live claim, a released one, an issue without a ref and unreadable refs keep the hold | the same case, and "isClaimAbandoned" |

## Task Breakdown
- [ ] **Judge the claim**: `isClaimAbandoned`. — **AC**: an expired claim is; a free one and an own one inside the lease are not.
- [ ] **Use it in the wave plan**. — **AC**: rows 1 and 2 hold.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.
