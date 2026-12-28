---
type: plan
summary: "mergeQueueJson: two copies claiming different milestones of one initiative lose the second claim's milestone state"
status: archived
outcome: implemented
review_trigger: "on issue-close #3723"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3723"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3723

## Objective
Issue #3723 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: mergeQueueJson: two copies claiming different milestones of one initiative lose the second claim's milestone state.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3917, branch `claude/issue-3723-initiatives-batch`, head `250d0289defd4badad878663b708af871faeb77f`. Another campaign lane wrote the code.
- **What it does**: When two copies of the queue changed one initiative and kept the same milestone ids and issues, its milestones now merge three-way by id, so claims on different milestones both survive. A redesigned plan still wins whole. A milestone that ended in either copy stays ended, and if the merged dependencies would be refused by the write guard the winning copy's milestones hold whole.
- **Source files**: `scripts/lib/initiative-design.ts`, `scripts/lib/state-branch.ts`.
- **Specs**: `scripts/lib/initiative-design.test.ts`, `scripts/lib/state-branch.test.ts`. Specs cover two copies claiming different milestones, a stale copy against an already ended milestone, two depends_on edits that close a cycle, and a redesigned plan against a claim on the old one.
- **Documentation**: `documentation/decisions/ADR-085-initiatives-in-queue-state.md`. The diff also carries 6 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3917.
