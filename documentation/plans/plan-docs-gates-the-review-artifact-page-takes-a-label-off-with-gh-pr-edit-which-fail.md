---
type: plan
summary: "docs(gates): the review-artifact page takes a label off with gh pr edit, which fails on gh older than 2.47"
status: archived
outcome: implemented
review_trigger: "on issue-close #3305"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3305"
track: skip
route: {"task_type":"docs","plan_mode":"skip","security_review_required":false}
---

# Plan - Issue #3305

## Objective
Issue #3305 needs no implementation plan: its route is `plan_mode: skip` (`task_type: docs`), and it asks for the review-artifact gate page to remove the `review:pending` label with the REST call instead of `gh pr edit`, and for no other page under `src/` to tell an agent to run `gh pr edit`.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, while the review was in progress; it is not a plan that preceded the code.

- **Implementation**: PR #3310, branch `antigravity/issue-3305`, head `f69897f731072e8b62c958a53f0bd717c3081d4b`. Another campaign lane wrote the code.
- **What it does**: the page names `gh api -X DELETE repos/<owner/name>/issues/<P>/labels/review:pending`. The remaining mentions of `gh pr edit` under `src/`, in `src/agents/implementer.md` and `src/references/merge-gate.md`, are warnings against it.
- **Source file**: `src/references/gate-modules/11-promote-review-artifact.md`.
- **Specs**: the diff adds or changes no test.
- **Documentation**: the change is itself to a reference page; the diff also carries its rebuilt copies.
- **API surface**: none. No exported function, schema or config key changes.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3310.
