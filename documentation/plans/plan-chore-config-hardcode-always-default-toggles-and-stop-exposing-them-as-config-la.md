---
type: plan
summary: "Hardcode always-default config toggles as one constants module and drop them from config-template and launch rows (issue 1867)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1867"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1867

## Objective
Hardcode the always-default config toggles as one named constant per key (single SSOT module) and stop
exposing them as config-template rows, launch-summary rows and status-coverage mappings, with behavior
identical. A legacy `config.json` that still carries a key loads and the key is ignored. Parent #1830
point 5. Sequencing: depends on #1866 (dead-keys child; both edit `config-template.md` and the launch
rows), so implement after #1866 merges and rebase onto it.

Verified default audit (live code at plan_base_commit). Only keys whose absent-default is a single
constant behavior-identical for every consumer are hardcoded; the rest are KEPT and named in the PR body
(the issue's own escape hatch):

| Key | Live default | Decision |
|---|---|---|
| `auto_sync` | `true` (`forge-sync.ts:113`, `doctor.ts:73` only act on `=== false`) | HARDCODE true |
| `adaptive_routing` | `true` | HARDCODE true |
| `router_confidence_thresholds.*` | `70` each | HARDCODE 70 |
| `backlog_hygiene.enabled` / `.close_mode` | `true` / `auto` (`backlog-hygiene.ts:126`) | HARDCODE |
| `pareto_max_age_days` | `7` (`pareto-score.ts:30`); the `--max-age-days` CLI flag stays | HARDCODE 7 |
| `worker_model_policy` / `worker_effort_policy` | `cost-optimized` (`overview.ts:108`, `dashboard.ts:254`) | HARDCODE |
| `autonomy.analyze_routing` | `true` | HARDCODE true |
| `autonomy.brainstorm_routing` | `false` (terminal-closure pin, ADR-010 D3; NOT true) | HARDCODE false |
| `docs_governance.companion_files`, `.docs_impact_routing`, `.write_governance`, `.severity_overrides` | `true`, `true`, `true`, `{}` once the block is present | HARDCODE |
| `docs_governance.enabled` | absent block = OFF (`writeGovernanceActive`: literal `true` required, `review-artifact.ts:13`; `dashboard.ts:245` default false) | KEEP: hardcoding true would switch on governance writes into every consumer `documentation/` tree that has no block; keep the #477 SSOT row and say so in the PR body |
| `usage_budget.enabled` | `false` (`config-template.md:160`) but the owner's pacing campaigns set it `true` | KEEP: no single constant matches both consumer cases; say so in the PR body |

## Touch-Paths
- `scripts/lib/config-defaults.ts` (new: SSOT constants, one named constant per hardcoded key)
- `scripts/lib/config-defaults.test.ts` (new)
- `scripts/forge-sync.ts`, `scripts/forge-sync.test.ts`
- `scripts/doctor.ts`, `scripts/doctor.test.ts`
- `scripts/backlog-hygiene.ts`, `scripts/lib/backlog-hygiene.ts`, `scripts/lib/backlog-hygiene.test.ts`
- `scripts/pareto-score.ts`, `scripts/pareto-score.test.ts`
- `scripts/lib/audit-module-triggers.ts` and its test (companion_files / write_governance reads)
- `scripts/lib/merge-gate/review-artifact.ts` (`writeGovernanceActive`: drop `write_governance` read), `scripts/lib/carry-staged-artifacts.ts`, `scripts/check-review-artifact.ts` and their tests
- `scripts/lib/campaign-status/overview.ts`, `dashboard.ts`, `types.ts`, `launch-config-rows.ts`, `launch-summary.ts` and their tests (`campaign-status.test.ts`, `launch-config-rows.test.ts`)
- `scripts/autonomy-config.test.ts`
- `scripts/checks/status-coverage.check.ts` mappings only if a mapping list lives there; `scripts/checks/config-registration.check.ts` and `scripts/verify.config-registration.test.ts`, `scripts/verify.model-routing-effort.test.ts`
- `src/references/config-template.md` (drop rows/example JSON keys; keep the `docs_governance.enabled` SSOT row and its #477 resolution contract note)
- `src/references/model-routing.md`, `campaign-prompt.md`, `phase-plan.md`, `phase-handle.md`, `orchestrator-delegation.md`, `orchestrator-dispatch.md`, `queue-dag.md`, `forge-sync.md`, `multitask-mode.md` (references to the removed keys reworded to the fixed behavior)
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- Owner-gated paths (no `contributor-contract.json` exists in this repo): none touched. Explicitly NOT touched: `agents/`, `src/agents/` (agent prose keeps naming `docs_governance.*` gates), workflows, secrets, release tooling.

## Documentation Impact
`src/references/config-template.md` (rows and § Status page coverage) and the reference docs listed above; `documentation/` unchanged unless a doc names a removed key (search-before-write: update in place, no new file). `ARCHITECTURE.md`: None, no structural change.

## Critical Files
- `src/references/config-template.md`
- `scripts/lib/campaign-status/launch-config-rows.ts`
- `scripts/checks/status-coverage.check.ts`
- `scripts/lib/merge-gate/review-artifact.ts`
- `scripts/lib/audit-module-triggers.ts`

## Codebase Conventions
- One SSOT per concept (`V-DRY-01`): all constants live in `scripts/lib/config-defaults.ts`, each with a doc comment citing the `config-template.md` fixed-behavior line; readers import, never restate a literal (`V-INT-02`).
- A legacy key is ignored, never an error: do not add rejection logic (contrast `catchup.pct_per_weekday`, which is rejected by design; do not copy that).
- Wrong-typed legacy values (e.g. `backlog_hygiene: []`, `pareto_max_age_days: -1`) must also be ignored now: delete the validating throws together with the reads.
- `LAUNCH_ROW_CLAIMS` / `V-CONFIG-03` (`status-coverage.check.ts`): a block removed from the template must also leave the claims; a key still present in a legacy config falls into Other config only if it is a registered block, so removed keys must not be reported as unregistered (check how `config-registration.check.ts` treats unknown keys before editing).
- Tests: `bun:test`, colocated `*.test.ts`; CI is the only verifier (no local test runs).
- Build inputs changed (`src/references/**`): run `bun run build` to regenerate dist trees (generation, not testing).

## Database/API Schema Changes
`.blackhole/config.json` schema shrinks (removed keys listed in the audit table). No change to `queue.json`, ledger, or manifest schemas. `Config` type in `campaign-status/types.ts` drops the removed fields (kept legacy-tolerant at the JSON-parse level: extra keys are never validated).

## Execution Strategy & Stop Conditions
- If #1866 has not merged when implementation starts, stop and wait: both edit `config-template.md` and the launch rows.
- If a removed key is read by a file not listed in Touch-Paths (grep the key across `scripts/` and `src/` before editing), then widen Touch-Paths through the orchestrator amendment, never edit silently.
- If a key's absent-default differs from the audit table at implement time, then keep that key and report it in the PR body instead of hardcoding.
- If `V-CONFIG-03` reports a block that still has a template row but no mapping (or the reverse), then fix the mapping, never delete the check.
- If an edit would be needed under `agents/` or `src/agents/`, then abort that edit and leave the agent prose as is.
- If `bun run build` output changes files outside the targets in `targets.ts`, then revert and investigate.

## Task Breakdown
- [ ] **T1 Constants SSOT**: write `scripts/lib/config-defaults.test.ts` first, then `scripts/lib/config-defaults.ts` exporting one constant per hardcoded key (auto sync, adaptive routing, router thresholds 70, backlog hygiene `{enabled:true, close_mode:'auto'}`, pareto max age 7, worker model/effort policy `cost-optimized`, analyze routing true, brainstorm routing false, docs-governance companion/impact/write true and severity overrides `{}`). — **AC**: test asserts each constant value against the audit table; file is the only definition site (`grep` of each literal default outside it returns no reader duplicate).
- [ ] **T2 Sync and doctor**: `forge-sync.ts` and `doctor.ts` stop reading `auto_sync`. — **AC**: tests in `forge-sync.test.ts` and `doctor.test.ts` assert sync runs and `shouldRunGhAuth` is true both with no entry and with `auto_sync: false` present; the old "auto_sync false reads nothing" test is removed.
- [ ] **T3 Backlog hygiene and Pareto age**: remove `readBacklogHygieneConfig` validation and the `backlog_hygiene.enabled` skip; `pareto-score.ts` uses the constant (CLI `--max-age-days` kept). — **AC**: tests assert hygiene runs with `close_mode:'auto'` with no entry and with `{enabled:false, close_mode:'off'}` or `[]` present (ignored); `pareto-score` uses 7 days with no entry and with `pareto_max_age_days: 1` present.
- [ ] **T4 Routing and autonomy**: routing is always on, thresholds always 70, analyze routing true, brainstorm routing false; delete config reads in scripts (types, dashboard) and reword `phase-plan.md`, `phase-handle.md`, `orchestrator-delegation.md`, `orchestrator-dispatch.md`, `queue-dag.md`. — **AC**: `autonomy-config.test.ts` and a new constants test assert behavior with no entry and with legacy `adaptive_routing:false`, `router_confidence_thresholds`, `analyze_routing:false`, `brainstorm_routing:true` present (ignored); no prose in those references names a removed key as configurable (grep of the five files for the removed key names returns only "fixed"/legacy-ignored mentions).
- [ ] **T3b Worker policies**: `overview.ts`/`dashboard.ts` stop reading `worker_*_policy`; `model-routing.md`, `campaign-prompt.md`, `multitask-mode.md` describe `cost-optimized` as fixed and drop the `inherit` option. — **AC**: tests (`campaign-status.test.ts`, `verify.model-routing-effort.test.ts` updated) assert the Workers row shows cost-optimized with no entry and with `worker_model_policy:'quality-first'` present (ignored).
- [ ] **T5 docs_governance sub-flags**: `writeGovernanceActive` and `audit-module-triggers.ts` stop reading `companion_files`, `docs_impact_routing`, `write_governance`, `severity_overrides`; `enabled` keeps its literal-`true` gate. — **AC**: tests assert with `{enabled:true}` alone all three features are on and with legacy `{enabled:true, write_governance:false, companion_files:false}` they are still on; with no block or `enabled:false` they stay off (unchanged); `docs_governance.enabled` SSOT row text in `config-template.md` remains byte-intact (AC3).
- [ ] **T6 Config surface**: remove the rows and example-JSON keys from `config-template.md` (keep `docs_governance.enabled` and its contract note), the § Status page coverage rows, and the `LAUNCH_ROW_CLAIMS` entries (`kaizen_staging` keeps `docs_governance: ['enabled']`); drop the launch-summary and dashboard lines for removed keys; update `verify.config-registration.test.ts` fixtures. — **AC**: AC2: no listed key (except the kept `docs_governance.enabled` and `usage_budget.enabled`) appears as a row in `config-template.md` or the launch summary (assert via a test over the live template and `LAUNCH_ROW_CLAIMS`); `status-coverage.check.ts` and `config-registration.check.ts` pass in CI.
- [ ] **T7 Build and PR evidence**: run `bun run build` once after the `src/` edits; PR body states the two kept keys (`docs_governance.enabled`, `usage_budget.enabled`) with the evidence from the audit table. — **AC**: generated trees committed in sync (CI build-drift check green); PR body contains `Closes #1867` and the kept-keys paragraph; CI green on the pushed head.

## Sprint Contract
Each task's AC above is the contract: AC1 (hardcoded behavior with no entry and with a legacy entry, per key) is covered by T2-T5; AC2 by T6; AC3 by T5 and T6; CI green by T7. No local test execution (owner rule); CI on the pushed head is the evidence.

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

## Scope Amendments

Orchestrator decision 115 overrides the Touch-Paths prohibition on `src/agents/` and widens the plan to every hand-authored path below. Reason: prose in these files described the retired keys as live gates, so leaving it contradicted the fixed behaviour (`V-DOCSYNC-01`); the same decision shrank the retired-key allowlist and removed the dead backlog-hygiene propose/off paths.

- Agent prose (`src/agents/`): `coordinator.md`, `implementer.md`, `investigator.md`, `orchestrator.md`, `planner.md`, `reviewer.md`, `router.md`.
- Reference and template prose: `src/SKILL.md`, `src/references/artifact-contract.md`, `audit-modules/10-companion-file-audit.md`, `19-owner-ruling-violation-audit.md`, `25-staged-artifact-carry-audit.md`, `27-doc-governance-judgment-audit.md`, `blackhole-state.md`, `blackhole-vcodes.md`, `companion-file-sync.md`, `doc-governance.md`, `gate-modules/11-promote-review-artifact.md`, `gate-modules/12-companion-file-sync.md`, `gates/06-execution-mode.md`, `gates/10-carry-staged-artifacts.md`, `hunt/parity.md`, `implementer-schemas.md`, `merge-gate.md`, `orchestrator-runtime.md`, `phase-implement.md`, `phase-loop.md`, `phase-review.md`, `plan-template.md`, `planner-tracks/02-standard-track.md`, `planner-tracks/04-design-track.md`, `review-core.md`, `reviewer-schemas.md`, `worker-schemas.md`, `templates/companion-files/README.md`.
- Retired-key registry: `src/references/retired-config-keys.json` (allowlist cut to the `sleep_mode` leftover-warning mentions), `scripts/verify.retired-config-keys.test.ts`.
- Scripts outside the listed set: `scripts/campaign-status.ts`, `scripts/carry-staged-artifacts.ts`, `scripts/checks/vcode-parity.check.ts` (stale `severity_overrides` mention), `scripts/lib/pareto-score.ts`, `fixtures/config.example.json`.
- Tests that follow the changed readers: `scripts/backlog-hygiene.test.ts`, `scripts/campaign-status.test.ts`, `scripts/carry-staged-artifacts.test.ts`, `scripts/check-review-artifact.test.ts`, `scripts/lib/audit-module-triggers.test.ts`, `scripts/lib/campaign-status/doc-carry.test.ts`, `scripts/lib/campaign-status/launch-config-rows.test.ts`, `scripts/lib/carry-staged-artifacts.test.ts`, `scripts/lib/docs-governance-gate.test.ts`, `scripts/lib/merge-gate/review-artifact.test.ts`, `scripts/lib/worker-json/dispatch-reverify.test.ts`, `scripts/route-artifacts.test.ts`.
- Generated: `documentation/INDEX.md`, and this plan (carried from staging).
