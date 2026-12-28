---
type: plan
summary: "[Kaizen] parseSectionLineCounts overwrites earlier sections on duplicate headings, bypassing V-CONTENTGATE-01/02"
status: archived
outcome: implemented
review_trigger: "on issue-close #3874"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3874"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3874

## Objective
Issue #3874 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] parseSectionLineCounts overwrites earlier sections on duplicate headings, bypassing V-CONTENTGATE-01/02.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3912, branch `claude/issue-3874-checks-batch`, head `d007fafdb3b77769a663dd11a3c184af1826c2d9`. Another campaign lane wrote the code.
- **What it does**: parseSectionLineCounts in scripts/checks/content-gates.check.ts no longer overwrites an earlier section's line count when a later heading has the same text. A key that is already taken gets ' (line N)' appended until it is free. The return type is unchanged.
- **Source files**: `scripts/checks/config-registration.check.ts`, `scripts/checks/content-gates.check.ts`, `scripts/lib/retired-config-registry.ts`.
- **Specs**: `scripts/verify.config-registration.test.ts`, `scripts/verify.content-gates.test.ts`. Specs in scripts/verify.content-gates.test.ts cover the duplicate H3 heading case with its violation and warning, a heading that already reads like a suffixed key, and three identical headings.
- **Documentation**: the diff changes no documentation page. The diff also carries 6 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3912.
