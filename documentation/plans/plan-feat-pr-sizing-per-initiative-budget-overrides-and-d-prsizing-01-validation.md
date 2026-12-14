---
type: plan
summary: "Per-initiative max_loc/max_files/max_issues overrides under wave_scheduling.pr_sizing, hard ceilings, D-PRSIZING-01 key-path validation"
status: archived
outcome: implemented
review_trigger: "on issue-close #2377"
created: 2026-12-14
last_updated: 2026-12-14
---

# Plan - Issue #2377

## Objective
Let `wave_scheduling.pr_sizing.initiatives.<initiative-id>` override `max_loc`, `max_files` and `max_issues` for that initiative's milestone PRs, bounded by hard ceilings. Validate every such key in `readPrSizing` and surface the exact key path through `D-PRSIZING-01`. Document the keys and ceilings in the runbook. The `mode` default is unchanged (out of scope, owner policy on #2174). Pareto: gain 5, effort 5, priority 30 (meets the V-PARETO-03 floor).

Design decisions (assumptions, stated once):
- Keys live in config at `wave_scheduling.pr_sizing.initiatives.<id>.{max_loc,max_files,max_issues}`. Config is the only place where `readPrSizing` and `doctor` already validate with full key paths; queue `initiatives` entries are campaign state, not owner policy.
- Hard ceilings are a new exported const `PR_SIZING_HARD_CEILINGS = { max_loc: 1200, max_files: 24, max_issues: 10 }` (2x the fixed `PR_SIZING_BUDGETS`). A value above its ceiling is **refused** with a throw (no silent clamping: one behaviour, and `doctor` reports it). A value must be a positive integer. A key other than these three, or a non-object entry, is refused.
- `sizingForInitiative(sizing, initiativeId)` returns a `PrSizing` copy with that initiative's overrides applied (budgets from `PR_SIZING_BUDGETS` otherwise). Wiring callers (`wave-plan`, `initiative-design`, `group-check`) to pass the initiative's sizing is a follow-up outside this issue's scope; the resolver is the enforcement seam this issue delivers.

## Touch-Paths
- `scripts/lib/pr-sizing.ts`
- `scripts/lib/pr-sizing.test.ts`
- `scripts/doctor.ts`
- `scripts/doctor.test.ts`
- `documentation/runbooks/pr-sizing-consumer-gate.md`
- `src/references/config-template.md` plus all generated dist trees per `scripts/lib/build/targets.ts` (field-table rows for the new keys; the table is the config SSOT and goes stale otherwise)

## Documentation Impact
- `documentation/runbooks/pr-sizing-consumer-gate.md`: add the per-initiative keys and ceilings; rewrite the closing sentence of `## Initiative milestones` that says the change "adds no per-initiative budget key".
- `src/references/config-template.md`: add `wave_scheduling.pr_sizing.initiatives` and its three sub-keys to the field table (near line 87); the `## Retired config keys` row (line 306) stays, since top-level budget keys remain fixed.
- `documentation/INDEX.md`: none beyond the staged plan row, which carry generates.

## Task Steps
1. (Red) In `scripts/lib/pr-sizing.test.ts` add failing tests, then implement in `scripts/lib/pr-sizing.ts`:
   - Export `PR_SIZING_HARD_CEILINGS`; add `initiatives: Record<string, { max_loc?: number; max_files?: number; max_issues?: number }>` to `PrSizing` and `PR_SIZING_CONFIG_DEFAULTS` (`{}`); make `fresh()` copy it so defaults are never shared.
   - Add `'initiatives'` to the `rejectUnknown` list; parse the block in `readPrSizing` with errors of the form `wave_scheduling.pr_sizing.initiatives.<id>.max_files: expected a positive integer, got ...` and `...: exceeds hard ceiling 24, got 30`, and `...initiatives.<id>.<key>: unknown key`.
   - Export `sizingForInitiative(sizing, id)`.
   **AC**: tests prove valid overrides parse and apply (`sizingForInitiative(readPrSizing(cfg), 'x').max_files === 20`, other budgets and an unlisted id unchanged); a value equal to the ceiling passes and ceiling+1 throws with the exact key path; `0`, `-1`, `1.5`, `"9"` throw with the exact key path; an unknown sub-key and a non-object entry throw with the full path; absent `initiatives` gives `{}` and `PR_SIZING_DEFAULTS.initiatives` is not mutated across reads.
2. (Red then green) In `scripts/doctor.test.ts` add `D-PRSIZING-01` cases, then adjust `checkPrSizing` in `scripts/doctor.ts` only as needed (the existing `catch` already returns the thrown message as `detail`; when initiatives are present append `; initiatives <n> with budget override(s)` to the ok detail).
   **AC**: a config with a ceiling breach yields `{ id: 'D-PRSIZING-01', ok: false }` whose `detail` starts with `wave_scheduling.pr_sizing.initiatives.<id>.max_loc`; a valid override config yields `ok` consistent with declared vs effective mode and a detail naming the override count; the existing cases at `doctor.test.ts:376-403` stay green.
3. Update the runbook and `config-template.md` as listed under Documentation Impact, naming the three keys, the ceilings (`1200` lines, `24` files, `10` issues) and the refuse-not-clamp rule, and stating that `mode` is untouched.
   **AC**: `grep -n "initiatives" documentation/runbooks/pr-sizing-consumer-gate.md` shows the key path and all three ceilings; the sentence "adds no per-initiative budget key" no longer appears.
4. Run `bun run build` to regenerate dist trees (source `src/references/config-template.md`), then the scoped checks: `bun test scripts/lib/pr-sizing.test.ts scripts/doctor.test.ts` and a typecheck of the touched files. Full suites stay with CI.
   **AC**: those two test files pass; `bun run build` leaves no uncommitted generated drift.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (config schema addition specified in Task Steps 1 and 3; no queue or DB schema change)
- ac_mapping: PASS (Quick Track; each step carries a machine-verifiable AC)
- critical_files_exist: PASS (no `## Critical Files` section)
- mitigation_concrete: PASS (no `## Execution Strategy` section)
