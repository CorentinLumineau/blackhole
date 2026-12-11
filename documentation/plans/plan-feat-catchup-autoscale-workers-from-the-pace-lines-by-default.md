---
issue: #2122
type: plan
summary: "Autoscale catchup workers from the weekly and 5-hour pace lines by default without clamping to parallel_max"
status: current
review_trigger: "on issue-close #2122"
created: 2026-12-09
last_updated: 2026-12-09
supersedes_adr: null
related: [documentation/decisions/ADR-054-catchup-mode-quota-pacing.md]
---

# Plan - Issue #2122

## Objective

Autoscale workers from the weekly and 5-hour pace lines by default in `catchup` mode while keeping `run` mode unchanged:
1. `usage-budget.ts --floor` computes the worker count from the smaller gap under the weekly and 5-hour lines (`workersAtFloor`) without clamping to `parallel_max` unless an explicit per-invocation `--parallel-max` cap is passed; the resource gate, gh-budget gate, CI-capacity gate, and cross-session worker-slot cap remain the cuts.
2. `wave-plan.ts plan` and `wave-plan.ts check` take `slots` from the usage verdict (`usage.workers`) in catchup mode (`--catchup` flag or `usage.floor_pct` present) without clamping to `config.json` `parallel_max`, unless `--parallel-max` is explicitly passed.
3. The catchup launch summary's Budget row evaluates via `workersAtFloor` (autoscaled by default, never falling back to `parallel_max` on fail-closed/unreadable usage), displays the current count and autoscaling rule, and supports `--parallel-max <n>` as a per-invocation owner cap without mutating `config.json`.
4. `src/references/config-template.md`, `src/references/phase-catchup.md`, and `src/references/launch-gate.md` (§ Catchup form) document the autoscaling default and per-invocation cap flag within each file's `V-CONTENTGATE-01` line budget.

Pareto: Gain 6, Effort 4, Priority = 6 * (11 - 4) = 42 (>= 30).

## Touch-Paths

- `scripts/lib/catchup.ts`
- `scripts/usage-budget.ts`
- `scripts/wave-plan.ts`
- `scripts/campaign-status.ts`
- `scripts/lib/campaign-status/{cli,types,budget,launch-summary}.ts`
- `scripts/{usage-budget,wave-plan,campaign-status}.test.ts`
- `scripts/lib/{catchup,campaign-status/launch-summary}.test.ts`
- `fixtures/campaign-status/full/launch-summary.catchup.expected.md`
- `src/references/config-template.md`
- `src/references/phase-catchup.md`
- `src/references/launch-gate.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `src/references/config-template.md` (`parallel_max` row and `## catchup` section), `src/references/phase-catchup.md` (Steps 4 and 6), and `src/references/launch-gate.md` (§ Catchup form and `Budget` row in § Questions), plus all generated dist trees per `scripts/lib/build/targets.ts` via `bun run build`.
- All doc additions must stay within each file's `V-CONTENTGATE-01` ceiling (`606` file LOC, `267` section LOC in `scripts/lib/build/content-gate-facts.ts`; baseline line counts: `config-template.md` 356 LOC, `phase-catchup.md` 87 LOC, `launch-gate.md` 230 LOC) and preserve `stop-mode.check.ts` (`usage-budget.ts`, `--floor`) and `config-gate.check.ts` (`catchup`, `Pacing`) required markers.
- Durable plan artifact staged at `.blackhole/staged/2122/plan-feat-catchup-autoscale-workers-from-the-pace-lines-by-default.md` targeting `documentation/plans/plan-feat-catchup-autoscale-workers-from-the-pace-lines-by-default.md` (search-before-write checked `documentation/INDEX.md`; no existing plan covers #2122).

## Critical Files

- `scripts/lib/catchup.ts`
- `scripts/usage-budget.ts`
- `scripts/wave-plan.ts`
- `scripts/lib/pareto-order.ts`
- `scripts/lib/wave-plan.ts`
- `scripts/lib/usage-budget.ts`
- `scripts/lib/campaign-status/budget.ts`
- `scripts/lib/campaign-status/launch-summary.ts`
- `scripts/campaign-status.ts`
- `src/references/config-template.md`
- `src/references/phase-catchup.md`
- `src/references/launch-gate.md`

## Codebase Conventions

- Pure scheduling/pacing logic lives in `scripts/lib/*.ts` (`scripts/lib/catchup.ts`, `scripts/lib/pareto-order.ts`, `scripts/lib/campaign-status/budget.ts`, `scripts/lib/campaign-status/launch-summary.ts`); CLI flag parsing and file/stdout I/O stay in `scripts/*.ts` (`scripts/usage-budget.ts`, `scripts/wave-plan.ts`, `scripts/campaign-status.ts`).
- `scripts/lib/campaign-status/launch-summary.test.ts:388-396` enforces that `workersAllowed` is called only from `budget.ts:verdictFor` and `buildBudgetPanel` / `givenBudgetPanel` / `readBudgetPanel` remain the sole `BudgetPanel` builders.
- `launch-summary.ts:19-20` requires the Budget row in the launch summary to read the same `BudgetPanel` computation as the status/usage gate so the gate and `usage-budget.ts` agree (`campaign-status.test.ts:1095`).
- Every `LaunchRow.consequence` must remain non-empty and `<= MAX_CONSEQUENCE_CHARS` (`140` chars, `launch-summary.ts:27`).
- `src/references/*.md` files are compiled to all distribution targets via `bun run build`; generated dist trees are never hand-edited.

## Database/API Schema Changes

1. `scripts/lib/catchup.ts` (`workersAtFloor`):
   - Signature: `parallelMax: number | null` (replacing `parallelMax: number`).
   - When `parallelMax === null` (autoscaled default), call `workersAllowed(limits, now, floorBudget(budget, preset, floor), Number.POSITIVE_INFINITY, measured)` and compute `fit = Math.max(1, Math.min(weekWorkers, fiveWorkers, verdict.workers))` (since `weekWorkers` is always finite when `weekGap >= MIN_FIT_GAP_PCT`, `fit` is always a finite positive integer).
   - When `parallelMax !== null` (explicit owner cap), clamp `fit = Math.min(parallelMax, Math.max(1, Math.min(weekWorkers, fiveWorkers)), verdict.workers)` (if `parallelMax === 0`, return `0`, matching `workersAllowed` clamping).
   - Reason prefix when uncapped: `${fit} worker(s) fit the gap under the lines (weekly ...; autoscaled)` or `${fit} worker(s) fit the gap under the lines (weekly ..., capped at ${parallelMax})` when capped.
2. `scripts/usage-budget.ts`:
   - When `--floor` is passed, `--parallel-max <n>` is optional (defaults to `null` = unclamped autoscaling); when `--floor` is absent (`run` mode), `--parallel-max <n>` remains required (exit `2` on absence, unchanged). If `--parallel-max` is passed in either mode, validate as a non-negative integer.
   - Pass `parallelMax` (`number | null`) to `workersAtFloor(...)`. Output JSON shape is unchanged (`verdict`, `workers`, `reasons`, `wake_at`, `hours_to_reset`, `weekly_fit`, `five_hour_pct`, `weekly_pct`, `floor_pct`).
3. `scripts/wave-plan.ts` (`PLAN_FLAGS`, `loadInput`):
   - Add optional boolean flag `--catchup` to `PLAN_FLAGS` (accepted on `plan` and `check`).
   - Determine `isCatchup = flags.catchup === true || (usage !== null && typeof (usage as { floor_pct?: unknown }).floor_pct === 'number')`.
   - In `loadInput`, resolve `parallelMax`:
     - If `parallelFlag !== null` (explicit `--parallel-max <n>`): use `parallelFlag` (per-invocation owner cap).
     - Else if `isCatchup && usage && typeof usage.workers === 'number'`: use `usage.workers` (no `config.parallel_max` clamp; live dispatch stamps still subtract via `parallelMax - live` in `planWave`, and `paceSlots` / `resource.batch_size` still apply in `planWave`).
     - Else: `configs[0].parallel_max ?? DEFAULT_PARALLEL_MAX` (`run` mode unchanged).
   - Because `checkMain` and `main` share `loadInput`, `wave-plan.ts check` writes `wave-receipt.json` with the exact same `slots` and `inputs_digest` as `wave-plan.ts plan`.
4. `scripts/lib/campaign-status/{types.ts,cli.ts,budget.ts,launch-summary.ts}` & `scripts/campaign-status.ts`:
   - `CatchupArgs` (`types.ts`) adds `parallelMax: number | null`, parsed from `--parallel-max <n>` (positive integer >= 1, else exits `2`) in `CATCHUP_FLAGS` (`cli.ts`).
   - `buildBudgetPanel` (`budget.ts`) adds optional `catchup?: { floor: number; preset: CatchupConfig; parallelMax: number | null }`; when present, `verdictFor` evaluates `workersAtFloor(limits, now, budget, catchup.parallelMax, catchup.floor, catchup.preset, {}, reason)` instead of `workersAllowed(..., parallelMaxOf(config))`.
   - `readCatchup` (`campaign-status.ts`) passes `catchup: { floor: floorPct ?? 100, preset, parallelMax: flags.parallelMax }` to `buildBudgetPanel`, records `'--parallel-max'` in `overridden` when non-null, and sets `parallelMax: flags.parallelMax` on `CatchupInput`.
   - `CatchupInput` (`launch-summary.ts`) adds optional `parallelMax?: number | null`.
   - `budgetRow(b, config, floorBudget?, catchupCap: number | null = null)` in catchup mode (`floorBudget !== undefined`):
     - When `b.probed && b.verdict !== 'unavailable' && b.workers_allowed !== null && b.verdict !== 'SKIP'`: value shows `autoscaled: ${plural(workers, 'worker')} now (${catchupCap !== null ? `capped at ${catchupCap} by --parallel-max` : 'smaller gap under lines; resource & gh gates cap'})` (never `(parallel_max)`).
     - When fail-closed (`!b.probed || b.verdict === 'unavailable' || b.workers_allowed === null || b.verdict === 'SKIP'`): value shows `autoscaled: 0 workers (fail-closed)` and `workers = 0` (never falls back to `parallelMaxOf(config)`).
     - `consequence` (<= 140 chars): `GO` reads `${plural(workers, 'worker')} ${workers === 1 ? 'starts' : 'start'} now (autoscaled${catchupCap !== null ? `, capped at ${catchupCap}` : ' from pace lines'}; stops 5h ${t.no_spawn_at}%, weekly ${t.stop_campaign_at}%).`; `PACE-WAIT` reads `Autoscaled to 0 now: waits until a worker fits both pace lines, then scales to the smaller gap.`; `SKIP` / unreadable reads `Usage unreadable: the catchup skips and spawns nothing (fail-closed).`.
     - `gateCards` keeps `row.options === undefined` for catchup Budget (`launch-summary.test.ts:266`) and uses a catchup-specific Adjust description (`Set a per-invocation --parallel-max cap, or adjust the 5h caps and pace targets.`) when the Budget row is autoscaled.
   - `run` mode (`catchup === undefined`) is byte-for-byte unchanged (`launch-summary.expected.md`).

## Dependency Blast-Radius

| Consumer | Classification | Note | Verification |
|---|---|---|---|
| `scripts/usage-budget.ts:159` | TRANSPARENT | Passes `parallelMax: number \| null` (`null` when `--parallel-max` omitted under `--floor`) to `workersAtFloor` | `executed: bun test scripts/usage-budget.test.ts` -> baseline green (part of 310 pass, 0 fail) |
| `scripts/campaign-status.ts:356` | TRANSPARENT | `readCatchup` passes `catchup` context + `flags.parallelMax` to `buildBudgetPanel` and `CatchupInput` | `executed: bun test scripts/lib/campaign-status/launch-summary.test.ts` -> baseline green (part of 310 pass, 0 fail) |
| `scripts/lib/campaign-status/budget.ts:67,99` | TRANSPARENT | Optional `catchup` input on `buildBudgetPanel`; existing `readBudgetPanel`/`givenBudgetPanel`/`budget.test.ts` callers unaffected | `executed: bun test scripts/lib/campaign-status/budget.test.ts` -> baseline green (part of 310 pass, 0 fail) |
| `scripts/lib/campaign-status/launch-summary.ts:170` | TRANSPARENT | `budgetRow` gains optional 4th parameter `catchupCap = null`; `buildLaunchSummary` forwards `catchup.parallelMax ?? null` | `executed: bun test scripts/lib/campaign-status/launch-summary.test.ts` -> baseline green (part of 310 pass, 0 fail) |
| `scripts/lib/catchup.test.ts:103-202` | TRANSPARENT | Existing tests pass numeric `max` (`4`), testing explicit cap; new tests cover `parallelMax: null` autoscaling | `executed: bun test scripts/lib/catchup.test.ts` -> baseline green (part of 310 pass, 0 fail) |

## Execution Strategy & Stop Conditions

- **Preserve `run` mode invariance**: Keep `usage-budget.ts` (without `--floor`), `wave-plan.ts` (without `--catchup` or `floor_pct`), `budget.ts` (without `catchup`), and `launch-summary.ts` (without `floorBudget`) on their existing branches; if `fixtures/campaign-status/full/launch-summary.expected.md` or any non-catchup test in `scripts/usage-budget.test.ts` / `scripts/wave-plan.test.ts` / `scripts/lib/pareto-order.test.ts` fails, then halt and revert the unintended `run`-mode branch change.
- **Keep `V-CONTENTGATE-01` and check-marker invariants intact**: Only edit `src/references/config-template.md`, `src/references/phase-catchup.md`, and `src/references/launch-gate.md`, then run `bun run build` and `bun run verify`; if `V-CONTENTGATE-01`, `V-CONFGATE-01`, `stop-mode.check.ts`, or `V-CONFIG-03` fails, then stop and tighten/adjust the doc edits before proceeding.
- **Guard against `workersAllowed` / `BudgetPanel` architectural checks**: Keep `workersAllowed` called only from `budget.ts:verdictFor` and keep `budgetRow` `options: undefined` in catchup mode; if `launch-summary.test.ts:388-396` or `launch-summary.test.ts:263-267` fails, then abort and move the call back inside `budget.ts:verdictFor` / remove `options`.
- **Verify `wave-plan.ts` `plan` and `check` agreement**: Ensure both subcommands use `loadInput` so `wave-receipt.json` `slots` matches `plan.slots` and `usage.workers`; if `wave-plan.ts check` rejects a valid catchup `plan` output, then stop and fix `loadInput` before continuing.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/lib/catchup.test.ts scripts/usage-budget.test.ts scripts/wave-plan.test.ts scripts/lib/pareto-order.test.ts scripts/lib/campaign-status/launch-summary.test.ts scripts/lib/campaign-status/budget.test.ts`. — **AC**: baseline suite passes and pass counts are quoted in completion evidence.
- [ ] **Write Failing Tests**: Add failing unit and CLI tests in `scripts/lib/catchup.test.ts`, `scripts/usage-budget.test.ts`, `scripts/wave-plan.test.ts`, `scripts/lib/campaign-status/launch-summary.test.ts`, and `scripts/campaign-status.test.ts` covering: `workersAtFloor` with `parallelMax: null` autoscaling past `4` from smaller gap (both 5h-bound and weekly-only); `usage-budget.ts --floor` without `--parallel-max` autoscaling past `config.parallel_max` and with `--parallel-max` capping; `usage-budget.ts` without `--floor` still exiting `2` when `--parallel-max` is omitted; `wave-plan.ts plan` and `check` in catchup mode (`floor_pct` in `--usage` and `--catchup`) taking `slots` from `usage.workers` without `--parallel-max` and capping when `--parallel-max` is given; catchup launch summary Budget row reading as autoscaled (`GO` > `parallel_max`, `PACE-WAIT`, `SKIP`, and `--parallel-max` per-invocation cap). — **AC**: new tests fail for the expected pre-implementation reasons (`workers` clamped to `parallelMax`, exit `2` without `--parallel-max`, `slots` clamped to `config.parallel_max`, Budget row missing autoscaled rule).
- [ ] **Autoscale `workersAtFloor` and `usage-budget.ts --floor`**: Update `scripts/lib/catchup.ts` (`parallelMax: number | null`) and `scripts/usage-budget.ts` (make `--parallel-max` optional under `--floor`, defaulting to `null`, while keeping `--parallel-max` required in `run` mode and keeping resource/gh-budget/CI-capacity/slot-cap cuts unchanged). — **AC**: `catchup.test.ts` and `usage-budget.test.ts` pass; `usage-budget.ts --floor` returns smaller-gap workers without `parallel_max` clamp.
- [ ] **Size `wave-plan.ts plan` / `check` from usage verdict in catchup**: Update `scripts/wave-plan.ts` to support `--catchup` and detect `usage.floor_pct`, setting `parallelMax` to `usage.workers` when `--parallel-max` is not explicitly passed, while keeping `run` mode unchanged. — **AC**: `wave-plan.test.ts` and `pareto-order.test.ts` pass; `wave-plan.ts plan` and `check` emit matching `slots` and `wave-receipt.json` equal to `usage.workers` without `--parallel-max`.
- [ ] **Autoscale catchup Budget row and add `--parallel-max` per-invocation cap**: Update `scripts/lib/campaign-status/types.ts`, `scripts/lib/campaign-status/cli.ts`, `scripts/lib/campaign-status/budget.ts`, `scripts/campaign-status.ts`, `scripts/lib/campaign-status/launch-summary.ts`, and `fixtures/campaign-status/full/launch-summary.catchup.expected.md` so catchup evaluates via `workersAtFloor`, renders the Budget row as autoscaled with its rule (and `0 workers` fail-closed when unreadable), and accepts per-invocation `--parallel-max <n>` without touching `run` mode (`launch-summary.expected.md` unchanged). — **AC**: `launch-summary.test.ts`, `budget.test.ts`, and `campaign-status.test.ts` pass, including `MAX_CONSEQUENCE_CHARS <= 140` and `launch-summary.expected.md` invariance.
- [ ] **Update reference docs and rebuild dist trees**: Update `src/references/config-template.md`, `src/references/phase-catchup.md`, and `src/references/launch-gate.md` (§ Catchup form and `Budget` row) to document autoscaled catchup workers by default and the optional `--parallel-max` per-invocation flag, then run `bun run build`. — **AC**: `bun run build` exits `0` with no dirty manual dist edits; all three source docs remain within `V-CONTENTGATE-01` budgets (`<= 606` file LOC, `<= 267` section LOC).
- [ ] **Verify Integrity**: Run `bun run verify` and targeted/full test suites (`bun test` on all touched and check tests, plus `bun run verify`). — **AC**: `bun run verify` passes all checks (`V-CONTENTGATE-01`, `V-CONFGATE-01`, `V-CONFIG-03`, `stop-mode.check.ts`, generated-tree drift) and `bun test` results are quoted green; `git diff --name-only` touches only declared Touch-Paths (plus generated dist mirrors).

## Sprint Contract

- `usage-budget.ts --floor` autoscales `workers` from the smaller gap under the weekly and 5-hour lines without a `parallel_max` clamp by default; the resource gate (`resource-gate.ts`), gh-budget gate (`gh-budget.ts`), `--ci-capacity`, `--slot-cap`, and an optional per-invocation `--parallel-max` remain the cuts.
- `wave-plan.ts plan` and `check` take their `slots` from `usage.workers` in catchup mode (`--catchup` or `usage.floor_pct`) without a hand-passed `--parallel-max`, keeping `plan` and `wave-receipt.json` aligned.
- `campaign-status.ts --summary --mode catchup` evaluates Budget via `workersAtFloor`, displays the autoscaled count and rule in the Budget row, and accepts `--parallel-max <n>` per invocation without mutating `config.json`.
- `run` mode behavior, `launch-summary.expected.md`, and `usage-budget.ts` without `--floor` remain completely unchanged.
- `src/references/config-template.md`, `src/references/phase-catchup.md`, and `src/references/launch-gate.md` describe the default within `V-CONTENTGATE-01` ceilings, and all dist trees are regenerated via `bun run build`.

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
| `plan_over_budget` | PASS |
| `ac_facts_literal_bump` | PASS |
