---
type: plan
status: current
review_trigger: "on ADR acceptance"
created: 2026-09-02
last_updated: 2026-09-02
issue: 737
---

# Plan - Issue #737

## Objective
`selectReviewFindings()` / `renderReviewMarkdown()` in `scripts/lib/promote-review-artifact.ts`
count `status: "deferred"` ledger rows toward the promoted review artifact's BLOCK/WARN totals
and verdict, inverting the outcome on every PR that carries a deferred finding (a deferred
finding is by definition filed elsewhere and non-blocking). Fix: exclude deferred rows from the
counted verdict while keeping them visible in the artifact's disclosure section, in a dedicated
"Deferred" table so a reader can see they were raised without them poisoning the LGTM/CHANGES
REQUESTED verdict.

## Touch-Paths
- `scripts/lib/promote-review-artifact.ts`
- `scripts/promote-review-artifact.test.ts`
- `fixtures/promote-review-artifact/deferred-only-ledger.json` (new)
- `fixtures/promote-review-artifact/deferred-multi-ledger.json` (new)

## Task Breakdown
- TDD baseline verification of the existing promote-review-artifact suite.
- Add two new deferred-row fixtures and three new/extended test cases proving the bug (red
  before the fix).
- Fix `renderReviewMarkdown` to partition findings into `blocking` (counted toward verdict) vs
  `deferred` (visible in a separate disclosure table, never counted).
- Verify integrity: both consuming test files green, diff scoped to the four Touch-Paths files.

## Outcome
See the working plan at `.blackhole/plans/issue-737.md` and the merged PR for issue #737 for
full task-level acceptance criteria and staged-artifact detail.
