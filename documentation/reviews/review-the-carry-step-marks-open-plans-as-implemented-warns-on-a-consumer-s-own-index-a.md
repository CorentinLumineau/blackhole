---
type: review
summary: "Review artifact for issue #4007 (LGTM)"
status: current
review_trigger: "on file change"
created: 2027-01-02
last_updated: 2027-01-02
issue: 4007
---

# Review: `claude/issue-4007-carry-open-plan` (06faa6c)

**Verdict: LGTM** — 0 BLOCK, 3 WARN at merge-readiness.

Diff: PR #4008, branch `claude/issue-4007-carry-open-plan`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #4007 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `documentation/reviews/review-fix-carry-keep-an-open-issue-s-plan-current-and-stop-warning-on-a-consumer-s-own-ind.md:13` | V-DOCFACT-01 | **WARN** | The committed review document says 'Verdict: LGTM - 0 BLOCK, 0 WARN at merge-readiness', and its summary and INDEX row say LGTM. It was committed before the campaign review; the PR still carries review:pending. It is also not the file the merge gate expects: scripts/check-review-artifact.ts at 911ff3fd2 exits 1 with 'PR missing documentation/reviews/review-the-carry-step-marks-open-plans-as-implemented-warns-on-a-consumer-s-own-index-a.md' (name derived from the issue title, which was never renamed). Expected consequence (reasoned): promotion at merge-readiness adds a second review document and leaves this one in the repository. The PR body line 'Promoted Review Artifact: ... (from ledger issue #4007)' names this file; I found no finding row for #4007 or #4008 in this campaign's ledger, and the state branch ledger predates the issue. Suggested fix: remove this document and its INDEX row and let the promotion step write it. |
| 2 | `scripts/lib/carry-writer.ts:91` | V-PARETO-02 | **WARN** | Improvement, not an AC2 failure: a blackhole-generated root index that is damaged is classed the same as a consumer-owned one. With unresolved merge conflict markers, isRegenerableRootIndex returns false (executed), so the carry now prints a note that gate 10 says needs no action, and the carried document is not indexed; before this change it was a skipped entry. A conflict-marker check could keep that case a skipped entry. Gain 3, effort 2 (priority 27, below the filing floor). |
| 3 | `scripts/lib/staged-promotion-sweep.ts:137` | V-PARETO-02 | **WARN** | Outside the diff: the carried_out_of_date advice says to delete the target and run carry-staged-artifacts.ts again, without naming --issue-stays-open. Followed literally on a PR that leaves its issue open, it archives the plan. Gate 10 does say every carry of a PR takes the same flag. Add that to the message. Gain 3, effort 1 (priority 30). |
