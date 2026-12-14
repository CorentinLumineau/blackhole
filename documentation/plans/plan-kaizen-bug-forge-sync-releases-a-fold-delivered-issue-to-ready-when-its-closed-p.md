---
type: plan
summary: "Fix forge-sync releasing a fold-delivered issue to ready when its closed PR is in the prList window"
status: archived
outcome: implemented
review_trigger: "on issue-close #2344"
created: 2026-12-14
last_updated: 2026-12-14
---

# Fix: forge-sync must not release a fold-delivered issue when its closed PR is in the prList window

## Objective

Make `syncQueue` read a CLOSED, unmerged window PR whose `Folded-Into: #T` trailer names an OPEN or MERGED row `T` in the same window as `folded-into`, the same landing `prLandingFromRow`/`readPrLanding` already return outside the window, so the queue entry is kept and not released to `ready` (issue #2344, adopted PR #2345). Pareto: Gain 7, Effort 2, Priority 63.

## Touch-Paths

- `scripts/lib/forge-sync.ts` (`landingState` takes the window rows and reuses `parseFoldMarker`; `prFactsOf` passes them)
- `scripts/lib/campaign-status/types.ts` (`PrFacts["state"]` gains `folded-into`)
- `scripts/lib/forge-sync.test.ts` (new tests)
- `src/references/forge-sync.md` (§ 5 table row), `src/references/queue-dag.md` (`pr_facts` schema row), plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

`src/references/forge-sync.md` § 5 and `src/references/queue-dag.md` `pr_facts` row describe the fold case; build copies regenerated, not hand-edited.

## Task Steps

1. Reuse `parseFoldMarker` (`scripts/lib/forge-adapter/pr-landing.ts:26`; no reimplementation). In `landingState(p, rows)`: MERGED returns `merged`, non-CLOSED returns `open`; CLOSED with a trailer `T` where `T !== p.number` and `rows.get(T)?.state` is OPEN or MERGED returns `folded-into`, else `closed-unmerged` (fails closed).
2. Pass `rows` from `prFactsOf` to `landingState`.
3. Add `folded-into` to the `PrFacts["state"]` union. A `folded-into` entry is neither released nor parked; `drainStep` holds it because `pr_facts.state` is not `open`.
4. Update the two reference docs and rebuild generated trees.

## Acceptance Criteria

- **AC1**: fold with the top PR in the window, with and without an aggregated closing line, leaves the entry `in-flight` and `released` empty. Test: `scripts/lib/forge-sync.test.ts` (failed on main).
- **AC2**: a trailer whose top PR is closed unmerged, or absent from the window, still releases the entry. Test: same file.
- **AC3**: `bun test scripts/lib/forge-sync.test.ts` passes (PR reports 170/170) and `bun run verify` passes (PR reports 126/126), per the PR body.

## Quality Gate Results

- touch_paths_declared: PASS
- schema_baseline: PASS (`PrFacts["state"]` union extended, additive; out-of-window path already wrote the value)

Known gap (INFO, V-TEST-05): no test for a MERGED top PR or a self-referencing trailer.
