---
type: plan
summary: "Widen V-SCRIPTCALL-01: positive control, mode-flag forms require their flag, campaign-status usage complete, named exemptions for unparseable usage (issue #2643)"
status: archived
outcome: implemented
review_trigger: "on issue-close #2643"
created: 2026-12-20
last_updated: 2026-12-20
---

# Plan - Issue #2643

## Objective
Widen V-SCRIPTCALL-01 so it no longer silently checks only part of the tree. Root cause: the check (`scripts/checks/script-call-usage.check.ts`, parser `scripts/lib/script-usage-parse.ts`) is conservative by design and reports nothing about what it skipped, so a parser regression that skips everything passes verify; a mode-listing usage form (`--flag  description` line) parses to a form with no required flag, so any call matches it; and `campaign-status.ts` is blanket-skipped (`PARTIAL_USAGE_SCRIPTS`) because its usage text omits modes it dispatches. Fix: (1) positive control in `runChecks`, (2) mode-listing forms require their own mode flag, (3) complete `campaign-status.ts` usage and drop it from `PARTIAL_USAGE_SCRIPTS`, (4) the 8 scripts with no readable usage text become a named, documented exemption set. Ledger: F-01816, F-01819. Pareto: Gain 5, Effort 3, Priority 5 x 8 = 40 (>= 30).

**Dependency**: the files under change exist only on PR #2642's branch (`blackhole/issue-2638`, open, not yet on `origin/main`). Implement only after #2642 merges; rebase the worktree on the merged `origin/main` and re-read both files first, since line numbers in the issue (`script-usage-parse.ts:171`) will not match the PR head.

## Codebase Conventions
- `bun:test`; the parser is pure and content-first (fixture strings, no filesystem), the check wraps it and walks `src/**/*.md`. Follow the existing `script-call-usage.check.test.ts` and the parser's test file from #2642.
- A check is exposed via `runChecks(): CheckResult[]` (`{id, ok, detail?}`); a failure returns `ok: false` with a `detail`.
- Conservatism rule stays: a shape the parser cannot read is skipped, never reported. Skips are now counted and named, not silent.
- Comment discipline: one canonical comment at the definition of each exemption set; no issue numbers in source comments.
- `src/**` doc edits are build sources: regenerate dist with `bun run build`, never hand-edit generated trees.
- `campaign-status.ts` usage constant lives in `scripts/lib/campaign-status/cli.ts:17` (`USAGE`); per-mode constants `TARGET_USAGE`, `USAGE_CAPS_USAGE`, `RELEASE_CONTRACT_USAGE` are in `scripts/campaign-status.ts`.

## Touch-Paths
- `scripts/lib/script-usage-parse.ts` (mode-flag requirement; `PARTIAL_USAGE_SCRIPTS` removal; new named exemption set; skip counters)
- `scripts/lib/script-usage-parse.test.ts` (red-first tests)
- `scripts/checks/script-call-usage.check.ts` (positive control, count reporting)
- `scripts/checks/script-call-usage.check.test.ts`
- `scripts/lib/campaign-status/cli.ts` (`USAGE` lists every dispatched mode)
- `scripts/campaign-status.ts` (only if a per-mode usage constant must change)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- Not touched: the 8 exempted scripts themselves (unless a one-line `Usage:` header is cheaper than an exemption), `src/references/*.md` call sites (a newly surfaced drift is fixed in the call site only when it is a real one-line drift; otherwise filed as its own issue).

## Documentation Impact
None. The check's contract comment in `script-call-usage.check.ts` is the canonical statement; no `documentation/` page describes the skip set.

## Task Steps
1. Positive control (red first). In the check test, feed a tree where the parser is stubbed to skip every call (or a fixture dir with N known-checkable calls and a broken parser input) and assert `runChecks()` returns `ok: false` with a detail naming the checked count and the floor. Then in `script-call-usage.check.ts` count calls actually compared (not skipped) across the walk and fail when below `MIN_CHECKED_CALLS`. Set the floor from the live probe (166 checked at filing) at a deliberate margin (e.g. 100) so normal call-site churn does not trip it; export the constant with one comment saying it is a regression floor, not a target. Include checked/skipped counts in `detail` on failure and expose them for the success path (return value of the internal helper) so they are visible.
2. Mode-flag forms (red first). In the parser test, add a usage fixture with a mode listing (`--turn-end  <description>` and `--other  <description>`), then assert a call with no flag and a call carrying only a flag from another form both report `missing required flag`, while `--turn-end` alone passes. In `parseScriptUsage`, the branch that builds a form from a mode-listing line (`WRAP_LINE` plus column gap) must record that form's leading flag in `requiredFlags` (it is its own mode selector), not leave it optional. Verify against the `fresh-session-experiment.ts --turn-end` example from the issue: a call without `--orchestrator-turn-id` must now drift if that flag is required by its form, or be reported as the missing mode flag.
3. campaign-status usage. Extend `USAGE` in `scripts/lib/campaign-status/cli.ts` so it lists every mode the dispatcher handles (`config-summary`, default dashboard mode, `--summary`, `--stale-check`, `--record-refresh`, `--json`, `--html`, `--data`, `--db-batch`, plus `target`, `usage-caps`, `release-contract`); cross-check against `main()` in `scripts/campaign-status.ts` (`mode ===` branches) and `parseStatusArgs`. Remove `campaign-status` from `PARTIAL_USAGE_SCRIPTS` (delete the set if empty). Run the check and for each newly reported drift, fix the call site in `src/references/*.md` if it is a true one-line drift; otherwise add that script's flag to the usage text. If the parser cannot read the extended multi-line `USAGE` (nested brackets), simplify the usage text's structure rather than re-adding the skip.
4. The 8 unparseable scripts (stack-parent, generate-doc-index, doctor, release-trailers, doc-health-signal, plugin-update-signal, compute-body-hash, campaign-record). Decision: none of the 7 non-record scripts carries a `Usage:` string (argv handled ad hoc), and adding usage text would surface up to 27 new drifts outside this issue's scope. So add `UNPARSEABLE_USAGE_SCRIPTS: ReadonlyMap<string, string>` (script to one-line reason) in `script-usage-parse.ts`, replacing the silent `!forms?.length` skip for those names, and have the check treat only those 8 as exempt. A script with no parsed usage that is NOT in the map must now fail the check (it names the script), so the exemption list cannot grow silently. If `campaign-record.ts` has a readable `USAGE` constant that merely needs a `Usage:` prefix/format tweak, make it parseable and drop it from the map instead.
5. Run only the two touched test files and the check scoped (through `with-test-lock`); CI runs the full suite. `bun run build` for dist.

## Acceptance Criteria
- **AC1**: `runChecks()` fails (`ok: false`, detail names checked count and floor) when fewer than `MIN_CHECKED_CALLS` calls are checked; test with a skip-everything fixture is red before the change and green after; the live tree passes with the real count above the floor.
- **AC2**: parser test: for a usage text with only mode-listing lines, a call with no mode flag reports `missing required flag`, a call with its own mode flag passes; red before, green after (`bun test scripts/lib/script-usage-parse.test.ts`).
- **AC3**: `grep -c "campaign-status" ` on `PARTIAL_USAGE_SCRIPTS` in `scripts/lib/script-usage-parse.ts` returns 0 (scope: that file, no exemptions); a test parses `USAGE` from `scripts/lib/campaign-status/cli.ts` and asserts every mode in `main()`'s dispatch (`config-summary`, `--summary`, `--stale-check`, `--record-refresh`, `--json`, `--html`, `--data`, `--db-batch`, `target`, `usage-caps`, `release-contract`) appears as a declared subcommand or flag.
- **AC4**: a test asserts the exemption map holds exactly the named scripts that remain unparseable, each with a non-empty reason, and that a script outside the map yielding zero parsed forms fails the check.
- **AC5**: `bun run scripts/verify.ts` (or the repo's check runner for `script-call-usage.check.ts`) reports V-SCRIPTCALL-01 `ok: true` on the live tree after the change, scoped run only; full verify is left to CI.

## Execution Strategy & Stop Conditions
- If #2642 is not merged into `origin/main` when the worker starts, halt and mark the issue blocked on #2642; do not re-create its files here.
- If extending campaign-status usage surfaces more than 10 new call-site drifts, stop, keep the usage fix, file the call-site drifts as one issue, and leave the check green by fixing only true one-line drifts.
- If the positive-control floor trips on the live tree, revert the floor to the real count minus margin, never lower it below 100 without recording why.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema or API change)
- ac_mapping: PASS (each task maps to an AC)
- ADVISORY: files under Touch-Paths exist only after #2642 merges; verify at implement start.
