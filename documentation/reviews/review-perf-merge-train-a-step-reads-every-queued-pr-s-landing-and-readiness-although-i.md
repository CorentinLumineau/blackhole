---
type: review
summary: "Review artifact for issue #3238 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3238
---

# Review: `claude/merge-train-stop-at-chosen` (91a8a04)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3239, branch `claude/merge-train-stop-at-chosen`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 0 BLOCK/WARN row(s) for issue #3238, 2 deferred |

## Findings

_No BLOCK/WARN findings at merge-readiness._


### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/merge-train.ts:153` | V-PARETO-02 | WARN | A PR the step does not read keeps its old gate_absent_since, so it can be reported stuck too early. Input: 6 queued PRs; #6 has checks-pending at t=0, goes green while unread as #1-#5 merge every 6 min, and is pending again at its first read (t=36 min). Head reports `stuck (checks pending for 36 min)`; origin/main reports `waiting (checks pending)`. This is the opposite direction from the accepted trade-off: the issue comment, merge-gate.md and the PR body ("The alert comes later") only cover a later alert. It changes the report only, not which PR merges, and the next read that finds the PR ready clears the timer. Fits the planned follow-up, for example clearing or re-basing the timer of an unread entry. | #3918 |
| 2 | `scripts/merge-train.ts:152` | V-PARETO-02 | WARN | Low-confidence whether this is intended; verify before acting. The unread branch keeps a stored `stuck` from last_class, but treats `blocked` only by status. A PR that classifyPr blocked (needs-chef, gate-failure, not-mergeable) stays status queued. Input: [{pr:1},{pr:2,last_class:'blocked',last_reason:'needs-chef'}] with #1 ready. Head reports #2 as `waiting (not read: #1 merges first)`; origin/main reports `blocked (needs-chef)`. The new merge-gate.md bullet says unread PRs are reported `blocked` or `stuck` with their stored reason. Report only; nothing merges differently. [low-confidence finding: verify before acting — confidence 65] | #3918 |
