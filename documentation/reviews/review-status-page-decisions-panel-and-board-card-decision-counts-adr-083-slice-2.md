---
type: review
summary: "Review artifact for issue #2059 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-08
last_updated: 2026-12-08
issue: 2059
---

# Review: `blackhole/issue-2059` (80294fe)

**Verdict: LGTM** — 0 BLOCK, 3 WARN at merge-readiness.

Diff: PR #2072, branch `blackhole/issue-2059`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #2059, 2 deferred |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `PR #2072 body (## Blast-Radius Evidence):1` | V-INT-05 | **WARN** | reasoned line: the bun test line ran on the earlier head; CI on 80294fe9a verifies the suite and verify.ts. Not executed against 80294fe9a by the worker, and it sits beside a line labelled executed for verify.ts 116/116. CI log on 80294fe9a confirms 7612 pass and 116/116; the blocking requirement is met by the two executed git-diff lines on the current head. |
| 2 | `PR #2072 body (## Blast-Radius Evidence):2` | V-INT-05 | **WARN** | reasoned line: 'dashboard.ts, html.ts, data.ts, template, tests and campaign-status.ts are edited in this PR' names consumers as edited with no executed grep or test per consumer; CI on 80294fe9a covers them in practice. |
| 3 | `scripts/lib/campaign-status/state.ts:48` | V-PARETO-02 | **WARN** | Out-of-diff improvement: loadCampaignState still returns decisions: readDecisions(campaignDir) though scripts/campaign-status.ts no longer destructures it — a redundant second read of owner-decisions.json and a dead state field. Low confidence nothing else uses it. Not for this PR. |

### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/lib/decision-journal.ts:299` | V-PARETO-02 | WARN | Out-of-diff improvement: the journal's newest-first sort still breaks same-day ties lexicographically on id (owner-decisions.json#10 before #2), so the decision-journal CLI keeps the ordering defect F-01449 fixed only in the status page's toDecisionRows. Fixing it once in the journal would let toDecisionRows drop its second sort. Not for this PR. | #2074 |
| 2 | `src/references/status-page.md:237` | V-PARETO-02 | WARN | status-page.md:236-237 says 'the text of a V-SEC-* finding stays off it'. Redaction covers only ledger findings (decision-journal.ts:198). projectQueue (decision-journal.ts:228, slice 1, out of diff) still projects the Pareto rationale of an issue filed from a V-SEC finding. Live journal example: the pareto row for #1692 shows the reason 'A dash-leading branch or remote reaches git fetch as an option in two scripts…'. In this campaign that is not a real disclosure: the repo is PUBLIC, #1692 is CLOSED, and the issue title already appears on its board card. On a private consumer repo with an open V-SEC issue, someone who can open the shared page but not the repo would read an unfixed vulnerability description. Improvement: redact the queue-row rationale when the title or labels name a V-SEC code, or narrow the doc sentence to 'ledger finding text'. [low-confidence finding: verify before acting — confidence 60] | #2073 |
