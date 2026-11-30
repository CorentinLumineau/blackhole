---
type: review
summary: "Review artifact for issue #1680 (CHANGES REQUESTED)"
status: current
review_trigger: "on file change"
created: 2026-11-30
last_updated: 2026-11-30
issue: 1680
---

# Review: `blackhole/issue-1680` (5ea86d0)

**Verdict: CHANGES REQUESTED** — 2 BLOCK, 4 WARN at merge-readiness.

Diff: PR #1685, branch `blackhole/issue-1680`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 7 BLOCK/WARN row(s) for issue #1680 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `PR body:0` | V-PROOF-01 | **BLOCK** | User-visible change (status dashboard template published to consumer pages) has no `## Proof` section. The body has `## Verification` with commands and results, but the gate requires a `## Proof` section listing commands run, artifacts and pass/fail, or a concrete `unavailable: <reason>`. Add a `## Proof` section (a PATCH of the PR body via gh api suffices). |
| 2 | `commit 69042a69d, commit c5479a8f3:0` | V-REVIEW | **BLOCK** | Both commits carry a 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>' trailer. The repo rule forbids AI attribution in commits and PRs. Rewrite the two commits without the trailer and force-push the feature branch. |
| 3 | `src/references/coordinator-dashboard.md:198` | V-DOCFACT-01 | **WARN** | Prose now says the status script's markdown prints "Your decisions (N decisions waiting) — run /blackhole decide", but scripts/lib/campaign-status/dashboard.ts:368 still prints "### Decisions waiting for you (N) — ..." (run-state.test.ts:113 pins it). Likewise src/references/decision-parking.md:114 says the status page panels are "Your decisions", while html.ts:254 still renders section('Decisions waiting for you') (pinned by run-state.test.ts:115). The docs contradict the code; revert the prose rename for those surfaces, or rename the code and tests. |
| 4 | `src/references/decision-parking.md:114` | V-DOCFACT-01 | **WARN** | Prose still says the dashboard panel is titled 'Decisions waiting for you'. This PR renames the template heading to 'Your decisions'. src/references/status-page.md:209 describes the Data dashboard layout with the same old heading, and src/references/coordinator-dashboard.md:138,200 uses it for the coordinator dashboard panel (this one is plausibly a separate html.ts/dashboard.ts render, so its staleness is lower confidence). The plan's 'Documentation Impact: None' claim that no reference doc names the wording is wrong. Update the prose or file a follow-up. Low-confidence, advisory; V-DOCSYNC-01 does not apply because a UI heading is not an API, schema or config surface. |
| 5 | `src/references/status-page.md:209` | V-SCOPE-02 | **WARN** | Commit 161008b edits src/references/coordinator-dashboard.md, decision-parking.md and status-page.md plus their generated dist copies. The plan's Touch-Paths lists them as not touched ("Not touched: src/references/status-page.md") with Documentation Impact None, and the plan has no Scope Amendments entry. These files are outside the plan boundary; add a Scope Amendments widen entry or drop the prose changes. |
| 6 | `templates/status-dashboard/index.html:102` | V-INT-01 | **WARN** | Low-confidence, owner-approved text, so non-blocking. The parked-decisions panel heading is now "Your decisions", identical to the recorded-decisions panel heading at line 151 (id cd-dec-h). The page therefore has two h2 elements with the same text and different meaning. html.ts:163 and dashboard.ts:359 already use "Your decisions" for recorded decisions, so src/references/coordinator-dashboard.md:138 and :155 now use the same name for both panels. Consider a distinguishing label later if the owner agrees. |
| 7 | `PR #1685 / issue #1680:0` | V-GIT-01 | **INFO** | The pr-lint check fails with 'V-GIT-01: closing issue(s) #1680 lack the ready label'. The PR body has 'Closes #1680' and the code is fine, so this is a label state on the issue. It is for the orchestrator to resolve, and I did not touch it. |
