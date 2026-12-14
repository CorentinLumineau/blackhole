---
issue: 2385
type: plan
status: archived
outcome: implemented
summary: "Resolve per-initiative pr-sizing budgets in wave-plan R6, group-check and plan-quality-gate through one sizingForIssue helper, pin merge-batch as budget-free, and make the docs state the enforced set"
review_trigger: "on issue-close #2385"
created: 2026-12-14
last_updated: 2026-12-14
---

# Plan - Issue #2385

## Objective
Make `wave_scheduling.pr_sizing.initiatives.<id>` change behaviour. PR #2384 (#2377) added the overrides, their validation and the resolver `sizingForInitiative` (`scripts/lib/pr-sizing.ts:140`), but no consumer calls it, so an override is validated and then ignored while `config-template.md` and the runbook say it applies. Resolve the budget per unit through one helper in every consumer that enforces a budget on an initiative milestone unit, keep the global budget for units whose lead issue has no `initiative`, and make the docs state exactly what is enforced.

Pareto: gain 6, effort 4, priority 6 x (11 - 4) = 42, above the V-PARETO-03 floor of 30.

Finding that changes the issue text (stated once, decided here under `autonomy.mode: full`): the issue lists four consumers, but `merge-batch` reads no budget. `planBatch` (`scripts/lib/merge-gate/batch-verify.ts:37`) consumes only `batch_verify` and `batch_gate_allows`; `scripts/merge-batch.ts:72` calls `readPrSizing` for those two booleans. There is no `max_*` read to resolve per initiative, and its candidates are PR numbers with no initiative. Inventing a budget check there would be a new feature (V-YAGNI-01). The plan therefore pins `merge-batch` as budget-independent with a test, and the docs say so. AC1 is met for the three real budget consumers plus that pin; the orchestrator should note this on the issue.

Unit rule (documented, tested): a unit's effective sizing is `sizingForInitiative(sizing, entry.initiative)` where `entry` is the unit's lead queue entry; an entry with no `initiative` (a singleton, in the issue's sense) gets the global `sizing` unchanged.

## Touch-Paths
- `scripts/lib/pr-sizing.ts`
- `scripts/lib/pr-sizing.test.ts`
- `scripts/lib/wave-plan.ts`
- `scripts/lib/wave-plan.test.ts`
- `scripts/group-check.ts`
- `scripts/group-check.test.ts`
- `scripts/plan-quality-gate.ts`
- `scripts/plan-quality-gate.test.ts`
- `scripts/merge-batch.test.ts`
- `src/agents/planner.md` plus all generated dist trees per scripts/lib/build/targets.ts
- `src/references/config-template.md` plus all generated dist trees per scripts/lib/build/targets.ts
- `documentation/runbooks/pr-sizing-consumer-gate.md`

## Documentation Impact
- `src/references/config-template.md` (`wave_scheduling.pr_sizing.initiatives` row, line 88): replace "for that initiative's milestone PRs" with the exact enforcement: applied by `wave-plan` R6, `group-check` and `plan-quality-gate --budget` to units whose lead queue entry carries `initiative`; not read by `merge-batch` (no budget), nor by the generic `proposeGroups` pass, nor by `initiative-design`, which keep the global budget.
- `documentation/runbooks/pr-sizing-consumer-gate.md` (`### Per-initiative budgets`): same statement, replacing the closing sentence that only says `sizingForInitiative` "resolves an initiative's effective budgets". Existing file, so search-before-write is satisfied.
- `src/agents/planner.md` Step 8 group invocation: now `--queue ... --issue <lead>` (matches `src/references/queue-dag.md:148`).
- No new `documentation/` file.

## Critical Files
- `scripts/lib/pr-sizing.ts`
- `scripts/lib/wave-plan.ts`
- `scripts/lib/unit-size.ts`
- `scripts/lib/group-plan.ts`

## Codebase Conventions
- Pure logic in `scripts/lib/*.ts` with a sibling `*.test.ts`; CLIs in `scripts/*.ts` stay thin and gate on `import.meta.main` (`group-check.ts:46`, `plan-quality-gate.ts:61`). Tests are `bun:test`.
- Config and queue are read with `readJsonFile` (`scripts/lib/fs.ts`); `readPrSizing` is the only config reader for `pr_sizing` and throws with a full key path.
- The queue entry type is `QueueIssue` (`scripts/lib/campaign-status/types.ts:85-87`): `initiative` and `milestone_id` are set together or not at all.
- R6 is the only budget judge in `wave-plan` (`scripts/lib/wave-plan.ts:103`, `checkUnitsSize`); milestone absorption in `scripts/lib/pareto-order.ts:295-304` forms units without a budget fit check, so enforcement for a milestone unit happens at R6, not at grouping. `proposeGroups` (`pareto-order.ts:315`) only sees candidates not already absorbed into a milestone unit.
- Data-structure orientation (planner Step 6): `sizing.initiatives` is keyed by initiative id and `sizingForInitiative(sizing, id)` spreads `sizing.initiatives[id]` over `sizing` (`pr-sizing.ts:139-141`); the queue's `initiative` string is that same id (`wave-group.ts:105`, `initiative: id`). So the lookup key is `entry.initiative`.
- Build: `src/**` is the source; `bun run build` regenerates dist trees, never hand-edit them.

## Database/API Schema Changes
None to any persisted schema. Exported signature changes, all additive:
- `scripts/lib/pr-sizing.ts`: add `export function sizingForIssue(sizing: PrSizing, entry: { initiative?: string } | undefined): PrSizing` returning `entry?.initiative === undefined ? sizing : sizingForInitiative(sizing, entry.initiative)`. One helper so three consumers do not each re-derive the rule (V-DRY-01). `sizingForInitiative` is unchanged.
- `scripts/group-check.ts`: `runGroupCheck` input gains optional `initiative?: string`; sizing is `sizingForInitiative(readPrSizing(config), initiative)` when set. CLI: with `--queue/--issue`, the initiative is read from the lead's queue entry; with `--members` there is no queue and the global budget applies (unchanged).
- `scripts/plan-quality-gate.ts`: `planBudget(planText, config, entry?)` gains an optional third argument passed to `sizingForIssue`; the CLI derives `entry` from `<repo-root>/.blackhole/queue.json` when the plan file is named `issue-<N>.md`, and uses none otherwise or when the queue is absent.
- `scripts/lib/wave-plan.ts`: `checkProposal` R6 resolves sizing per unit from the lead entry; `SizeContext` is unchanged.
- CLI flags, config keys, queue schema, receipt schema: unchanged (V-API-01).

## Execution Strategy & Stop Conditions
- Stop and revert the `wave-plan.ts` edit if `scripts/lib/wave-plan.test.ts` R6 cases for units without `initiative` change outcome; singletons must be byte-identical.
- If `bun run build` shows generated drift in a tree other than the `planner.md` and `config-template.md` outputs, halt and diagnose before committing.
- If `initiative-design.ts` or `pareto-order.ts` needs an edit to make a test pass, stop: they are out of scope and the diagnosis is wrong.
- If a test needs `merge-batch.ts` itself changed rather than only pinned, halt and re-plan; the finding above says it has no budget to resolve.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run the focused specs `scripts/lib/pr-sizing.test.ts scripts/lib/wave-plan.test.ts scripts/group-check.test.ts scripts/plan-quality-gate.test.ts scripts/merge-batch.test.ts` once through `with-test-lock` (CI runs the full suite). — **AC**: pass/fail counts quoted in the completion evidence.
- [ ] **T1 helper** `sizingForIssue` in `scripts/lib/pr-sizing.ts` with tests in `pr-sizing.test.ts`: an entry with an override returns the overridden budgets, an entry without `initiative` (and `undefined`) returns the same `sizing` object, an unlisted id returns `sizing` unchanged. — **AC**: `bun test scripts/lib/pr-sizing.test.ts` passes with the three cases; fails before the helper exists.
- [ ] **T2 wave-plan R6** in `scripts/lib/wave-plan.ts`: judge each proposed unit with `checkUnitSize(u, sizingForIssue(size.sizing, <lead entry>))` in place of one `checkUnitsSize(units, size.sizing)` call. Tests in `wave-plan.test.ts`: (a) a two-member unit whose lead has `initiative: 'X'` with `initiatives.X.max_issues` tighter than the global 5 is refused with an `R6` violation that the global budget would not raise; (b) the same unit with `max_files` looser than 12 and a plan of 14 files is accepted where the global budget refuses it; (c) a unit whose lead has no `initiative` is judged by the global budget in both configs. Remove `checkUnitsSize` only if no other caller remains (grep before deleting). — **AC**: the three R6 tests pass; the existing R6 tests in `wave-plan.test.ts` pass unchanged.
- [ ] **T3 group-check** in `scripts/group-check.ts`: add `initiative` input and the `--queue` derivation described above. Tests in `group-check.test.ts`: a group plan over the global `max_loc` is accepted when `initiative` names an override that is looser, and an `over-budget` finding appears when the override is tighter than a figure the global budget allowed; no `initiative` keeps the global result; the CLI path reads the initiative from the lead's entry in a temp queue. — **AC**: `bun test scripts/group-check.test.ts` passes with tighter, looser and no-initiative cases plus one CLI case.
- [ ] **T4 plan-quality-gate** in `scripts/plan-quality-gate.ts`: `planBudget` third argument and CLI derivation from `issue-<N>.md` plus queue. Tests in `plan-quality-gate.test.ts`: a plan with 14 files has `over` containing `max_files` under the global budget and not when the entry's initiative override is `max_files: 16`; a plan with 8 files gains `max_files` in `over` under `max_files: 6`; no initiative keeps the global result. — **AC**: `bun test scripts/plan-quality-gate.test.ts` passes with tighter, looser and no-initiative cases.
- [ ] **T5 merge-batch pin** in `scripts/merge-batch.test.ts`: `plan` output is identical for a config with and without `initiatives` overrides (including tight ones). — **AC**: the new test passes and `scripts/merge-batch.ts` has no diff.
- [ ] **T6 planner prompt** `src/agents/planner.md` Step 8: replace `--members <csv of group_members>` with `--queue <abs repo-root>/.blackhole/queue.json --issue <lead issue>` in the group-check invocation; leave the plan-quality-gate invocation (it derives the initiative itself). — **AC**: `grep -c -- '--members <csv' src/agents/planner.md` is `0` and `grep -c -- '--queue' src/agents/planner.md` is at least `1`.
- [ ] **T7 docs** in `src/references/config-template.md` and `documentation/runbooks/pr-sizing-consumer-gate.md` as written under Documentation Impact. — **AC**: `bun test scripts/pr-sizing-docs-contract.test.ts` passes, and both docs name `wave-plan`, `group-check` and `plan-quality-gate` as enforcing and `merge-batch` as not reading a budget (`grep -c merge-batch` on each file is at least `1`).
- [ ] **T8 build** `bun run build` then `git status --short`. — **AC**: after the build, the only changed paths are the Touch-Paths and their generated dist copies, with no unexpected drift (re-derive any facts counters live, never a literal).
- [ ] **Verify Integrity**: typecheck and lint the changed files; push and read CI for the full suite (`ci-first-verification`). — **AC**: typecheck and lint clean, focused specs green, CI head green, job names and statuses quoted.

## Sprint Contract
Per-task criteria are the `AC` lines above. Done means: AC1 (three budget consumers use the initiative's effective budget, tighter and looser each tested, merge-batch pinned as budget-independent), AC2 (units without `initiative` use the global budget, tested in each consumer), AC3 (both docs state the enforced set exactly), AC4 (`bun run build` leaves no drift beyond the intended generated copies).

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | PASS (12 files, 2 domains, 10 tasks; at the 12-file budget) |
| `touch_paths_ssot_gap` | PASS |
