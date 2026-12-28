---
type: plan
summary: "[Kaizen] parseCitationCell corrupts file path on multi-level §N.M with parenthetical and misparses spaced § N"
status: archived
outcome: implemented
review_trigger: "on issue-close #3880"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3880"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3880

## Objective
Issue #3880 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] parseCitationCell corrupts file path on multi-level §N.M with parenthetical and misparses spaced § N.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3886, branch `antigravity/issue-3880`, head `43ca254d3efa1893c156a5a6181e4010ecbe17a2`. Another campaign lane wrote the code.
- **What it does**: The pull request changes two regular expressions in `parseCitationCell` (`scripts/checks/vcode-citation.check.ts`). A spaced numeric reference such as `reviewer.md § 1` now parses as `§1`, so it resolves only against a numbered `## 1.` style heading (with the existing whole-file fallback) instead of prefix-matching any heading that starts with `1`. A multi-level reference with a space after `§` or a trailing parenthetical now yields the bare file name rather than leaving the section reference inside the path. Regression tests for these forms are added.
- **Source files**: `scripts/checks/vcode-citation.check.ts`.
- **Specs**: `scripts/verify.vcode-citation.test.ts`. The added tests cover spaced `§ N` with and without a parenthetical, multi-level `§N.M` with a space and/or a parenthetical, and resolution of spaced `§ 1` to heading `1.` rather than `10.`.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3886.
