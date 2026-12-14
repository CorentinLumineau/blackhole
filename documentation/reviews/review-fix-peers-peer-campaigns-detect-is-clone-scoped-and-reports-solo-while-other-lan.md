---
type: review
summary: "Review artifact for issue #2112 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-14
last_updated: 2026-12-14
issue: 2112
---

# Review: `blackhole/issue-2112` (bd86415)

**Verdict: LGTM** — 0 BLOCK, 1 WARN at merge-readiness.

Diff: PR #2376, branch `blackhole/issue-2112`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 1 BLOCK/WARN row(s) for issue #2112, 1 deferred |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `src/references/multitask-mode.md:188` | V-DOCFACT-01 | **WARN** | Low-confidence, verify before acting: the wording says the own lane is 'catchup.lane, else the legacy pair', but with catchup.lane set the probe-only guard (scripts/lib/forge-adapter/claim.ts:67, unchanged, foreignLabels(snap.labels, null, ownLanes)) still counts in-progress:claude / in-progress:blackhole labels as own, while a blackhole/issue-N branch is foreign (executed: lane pacer + in-progress:blackhole label -> solo; lane pacer + origin/blackhole/issue-7 -> peers). Label and branch treatment of the legacy pair is asymmetric when a lane is set. The same wording sits in the ADR-057 amendment. Pre-existing claim-guard semantics, so a wording nuance only; not blocking. |

### Deferred (not counted toward verdict)

| # | file:line | V-code | Severity | Finding | Deferred to |
|---|---|---|---|---|---|
| 1 | `scripts/peer-campaigns.ts:376` | V-PARETO-02 | WARN | The issue's Fix text asked 'Write the heartbeat on a timer'. The PR declines it (ADR-057 / orchestrator-dispatch.md: heartbeat is event-written, never timer-written) and the plan's [NEEDS CLARIFICATION] says to file a separate issue if the owner still wants it. No such follow-up issue exists (gh issue list search returns only #2112), so under the never-drop rule the declined part of the Fix is unrecorded. File a deferral issue or record a ledger row. Declining it is justified, not an unmet AC (see criteria). Also: no call site passes --issue (launch-gate.md, coordinator-dashboard.md and forge-sync.md still call detect without it, reach clone). That is consistent with the plan, but the new leg has no consumer yet. Suggest filing a wiring follow-up. [low-confidence finding: verify before acting — confidence 75] | #2383 |
