---
type: plan
status: archived
outcome: implemented
summary: "Pass --no-spawn-at and --stop-workers-at 5-hour cap overrides from catchup launch summary through usage-budget.ts --floor and phase-catchup.md"
issue: 2123
created: 2026-12-09
last_updated: 2026-12-09
review_trigger: "on issue-close #2123"
---

# Plan - Issue #2123

## Objective
Pass the invocation-only 5-hour cap overrides (`--no-spawn-at <pct>` and `--stop-workers-at <pct>`) accepted by `campaign-status.ts --summary --mode catchup` through `scripts/usage-budget.ts --floor` (validated via the existing `applyOverrides` in `scripts/lib/catchup.ts`) and document both flags in `src/references/phase-catchup.md` steps 4 and 6. One PR (`Closes #2123`), no mutation of `config.json`.

## Touch-Paths
- `scripts/usage-budget.ts`
- `scripts/usage-budget.test.ts`
- `src/references/phase-catchup.md` plus all generated dist trees per `scripts/lib/build/targets.ts`
- `documentation/INDEX.md`
- `documentation/plans/plan-fix-catchup-the-5-hour-cap-overrides-the-launch-summary-accepts-never-reach-usag.md`

## Documentation Impact
`src/references/phase-catchup.md` steps 4 and 6 list `[--no-spawn-at <pct>]` and `[--stop-workers-at <pct>]` in the `usage-budget.ts` gate invocation so the orchestrator's spawn text pins every override the launch summary accepted; `bun run build` regenerates all dist trees per `scripts/lib/build/targets.ts`. The staged durable plan carries into `documentation/plans/plan-fix-catchup-the-5-hour-cap-overrides-the-launch-summary-accepts-never-reach-usag.md` and updates `documentation/INDEX.md` via `carry-staged-artifacts.ts`.

## Task Steps
1. **TDD Baseline**: Run `bun test scripts/usage-budget.test.ts` (via `with-test-lock` if required) before editing and record pass counts.
2. **Failing Tests (`scripts/usage-budget.test.ts`)**:
   - Add a `--floor` test where the preset (`catchup.five_hour.no_spawn_at: 75`, `stop_workers_at: 80` by default) returns `PACE-WAIT` at `five_hour` 80%, while passing `--no-spawn-at 90 --stop-workers-at 95` returns `GO` for that invocation without mutating `config.json`.
   - Add tests verifying `--no-spawn-at` / `--stop-workers-at` without `--floor` exit `2` (`need --floor`), and invalid values (`0`, `101`, `no_spawn_at >= stop_workers_at`, or bare flag with no value) exit `2`.
3. **Implement (`scripts/usage-budget.ts`)**:
   - Add `'no-spawn-at'` and `'stop-workers-at'` to `unknownFlagKeys(...)` (line 82) and document `[--no-spawn-at <pct>] [--stop-workers-at <pct>]` in `USAGE` (line 46).
   - Extend the `--floor` guard (line 100) so `--no-spawn-at` or `--stop-workers-at` without `--floor` exits `2` with a message containing `need --floor`.
   - Inside `if (floor !== null)` (lines 117-122), forward `no_spawn_at` and `stop_workers_at` to `applyOverrides(resolveCatchup(config), ...)` (`scripts/lib/catchup.ts:70`), rejecting bare boolean `true` values (e.g. `typeof flags[k] === 'string' ? Number(flags[k]) : flags[k] === true ? NaN : undefined`) so `applyOverrides` validates `(0, 100]` and `no_spawn_at < stop_workers_at` identically to `campaign-status.ts`.
4. **Update Docs & Build (`src/references/phase-catchup.md`)**:
   - Add `[--no-spawn-at <pct>] [--stop-workers-at <pct>]` to the `usage-budget.ts` gate call in step 4 (line 40) and step 6 (line 60).
   - Run `bun run build` so all generated dist trees per `scripts/lib/build/targets.ts` are up to date.
5. **Verify**: Run `bun test scripts/usage-budget.test.ts` and repo checks (`bun run verify` / CI) and confirm all staged artifacts carry cleanly.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun test scripts/usage-budget.test.ts` before modifying files. — **AC**: baseline pass/fail counts quoted in completion evidence.
- [ ] **Write Failing Tests**: Add tests in `scripts/usage-budget.test.ts` for `--no-spawn-at` / `--stop-workers-at` overriding the preset (`PACE-WAIT` -> `GO`), missing `--floor` exit `2`, and invalid values exit `2`. — **AC**: new tests fail before implementation (`unknown flag(s): --no-spawn-at`) and pass after.
- [ ] **Implement Minimal Logic**: Wire `--no-spawn-at` and `--stop-workers-at` in `scripts/usage-budget.ts` through `applyOverrides`. — **AC**: `scripts/usage-budget.test.ts` passes; `config.json` stays untouched.
- [ ] **Update Docs & Regenerate Dist Trees**: Update `src/references/phase-catchup.md` steps 4 and 6 and run `bun run build`. — **AC**: `grep -n "no-spawn-at" src/references/phase-catchup.md` matches steps 4 and 6; `bun run build` leaves no unbuilt drift across dist trees.
- [ ] **Verify Integrity**: Run focused tests and lint/build checks; carry staged plan into `documentation/plans/`. — **AC**: `scripts/usage-budget.test.ts` green, `bun run verify` clean, and `route-artifacts.ts --phase pr` exits `0`.

## Pareto
- Gain: 4
- Effort: 2
- Priority: `4 * (11 - 2) = 36` (>= 30)
