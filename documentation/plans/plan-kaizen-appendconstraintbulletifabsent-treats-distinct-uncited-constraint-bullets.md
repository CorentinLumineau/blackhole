---
type: plan
summary: "[Kaizen] appendConstraintBulletIfAbsent treats distinct uncited constraint bullets as duplicates because null === null"
status: archived
outcome: implemented
review_trigger: "on issue-close #3847"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3847"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3847

## Objective
Issue #3847 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] appendConstraintBulletIfAbsent treats distinct uncited constraint bullets as duplicates because null === null.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3857, branch `antigravity/issue-3847`, head `66a251f0a2a4b3571648ffd051a2ddc79b2087e4`. Another campaign lane wrote the code.
- **What it does**: The pull request changes how appendConstraintBulletIfAbsent decides that a constraint bullet is already in ARCHITECTURE.md. A cited bullet is still matched by its trailing citation, while an uncited bullet is now matched by its exact trimmed text, so a new uncited bullet is no longer skipped because the file already holds another uncited one. The staged promotion sweep uses the same function, so its carried or not-carried result changes the same way, and the three built plugin copies are regenerated.
- **Source files**: `scripts/lib/carry-markdown.ts`.
- **Specs**: `scripts/lib/carry-markdown.test.ts`. The added test covers that a distinct uncited bullet is appended and that an identical or whitespace-padded uncited bullet is not appended again.
- **Documentation**: the diff changes no documentation page. The diff also carries 3 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3857.
