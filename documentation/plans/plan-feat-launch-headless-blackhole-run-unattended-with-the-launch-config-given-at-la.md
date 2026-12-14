---
type: plan
summary: "`/blackhole run --unattended` takes the whole launch configuration at launch via print-only mode, with per-invocation overrides, an effective-config print and a coded merge_mode refusal"
status: archived
outcome: implemented
review_trigger: "on issue-close #2349"
created: 2026-12-14
last_updated: 2026-12-14
---

# Plan - Issue #2349

## Objective
`/blackhole run --unattended` takes the whole launch configuration at launch and asks no launch question. It reuses the existing print-only mode (`launch-gate.md` § Print-only mode, `readPrintOnly` at `scripts/campaign-status.ts:394`), which today is documented only for the scheduled `catchup`.

Already true at the base commit: `--summary --unattended` parses in run mode (`scripts/lib/campaign-status/cli.ts:116`) and `gateCards` returns `[]` when print-only (`launch-summary.ts:411`). Missing: (1) per-invocation launch overrides in run mode (only catchup has flags), (2) the effective config printed, (3) a coded refusal for an unset `merge_mode` (prose-only today), (4) docs naming `run --unattended`.

Constraints: nothing is written to `config.json`; the run never picks a merge mode (R-002); catchup behaviour is unchanged; no new mode or track.

Pareto: Gain 8, Effort 4, Priority 8 x 7 = 56 (>= 30, proceed).

Design decisions (stated assumptions):
- Overrides are applied to the in-memory config object before `buildLaunchSummary`; no write path is added.
- Required settings = `merge_mode` (valid enum), and `decisions.mode` must not be `ask` (so decisions keep parking for `/blackhole decide`). Scope defaults to the whole backlog, so it is not required. An invalid override value exits 2 as catchup's bad override does.
- Refusal exit code is `4` with one stderr line (exit `1`/`2`/`3` already mean state-read, usage and target mismatch).

## Touch-Paths
- `scripts/lib/campaign-status/launch-overrides.ts` (new: pure `applyLaunchOverrides`, `launchRefusal`, `effectiveConfig`)
- `scripts/lib/campaign-status/launch-overrides.test.ts` (new)
- `scripts/lib/campaign-status/cli.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/campaign-status.ts`
- `scripts/campaign-status.test.ts`
- `src/references/launch-gate.md`
- `src/agents/coordinator.md`
- `src/SKILL.md`
- `src/references/config-template.md` (one line: flags override, never persist) only if it lists launch flags; otherwise untouched
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/launch-gate.md` § Print-only mode: `--unattended` now also covers `run`; flag list; refusal lines; effective-config output.
- `src/agents/coordinator.md` § Bootstrap preflight: the print-only sentence names `run --unattended`.
- `src/SKILL.md`: mode table `run` row and `argument-hint` gain `--unattended`.
- Search-before-write: no new `documentation/` file; the three existing sources are the only homes. Generated trees come from `bun run build`.

## Critical Files
- `scripts/campaign-status.ts`
- `scripts/lib/campaign-status/cli.ts`
- `scripts/lib/campaign-status/launch-summary.ts`
- `src/references/launch-gate.md`
- `scripts/checks/config-gate.check.ts`

## Codebase Conventions
- CLI flags are parsed in `parseStatusArgs` (`cli.ts:49`), values validated by `pctFlag`/`capFlag` (`cli.ts:12-24`); invalid values throw and `main` exits 2. Reuse them, do not add a parser (V-INT-02).
- Catchup overrides are in-memory only and listed as `overridden` (`campaign-status.ts:455`); mirror that shape and wording.
- Rows are built from a config object by `buildLaunchSummary` (`launch-summary.ts:373`); feed it the overridden copy, never re-implement rows.
- Scope keys are `scope_milestone` and `scope_labels` (`scripts/forge-scope.ts:31-37`); `usage_budget.enabled`, `usage_budget.five_hour.stop_workers_at`, `kaizen.enabled`, `docs_governance.enabled`, `parallel_max`, `merge_mode` per `src/references/config-template.md`.
- Merge modes come from the `MERGE` record (`launch-summary.ts:101`): `immediate`, `gated-batch`, `leave-open`. Export and reuse that key set for validation (V-DRY-01), do not retype it.
- Tests drive the CLI through `summary(...)`/`summaryJson` and `tempCampaign` (`campaign-status.test.ts:1134`); follow it.
- Source of truth is `src/`; never hand-edit generated trees.

## Database/API Schema Changes
No database. CLI contract additions to `campaign-status.ts --summary` (run mode, each valid only with `--unattended`):

| Flag | Overrides | Value |
|---|---|---|
| `--merge-mode` | `merge_mode` | `immediate` \| `gated-batch` \| `leave-open` |
| `--scope-milestone` | `scope_milestone` | string |
| `--scope-labels` | `scope_labels` | comma list |
| `--parallel-max` | `parallel_max` | positive integer (flag exists, today catchup-only) |
| `--stop-workers-at` | `usage_budget.five_hour.stop_workers_at` | 6-100 (exists, catchup-only) |
| `--usage-budget` | `usage_budget.enabled` | `on` \| `off` |
| `--kaizen` | `kaizen.enabled` | `on` \| `off` |
| `--staging` | `docs_governance.enabled` | `on` \| `off` |

`--json` output gains `effective_config` (the nine launch settings after overrides, plus `overridden: string[]`); the text output gains an `Effective config` block. Exit `4` = refused, one stderr line. `CatchupArgs` and catchup output are unchanged. Run-mode flags without `--unattended` throw (usage, exit 2): an interactive gate must never silently take overrides.

## Execution Strategy & Stop Conditions
- If the catchup test group (existing `--mode catchup` tests) fails after the change, then revert the `cli.ts` guard relaxation and re-scope the new flags to a separate arg group.
- If any new test writes to `config.json` (byte compare fails), then stop and remove the write path before continuing.
- If `buildLaunchSummary` needs a signature change to take the overridden config, then abort that approach and pass the copy through the existing `config` parameter.
- If `bun run build` shows a content-gate or `config-gate` marker failure, then halt and fix the docs source, not the check.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run the scoped campaign-status tests (`scripts/campaign-status.test.ts`, `launch-summary.test.ts`) through `with-test-lock` before editing. — **AC**: baseline pass/fail counts quoted in the completion evidence.
- [ ] **Write failing tests**: in `launch-overrides.test.ts` and `campaign-status.test.ts`. — **AC**: tests exist and fail for the expected reason (missing flag / no refusal) before implementation; they cover (a) `--summary --unattended` with a full config and no flags: `cards` is `[]`, `effective_config` present, exit 0; (b) each refusal, `merge_mode` unset exits 4 with stderr exactly `merge_mode is unset; print-only mode cannot ask for it (R-002)`, an unknown `merge_mode` and `decisions.mode: ask` each exit 4 with one line naming the key; (c) `--merge-mode leave-open --parallel-max 3` overrides the effective config and `config.json` is byte-identical before and after; (d) a run-mode flag without `--unattended` exits 2; (e) `--mode catchup` rows and cards are unchanged (existing catchup tests stay green, plus one new assertion that catchup with `merge_mode` unset still exits 0).
- [ ] **Implement arg parsing**: `cli.ts` accepts the run-mode flags, relaxes the catchup-only guard for `--parallel-max` and `--stop-workers-at`, validates via `pctFlag`/`capFlag`, adds `launchOverrides` to `StatusArgs` (`types.ts`). — **AC**: `parseStatusArgs` unit assertions pass for each flag; invalid values throw with the flag name.
- [ ] **Implement `launch-overrides.ts`**: pure `applyLaunchOverrides(config, flags)` returning a copy, `launchRefusal(config)` returning the one line or null, `effectiveConfig(config, overridden)`; merge-mode keys imported from the `MERGE` record. — **AC**: `launch-overrides.test.ts` passes; no `fs` import in the module (grep returns 0 matches).
- [ ] **Wire `printLaunchSummary`**: in run mode with `--unattended`, apply overrides, run `launchRefusal` before printing (exit 4), pass the overridden config to `buildLaunchSummary`, print/serialize `effective_config`; leave catchup path untouched. — **AC**: new CLI tests pass; `git diff --stat` shows no `config.json` write path (no `writeFileSync` added in `scripts/campaign-status.ts`).
- [ ] **Docs**: update `launch-gate.md` § Print-only mode (flags, refusals, effective config, parking, existing refusals still apply: target mismatch, uncoordinated live peer, unreadable peer records), `coordinator.md` § Bootstrap preflight, `src/SKILL.md` mode table and `argument-hint`. — **AC**: `grep -c "run --unattended" src/references/launch-gate.md src/agents/coordinator.md src/SKILL.md` is >= 1 for each file; `bun run build` regenerates trees with no diff afterwards; `scripts/checks/config-gate.check.ts` passes.
- [ ] **Verify Integrity**: run lint/typecheck on changed files and the scoped tests; push and read CI for the full suite (ci-first policy). — **AC**: scoped tests green and typecheck clean, quoted; CI head green quoted.

## Sprint Contract
Done when `bun run scripts/campaign-status.ts --summary --unattended --merge-mode immediate --campaign-dir <dir> --json` prints rows, an empty `cards` list and `effective_config` with `merge_mode: immediate` while `<dir>/config.json` is unchanged; the same call with no `merge_mode` anywhere exits 4 with the R-002 line; catchup output is byte-unchanged; the three docs name `run --unattended`.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | PASS |
