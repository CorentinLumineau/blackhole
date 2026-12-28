---
type: plan
summary: "[Kaizen] V-ADR-06 reads a prose mention of the amendments heading as the section itself"
status: archived
outcome: implemented
review_trigger: "on issue-close #3905"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3905"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3905

## Objective
Issue #3905 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] V-ADR-06 reads a prose mention of the amendments heading as the section itself.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3923, branch `claude/issue-3905`, head `ef9a1fc501485ea20245276bc6be5a1b4a78f330`. This campaign wrote the code.
- **What it does**: The V-ADR-06 check now recognises the post-acceptance amendments section of a decision record only when it is a real level-2 heading outside fenced code blocks, using the shared heading reader. The presence test and the issue lookup read the same bounded section, so a prose mention no longer counts as the section or hides the real one further down. The design aggregation script, which uses the same presence test, behaves accordingly, and the generated plugin copies carry the same change.
- **Source files**: `scripts/checks/adr-supersession.check.ts`.
- **Specs**: `scripts/verify.adr-supersession.test.ts`. The added tests cover a prose mention with no section, a heading inside a fenced block, a prose mention before the real section, an issue cited after the section ends, and CRLF line endings.
- **Documentation**: the diff changes no documentation page. The diff also carries 3 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3923.
