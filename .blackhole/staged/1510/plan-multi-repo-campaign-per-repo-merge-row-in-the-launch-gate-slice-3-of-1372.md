---
type: plan
summary: "Launch gate prints one Merge row per repo of a multi-repo campaign, naming each repo's own merge mechanism"
status: current
review_trigger: "on issue-close #1510"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: per-repo Merge row in the launch gate (slice 3 of #1372)

## Objective
With two or more repos in `campaign.repos[]`, the launch summary prints one Merge row per repo, and each row's consequence names that repo's real merge mechanism (its own `merge-pr.sh` gate, ActionMan leave-open, or the blackhole reviewer). With zero or one repo the summary is byte-identical to today's (one Merge row, `merge_mode`).

Pareto: Gain 5, Effort 4, Priority 5 x (11 - 4) = 35 (>= 30). The issue's own score (gain 4, priority 28) predates the owner's 2026-11-25 request on #1509 that a monorepo + plugin-repo campaign run in one session, which is exactly the case where one Merge answer is ambiguous (monorepo gate vs blackhole reviewer); it is a pure display function plus one doc paragraph.

## Dependency (blocks implement, not planning)
`campaign.repos[]` (#1509, open) and the multi-repo ADR (#1372 slice 1, branch `blackhole/issue-1372`, not on main) have not landed. This plan reads `config.campaign.repos[]` as #1509 defines it: per repo a path, forge, merge contract and state-store kind. Before starting, the implementer reads the landed #1509 type and uses its field names and merge-contract enum verbatim in the mapping below. If #1509 has not merged, do not invent the shape: park this issue behind #1509 (`merge_after`).

## Touch-Paths
- `scripts/lib/campaign-status/launch-summary.ts` (`mergeRow`, `buildLaunchSummary`, the `MERGE` table area, ~lines 95-112 and 338-351)
- `scripts/lib/campaign-status/launch-summary.test.ts` (new per-repo Merge tests beside ~line 363)
- `scripts/campaign-status.test.ts` (only if a 2-repo CLI case is added next to ~line 891)
- `src/references/launch-gate.md` (§ Questions table row `Merge`; one rule for per-repo rows)
- `src/references/coordinator-dashboard.md` (the Launch summary row list: Merge may repeat per repo)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`; no hand edits)
- Not touched: `LAUNCH_ROW_KEYS` (stays 15 keys), `usage-budget.ts`, `config-template.md` and `launch-config-rows.ts` (`campaign.repos[]` registration and its launch-row claim belong to #1509).
- Owner-gated paths: none (no `.github/workflows/**`, no prod secret or deploy config).

## Documentation Impact
`launch-gate.md` (Merge row: one per repo when `campaign.repos[]` has 2+ entries, display-only, contract edited in `config.json`) and `coordinator-dashboard.md` (row list). No ADR change: ADR-062 (branch-only today) already names this slice.

## Codebase Conventions
- Rows are pure: `buildLaunchSummary` takes already-read config; no I/O added. `renderLaunchSummary` stays the only table renderer (V-DRY-01).
- Reuse the `MERGE` table and `MERGE_MODES` for the blackhole-reviewer case instead of re-wording `immediate` / `gated-batch` / `leave-open` (V-INT-02).
- Every consequence is at most `MAX_CONSEQUENCE_CHARS` (140); the existing launch-summary test already asserts this per row, extend its fixture rather than a second check.
- Row `key` stays `'merge'` (the union `LaunchRowKey` is unchanged); the repeat is distinguished by `label` (`Merge · <repo>`), and `header` is at most 12 characters.
- `scripts/lib/campaign-status/launch-summary.ts` is the SSOT for row wording; docs describe the rule and never copy the strings.
- Merge-contract wording must come from the repo's declared contract, never inferred from its name (`monorepo`, `mercure`).

## Task Steps
1. Test first (`launch-summary.test.ts`): add cases for `buildLaunchSummary` with `config.campaign.repos` of two entries having different merge contracts (own merge-pr.sh gate; ActionMan leave-open).
   - **AC**: the test asserts exactly two rows with `key === 'merge'`, labels `Merge · <repo1>` and `Merge · <repo2>`, each consequence naming its repo's mechanism (contains `merge-pr.sh` for the first, `ActionMan` for the second), and fails before step 2 (`bunx vitest run --configLoader bundle scripts/lib/campaign-status/launch-summary.test.ts`).
2. Add a pure `mergeRows(config)` returning `LaunchRow[]`: with fewer than 2 repos it returns `[mergeRow(config.merge_mode)]` unchanged; with 2+ it returns one row per repo, value `<contract> · <who merges>`, consequence from a contract-to-text table (own gate, ActionMan leave-open, blackhole reviewer reusing `MERGE[merge_mode]`). A repo with no or an unknown contract falls back to `config.merge_mode`; when that is also unset the row is the R-002 blocking row with `MERGE_MODES` options, and a per-repo row with a valid contract is `adjustable: false`. `buildLaunchSummary` spreads it in place of `mergeRow(...)`.
   - **AC**: step 1 passes; the existing single-repo cases (`merge_mode unset drops the Accept option`, the 15-key row-order test at ~line 97) pass unchanged; a 2-repo gate has 0 Merge questions when both contracts are valid and 1 R-002 question per repo with an unresolvable contract.
3. Edge tests: one repo in `repos[]` and no `campaign` key both render the single `Merge` row byte-identical to today; an unknown contract on one repo shows `(unknown)` for that repo only; every consequence <= 140 chars; a `|` in a repo name is escaped by the existing `cell()`.
   - **AC**: the tests exist and pass in the one scoped file; `grep -n "Merge ·" scripts/lib/campaign-status/launch-summary.ts` shows the label built in one place.
4. Docs: `launch-gate.md` § Questions (Merge row: "one row per repo when `campaign.repos[]` lists 2+; display-only; change a repo's contract in `config.json`") and `coordinator-dashboard.md` row list.
   - **AC**: `grep -n "campaign.repos" src/references/launch-gate.md src/references/coordinator-dashboard.md` finds the new sentence in both; no table string is copied into the docs.
5. `bun run build` to regenerate dist trees, then `bun run verify`.
   - **AC**: `git status --short` shows only Touch-Paths plus generated trees; a second `bun run build` leaves no new diff; `bun run verify` exits 0.

## Acceptance (issue)
A 2-repo launch summary prints two Merge rows, each naming the mechanism of its repo (step 1's test is the executable form).

## Scope notes
Sweep scope: `src/references/launch-gate.md` and `coordinator-dashboard.md`; exemption: none. CI runs the full suite; locally run only the one scoped test above, after the memory-floor check. Story/rollback: a display-only change, revert the commit.
