---
type: plan
summary: "Plan for #2291: scripts/merge-risk.ts reads release settings only through readReleaseContract, removing a second reader (V-INT-02)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2291"
created: 2026-12-12
last_updated: 2026-12-12
issue: 2291
---

# Plan - Issue #2291

## Objective
`scripts/merge-risk.ts` reads release settings only through `readReleaseContract` (`scripts/lib/version-bump-model.ts:152`), replacing its two direct calls `readVersionBump(config).model` and `readReleaseHoldPaths(config)` (`merge-risk.ts:41-42`). Removes a second reader of the release block (V-INT-02). Pareto re-estimate: Gain 3 (single contract reader, no drift), Effort 1 (two-line change plus one test), Priority = 3 x 10 = 30, which meets the floor (filing-time score of 18 predates the split into a two-line change).

## Touch-Paths
- `scripts/merge-risk.ts`
- `scripts/merge-risk.test.ts`

`scripts/lib/version-bump-model.ts` is a touch hint only: no edit is planned (`readReleaseContract` already exposes `versionBump.model` and `holdPaths`; `doctor.ts:231` and `release-trailers.ts:20` consume it the same way). The `readVersionBump` / `readReleaseHoldPaths` exports stay, since `readReleaseContract` and their tests use them. Plus all generated dist trees per `scripts/lib/build/targets.ts` only if the build mirrors `scripts/**` (run `bun run build` and commit any resulting drift).

## Documentation Impact
None — internal wiring with no behaviour or public-interface change.

## Task Steps
1. Baseline: `bun test scripts/merge-risk.test.ts scripts/lib/version-bump-model.test.ts`.
2. Write the failing test first in `scripts/merge-risk.test.ts`: write a temp config whose `release` block declares `hold_paths: ['docs/**']` (and `version_bump: 'per-pr'`), run the CLI with `--config` and a `--files` snapshot touching `docs/x.md`, assert exit 1 / `automerge: false` (held path reached merge-risk), and that the same snapshot without `--config` exits 0. Pin the shared reader: also assert a malformed `release.pr_trailers` (e.g. `"x"`) now makes the CLI exit with the reader's error, which only `readReleaseContract` validates, proving the call goes through it. Confirm the second assertion fails before the change.
3. In `scripts/merge-risk.ts` replace the `readVersionBump`/`readReleaseHoldPaths` import (line 11) with `readReleaseContract`, and lines 41-42 with `const contract = readReleaseContract(config); versionBump = contract.versionBump.model; holdPaths = contract.holdPaths;`. Update the `--config` USAGE line only if its wording becomes inaccurate.
4. Verify: affected tests, then `bun run verify`.

Edge case noted, not a scope change: `readReleaseContract` also validates `release.pr_trailers` and `release.doc`, so a config malformed only there now errors in merge-risk (already surfaced by `doctor` D-RELEASE-01 and `release-trailers.ts`). Valid and absent configs behave identically.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run the two test files above before editing. — **AC**: baseline pass counts quoted in the completion evidence.
- [ ] **Write Failing Test**: add the declared-release-block test through the CLI. — **AC**: the pr_trailers-validation assertion fails before the change and passes after; existing merge-risk tests unchanged.
- [ ] **Rewire merge-risk**: use `readReleaseContract` only. — **AC**: `grep -n "readVersionBump\|readReleaseHoldPaths" scripts/merge-risk.ts` returns nothing (scope: that file; no exemptions); no file outside Touch-Paths modified.
- [ ] **Verify Integrity**: — **AC**: `bun run verify` green, output quoted.
