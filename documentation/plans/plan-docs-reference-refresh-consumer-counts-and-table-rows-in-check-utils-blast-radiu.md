---
type: plan
summary: "Quick-track docs plan for issue #2066: re-measure live check-utils.ts consumers and reconcile counts and table rows in check-utils-blast-radius.md"
status: archived
outcome: implemented
review_trigger: "on issue-close #2066"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/reference/check-utils-blast-radius.md
  - documentation/plans/plan-check-utils-ts-header-claims-75-direct-consumers-live-count-is-86-update-derive.md
---

# Plan - Issue #2066

## Objective
Refresh all stale consumer counts, missing `scripts/checks/*.check.ts` table rows, drifted symbol-import cells, and § Maintenance baseline annotations in `documentation/reference/check-utils-blast-radius.md` by re-measuring live `scripts/checks/check-utils.ts` consumers against the current tree (`#2022` / PR `#2064` landed `scripts/checks/consumer-release-imposition.check.ts` and bumped `scripts/checks/check-utils.ts:2` to `101`, leaving `check-utils-blast-radius.md` stale across multiple sections), and confirm `bun run verify` passes cleanly.

Live measurements verified at `plan_base_commit` (`7d75e3eca6331d272ccf73a9a073961a3799703b` — re-measure again at implementation time in case another PR lands before this branch merges):
- **§ Maintenance #1 (`scripts/checks/*.check.ts` + `scripts/verify.ts`)**: `70` (`69` `*.check.ts` modules + `scripts/verify.ts`), vs. `58` in heading `:32`, `61` table rows `:76-136`, `59 + 1 = 60` in `:138`, and `# 59` in `:184`.
- **§ Maintenance #2 (all tracked `scripts/**/*.ts` excluding `check-utils.ts`)**: `101` (`69` `*.check.ts` + `1` `scripts/verify.ts` + `10` non-test `scripts/` helpers + `21` `*.test.ts`), vs. `100` in `:71` and `# 100` in `:191` (`scripts/checks/check-utils.ts:2` already reads `101`).
- **§ Maintenance #3 (`read` symbol importers under `scripts/`)**: `52` (`41` `*.check.ts` + `scripts/lib/check-common.ts` + `10` `*.test.ts`), vs. `# 44` in `:197`.
- **Missing `*.check.ts` rows (8)**: `consumer-release-imposition.check.ts`, `doc-related.check.ts`, `retired-config-keys.check.ts`, `skill-modes-hint.check.ts`, `sleep-choke-point.check.ts`, `stacking-only.check.ts`, `status-coverage.check.ts`, `status-page-wiring.check.ts`.
- **Drifted `Imports` cells (2)** and summary counts: `scripts/checks/schema.check.ts` imports `read`, `CheckResult` (drop stale `root`); `scripts/checks/stop-mode.check.ts` imports `read`, `root`, `CheckResult` (add `root`); `scripts/lib/check-common.ts` (`:144`) imports `root`, `read`; `## Change-impact summary` (`:161`, `:164`) cites stale `58` / `57` instead of `69` `*.check.ts` (`70` with `verify.ts`) and `47` `*.check.ts` `root` consumers (+ `10` non-test `scripts/` helpers + test files).

Pareto: `Gain 4 × (11 - Effort 1) = 40` (`>= 30`, proceed).

## Touch-Paths
- `documentation/reference/check-utils-blast-radius.md`
- `documentation/plans/plan-docs-reference-refresh-consumer-counts-and-table-rows-in-check-utils-blast-radiu.md`
- `documentation/INDEX.md`

## Documentation Impact
Primary target is `documentation/reference/check-utils-blast-radius.md`, updated in place (`last_updated` bumped; well under the 400-line ceiling). Search-before-write verified against `documentation/INDEX.md` and `documentation/plans/` (no existing plan covers `#2066`); the durable plan body is staged at `.blackhole/staged/2066/plan-docs-reference-refresh-consumer-counts-and-table-rows-in-check-utils-blast-radiu.md` for `implementer` carry into `documentation/plans/` with automatic `documentation/INDEX.md` regeneration. `scripts/checks/check-utils.ts` already reflects `101` from PR `#2064` and is left untouched.

## Task Steps
1. **Live Consumer Re-Measurement & `docs-only` Drift-Check**:
   - Inspect `documentation/reference/check-utils-blast-radius.md` (`:1-198`) and `scripts/checks/check-utils.ts:1-18`.
   - Re-measure all three § Maintenance sets on the live worktree (use `rg` if available, or the exact `git ls-files` + `grep` equivalent matching `scripts/checks/check-utils-blast-radius.check.ts`: `git ls-files 'scripts/*.ts' 'scripts/**/*.ts' | grep -v '^scripts/checks/check-utils\.ts$'`) plus per-file imported symbols (`root`, `read`, `CheckResult`) for every `scripts/checks/*.check.ts` and non-check `scripts/` consumer:
     - Scope 1: `scripts/checks/*.check.ts` + `scripts/verify.ts` (expect `69 + 1 = 70` unless another PR landed).
     - Scope 2: all `scripts/**/*.ts` importing from `check-utils` excluding `check-utils.ts` (expect `101`, matching `scripts/checks/check-utils.ts:2`).
     - Scope 3: `scripts/**/*.ts` importing the `read` symbol from `check-utils` (expect `52`).
     - Symbol audit: diff live imports across all `*.check.ts` files against the consumer table rows and `scripts/lib/check-common.ts`.
   - Record the **Drift-Check Table** (`Doc claim | Current code state | Drift type | Required action`) and **Example Verification** confirmations for the § Maintenance bash block (`implementer.md` § Execution Mode `docs-only` / `08-docs-only-execution-mode.md`).
2. **Update `documentation/reference/check-utils-blast-radius.md`**:
   - Bump frontmatter `last_updated` to today's ISO date (`YYYY-MM-DD`).
   - Update `:32` heading `## CheckResult consumers (<N> modules)` to the live `*.check.ts` count (`69` at `plan_base_commit`).
   - Append a concise `#2066` reconciliation entry to the provenance paragraph (`:70-72`) noting `#2022` (PR `#2064`, `consumer-release-imposition.check.ts`), the 7 pre-existing missing `*.check.ts` modules, the 2 `Imports` column fixes (`schema.check.ts`, `stop-mode.check.ts`), and the live § Maintenance re-measurements.
   - Insert the 8 missing `scripts/checks/*.check.ts` rows in alphabetical order (`consumer-release-imposition.check.ts`, `doc-related.check.ts`, `retired-config-keys.check.ts`, `skill-modes-hint.check.ts`, `sleep-choke-point.check.ts`, `stacking-only.check.ts`, `status-coverage.check.ts`, `status-page-wiring.check.ts`) with exact live `Imports` and roles matching each check's V-code, plus any newly landed modules; fix `schema.check.ts` (`read`, `CheckResult`) and `stop-mode.check.ts` (`read`, `root`, `CheckResult`); update `:138` `**Count:**` (`<N> *.check.ts domain modules + verify.ts = **<N+1>** direct CheckResult consumers`).
   - Update `:140-146` (`scripts/lib/check-common.ts` imports `root`, `read`, plus note/table covering the non-test `scripts/` `root` helpers and test files so the gap between Scope 1 and Scope 2 is factually reconciled for `V-DOCFACT-01`), `:161` & `:164` in `## Change-impact summary` (live `CheckResult` and `root` counts), and `:184`, `:191`, `:197` `# <N>` annotations in § Maintenance (keep the `rg` commands intact as cited by `scripts/checks/check-utils-blast-radius.check.ts:15`).
3. **Carry Staged Artifacts & Verify**:
   - Run `bun run --cwd <worktree-abs> scripts/carry-staged-artifacts.ts --manifest <main-repo-root>/.blackhole/staged/2066/manifest.json --repo-root <worktree-abs> --staging-root <main-repo-root>` to carry the durable plan into `documentation/plans/plan-docs-reference-refresh-consumer-counts-and-table-rows-in-check-utils-blast-radiu.md` (`status: archived`, `outcome: implemented`) and regenerate `documentation/INDEX.md`.
   - Confirm `wc -l documentation/reference/check-utils-blast-radius.md` is well under 400 lines (`DOC_HEALTH_THRESHOLDS`) and `git diff --name-only` stays strictly inside `## Touch-Paths` (`V-SCOPE-02`).
   - Check `MemAvailable >= 2000MB` and run `bun run verify` serially (per `.blackhole/config.json` `resource_policy.testlock_carveout`); confirm exit `0` with `V-BLASTRADIUS-01` and `V-DOCHEALTH-*` green, and include `Closes #2066`, Drift-Check Table, Example Verification, Reuse Check, Improvement Record, and Carried Artifact lines in the PR body.
