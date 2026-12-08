---
type: review
summary: "Review artifact for issue #2077 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-08
last_updated: 2026-12-08
issue: 2077
---

# Review: `blackhole/issue-2077` (df91d98)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #2081, branch `blackhole/issue-2077`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 0 BLOCK/WARN row(s) for issue #2077, 4 deferred |

## Findings

_No BLOCK/WARN findings at merge-readiness._


### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/lib/decision-journal.ts:191` | V-PARETO-02 | WARN | Asymmetric predicates leave a crossed bypass. Route records redact only on the ledger row's route.security_review_required === true (strict boolean). The queue pareto rationale (line 230) and the roadmap redact only on namesSecurityCode(title/labels). Attack scenario A: an issue titled 'Fix X (V-SEC-03)' whose router row has security_review_required false or absent. The router rationale shows in the route record's reason (route rows are hidden by default but are in the dataset and behind the route kind link), because projectLedger never consults queue.json. Scenario B is the mirror: route.security_review_required true with no V-SEC title or label, which leaks pareto.rationale (see the V-DOCFACT-01 finding). The string "true" bypass is not practically reachable: validateRouter (router.ts:40) enforces isBoolean at record-route.ts, and only a hand-edited ledger could carry a string. Fix: one shared 'security-sensitive issue' predicate (route flag OR namesSecurityCode) used by all projections. Priority 35. | #2083 |
| 2 | `scripts/lib/decision-journal.ts:149` | V-PARETO-02 | WARN | Pre-existing, not introduced by the PR (reroute only): other default-visible free-text projections are not redacted for security issues. Parked-decision evidence (line 149, reason: str(d.evidence)), parked question text, campaign_scope reason (line 119) and owner-decision text can describe an unfixed vulnerability on an issue the page lists under blocks/refs. The status-page.md sentence enumerates 'three kinds of text', which is accurate and does not claim exhaustiveness, so there is no BLOCK. Fix: redact by refs.issues, checking each referenced queue issue with the shared predicate. Priority 35. | #2083 |
| 3 | `scripts/lib/roadmap/render.ts:81` | V-PARETO-02 | WARN | Roadmap row bypass: the owner table 'Waiting for' cell (ownerWait) renders oneLine(issue.notes) verbatim whenever notes match ADDRESSES_OWNER (/^\s*owner:\|needs-owner/i), and waitReason().waitsOn echoes notes' first 'awaiting-*' token. namesSecurityCode is not applied here, only in whyOf. Attack scenario: a blocked V-SEC-named issue whose orchestrator note reads 'owner: decide fix for unauthenticated traversal in staging writer' is written, up to 120 chars, into the committed roadmap's 'Waiting on the owner' table, which a reader of a private consumer repo's roadmap who cannot open the repo would see. This is the same leak class the PR closes for the Why cell. Not covered by the issue's ACs or by the docs sentence, which says only 'Why cell', so no BLOCK. Pareto: gain 5, effort 2, priority 45. | #2083 |
| 4 | `scripts/lib/roadmap/render.ts:58` | V-PARETO-02 | WARN | Low-confidence, verify before acting: the roadmap Why cell keys only on namesSecurityCode (title/labels). A queue issue routed security_review_required whose title and labels carry no V-SEC code still prints its Pareto rationale into the committed roadmap. This matches the issue's stated scope, so it is an improvement candidate rather than a defect in this PR. | #2083 |
