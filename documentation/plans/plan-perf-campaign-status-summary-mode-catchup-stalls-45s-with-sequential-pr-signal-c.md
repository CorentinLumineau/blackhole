---
type: plan
summary: "Plan for issue 1771: campaign-status --summary skips per-PR signal and budget reads and probes usage once, so catchup stops stalling"
status: archived
outcome: implemented
review_trigger: "on issue-close #1771"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1771

## Objective
`campaign-status.ts --summary` (and `--mode catchup`) stops doing work its rows never read: no per-PR signal fan-out (up to 30 sequential `gh` calls), no cross-repo blocker reads, no budget probe inside `collectStatusReport`, and one usage reading shared by the Pacing and Budget rows instead of three `agy -p /usage` runs. Root cause (V-FIX-01): `collectStatusReport` builds the full status-page report for every mode, but `printLaunchSummary` consumes only `report.counts.queue` and `report.forge` (`launch-summary.ts:74-75`); and `usageSourceFor().read()` calls `report()` internally (`usage-source.ts:228`), so `readCatchup` (`campaign-status.ts:261-262`) probes twice more. Pareto: Gain 6, Effort 4, Priority 6 x 7 = 42 (>= 30).

Harder alternative considered: bounded-parallel `fetchPrSignals`. Rejected: summary does not need signals at all, skipping is strictly cheaper, and parallel `gh` fan-out is the load pattern the host rules forbid. The non-summary dashboard path keeps its sequential read, unchanged.

## Touch-Paths
- `scripts/campaign-status.ts` (`collectStatusReport` gains an options flag; `printLaunchSummary` passes it)
- `scripts/lib/usage-source.ts` (memoize the per-source `report(now)` so `read` and `report` at the same `now` probe once)
- `scripts/lib/usage-source.test.ts`, `scripts/forge-sync.test.ts` (tests, red first)
- No `src/` change, so no dist rebuild is expected; if a doc line in `src/references/launch-gate.md` states the probe count, add it plus all generated dist trees per `scripts/lib/build/targets.ts`.
- Not touched: `pr-signals.ts`, `budget.ts` (`readBudgetPanel` still probes once for the non-catchup summary Budget row), the dashboard/HTML path.
- Owner-gated paths: none (`contributor-contract.json` absent in this checkout).

## Documentation Impact
None — internal performance change; no public output, flag or row changes.

## Codebase Conventions
- Forge reads go through the `ForgeAdapter` (`scripts/lib/forge-adapter/types.ts`); `collectStatusReport` accepts an injected adapter for tests (`forge-sync.test.ts:53` pattern).
- Usage readings come only from `usageSourceFor` (`usage-source.ts:200`); inject `agyRunner` in tests (`usage-source.test.ts:362` `runner` helper). Reuse the existing `NOT_PROBED` panel (`budget.ts:34`) for the skipped budget, never a new placeholder (V-INT-02).
- Keep `collectStatusReport`'s existing positional signature; add one optional trailing options object (V-KISS-01, no new abstraction).
- Run tests through `with-test-lock`, scoped files only.

## Task Steps
1. TDD baseline: `bun test scripts/lib/usage-source.test.ts` and the `collectStatusReport` describe in `scripts/forge-sync.test.ts`.
2. Failing tests (red first):
   (a) `usage-source.test.ts`: with an `agyRunner` counter, `source.read(NOW)` then `source.report(NOW)` runs the runner once; a later call with a different `now` runs it again.
   (b) `forge-sync.test.ts`: `collectStatusReport(dir, false, NOW, adapter, { summary: true })` with a counting adapter makes zero `prView`/`prChecks` calls and `report.counts.queue` still reflects merged PRs (`fetchMergedPrs` still called once); default options still read signals.
3. Implement: in `usageSourceFor`, memoize the last `(now, UsageReport)` inside the closure (file/agy/cache providers all deterministic per `now`). In `collectStatusReport`, add `options?: { summary?: boolean }`: when true set `prSignals = null`, skip `crossRepoBlockersOf` (undefined), and `budget: NOT_PROBED` (summary builds its own Budget row from `catchup?.budget` / `readBudgetPanel`). `printLaunchSummary` passes `{ summary: true }`.
4. Verify: `bun test scripts/lib/usage-source.test.ts scripts/forge-sync.test.ts scripts/campaign-status.test.ts` (scoped, locked), `bun run verify`; CI runs the full suites.
5. Scout: one improvement inside the diff boundary; record it.

## Task Breakdown
- [ ] **TDD Baseline**: run the three touched suites. — **AC**: pass counts quoted in the completion evidence.
- [ ] **Failing tests**: tests (a) and (b) above. — **AC**: (a) asserts runner call count `=== 1` for read+report at one `now` and `=== 2` across two distinct `now` values; (b) asserts `prView`/`prChecks` call counts `=== 0` under `{ summary: true }` and `> 0` by default; each fails before the change (red-before-green).
- [ ] **Implement memo + summary option**. — **AC**: the new tests pass; `usage-source.test.ts` and `campaign-status.test.ts` stay green unchanged; `bun run scripts/campaign-status.ts --summary --no-gh --json` on `fixtures/campaign-status/full` is byte-identical before and after (scope: that fixture; no exemptions).
- [ ] **Single reading in catchup**: with an antigravity `agyRunner` counter driving `usageSourceFor` the way `readCatchup` does (`read` then `report`), the counter is 1, so Pacing and Budget rows carry the same percentage. — **AC**: asserted in test (a); `grep -n "source.read\|source.report" scripts/campaign-status.ts` shows the two calls unchanged (the memo, not call-site rewiring, does the dedup).
- [ ] **Verify**: scoped specs and `bun run verify` green; CI green on pushed head quoted. — **AC**: outputs quoted.
- [ ] **Scout**: Improvement Record present. — **AC**: record in PR body.

## Quality Gate Results
Quick track: `touch_paths_declared` PASS, `schema_baseline` PASS (no schema change). ADVISORY `touch_paths_ssot_gap`: none (no row-add or new check module).

## Sprint Contract
Done = new tests red then green, focused specs green, `bun run verify` green, CI green on head, no file outside Touch-Paths, `Closes #1771`.

## Scope Amendments
- widen: `scripts/campaign-status-summary-perf.test.ts` (new test file for the `summaryOnly` collection path, kept apart from `forge-sync.test.ts` to stay focused). Summary mode still reads merged PRs once so `counts.queue` stays reconciled.
