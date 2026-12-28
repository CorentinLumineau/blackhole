---
type: plan
summary: "[Kaizen] hasPostAcceptanceAmendmentCitingIssue uses substring includes(), allowing #7120 to satisfy a supersession check for #712"
status: archived
outcome: implemented
review_trigger: "on issue-close #3849"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3849"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3849

## Objective
Issue #3849 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] hasPostAcceptanceAmendmentCitingIssue uses substring includes(), allowing #7120 to satisfy a supersession check for #712.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3858, branch `antigravity/issue-3849`, head `318fd87202da57389e1fcd5d3b97c6042b21cd4f`. Another campaign lane wrote the code.
- **What it does**: The pull request changes how the ADR supersession check decides whether an ADR's Post-acceptance amendments section cites an issue: the issue reference must now not be followed by another digit, so a citation of #7120 no longer counts for #712. The reference is also trimmed, and an empty, blank or bare # reference now matches nothing. The generated copies of the check are rebuilt.
- **Source files**: `scripts/checks/adr-supersession.check.ts`.
- **Specs**: `scripts/verify.adr-supersession.test.ts`. The added tests cover the #712 versus #7120 prefix collision, citations followed by punctuation or end of text, space-padded references, and empty, blank or bare # references.
- **Documentation**: the diff changes no documentation page. The diff also carries 3 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3858.
