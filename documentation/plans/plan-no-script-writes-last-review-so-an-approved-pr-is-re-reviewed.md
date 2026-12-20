---
type: plan
summary: "Plan for issue 2628: scripts/record-review.ts records a review aggregate into the findings ledger and the queue entry's last_review and review_iteration through the state write guard, so an approved PR is not re-reviewed"
status: archived
outcome: implemented
review_trigger: "on issue-close #2628"
created: 2026-12-20
last_updated: 2026-12-20
related: [src/references/phase-review.md, src/references/queue-dag.md]
---

# Plan: record-review script (issue 2628)

Objective: add `scripts/record-review.ts` (pure planner in `scripts/lib/record-review.ts`) so one command appends the aggregate's findings to the ledger, resolves rechecked rows and writes `last_review` plus `review_iteration`, never on an `error` aggregate; `phase-review.md` and `queue-dag.md` name it.

Tasks: red-first tests for the planner and CLI, implement, update the two references, rebuild.
