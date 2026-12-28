---
type: plan
summary: "fix(initiative-design): agent:* routing labels exclude ready issues as claimed"
status: archived
outcome: implemented
review_trigger: "on issue-close #3839"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3839"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3839

## Objective
Issue #3839 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: fix(initiative-design): agent:* routing labels exclude ready issues as claimed.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3917, branch `claude/issue-3723-initiatives-batch`, head `250d0289defd4badad878663b708af871faeb77f`. Another campaign lane wrote the code.
- **What it does**: The initiative design step now counts only an in-progress:* label, a dispatch or a park_kind as a claim. A ready issue that carries only an agent:* routing label is a design candidate, and the claim step still drops issues held by another lane. ADR-085 states the rule and records the change as an amendment.
- **Source files**: `scripts/lib/initiative-design.ts`, `scripts/lib/state-branch.ts`.
- **Specs**: `scripts/lib/initiative-design.test.ts`, `scripts/lib/state-branch.test.ts`. A spec checks that an agent:* issue is a candidate and is grouped into a milestone while an in-progress:* issue is excluded as claimed.
- **Documentation**: `documentation/decisions/ADR-085-initiatives-in-queue-state.md`. The diff also carries 6 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3917.
