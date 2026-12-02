---
type: analysis
summary: "Investigation for issue 1811: summaryOnly merged-PR reconciliation test went stale after forge-sync took over queue reconciliation"
status: current
created: 2026-12-02
last_updated: 2026-12-02
review_trigger: "on file change"
issue: 1811
confidence: 92
---

# Investigation: summaryOnly counts.queue test fails on main

## Symptoms
scripts/campaign-status-summary-perf.test.ts:55 fails on main 594aaedf6 and later with `expect(received).not.toEqual(expected)`. The received value is counts {active 11, blocked 3, in-flight 6, merged 1, ready 2, done 2}. It passed on #1799's own head d0ed99335. Failing run: 46885123002 (Protocol Conformance).

## Hypotheses
1. (confirmed) A change merged between #1799's head and its squash removed read-time merged-PR reconciliation, so the test's premise is gone. Evidence for: #1806 (1b2efbce0) is the commit immediately before 594aaedf6 on main, and its diff removes the `out[key] = {...issue, status:'merged'}` rewrite from scripts/lib/campaign-status/merged.ts and the `drift` field. Evidence against: none.
2. summaryOnly skips the merged-PR read. Refuted: the first test (prList:all called once) passes, and the assertion that fails is the `.not` one, not the summary-vs-full equality.
3. Fixture or fakeForge change. Refuted: no such change exists in the #1806 or #1799 file lists for that fixture.

## Root Cause
#1806 moved merged/landed truth to forge-sync writing queue.json. reconcileMerged (scripts/lib/campaign-status/merged.ts) now returns `issues` unchanged and only computes mergedOnly. In the test, queue entry 105 (in-flight, pr 205) is no longer coerced to merged when PR 205 is merged. The reconciled and unreconciled runs therefore produce identical counts.queue, which breaks `expect(summary.report.counts.queue).not.toEqual(unreconciled.report.counts.queue)` at line 55. #1799 and #1806 were merged without a rebase or CI run between them (a semantic merge race).

## Resolution
Remove or rewrite the second test in scripts/campaign-status-summary-perf.test.ts. The assertion `summary == full` stays valid. Drop the `not.toEqual(unreconciled)` leg, or assert instead that a merged PR with a still-open queue entry is not reconciled at read time (the forge sync owns that). No production code change is needed. CI on the pushed head is the only verifier.