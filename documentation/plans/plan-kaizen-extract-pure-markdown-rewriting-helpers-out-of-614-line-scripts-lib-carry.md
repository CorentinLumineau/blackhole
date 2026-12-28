---
type: plan
summary: "[Kaizen] Extract pure Markdown rewriting helpers out of 614-line scripts/lib/carry-staged-artifacts.ts"
status: archived
outcome: implemented
review_trigger: "on issue-close #3317"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3317"
track: skip
route: {"task_type":"refactor","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3317

## Objective
Issue #3317 needs no implementation plan: its route is `plan_mode: skip` (`task_type: refactor`), and it asks for the pure Markdown rewriting helpers of `scripts/lib/carry-staged-artifacts.ts` to move into `scripts/lib/carry-markdown.ts`, re-exported from the original module, and for the root index regeneration tail of `carryManifest` to become a focused helper.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, while the review was in progress; it is not a plan that preceded the code.

- **Implementation**: PR #3326, branch `antigravity/issue-3317`, head `0cc0cdb50b5f9aba4396c16f5ba7f297dc7d1956`. Another campaign lane wrote the code.
- **What it does**: moves `rewriteInvestigatorFrontmatter`, `citationSuffix`, `activeConstraintsBullets`, `appendConstraintBulletIfAbsent` and `appendPipeTableRowIfAbsent`, with their private helpers and constants, into `scripts/lib/carry-markdown.ts`, and moves the root `documentation/INDEX.md` regeneration tail into the private helper `regenerateRootDocIndex`.
- **Source file**: `scripts/lib/carry-staged-artifacts.ts` and `scripts/lib/carry-markdown.ts`.
- **Specs**: `scripts/lib/carry-markdown.test.ts` (new).
- **Documentation**: the diff changes no documentation page; it also carries the rebuilt plugin copies of the two modules.
- **API surface**: `scripts/lib/carry-staged-artifacts.ts` re-exports the five moved functions, so its exports do not change.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3326.
