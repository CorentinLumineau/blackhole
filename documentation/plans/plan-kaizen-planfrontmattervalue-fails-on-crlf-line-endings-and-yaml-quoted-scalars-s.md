---
type: plan
summary: "[Kaizen] planFrontmatterValue fails on CRLF line endings and YAML-quoted scalars, silently dropping required audit modules"
status: archived
outcome: implemented
review_trigger: "on issue-close #3845"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3845"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3845

## Objective
Issue #3845 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] planFrontmatterValue fails on CRLF line endings and YAML-quoted scalars, silently dropping required audit modules.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3855, branch `antigravity/issue-3845`, head `b1a427c654df4a5438444a51e52e06ad2b34a8e8`. Another campaign lane wrote the code.
- **What it does**: The pull request changes how planFrontmatterValue reads a plan's frontmatter when deciding which on-demand reviewer audit modules are required. It now takes the frontmatter block from the shared parseMdFrontmatter and strips surrounding quotes with the shared unquote, so CRLF plan files and quoted scalars trigger modules 08 and 16 where they were previously skipped. Regression tests are added and the three generated copies of the script are rebuilt.
- **Source files**: `scripts/lib/audit-module-triggers.ts`.
- **Specs**: `scripts/lib/audit-module-triggers.test.ts`. The added tests cover CRLF frontmatter, single- and double-quoted and mismatched-quote scalars, trailing whitespace after the closing fence, a value on the next line, and a body line that must not be read as frontmatter.
- **Documentation**: the diff changes no documentation page. The diff also carries 3 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3855.
