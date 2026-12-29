---
type: review
summary: "Review artifact for issue #3982 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-29
last_updated: 2026-12-29
issue: 3982
---

# Review: `claude/issue-3982` (2a07757)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #3989, branch `claude/issue-3982`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 1 BLOCK/WARN row(s) for issue #3982 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/land/gates-local.ts:200` | V-PARETO-02 | **WARN** | Pre-existing, on an unchanged line, not a merge blocker. A direct member whose depends_on or merge_after/stacked_on names an issue folded into the same pull request waits forever at gate 1. Input: #5 {pr:50, folded_into:70, status:in-flight} and #7 {pr:70, depends_on:[5]}, or {merge_after:[5], stacked_on:5}. The result is wait/order, 'waits on #5', on both origin/main and the head, although #5 can only finish when PR 70 lands. The documented stack fold writes merge_after and stacked_on on the child, and no script was seen to clear them after a fold. Candidate follow-up: have gate 1 treat issues folded into this pull request as landing with it in the merge-order edges too. |
