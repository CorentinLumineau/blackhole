---
type: review
summary: "Review artifact for issue #4010 (LGTM)"
status: current
review_trigger: "on file change"
created: 2027-01-02
last_updated: 2027-01-02
issue: 4010
---

# Review: `antigravity/issue-4010` (7e6739d)

**Verdict: LGTM** — 0 BLOCK, 3 WARN at merge-readiness.

Diff: PR #4050, branch `antigravity/issue-4010`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #4010 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/new-file-test-pairing.ts:1` | V-PARETO-02 | **WARN** | The documented reviewer call passes the whole base file list as one argument; on this repository it fails with Argument list too long, so the new-file test pairing check cannot run. Accept file paths for the lists. Gain 3, effort 3, priority 24 (below the filing floor) |
| 2 | `src/references/review-core.md:442` | V-INT-01 | **WARN** | Rule 2 decides 'own campaign branch' from `catchup.lane` or 'the `--lane` the dispatch names', but nothing hands the reviewer a lane. `review-core.md` § Reviewer prompt requirements and `phase-review.md` § Reviewer prompt must include list none, `reviewer.md` and `audit-context.ts` never mention one, and this repo's config has no `catchup.lane`. In a run pinned with `--lane antigravity`, the reviewer falls back to `claude/` and `blackhole/`. Its own `antigravity/issue-N` PR, held by another lane's leftover label, then matches rule 3, and V-AUTO-03 is skipped on a PR of that campaign. A `claude/issue-N` PR is counted as own and blocked, which is the disagreement the issue reports. Rule 2 can also miss with a lane set: forge-sync counts a non-lane head as own by the lane label (`forge-sync.ts:186-188`), and a second lane label still holds the entry. Fix: make the pinned lane a named input of the reviewer dispatch. The consequence is judged by reading, not run. |
| 3 | `src/references/review-core.md:452` | V-DOCFACT-01 | **WARN** | For an own-lane PR with no route, the new section names `phase-review.md` § Own-lane PR with no recorded route, which says `drainStep` returns `router`. That is false for the held case that rule 2 (lines 440-441) counts as own-lane. `FOREIGN_HOLD` (`pareto-order.ts:31`) returns first, and `drainStep({pr:91, status:'blocked', notes:'another lane: in-progress:lane-b'})` returned `{"kind":"held","reason":"foreign"}`. While the hold stands, the review blocks on V-AUTO-03 and the drain never schedules the named recovery. Fix: say that the leftover label must be cleared first, or that the router steps are run by hand for a held own branch. |
