---
type: review
summary: "Review artifact for issue #1406 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-11-30
last_updated: 2026-11-30
issue: 1406
---

# Review: `blackhole/issue-1406` (812e9c1)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #1701, branch `blackhole/issue-1406`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #1406 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `scripts/lib/campaign-status/types.ts:533` | V-SCOPE-02 | **INFO** | types.ts gains the additive RunPanel.mercure_unreviewed field. The file is outside the plan's Touch-Paths, but the PR body discloses it, and the plan's own stop condition allowed the row only if status-coverage stayed green. The field is additive, and Protocol Conformance passed. Table severity is WARN, so it does not block. |
| 2 | `scripts/mercure-drift-issue.test.ts:68` | V-TEST-05 | **INFO** | The 'body names no consumer repository' test injects extra properties (consumer, path) into the companion object. issueBody never reads them, so the assertions pass whatever the builder does with other inputs. They are close to unfalsifiable. The body also embeds installed/reviewed strings from run-context.json unchanged. Low confidence, advisory WARN. Consider a sentinel through the real inputs (host, installed) or a fixed-body snapshot. |
| 3 | `scripts/mercure-drift-issue.ts:17` | V-PARETO-02 | **INFO** | Dedup lists issues with state all and limit 500 on a repo with well over 1700 issues. A drift issue closed without a watermark bump, then 500 or more newer issues later, falls out of the window and could be re-filed by the next launch. Every launch also pulls 500 issues. Improvement candidate: search by title prefix instead of a bounded list. gain 3, effort 3. Low confidence, not a merge blocker. |
