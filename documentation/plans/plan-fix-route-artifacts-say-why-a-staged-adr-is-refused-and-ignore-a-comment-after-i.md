---
type: plan
summary: "fix(route-artifacts): say why a staged ADR is refused, and ignore a comment after its status"
status: archived
outcome: implemented
review_trigger: "on issue-close #3022"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#3022"
---

# Plan - Issue #3022

## Objective
When the PR gate refuses a staged ADR because the base still proposes it, it says so, and a comment after a status changes nothing.

## Touch-Paths
- `scripts/lib/route-artifacts.ts`
- `scripts/route-artifacts.ts`
- `scripts/lib/route-artifacts.test.ts`
- `scripts/route-artifacts.test.ts`
- `src/references/phase-implement.md`
- `src/references/audit-modules/25-staged-artifact-carry-audit.md`
- `fixtures/evals/fixtures.lock.json`
- the generated trees of `bun run build`

## Documentation Impact
The two references describe the ADR exception where they state when a staged document counts as landed.

## Critical Files
- `scripts/lib/route-artifacts.ts`

## Codebase Conventions
- The CLI prints one reason per gap, prefixed with the issue and `V-AUTO-03`; the library decides, the CLI prints.
- `src/` is edited, the plugin trees are generated.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- Tests first, through the CLI against a real git checkout, as the existing ones do.
- A change to the audit module makes the lock of the reviewer fixtures stale: write the lock again and name it in the pull request.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | The refusal of an undecided ADR names its reason; the other message is unchanged | `route-artifacts.test.ts` compares both messages |
| 2 | Both references describe the exception | the diff |
| 3 | A comment after the status changes nothing | `route-artifacts.test.ts` with a `#` and an HTML comment on either side |

## Task Breakdown
- [ ] **Return the reason with the gap and read the status without its comment**. — **AC**: rows 1 and 3 hold.
- [ ] **Correct the two references**. — **AC**: row 2 holds.

## Sprint Contract
Done means the acceptance criteria of the two tasks above.
