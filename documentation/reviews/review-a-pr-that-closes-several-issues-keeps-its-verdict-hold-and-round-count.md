---
type: review
summary: "Review artifact for issue #3183 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-25
last_updated: 2026-12-25
issue: 3183
---

# Review: `claude/issue-3183` (38bc7b8)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #3196, branch `claude/issue-3183`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 2 BLOCK/WARN row(s) for issue #3183, 2 deferred |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/campaign-status/queue.ts:66` | V-DOCFACT-01 | **WARN** | The refusal of otherPrReason names two ways out, and in one documented state neither works. State: issue #1 is linked to PR #50, which merged with `Part of #1` (or `Closes #1` more than an hour ago) while the issue stayed open, and a follow-up PR #60 has `Closes #1`. syncQueue sets `linked-pr-landed #50` and leaves the loop before it links the open PR, so the entry keeps pr 50 on every sync, also after the owner re-routes it (status ready, note cleared: the next sync blocks it again with pr 50). Both recorders then answer `issue #1 is linked to PR #50, not #60: run the forge sync first, or name an issue of PR #60`, and #1 is the only issue of #60. The sync never changes that, so the review findings of #60 reach neither the ledger nor the queue. origin/main recorded both. The same dead end exists when #50 is still open and also closes #1 (the sync keeps the recorded link), and when the entry is adopted on #50. Why this is not a BLOCK: drainStep holds the landed entry for the owner on main too, so the planner does not start this review, nothing merges too early, and the refusal is an explicit exit 1. Ways out that I ran: clear `pr` on the entry and sync (it links #60), or `record-adoption.ts adopt --issue 1 --pr 60`. Smallest fix: name one of these in the message and in src/references/ci-diagnosis.md § Fix-loop routing (Refusals) for an old PR that merged or is still open. The dead link itself (forge-sync.ts, `facts.state === 'merged'` then `continue`) is pre-existing. |
| 2 | `scripts/lib/forge-sync.ts:455` | UNCODED | **INFO** | The first known limit in the PR body (pr-3183.md line 69) no longer describes this head. It says a CI fix round recorded for a new pull request before the sync has linked it is reset by that sync. I could not reproduce it. With entry #42 {pr:null}, a round recorded for PR 50 and then syncQueue linking PR 50 leaves review_iteration at 1; a changes_requested verdict gives the same. The same holds after an older PR 40 with 3 rounds was closed by a sync first: the count goes to 0, then 1, and stays 1 after the link. With #42 still linked to PR 40, planRecordCiFix refuses and writes nothing, so there is no round to lose. Commit 38bc7b824 removed the last path. Remove that bullet from the PR body before it is posted. No code change is needed and this does not hold the merge. |

### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/lib/pareto-order.ts:138` | V-PARETO-02 | WARN | Improvement for a separate issue, gain 6, effort 2. A trunk wait on one entry still does not hold the PR, and the new comment records it as a fact about one issue ('a trunk wait stay with their own entry'). queue-dag.md section Trunk-red parks the affected pull request, so it is a PR fact. Run with planWave: #1 blocked 'waiting-on-trunk-fix #9' and #2 approved on the same PR gives merge-gate for #2; with ci_watch 'needs-fix' on #2 it gives a ci-fix worker, which is the round on a parked PR that V-CI-02 forbids. The old prCarrier filter also skipped held siblings, and the issue's acceptance criteria do not name this case. | #3198 |
| 2 | `scripts/lib/pareto-order.ts:155` | UNCODED | INFO | A CI wait on one member does not hold the PR. With #3 {ci_watch:{pr:50,state:'awaiting-ci'}}, stuck or not, and approved siblings that have no ci_watch, planWave plans merge-gate through a sibling. origin/main does the same. It needs members with different ci_watch values, for example an issue that just joined the PR, because planCiDrain writes the same watch on all members. The merge gate reads CI again before a merge. | #3198 |
