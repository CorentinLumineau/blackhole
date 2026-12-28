---
type: plan
summary: "[Kaizen] findLineRuleViolations matches HARDCODED_TMP_RE into trailing comments and lets commented cleanup bypass no-uncleaned-tempdir"
status: archived
outcome: implemented
review_trigger: "on issue-close #3852"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3852"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3852

## Objective
Issue #3852 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] findLineRuleViolations matches HARDCODED_TMP_RE into trailing comments and lets commented cleanup bypass no-uncleaned-tempdir.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3863, branch `antigravity/issue-3852`, head `bb3b49db5f1bbf15490f12e58637efb2c7d844a3`. Another campaign lane wrote the code.
- **What it does**: The pull request changes the test-hygiene check to read TypeScript tokens instead of raw lines. The Bun.sleep and temp-directory cleanup rules now look only at code with comments and strings stripped, so commented or quoted cleanup no longer counts. The hardcoded /tmp/ rule looks only at string and template literals, so comments are ignored, and it now also detects paths in multi-line templates and with escaped slashes.
- **Source files**: `scripts/checks/test-hygiene.check.ts`.
- **Specs**: `scripts/verify.test-hygiene.test.ts`. The added tests cover the two issue scenarios (a /tmp/ path in a trailing comment, and commented or quoted cleanup) and the line reported for later-line, multi-line and escaped /tmp/ literals.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3863.
