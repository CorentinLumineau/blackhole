---
type: review
summary: "Review artifact for issue #3849 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-28
last_updated: 2026-12-28
issue: 3849
---

# Review: `antigravity/issue-3849` (318fd87)

**Verdict: LGTM** — 0 BLOCK, 0 WARN at merge-readiness.

Diff: PR #3858, branch `antigravity/issue-3849`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 0 BLOCK/WARN row(s) for issue #3849, 1 deferred |

## Findings

_No BLOCK/WARN findings at merge-readiness._


### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/checks/adr-supersession.check.ts:21` | V-PARETO-02 | WARN | Pre-existing, does not block. The amendments heading is matched anywhere in an ADR (`indexOf` here, `includes` at line 29), including mentions in prose. `hasPostAcceptanceAmendmentSection` returns true for ADR-037 and ADR-084, which have no such heading line, so leg 2 passes them. Leg 1 slices ADR-043, ADR-044 and ADR-055 from an earlier prose mention, so issues cited in their real sections are reported uncited (e.g. #1644 on ADR-044, #1508 on ADR-055). Same result on origin/main. Fix: anchor the heading to a line start. | #3905 |
