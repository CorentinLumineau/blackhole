---
type: plan
summary: "Plan for the wave-plan core: pure planWave, ROUTE_CHAINS and the wave-plan.ts plan CLI (issue #1788, slice S3 of #1785)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1788"
created: 2026-12-03
last_updated: 2026-12-03
related: [documentation/plans/plan-fix-waves-typed-drainstep-table-and-drain-before-wave-ordering.md]
---

# Plan - Issue #1788

## Objective

Slice S3 of the #1785 wave-plan redesign (owner-approved 2026-12-02). One pure `planWave` computes
every wave: gates, fill order (actions, drain units, continuing and new units in Pareto order),
holds, and a typed step chain per unit. A new CLI `scripts/wave-plan.ts plan [--write]` prints it.
The old `scripts/pareto-order.ts` batch CLI is deleted and its prose citations repointed.
`check`, the receipt and the state-write binding are S4 (#1789) and are out of scope.

#1787 (S2: `drainStep`, `DrainWorkerStep`/`DrainAction`, `STEP_WEIGHT`, drain-before-wave key) is
merged at the base commit, so `scripts/lib/wave-shape.ts` already holds `STEP_WEIGHT` for the drain
steps. This slice extends it; it does not create it.

Pareto: gain=6, effort=2, priority=54 (>= 30).

Design decisions made here (autonomy full, confidence >= 80):

1. **Gate semantics (`planWave` input)**. `slots = min(pace, usage workers, parallel_max - live dispatch stamps)`.
   Pace: `STOP-NEW` 0, `THROTTLE` 1, `HOLD`/`SCALE-UP`/`unavailable` = `parallel_max` (never above it).
   Usage: `GO`/`unavailable` = `workers`; `NO-NEW-STARTS` = `workers` plus `noNewStarts`;
   `NO-SPAWN`/`STOP-WORKERS`/`PACE-WAIT`/`STOP-CAMPAIGN`/`SKIP` = pause (slots 0, actions only).
   `test_slots = min(slots, resource batch_size)`; resource `defer` = `lightOnly` (heavy steps are
   listed as `deferred`, never admitted). Mirrors `orchestrator-runtime.md` § Spawn steps 1-2.
2. **Missing gate JSON**: with at least one heavy candidate (a heavy drain step, or a new unit whose first
   chain step is heavy) all of `--pace`, `--usage`, `--resource` are required, else exit 2 naming
   the missing flags. With only light candidates an absent gate is "no cut". Gate flags take a JSON
   string or a file path.
3. **Unit kinds**: `drain` (own open PR with a worker step), `continue` (a `ready` entry past `handle`,
   no PR; exempt from NO-NEW-STARTS, as `orchestrator-runtime.md` says), `new` (a `ready` entry at
   `handle`). Actions (`merge-gate`, `fix-metadata`) take no slot and are listed first in
   `mergeNextOrder` order.
4. **`defer` test fixture**: the red test `defer` + promote-artifact drain + ready issue sets
   `parallel_max: 1`, so the drain takes the only slot. A sibling test with `parallel_max: 2` shows a
   light new unit fills the second slot (light-only, not drain-only).
5. **`dispatchVerdict` use**: `planWave` takes an injected `verdictFor(issue)` (the CLI wires
   `evaluateCampaignDispatch`) and applies it only to a unit whose next step is `implement`
   (missing-manifest reasons are expected before plan); a refusal holds the unit as `dispatch-refused`
   with the verdict reasons. `planWave` stays pure and I/O free.
6. **`--write`** writes `<campaign-dir>/wave-plan.json` atomically (`.tmp` + `mv`) for S4's `check`
   to compare against. It is a per-machine scratch signal beside `pace-log.jsonl`, listed in
   `blackhole-state.md` and `state-branch.ts` `MACHINE_FILES`. It is not queue state.
7. **Multi-campaign**: repeatable `--campaign-dir` (default `.blackhole`). Unit ids are `repo#issue`,
   `repo` read from each dir's `config.json`. One slot pool: live dispatch stamps are counted across
   all dirs; overlap, hot-file and migration holds compare only units of the same repo.
   `parseFlags` keeps last-wins, so a small `flagValues(argv, name)` helper is added to
   `argv-flags.ts` for the repeat (V-INT-02: no hand-rolled argv loop in the new CLI).

## Touch-Paths

- `scripts/lib/pareto-order.ts` (add `planWave`; delete `selectBatch`, `unscoredIn`, `isCandidate` if unused)
- `scripts/lib/pareto-order.test.ts`
- `scripts/lib/wave-shape.ts` (add `ROUTE_CHAINS`, `chainFor`, chain steps in `STEP_WEIGHT`)
- `scripts/lib/wave-shape.test.ts`
- `scripts/wave-plan.ts` (new CLI)
- `scripts/wave-plan.test.ts` (new; absorbs the CLI cases of `scripts/pareto-order.test.ts`)
- `scripts/pareto-order.ts` (delete)
- `scripts/pareto-order.test.ts` (delete)
- `scripts/lib/argv-flags.ts`, `scripts/lib/argv-flags.test.ts` (add `flagValues`)
- `scripts/lib/campaign-status/types.ts` (add `touch_paths?: string[]`, `migration_slot?: boolean` to `QueueIssue` if absent)
- `scripts/lib/campaign-status/roadmap-row.ts`, `scripts/lib/roadmap/render.ts` (comment/import repoint only; keep `drainStep`, `heldOf`, `orderReady`, `orderIssues`, `waveOf`)
- `scripts/lib/state-branch.ts` (add `wave-plan.json` to `MACHINE_FILES`), `scripts/lib/state-branch.test.ts`
- `scripts/pareto-file.test.ts` (the two cite-assertions at the `pareto-order.ts` line move to `scripts/wave-plan.ts`)
- `src/references/phase-loop.md` (Next batch step 2 cites `wave-plan.ts plan`)
- `src/references/queue-dag.md` (Steps 2-5 become citations of `planWave` / `ROUTE_CHAINS`; stale `plan_mode` "not yet implemented" row fixed)
- `src/references/orchestrator-runtime.md` (light/heavy text cites `STEP_WEIGHT`; Spawn steps cite `wave-plan.ts plan`)
- `src/references/forge-sync.md`, `src/references/coordinator-dashboard.md`, `src/references/launch-gate.md` (repoint `pareto-order.ts` citations)
- `src/references/blackhole-state.md` source of `.claude/rules/blackhole-state.md` (Paths table row for `wave-plan.json`)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Out of scope (separate slices): `check`/receipt/guard (S4 #1789), `pr_facts` sync, V-WAVE-01/02 codes,
`orchestrator-delegation.md` and `claude-code-native.md` chain prose (S5+), grouping (S8).

## Documentation Impact

- `queue-dag.md`, `phase-loop.md`, `orchestrator-runtime.md`, `forge-sync.md`, `coordinator-dashboard.md`,
  `launch-gate.md`: rewritten to cite the code (single source of truth), not restate it.
- `blackhole-state.md` Paths table: one row for `wave-plan.json`.
- No new ADR in this slice: the design is approved on #1785; the ADR ships with the check/receipt slice.
- Search-before-write considered: no new file under `documentation/` is created by the implementer;
  the durable plan body is carried by the staging mechanism.

## Critical Files

- `scripts/lib/pareto-order.ts`
- `scripts/lib/wave-shape.ts`
- `scripts/lib/route-artifacts.ts`
- `scripts/lib/stack-parent.ts`
- `scripts/lib/merge-next.ts`
- `scripts/lib/campaign-status/types.ts`

## Codebase Conventions

- Pure function in `scripts/lib/*.ts`, thin CLI in `scripts/*.ts`, CLI parses with `parseFlags` /
  `unknownFlagKeys` from `scripts/lib/argv-flags.ts` (V-ARGV-01); exit codes 0 ok / 2 usage, as
  `scripts/pareto-order.ts` and `scripts/resource-gate.ts` do. JSON read via `readJsonFile` (`scripts/lib/fs.ts`).
- Order is already `orderIssues` (`scripts/lib/pareto-order.ts`): reuse it; `planWave` consumes its
  order, it does not re-sort (V-INT-02).
- Overlap: `touchPathsOverlap` and `globsMatchFiles` from `scripts/lib/stack-parent.ts`.
  Dependency met: `DONE_STATUSES` via `isDone`. Parks: `dispatchVerdict` in
  `scripts/lib/route-artifacts.ts` (do not duplicate its reasons).
- Gate verdict types: `PaceGateVerdict`, `ResourceGateVerdict`, `UsageVerdict` (import the types; no copies).
- Light/heavy has exactly one definition: `STEP_WEIGHT` in `scripts/lib/wave-shape.ts`. Orchestrator prose cites it.
- Tests: `bun:test`, `afterEach` temp-dir cleanup, CLI via `Bun.spawnSync(['bun', SCRIPT, ...])` as in the
  old `scripts/pareto-order.test.ts`. Tests are written first and fail against today's code (V-TEST-01/02).
- Never bump a `facts.ts` / `content-gate-facts.ts` literal as a frozen number; re-derive at implement time.
  Check `CONTENT_GATE_BUDGETS` headroom for `pareto-order.ts` before adding `planWave` (split into
  `scripts/lib/wave-plan-fill.ts` only if a ceiling would be crossed).

## Execution Strategy & Stop Conditions

- If `planWave` needs more than ~120 lines in `pareto-order.ts` or crosses a content-gate ceiling, then move the fill loop into a new `scripts/lib/wave-fill.ts` and re-run the budget check before continuing.
- If `dispatchVerdict` needs an input the queue cannot supply (approvals, notes), then take it through the injected `verdictFor` and never add I/O to `planWave`; halt and park if neither works.
- If any consumer of `selectBatch`, `unscoredIn` or `scripts/pareto-order.ts` remains after the repoint (a repo-wide grep over `scripts/` and `src/` returns a hit), then stop and fix that citation before deleting the file.
- If the diff passes ~450 changed lines excluding generated trees and tests, then stop and return `split` proposing prose repoints as a child.
- If a red test passes against today's code before the change, then discard it and rewrite it; a test that cannot fail is V-TEST-11.

## Task Breakdown

- [ ] **TDD Baseline Verification**: read-only baseline; do not run the full suite locally (CI-first). Run only the scoped specs `bun test scripts/lib/pareto-order.test.ts scripts/lib/wave-shape.test.ts` through `with-test-lock`. — **AC**: both specs pass before any edit, counts quoted in the completion evidence.
- [ ] **T1 Red tests, `planWave`** (`scripts/lib/pareto-order.test.ts`): `defer` + `promote-artifact` drain + ready issue with `parallel_max: 1` plans the drain only; `parallel_max: 2` adds the light new unit; all drain held -> new units fill; `STOP-NEW`/usage pause -> `slots: 0`, actions still listed; `NO-NEW-STARTS` -> no `new` unit, `continue` unit still planned; `THROTTLE` -> one slot; `slots` subtracts live `dispatch` stamps; `test_slots = min(slots, batch_size)`; fill order actions, drain, continue, new in Pareto order; overlap, migration-slot, hot-file, unmet-dependency and unscored holds each give their reason; `idle: true` with held reasons when `slots > 0` and nothing is spawnable. — **AC**: each case is a named `test()`; run before implementing, every one fails against today's code.
- [ ] **T2 Red tests, `ROUTE_CHAINS`** (`scripts/lib/wave-shape.test.ts`): a table-driven test over route fixtures (`needs_design`, `needs_brainstorm`, `needs_investigation`, `needs_research`, `task_type: docs`, `plan_mode: skip`, default feature/bugfix) asserts the chain; design, docs and investigation chains are `not.toEqual(DEFAULT_CHAIN)`; every chain step has a `STEP_WEIGHT`; a route with `needs_split` or `needs_clarification` yields a park, no chain. — **AC**: table covers each flag above and fails today (no `ROUTE_CHAINS` export).
- [ ] **T3 Red tests, CLI** (`scripts/wave-plan.test.ts`): missing `--resource` with a heavy candidate -> exit 2 naming the flag; all three gates given -> exit 0 and parsable JSON; light-only candidates with no gates -> exit 0; unknown flag -> exit 2; two `--campaign-dir` -> ids `repo#issue`, one slot pool; `--write` creates `wave-plan.json` and leaves no `.tmp`; `idle:true` printed. — **AC**: the exit-2 test fails today (script absent).
- [ ] **T4 Implement `ROUTE_CHAINS` and `chainFor`** in `scripts/lib/wave-shape.ts`: closed table, ordered, first match wins, keyed on route flags (park > brainstorm > design > docs/skip > investigate/research > default); step roles from the planner/investigator/implementer/reviewer roster; extend `STEP_WEIGHT` to chain steps (test-bearing `implement` heavy; docs-only implement, plan, investigate, design, review light). — **AC**: T2 green; a repo grep shows `STEP_WEIGHT` is the only light/heavy map.
- [ ] **T5 Implement `planWave`** in `scripts/lib/pareto-order.ts` per Objective decisions 1, 3, 5; reuse `orderIssues`, `touchPathsOverlap`, `globsMatchFiles`, `mergeNextOrder`, `dispatchVerdict` (via `verdictFor`). Return `{actions, units, held, deferred, slots, testSlots, lightOnly, noNewStarts, pause, idle, missingGates}`. Delete `selectBatch`/`unscoredIn` and their tests. — **AC**: T1 green; `grep -rn "selectBatch\|unscoredIn" scripts/lib/pareto-order.ts scripts/wave-plan.ts` returns nothing (scope: those two files; `scripts/lib/release-cadence.ts` has its own unrelated `selectBatch`, exempt).
- [ ] **T6 Implement `wave-plan.ts` and `flagValues`**: `plan [--write] [--campaign-dir <d>]... [--pace <json|file>] [--usage ...] [--resource ...] [--parallel-max <n>]`; `parallel_max` defaults from the first dir's `config.json`; exit 0, 2 usage or missing gate, 1 unreadable queue; stdout is the plan JSON, stderr carries reasons. — **AC**: T3 green.
- [ ] **T7 Delete `scripts/pareto-order.ts`** and its test; repoint every citation (`phase-loop.md`, `queue-dag.md`, `forge-sync.md`, `coordinator-dashboard.md`, `launch-gate.md`, `roadmap-row.ts`, `render.ts`, `scripts/pareto-file.test.ts`). — **AC**: `grep -rn "scripts/pareto-order.ts" scripts src` returns no hit (scope: `scripts/` and `src/`; exemption: none; generated trees come from `bun run build`).
- [ ] **T8 Prose**: `queue-dag.md` Steps 2-5 become one-paragraph citations of `planWave` and `ROUTE_CHAINS` (no restated table); fix the `plan_mode` "not yet implemented" consumer rows; `orchestrator-runtime.md` light/heavy text cites `STEP_WEIGHT` and Spawn step 1 cites `wave-plan.ts plan`; `phase-loop.md` Next batch step 2 cites `bun run scripts/wave-plan.ts plan`; `blackhole-state.md` row and `MACHINE_FILES` entry for `wave-plan.json`. — **AC**: `bun run verify` is green in CI (V-INVOKE-01 path form, V-DOCHEALTH, V-TREE-01); no table row of Step 5 remains duplicated.
- [ ] **Verify Integrity**: scoped lint/typecheck of changed files only; push; CI is the evidence. — **AC**: CI run on the pushed head is green, job name and status quoted.

## Sprint Contract

Done when: `bun run scripts/wave-plan.ts plan` prints a plan whose first section is actions, then drain
units, then new units; the four issue acceptance criteria hold as tests; `scripts/pareto-order.ts` is gone
with zero dangling citations; CI green on the PR head.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no public schema change; `QueueIssue` gains two optional fields, `wave-plan.json` is new scratch state) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
