---
type: plan
summary: "Specs for the producer check of the 403 fallback and the red stop of the target walk-back"
status: archived
outcome: implemented
review_trigger: "on issue-close #3191"
created: 2026-12-24
last_updated: 2026-12-24
issue: "#3191"
track: quick
supersedes_adr: null
---

# Plan - Issue #3191

## Objective
Removing one of these stops of the merge gate makes a spec fail.

## Touch-Paths
- `scripts/lib/merge-gate/pr-readiness.test.ts`
- `scripts/lib/merge-gate/merge-train.test.ts`
- `documentation/reference/decision-log.md` (the decision records)

## Documentation Impact
None: no behaviour changes.

## Approach
- **Chosen**: cases through `prReadiness` and `evaluateTargetHealth`, with the readers the specs already use.
- **Rejected**: export `gateChecksFromRuns` and test it alone. It would widen the module for a test, and would not show that the block reaches the owner.

## Task Breakdown
- [ ] **Fallback**: a success of another workflow, of another event, or two unproved producers; a cancelled run whose own jobs cannot be read. — **AC**: each guard removed makes a case fail.
- [ ] **Walk-back**: a red check on a commit in between, green below. — **AC**: the red stop removed makes the case fail.
- [ ] No production file changes.
