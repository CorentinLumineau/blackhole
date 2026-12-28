---
type: plan
summary: "[Kaizen] findHeredocDocWrites ignores heredoc end delimiters, flagging blockquote body lines and misreporting line numbers"
status: archived
outcome: implemented
review_trigger: "on issue-close #3851"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3851"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3851

## Objective
Issue #3851 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] findHeredocDocWrites ignores heredoc end delimiters, flagging blockquote body lines and misreporting line numbers.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3861, branch `antigravity/issue-3851`, head `8046683d83ecdcd129548812c6f4c0a9628c5153`. Another campaign lane wrote the code.
- **What it does**: The pull request changes the prose-heredoc check (V-PROSE-01) so that it reads heredoc delimiters and skips heredoc bodies inside Markdown fences, and reports each offending heredoc at its own line. `cat <<` text in a comment or in most same-line quoted strings no longer opens a body. A body with no closing delimiter, or one that holds a `<<`, is still scanned line by line. It also removes a fence's list indentation before scanning and reads CRLF files like LF files.
- **Source files**: `scripts/checks/prose-heredoc.check.ts`.
- **Specs**: `scripts/verify.prose-heredoc.test.ts`. The tests cover body skipping and line attribution for both issue scenarios, indented fences, `<<-`, line continuations, delimiter forms, here-strings, CRLF, and openers in comments, quoted strings, strings spanning lines and command substitutions.
- **Documentation**: the diff changes no documentation page.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3861.
