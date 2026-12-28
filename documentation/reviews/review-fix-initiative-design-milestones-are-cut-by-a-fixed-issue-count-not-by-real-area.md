---
type: review
summary: "Review artifact for issue #3840 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3840
---

# Review: `claude/issue-3840` (f03865c)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #3924, branch `claude/issue-3840`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 1 BLOCK/WARN row(s) for issue #3840 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/wave-group.ts:166` | V-PARETO-02 | **WARN** | The new retry covers one candidate step only. A group refused for a wait is not tried again when a later candidate, which does not belong to it, closes the wait. Repro (xs): #1 web/a.ts, milestone v1, depends_on 3; #3 web/d.ts, depends_on 2; #2 both paths, v1 gives [[2,3],[1]] instead of [[1,2,3]]. The numbering (2 3 1) gives [[1,3],[2]]. main gives [[1,2,3]] for both. A random-graph probe ended with two still-joinable milestones in 96 of 4000 designs (119 at 07c3af1); that count is an upper bound for this cause. File as a follow-up issue, for example a last merge pass until nothing changes. |
