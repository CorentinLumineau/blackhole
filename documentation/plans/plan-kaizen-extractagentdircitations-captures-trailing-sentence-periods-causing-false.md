---
type: plan
summary: "[Kaizen] extractAgentDirCitations captures trailing sentence periods, causing false-positive V-AGENTDIR-01 failures"
status: archived
outcome: implemented
review_trigger: "on issue-close #3872"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3872"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3872

## Objective
Issue #3872 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] extractAgentDirCitations captures trailing sentence periods, causing false-positive V-AGENTDIR-01 failures.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3883, branch `antigravity/issue-3872`, head `04488742c248ac684728892fc44bae344164ecd2`. Another campaign lane wrote the code.
- **What it does**: The pull request changes extractAgentDirCitations so that trailing periods are removed from extracted skills/blackhole/ citation paths, along with the punctuation it already removed. A citation of an existing file that ends a sentence now resolves in the V-AGENTDIR-01 check instead of being reported as missing. Citations of missing files are still reported, now without the trailing period. It also adds two regression tests.
- **Source files**: `scripts/checks/agent-dir-citations.check.ts`.
- **Specs**: `scripts/verify.agent-dir-citations.test.ts`. The new tests cover period removal on a sentence-ending citation, and that such a citation resolves for an existing file while a non-existent one is still reported.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3883.
