---
type: plan
summary: "Plan for issue 1811: correct the stale summaryOnly merged-PR reconciliation test after the forge sync took over queue reconciliation (trunk-red base fix)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1811"
created: 2026-12-02
last_updated: 2026-12-02
---
# Plan - Issue #1811

## Objective
Trunk-red base fix (V-CI-02, one PR). `scripts/campaign-status-summary-perf.test.ts` test "summaryOnly keeps counts.queue reconciled with a merged PR, matching the full read" fails on main after #1799/#1806 (Protocol Conformance, ubuntu and macOS). Pareto: gain 6 (unblocks trunk and PR #1809), effort 1, priority 60 (>= 30).

Root cause (verified by reading `origin/main` 27d91ff56): the summaryOnly path is NOT diverging from the full read. Both call the same `buildStatusReport`, which feeds `queue.issues` unchanged into `computeStatusCounts` (`scripts/lib/campaign-status/report.ts:329-331`). #1806 made `reconcileMerged` stop rewriting issues (`scripts/lib/campaign-status/merged.ts:5-6,37`: "the forge sync writes the merged/landed truth into queue.json, never this reader"), so `counts.queue` no longer depends on the merged-PR list at all. The test's last assertion (`summary.counts.queue` not equal to the unreconciled summary) is therefore permanently false: fixture PR 205 is named by queue issue 105 (`fixtures/campaign-status/full/queue.json`), so it only used to move 105 to done through the removed rewrite. The fixture/assertion is stale, not the code (the issue's "correct the fixture" branch). No source change.

What the merged-PR read still does in both paths: `reconcileMerged` returns `mergedOnly` (merged PRs no queue entry names, merged since `campaign_started_at`), which `buildBoard` turns into `done` cards (`board.ts:178-183`) counted in `stage_counts.done` (`board.ts` `stageCounts`). That is the surviving, observable reconciliation, and it is what summaryOnly must preserve (it keeps `fetchMergedPrs`, `campaign-status.ts:145`).

## Touch-Paths
- `scripts/campaign-status-summary-perf.test.ts`

Owner-gated paths: none (no `contributor-contract.json` exists at the base commit; the touch-path is a plain test file, not a policy/CI/release file). No `src/**` or build input changes, so `bun run build` is not needed.

## Documentation Impact
None - test-only change; no public API, config key or protocol doc changes.

## Codebase Conventions
- The file already builds fixtures with `copyCampaignFixture()`, `fakeForge({...})` and `prRow(n, {state:'MERGED', mergedAt})` (`scripts/lib/campaign-status/forge-fake.ts`); reuse them, add no helper beyond the existing `build` closure (V-INT-02, V-KISS-01).
- Fixture campaign starts `2026-11-10` (`campaign_started_at`), so a merged PR dated `2026-12-01` counts as `mergedOnly` when no queue entry names it; queue PRs in the fixture are 201, 203-206, 213, so use a number outside that set (e.g. 301).
- `bun:test`, `toEqual`/`not.toEqual` style as in the neighbouring tests; test title keeps the issue-number-free wording (V-DOC-06: no archaeology in comments).

## Task Steps
1. Edit the failing test in `scripts/campaign-status-summary-perf.test.ts`: rename it to "summaryOnly reconciles merged-only PRs into stage_counts like the full read", use `const merged = prRow(301, { state: 'MERGED', mergedAt: '2026-12-01T10:00:00Z' })` (no queue entry names 301), and compare `report.stage_counts` instead of `counts.queue`: `summary.report.stage_counts` equals `full.report.stage_counts`, differs from `unreconciled.report.stage_counts` (summaryOnly with `all: []`), and `summary.report.stage_counts.done === unreconciled.report.stage_counts.done + 1`. Also assert `summary.report.counts.queue` equals `full.report.counts.queue` (the true, still-valid parity) without the stale `not.toEqual`.
   **AC**: the test fails if summaryOnly stopped reading the merged list (the `all: []` control proves `done` differs by exactly 1, so the assertion is falsifiable: dropping `fetchMergedPrs` under summaryOnly makes `done` equal the control and the `+1` assertion fail); the test passes on the pushed head per CI.
2. Push the one-file change on `blackhole/issue-1811`, open the PR with `Closes #1811`, read CI on the pushed head (`gh pr checks`, `gh run view --log-failed`), no local test run (owner rule).
   **AC**: `Protocol Conformance` (ubuntu and macOS) is green on the PR head and the diff touches only the one Touch-Path (`git diff --stat`).

## Execution notes
- Stop condition: if CI shows `stage_counts.done` equal across summary and control (merged PR 301 not counted), then stop and re-check `campaign_started_at` scope and label filtering in `reconcileMerged` before changing any assertion; do not weaken the assertion to pass.
