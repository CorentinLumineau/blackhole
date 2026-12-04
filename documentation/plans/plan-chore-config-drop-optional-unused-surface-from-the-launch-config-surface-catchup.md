---
type: plan
summary: "Plan for issue 1868: drop catchup.*, ci_capacity and resource_policy.gate from the config-template and launch summary (readers keep code defaults), keep claim_labels, release and display_targets with justification"
status: archived
outcome: implemented
review_trigger: "on issue-close #1868"
created: 2026-12-03
last_updated: 2026-12-03
related:
  - documentation/decisions/ADR-058-launch-summary-config-coverage.md
  - documentation/plans/plan-launch-gate-config-coverage.md
---
# Plan - Issue #1868

## Objective
Part of #1830 (point 5, optional list). Drop `catchup.*`, `ci_capacity`, `claim_labels`, `release`, `display_targets` and `resource_policy.gate` from the launch/config surface (config-template.md field table, Status page coverage table, launch summary rows and claims), except keys with a live consumer that must not silently break.

Live-reader audit (grep of `scripts/`, `src/`; no repo config in this machine's four campaigns sets any of the six, so removal cannot break a configured run):

| Key | Live readers | Disposition |
|---|---|---|
| `catchup.*` | `scripts/lib/catchup.ts` (`resolveCatchup`), `scripts/lib/lane.ts` (`readLaneConfig`), `claim.ts`, `forge-sync`, `pace-floor.ts` | DROP from surface. Readers unchanged: absent ⇒ code defaults (80 / 75 / 80 / lane null / 24 h), CLI flags (`--floor`, `--no-spawn-at`, `--stop-workers-at`, `--lane`) unchanged |
| `ci_capacity` | `scripts/lib/ci-capacity-reader.ts`, `ci-capacity-read.ts`, `usage-budget.ts --ci-capacity`; dedicated launch row | DROP from surface incl. the CI capacity launch row (15 to 14 rows). Reader unchanged: absent ⇒ off |
| `resource_policy.gate.*` | `scripts/lib/resource-gate.ts` (`resolveResourceGateThresholds`) | DROP the 6 template rows and the `gate` claim. Reader unchanged: absent ⇒ documented defaults |
| `claim_labels` | `claim-labels.ts`, `release-claims.ts`, `lib/claim-release.ts`, `claim-cli.ts` (claim / release contract path) | KEEP, justify in PR body: removal would silently disable the dispatch claim and stop release |
| `release` | `lib/version-bump-model.ts` via `merge-risk.ts` (release-tag hold), `doctor.ts` D-RELEASE-01, merge-conflict hot-file rule | KEEP, justify in PR body: release path; issue forbids touching release tooling |
| `display_targets` | `lib/audit-module-triggers.ts`, reviewer Visual Evidence Audit, implementer capture (V-VIS-01/02), `overview.ts` | KEEP, justify in PR body: V-VIS path must not break |

A legacy config that still carries a dropped key keeps loading and behaving as before (readers untouched); its name appears in the launch summary's `Other config` row (name only), so no key reaches a run unseen.

Depends on #1867 (hardcode-defaults child, same files: `config-template.md`, `launch-config-rows.ts`, coverage table). Rebase on it before editing; #1865/#1866 touch the same tables and may land first.

## Touch-Paths
- `src/references/config-template.md`
- `src/references/launch-gate.md`
- `src/references/coordinator-dashboard.md`
- `src/references/phase-catchup.md`
- `src/references/orchestrator-runtime.md` (state the ci_capacity default only if wording refers to the template section)
- `scripts/lib/campaign-status/launch-config-rows.ts`
- `scripts/lib/campaign-status/launch-config-rows.test.ts`
- `scripts/lib/campaign-status/launch-summary.ts`
- `scripts/lib/campaign-status/launch-summary.test.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/campaign-status.ts` (row-count comment only)
- `scripts/campaign-status.test.ts`
- `fixtures/campaign-status/full/launch-summary.expected.md`
- `fixtures/campaign-status/full/launch-summary.catchup.expected.md`
- `documentation/decisions/ADR-058-launch-summary-config-coverage.md` (only a `## Post-acceptance amendments` entry if it asserts the 15-row set)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched: `src/agents/**`, `agents/**`, workflows, secrets, release tooling, `scripts/lib/catchup.ts`, `lane.ts`, `ci-capacity-reader.ts`, `resource-gate.ts`, claim/release scripts.

## Documentation Impact
`src/references/config-template.md`, `launch-gate.md`, `coordinator-dashboard.md`, `phase-catchup.md` (row count and row list); ADR-058 amendment only if it names the CI capacity row. No new `documentation/` file (search-before-write: the durable plan and investigation note are staged under `documentation/plans/` and `documentation/investigations/`, carried by the implementer).

## Critical Files
- `scripts/lib/campaign-status/launch-config-rows.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/checks/status-coverage.check.ts`
- `scripts/checks/config-registration.check.ts`
- `src/references/config-template.md`

## Codebase Conventions
- Row set is the `LaunchRowKey` union / `LAUNCH_ROW_KEYS` (`types.ts:499-503`), `LAUNCH_ROW_CLAIMS` and `LAUNCH_ROW_LABELS` (`launch-config-rows.ts:19-50`): add/remove a row in all three plus the builder and `launch-summary.ts:337-345` assembly together (V-INT-04: one row mechanism).
- A block no row claims surfaces by name in `Other config` (`unclaimedKeys`, `launch-config-rows.ts`); that is the sanctioned home for a still-read, no-longer-registered key.
- V-CONFIG-02 reads the field table (`parseConfigTemplateKeys`, `config-registration.check.ts:20-45`); V-CONFIG-03 reads the `## Status page coverage` table and its `Launch summary` column (`status-coverage.check.ts`). A removed block must leave both tables; a kept block keeps its row.
- Numeric facts: the "15 rows" prose is derived, not a constant; re-derive the live row count from `LAUNCH_ROW_KEYS.length` at implement time rather than hand-counting.
- Comment discipline: no issue numbers in source comments (V-DOC-06).

## Database/API Schema Changes
None. Config readers and their return types are unchanged. Only the registered-key set and the `LaunchRowKey` union shrink (`ci_capacity` removed).

## Dependency Blast-Radius
Interface changed: `LaunchRowKey` / `LAUNCH_ROW_KEYS` loses `ci_capacity`; `ciCapacityRow` removed.

| Consumer | Class | Note | verification |
|---|---|---|---|
| `scripts/lib/campaign-status/launch-summary.ts:8,343` | BREAKING | imports and calls `ciCapacityRow`; edit | reasoned: only caller (grep) |
| `scripts/lib/campaign-status/launch-config-rows.ts:27,49,128` | BREAKING | claim, label, builder; edit | reasoned: definition site |
| `scripts/lib/campaign-status/launch-summary.test.ts:97,326,459` | BREAKING | key list and gate-card text; edit | reasoned: grep |
| `scripts/campaign-status.test.ts:896,905,944` | BREAKING | label and key lists; edit | reasoned: grep |
| `fixtures/campaign-status/full/launch-summary*.expected.md` | BREAKING | CI capacity row; regenerate by hand from builder output | reasoned: fixture rows |
| `scripts/checks/status-coverage.check.ts` | TRANSPARENT | reads LAUNCH_ROW_* dynamically; passes once the coverage-table rows are gone | reasoned: no literal key |

## Execution Strategy & Stop Conditions
- If #1867 (or #1865/#1866) is not merged when implementation starts, rebase onto it before editing the shared tables; if the rebase conflicts in `config-template.md` field table, resolve by keeping both removals, never by dropping either side's rows.
- If a key listed in the removal set turns out to have a non-defaulted reader (a thrown error when absent), stop and keep that key with a PR-body justification instead of removing it.
- If `V-CONFIG-02/03` (`status-coverage.check.ts`, `config-registration.check.ts`) fail after removal for a reason other than a row left in a table, stop and report; do not weaken the check.
- If any existing catchup test needs an expectation edit to pass (beyond the row-count/label lists above), abort that change: AC2 forbids changing catchup behaviour.
- Local test runs are forbidden; push and read the CI result.

## Task Breakdown
- [ ] **Baseline**: Rebase on #1867 and read live `LAUNCH_ROW_KEYS.length` and the field-table rows for the six keys. — **AC**: the live row count and the exact template rows to delete are listed in the PR description.
- [ ] **Write failing tests first**: add to `launch-config-rows.test.ts` a legacy-config test: a config carrying `catchup` (all five documented sub-keys), `ci_capacity`, `claim_labels`, `release`, `display_targets` and `resource_policy.gate` builds the launch summary and every reader (`resolveCatchup`, `readLaneConfig`, `resolveCiCapacityConfig`, `resolveResourceGateThresholds`, `readClaimLabels`, `readVersionBump`) without throwing, and `unclaimedKeys` names `catchup`, `ci_capacity` and `resource_policy.gate`. — **AC**: AC3 test exists, is red on the CI-capacity-row-count assertion before the change and green after; names each removed key.
- [ ] **Launch summary code**: remove `ciCapacityRow`, its claim, label, `LaunchRowKey` member and the `launch-summary.ts` assembly entry; drop `'catchup'` from the `pacing` claims and the `catchup preset set` tail of `runPacingRow`; drop `'gate'` from the `resource_policy` claim keys. — **AC**: `grep -rn "ci_capacity" scripts/lib/campaign-status/*.ts` (scope: non-test files under that dir, no exemptions) returns zero; `grep -n "'catchup'" scripts/lib/campaign-status/launch-config-rows.ts` returns zero.
- [ ] **config-template.md**: delete the `catchup`, `catchup.*`, `ci_capacity`, `ci_capacity.*` and `resource_policy.gate*` field rows and the `ci_capacity`/`catchup` rows of the Status page coverage table; in the retained `## catchup` and `usage_budget` prose state the defaults inline (weekly 80, no-spawn 75, stop 80, lane unset, lease 24 h, ci_capacity off, gate 2500/3500 MB, load 2.0/1.0, D-state 10) so each reader still has a documented default; keep `claim_labels`, `release`, `display_targets` rows. — **AC**: `grep -nE '^\| `(catchup|ci_capacity|resource_policy\.gate)' src/references/config-template.md` (scope: that file, no exemptions) returns zero rows; `claim_labels`, `release`, `display_targets` rows still present.
- [ ] **Docs and counts**: update the row count and row list in `coordinator-dashboard.md`, `phase-catchup.md`, `launch-gate.md` (remove the CI capacity bullet) and the two code comments; amend ADR-058 only if it names the row. — **AC**: `grep -rnE "CI capacity row|15 rows" src/references scripts/campaign-status.ts scripts/lib/campaign-status/launch-summary.ts` (scope: those paths, no exemptions) returns zero.
- [ ] **Tests and fixtures**: update the key/label lists in `launch-summary.test.ts` and `campaign-status.test.ts`, delete the `ciCapacityRow` tests, update both expected fixtures. — **AC**: catchup tests (`catchup*.test.ts`, `lane.test.ts`, `claim.test.ts`, `pace-floor.test.ts`) have no diff.
- [ ] **Regenerate and push**: run `bun run build` to refresh dist trees per `scripts/lib/build/targets.ts`; push; PR body carries a justification for each kept key (`claim_labels`, `release`, `display_targets`) and `Closes #1868`. — **AC**: CI green on the pushed head including V-CONFIG-02, V-CONFIG-03 and the catchup tests; PR body has three justification lines.

## Sprint Contract
Per-task ACs above are the contract. Done = AC1 (listed keys absent from config-template and launch rows except the three justified), AC2 (catchup flags and tests unchanged), AC3 (legacy-key test), AC4 (V-CONFIG-02/03 pass), CI green on the pushed head.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
