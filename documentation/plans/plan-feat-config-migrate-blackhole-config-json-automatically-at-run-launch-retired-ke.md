---
issue: 2347
rulings_checked_at: 9
ruling_conflicts: []
type: plan
summary: "Plan to migrate .blackhole/config.json automatically at run launch: remove retired keys, move or record owner values, add registered defaults, idempotent atomic write with archive snapshot"
status: archived
outcome: implemented
review_trigger: "on issue-close #2347"
created: 2026-12-14
last_updated: 2026-12-14
---

# Plan - Issue #2347

## Objective
Add one script, `scripts/config-migrate.ts` (logic in `scripts/lib/config-migrate.ts`), that migrates `.blackhole/config.json` at `run` / `catchup` bootstrap, before the launch summary: it removes keys listed in `retired-config-keys.json`, moves a retired owner value to its registered successor, records any other non-default owner value before removal, adds registered new defaults, and reports one line per change. `doctor` `D-CONFIG-03` stays as the backstop.

Pareto: Gain 9 x (11 - Effort 4) = 63, clears 30. Rulings: `rulings_checked_at: 9`, `ruling_conflicts: []` (R-002 is served: the migrator never writes or defaults `merge_mode`).

Constraints and decisions:
- The registry (`src/references/retired-config-keys.json`) holds `keys` and `allowlist` only; it names no successors, so the AC "when the registry names one" needs a new optional `successors` map (`{ "<retired key>": "<successor key>" }`) and an optional `added` map (`{ "<dotted key>": <default value> }`), both read by the one loader that also serves `doctor`. Both start nearly empty; the script supports them and tests use a fixture registry. Seed `added` with `wave_scheduling.pr_sizing: {"mode": "issue"}` only if `config-template.md` documents it as the equivalent of an absent block (its row says absent block resolves to declared `issue`), so adding it changes no behaviour.
- "Non-default owner value": a retired key's fixed value lives in `scripts/lib/config-defaults.ts`; the registry gains an optional `defaults` map (`{ "<retired key>": <fixed value> }`) seeded from those constants where one exists. A removed leaf equal to its registered default is dropped silently; any other removed leaf value (including keys with no registered default) is carried or recorded, so an owner choice is never dropped (over-recording is the safe side).
- Record location: the migration report line carries the removed value (`removed <key> (was <json>)`) and the pre-migration snapshot in `.blackhole/archive/` holds the whole file; no write to `owner-decisions.json` (the AC allows either).
- Never invent `merge_mode`, `repo`, `target_branch` or `forge`; those stay untouched.
- Doctor and migrator share one loader and one dotted-key walker (`V-INT-02`, `V-DRY-01`): extract `loadRetiredConfigKeys` from `scripts/doctor.ts` to a lib module and import it back.

## Touch-Paths
- `scripts/config-migrate.ts` (new CLI)
- `scripts/lib/config-migrate.ts` (new, pure `migrateConfig(config, registry)` plus I/O wrapper)
- `scripts/lib/config-migrate.test.ts` (new)
- `scripts/config-migrate.test.ts` (new, CLI invalid-JSON refusal and snapshot)
- `scripts/lib/retired-config-registry.ts` (new, shared loader and registry types, extracted from `scripts/doctor.ts`)
- `scripts/doctor.ts` (import the shared loader; D-CONFIG-03 behaviour unchanged)
- `scripts/checks/retired-config-keys.check.ts` (accept the new optional registry fields)
- `src/references/retired-config-keys.json` (optional `successors`, `defaults`, `added`)
- `src/references/config-template.md` (§ Retired config keys: document the migration and the three registry fields)
- `src/references/launch-gate.md` (bootstrap order: new step before the summary)
- `src/agents/coordinator.md` (§ Bootstrap preflight: run the migration, restate its lines)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/config-template.md`, `src/references/launch-gate.md`, `src/agents/coordinator.md` are in Touch-Paths and updated in the same PR.
- `documentation/INDEX.md` row for this plan arrives through the staged plan body (carry step); no new `documentation/` file is authored by hand. Search-before-write considered: `documentation/plans/plan-launch-gate-config-coverage.md` covers launch-summary claims, not migration.
- `AGENTS.md` / script catalogue: grep for `scripts/doctor.ts` listings at implement time; add `scripts/config-migrate.ts` where scripts are enumerated, otherwise None.

## Critical Files
- `scripts/doctor.ts`
- `scripts/lib/fs.ts`
- `src/references/retired-config-keys.json`
- `scripts/checks/retired-config-keys.check.ts`

## Codebase Conventions
- Atomic JSON write: `writeJsonAtomic(filePath, value, { verifyReadBack: true, cleanupTmpOnError: true })` and `readJsonFile` in `scripts/lib/fs.ts:53,110` (`.tmp` + validate + rename). Do not hand-roll (`V-INT-02`).
- Config validation: `validateConfigJson` (used at `scripts/doctor.ts` D-CONFIG-02) before writing; invalid input refuses and writes nothing.
- Dotted-key walk: `flattenConfigKeys` and `collectEmptyObjectKeys` as consumed in `checkRetiredConfigKeys` (`scripts/doctor.ts`, D-CONFIG-03); a retired key matches itself and any `key.` descendant. Empty-object parents are removed too.
- Registry path candidates (`src/`, `skills/blackhole/references/`, `references/`) and the `<!-- GENERATED -->` footer strip: copy semantics from `loadRetiredConfigKeys` by moving it, not duplicating it.
- Tests: bun:test next to source, temp dirs via the shared fixture kit in `scripts/lib/fs.ts`; scripts run as `bun run scripts/<name>.ts` (ADR-003).
- Data-structure orientation: registry `keys` is a flat string array consumed with `retiredKeys.some((r) => k === r || k.startsWith(...))` at `scripts/doctor.ts` (checkRetiredConfigKeys); the new maps are keyed by retired/dotted key and read with `Object.entries`, successor value is a dotted key string.

## Database/API Schema Changes
Registry schema (`retired-config-keys.json`), additive and optional, so older registries stay valid:
```
{ "keys": string[], "allowlist": [...],
  "successors"?: { "<retired dotted key>": "<successor dotted key>" },
  "defaults"?:   { "<retired dotted key>": <json value> },
  "added"?:      { "<dotted key>": <json value> } }
```
CLI: `bun run scripts/config-migrate.ts --campaign-dir <dir> [--dry-run]`. stdout: one line per change in the form `config migrated: removed <key>, added <key>=<value>, moved <old> -> <new>` (one line per change, never merged), or `config: up to date`. Exit 0 on migrated or up to date, 1 on invalid JSON or unreadable config (nothing written), 2 on usage error.

## Execution Strategy & Stop Conditions
- If `config.json` fails JSON parse or `validateConfigJson`, then stop and exit 1 without writing the config or a snapshot.
- If the `.tmp` write or the read-back validation fails, then abort, remove the `.tmp`, and leave `config.json` byte-identical.
- If a successor key already holds a value, then do not overwrite it: keep the successor, record the retired value in the report line, and continue.
- If the migrated object equals the input (deep-equal), then stop with `config: up to date` and write no snapshot and no file.
- If the planned change would touch `repo`, `target_branch`, `forge` or `merge_mode`, then halt and revert: those keys are never migrated.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/doctor` and `bun test scripts/checks/retired-config-keys` (scoped, through `with-test-lock`; CI owns the full suite). — **AC**: baseline pass/fail counts for those scoped runs quoted in the completion evidence.
- [ ] **Write failing tests** in `scripts/lib/config-migrate.test.ts` and `scripts/config-migrate.test.ts`: removal of a retired key; successor move; non-default owner value preserved in the report; added default; idempotency (second run reports `config: up to date`, file bytes unchanged); invalid-JSON refusal writes nothing (no config change, no `.tmp`, no snapshot); snapshot lands in `archive/`. — **AC**: the seven tests exist and fail for the expected reason (module missing) before implementation.
- [ ] **Extract shared registry loader** `scripts/lib/retired-config-registry.ts` from `scripts/doctor.ts`, extend types with `successors`/`defaults`/`added`, update `retired-config-keys.check.ts` to accept them. — **AC**: `scripts/doctor.ts` no longer defines `loadRetiredConfigKeys` (grep returns 0 within `scripts/doctor.ts`); existing doctor and `retired-config-keys` check tests still pass; `bun run verify` retired-keys check passes with the new fields present.
- [ ] **Implement `migrateConfig`** (pure) and the CLI: archive snapshot to `.blackhole/archive/config-<UTC yyyymmdd-hhmmss>.json`, `writeJsonAtomic` with read-back, one report line per change. — **AC**: the Task-2 tests pass; the CLI output lines match the `config migrated: removed <key>, added <key>=<value>, moved <old> -> <new>` form; running twice leaves a byte-identical file.
- [ ] **Wire bootstrap and docs**: `launch-gate.md` bootstrap order gains "migrate config" before the summary (step 4/5 boundary, after run context and state pull), `coordinator.md` § Bootstrap preflight runs it and restates its lines verbatim in the launch summary; `config-template.md` § Retired config keys documents migration and the registry fields; `D-CONFIG-03` documented as backstop. — **AC**: `grep -n "config-migrate" src/agents/coordinator.md src/references/launch-gate.md src/references/config-template.md` returns a hit in each of the three files (scope: those three files, no exemptions); `bun run build` regenerates dist trees with no diff on a second run.
- [ ] **Verify Integrity**: lint/typecheck changed files, the scoped tests, `bun run build`. — **AC**: scoped tests green and typecheck clean, quoted in the completion evidence; CI on the pushed head is the full-suite evidence.

## Sprint Contract
Per-task ACs above are binding: tests first, seven named unit cases, atomic write with archive snapshot, one report line per change, idempotent second run, no owner value dropped, bootstrap docs updated, `D-CONFIG-03` kept.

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
| `plan_over_budget` | ADVISORY: plan exceeds max_files (13 files; the new-file count is inherent: script, lib, loader, two tests; no split since the pieces are one reviewable concern) |
| `ac_facts_literal_bump` | PASS |
