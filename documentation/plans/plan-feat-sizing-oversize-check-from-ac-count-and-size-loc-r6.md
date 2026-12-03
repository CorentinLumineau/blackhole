---
type: plan
summary: "Plan for issue 1791: R6 oversize check from ac_count and size_loc in wave-plan check (refused at implement, allowed at router or plan), plus a post-plan budget advisory in plan-quality-gate"
status: archived
outcome: implemented
review_trigger: "on issue-close #1791"
created: 2026-12-02
last_updated: 2026-12-02
related: []
---

# Plan - Issue #1791

## Objective

Slice S6 of the owner-approved wave-plan design (#1785, approved 2026-12-02, core first). Pareto: gain 6, effort 3, priority 48 (>= 30, plan proceeds).

Add check rule R6 ("an oversized unit is refused at the implement step, allowed at router or plan") and the post-plan budget advisory:

1. A pure `checkUnitSize` / `checkUnitsSize` in a new `scripts/lib/unit-size.ts` judges a unit against `readPrSizing` budgets: `max_loc` (sum of `size_loc[size]` over the members), `max_issues` (member count), `max_criteria` (sum of the stored `ac_count`), and, once a plan exists, `max_files` / `max_domains` (from the plan's Touch-Paths) and a task-count lower bound on `max_criteria`. It judges only a unit whose proposed step is `implement`; `router`, `plan` and every other step return no refusal.
2. `wave-plan.ts check` (`checkProposal`, S4) calls it as R6 and prints each refusal with the budget, the actual, the limit and the remedy.
3. `scripts/plan-quality-gate.ts --budget` reports the same post-plan measures for a written plan as an `ADVISORY` (never `failing_checks`), so a planner sees the overrun at plan time without being blocked, which is what "allowed at plan" requires.

Decisions recorded here (not open questions):
- **A singleton is not judged on the pre-plan proxies** (size label LOC, `ac_count`). S7 (#1792) removes size-only splitting, so refusing a lone `size:xl` at implement would dead-end an issue the owner now expects to run as one unit. A singleton is judged only on measured plan figures (files, domains, tasks) and on `max_issues` (trivially 1). A multi-member unit is judged on both. Strongest alternative: refuse any unit whose label sum exceeds `max_loc`, singletons included; rejected because labels are an estimate and the remedy (split) is exactly what S7 stops forcing. Changing this later is one condition in `checkUnitSize`.
- **Unknown inputs never refuse.** A member with no `size` label contributes 0 LOC; one with no `ac_count` contributes 0 criteria. The refusal detail lists such members as `unsized`, so the gap is visible, but an unmeasured unit is never blocked (consistent with "unscored issues held", not "refused").
- **Domain** = first path segment of a Touch-Path (leading `/` stripped), excluding `documentation` (docs ride with the code, `V-DOCSYNC-01`). Touch-Paths are counted as the backtick-quoted bullets of `## Touch-Paths` via the existing `extractBacktickPaths` (`V-INT-02`); the single phrase "plus all generated dist trees per `scripts/lib/build/targets.ts`" is prose, not a path, so it adds nothing.
- **Task count** (`## Task Breakdown` checkbox items, or `## Task Steps` numbered items on Quick Track) is compared with `max_criteria` as a lower bound: every task carries at least one `**AC**`, so tasks > `max_criteria` implies criteria > `max_criteria`.
- **No new V-code and no new config key.** A refusal is `V-WAVE-01` (S4's row); `max_*` and `size_loc` already exist in `readPrSizing`. The mode does not gate R6: budgets apply in `issue` and `milestone` mode alike (the multi-member path only occurs once S8b forms groups).

## Dependencies (depends_on)

- **#1788 (S3)** is the issue's stated dependency (unit and `planWave` shapes). #1788 itself depends on #1787 (S2, PR #1810, in review).
- **#1789 (S4)** is a real hard dependency that the issue body does not list: R6 is a rule of `checkProposal` in `scripts/lib/wave-plan.ts` and of `scripts/wave-plan.ts check`, both created by S4. Recommended `depends_on: [1788, 1789]` in `queue.json`; the orchestrator owns that write.
- Nothing from S5 (#1790): R6 needs no receipt or guard binding. When S4 later changes `checkProposal`'s signature, adapt `unitsOf` (task T5) to it; do not freeze a shape here.
- Branch from `origin/main` after #1789 has merged. If at implement time `scripts/lib/wave-plan.ts` is absent from `origin/main`, stop and return `blocked` naming #1789; do not create `checkProposal` or `wave-plan.ts` in this slice.

Out of scope: grouping (`affinityScore`, "should be one unit" refusal, `PR_SIZING_ENGINE_ACTIVE`, S8b), the per-`Closes` audit (S8), the split-rule rewrite (S7).

## Touch-Paths
- `scripts/lib/unit-size.ts` (new: types, `unitLoc`, `measurePlan`, `checkUnitSize`, `checkUnitsSize`)
- `scripts/lib/unit-size.test.ts` (new)
- `scripts/lib/wave-plan.ts` (S4's file: R6 call inside `checkProposal`)
- `scripts/lib/wave-plan.test.ts` (S4's file: R6 cases)
- `scripts/wave-plan.ts` (S4's file: build `SizedUnit[]` from queue entries and the plan file, print R6 refusals)
- `scripts/wave-plan.test.ts` (S4's file: CLI R6 case)
- `scripts/plan-quality-gate.ts` (`--budget` flag)
- `scripts/plan-quality-gate.test.ts`
- `scripts/checks/plan-quality-gate.check.ts` (add `plan_over_budget` to `PLAN_QUALITY_GATE_REQUIRED_MARKERS`)
- `src/agents/planner.md` (Step 8: `--budget` invocation and the advisory row; also covers the planner-track modules it includes)
- `src/references/plan-template.md` (Quality Gate Results: `plan_over_budget` advisory row)
- `src/references/worker-schemas.md` (Plan quality gate checks: `plan_over_budget` advisory entry)
- `src/references/config-template.md` (the `max_loc`, `max_issues`, `max_criteria`, `max_domains`, `max_files`, `size_loc` rows name R6 as their consumer)

plus all generated dist trees per `scripts/lib/build/targets.ts` (run `bun run build`; `src/**` and `scripts/**` both compile into them).

Owner-gated paths: the repo has no `contributor-contract.json` (checked with `git ls-tree -r origin/main`), so none of the paths above is owner-gated.

## Documentation Impact
`src/agents/planner.md`, `src/references/plan-template.md`, `src/references/worker-schemas.md`, `src/references/config-template.md` (all in Touch-Paths; they document the new advisory key and who consumes the budgets, `V-DOCSYNC-01`). `documentation/decisions/**`: None, the wave-plan ADR and its INDEX row belong to S4 (design section 3); this slice adds no decision of its own. `src/references/orchestrator-runtime.md` Spawn wording: None here, S4 owns the rewrite and R6 rides inside `check`. No `documentation/` file is hand-authored; the durable plan body is staged and carried. Search-before-write considered: `scripts/doc-related.ts` run for this title.

## Critical Files
- `scripts/lib/pr-sizing.ts`
- `scripts/plan-quality-gate.ts`
- `scripts/checks/plan-quality-gate.check.ts`
- `scripts/lib/plan-touch-path-ssot-pairs.ts`
- `scripts/lib/campaign-status/types.ts`

(S4's wave-plan lib and CLI exist only once #1789 has merged; they are listed under Touch-Paths, not here, so `critical_files_exist` does not depend on the unmerged slice.)

## Codebase Conventions
- **Pure lib, thin CLI.** `scripts/lib/pr-sizing.ts` is a pure typed reader; the CLIs (`scripts/plan-quality-gate.ts`, S4's `scripts/wave-plan.ts`) only read files, call pure functions, print. `unit-size.ts` does no I/O: section text and counts are passed in.
- **Reuse, never reimplement (`V-INT-02`).** Budgets come from `readPrSizing(config)` (`scripts/lib/pr-sizing.ts:90`) and its `size_loc` table; Touch-Paths parsing from `extractBacktickPaths` (`scripts/lib/plan-touch-path-ssot-pairs.ts:9`); task splitting from `splitTaskBreakdownBullets` (`scripts/checks/plan-quality-gate.check.ts`); flag parsing from `parseFlags` (`scripts/lib/argv-flags.ts`, `V-ARGV-01`); section extraction from `extractSection` (`scripts/plan-quality-gate.ts:28`, exported). Do not copy `readPrSizing` defaults (`V-DRY-02/03`): read them from the returned object.
- **Size label spelling.** The queue stores `size` as `xl` or `size:xl` (`scripts/audit-context.ts:67` normalizes by `startsWith('size:')`); strip the prefix before indexing `sizing.size_loc`. An unknown label is treated as unsized.
- **Advisory convention.** Plan-time heuristics that must not block (`ac_sweep_conflict`, `ac_sweep_scope`, `touch_paths_ssot_gap`, #575) are listed in `PLAN_QUALITY_GATE_REQUIRED_MARKERS`, documented in `worker-schemas.md` and `planner.md` Step 8, and surfaced as `ADVISORY:` rows, never `failing_checks`. `plan_over_budget` follows that shape. The existing three-key JSON contract of `plan-quality-gate.ts` is unchanged unless `--budget` is passed (existing exact-keys tests stay green).
- **Check convention.** A refusal list is data returned to the CLI, which prints each line and exits 1; exit codes are S4's (0 ok / 1 refused / 2 usage / 3 cannot check).
- **Tests**: `bun:test`, `describe/test`, small fixture helpers; a regression test may carry its issue number in its title only; no issue numbers or change history in source comments (`V-DOC-06`), one canonical rationale per concept (`V-DOC-05`).
- **Build outputs**: regenerate with `bun run build`, never hand-edit generated trees. Numeric facts (`PLAN_QUALITY_GATE_REQUIRED_MARKERS` length, content-gate ceilings) are re-derived live at implement time, never frozen from this plan (`#769`).

## Database/API Schema Changes

No `queue.json`, ledger or config schema change. Exported API of the new module (`V-API-01` baseline):

```ts
import type { PrSizing } from './pr-sizing.ts';

export type SizedMember = { issue: number; size?: string | null; ac_count?: number };
export type PlanMeasure = { files: number; domains: number; tasks: number };
export type SizedUnit = { key: string; step: string; members: SizedMember[]; plan?: PlanMeasure };
export type SizeBudget = 'max_loc' | 'max_issues' | 'max_criteria' | 'max_domains' | 'max_files';
export type OversizeRefusal = { unit: string; budget: SizeBudget; actual: number; limit: number; detail: string };

/** Sum of `size_loc[label]` over the members; `unsized` lists members whose label is absent or unknown. */
export function unitLoc(members: SizedMember[], sizing: PrSizing): { loc: number; unsized: number[] };
/** Measures from the plan's `## Touch-Paths` section text and its task count. Pure. */
export function measurePlan(touchPathsSection: string, taskCount: number): PlanMeasure;
/** [] unless `unit.step === 'implement'`. */
export function checkUnitSize(unit: SizedUnit, sizing: PrSizing): OversizeRefusal[];
export function checkUnitsSize(units: SizedUnit[], sizing: PrSizing): OversizeRefusal[];
```

`checkUnitSize` rules, in order, for `step === 'implement'` only:

| Budget | Judged when | actual |
|---|---|---|
| `max_issues` | always | `members.length` |
| `max_loc` | `members.length >= 2` | `unitLoc(...).loc` |
| `max_criteria` | `members.length >= 2` | sum of `ac_count` (missing = 0) |
| `max_files` | `plan` present | `plan.files` |
| `max_domains` | `plan` present | `plan.domains` |
| `max_criteria` (tasks) | `plan` present | `plan.tasks` |

A refusal is raised when `actual > limit` (equal passes). Each `detail` names the unit key, budget, actual, limit, the `unsized` members if any, and the remedy ("split the unit, re-size the labels, or raise `wave_scheduling.pr_sizing.<key>`").

`scripts/plan-quality-gate.ts` CLI: new optional flag `--budget`. Without it the JSON is byte-identical to today. With it the JSON gains one key, `plan_budget: { files, domains, tasks, over: SizeBudget[] }` (`over` empty when within budget); the budgets come from `readPrSizing` over `<repo-root>/.blackhole/config.json` (absent file reads as `{}`, i.e. defaults; an invalid block makes the flag print a one-line error and exit 2).

## Execution Strategy & Stop Conditions
- If `scripts/lib/wave-plan.ts` or `scripts/wave-plan.ts` is absent from `origin/main` when implementation starts, then stop and return `blocked` naming #1789 as the unmet dependency; never create `checkProposal` or the CLI in this slice.
- If #1789's merged `checkProposal` takes a proposal shape that cannot yield `members` and `step` per unit, then halt that wiring task and return `blocked` with the actual signature quoted instead of widening S4's types.
- If CI shows a `V-CONTENTGATE-01` ceiling breach on `src/agents/planner.md` or `src/references/worker-schemas.md`, then trim the prose this slice added; never raise a ceiling.
- If `bun run build` changes a file outside the generated trees and the Touch-Paths, then revert that change and stop.
- If CI fails on a test unrelated to `unit-size`, `wave-plan`, or `plan-quality-gate`, then report it in `worker_json` and file a forge issue; do not widen the diff.
- If a refusal would fire on a unit whose members carry no labels and no plan, then abort that code path: unmeasured input must never refuse.

## Task Breakdown
- [ ] **T0 Baseline (CI only, no local test run)**: record the base head SHA and its CI state via `gh pr checks`; confirm #1789 is merged by `git show origin/main:scripts/lib/wave-plan.ts`. — **AC**: the completion evidence quotes the base SHA and its CI status; no test command is run on the workstation; if the file is absent the run returns `blocked`.
- [ ] **T1 Red-first tests (written first, never run locally)**: `scripts/lib/unit-size.test.ts` with (a) 3 members all `size:l` (3 x `size_loc.l`) at step `implement` -> one `max_loc` refusal, `actual` equal to 3 x `sizing.size_loc.l`, `limit` `sizing.max_loc`; (b) the same unit at step `router` and at step `plan` -> `[]`; (c) 6 members with `max_issues` 5 -> `max_issues` refusal; (d) 2 members with `ac_count` 8 + 6 over `max_criteria` 12 -> `max_criteria` refusal; (e) a singleton `size:xl` with `ac_count` 20 and no plan -> `[]`; (f) a singleton with `plan {files: 13, domains: 4, tasks: 13}` -> `max_files`, `max_domains`, `max_criteria` refusals; (g) equality at every limit passes; (h) unknown or missing labels contribute 0 and are named in `unsized`; (i) `measurePlan` on a Touch-Paths section with 3 backtick paths across `scripts`, `src`, `documentation` -> `files 3, domains 2`; (j) `size:xl` and `xl` spellings both resolve. In `wave-plan.test.ts` (S4's file): a proposal holding the (a) unit at `implement` -> `checkProposal` refuses naming R6, the same unit at `plan` -> accepted. — **AC**: each of (a)-(j) and the two `checkProposal` cases exists as a named test; (a), (c), (d), (f) and the `checkProposal` refusal fail against the base (module missing / R6 absent, `V-TEST-11`, `V-UNFALSIFIABLE-01`), shown by the failing assertion lines CI printed for a test-only first commit or quoted in the PR body `## Proof`; all pass after T2-T5.
- [ ] **T2 Implement `scripts/lib/unit-size.ts`** per the API and rule table above, importing `PrSizing` from `pr-sizing.ts` and `extractBacktickPaths` from `plan-touch-path-ssot-pairs.ts`; header comment states the pre-plan vs post-plan split and the singleton rule once. — **AC**: T1's `unit-size.test.ts` passes in CI; `grep -n "size_loc\|max_loc" scripts/lib/unit-size.ts` shows reads from the `sizing` argument only (no literal 400/600/12/5/3 in the file); no function in the file reads the filesystem.
- [ ] **T3 Wire R6 into S4's `checkProposal`** (`scripts/lib/wave-plan.ts`): for each proposed unit map to `SizedUnit` and append `checkUnitsSize` refusals under rule id `R6`; **in `scripts/wave-plan.ts check`**, build `members` from the queue entries (`size`, `ac_count`), and for each `implement` unit read `<campaign-dir>/.blackhole/plans/issue-N.md` when present and fill `plan` via `measurePlan(extractSection(plan, 'Touch-Paths'), taskCount)`; an absent plan file leaves `plan` unset; print each refusal line and exit 1 through S4's existing refusal path (expected plan printed as for R1-R5). — **AC**: the two `checkProposal` tests and one CLI test in `scripts/lib/wave-plan.test.ts` and `scripts/wave-plan.test.ts` pass in CI (CLI test: a temp queue with 3 `size:l` ready issues proposed at `implement` exits 1 and stdout contains `R6` and `max_loc`; the same proposal at step `plan` exits 0); R1-R5 tests pass unmodified.
- [ ] **T4 Post-plan advisory in `scripts/plan-quality-gate.ts`**: add `--budget`; compute `PlanMeasure` from `extractSection(content, 'Touch-Paths')` and the Task Breakdown / Task Steps count, `over` from the same `checkUnitSize`-based comparison (a one-member `implement` unit carrying `plan`), config via `readPrSizing`. Default output unchanged. Tests in `scripts/plan-quality-gate.test.ts`: without `--budget` the existing exact-keys assertions hold; with `--budget` on a 13-path plan `plan_budget.over` contains `max_files`; a within-budget plan gives `over: []`; an invalid `pr_sizing` block exits 2. — **AC**: the new tests pass in CI and the pre-existing `plan-quality-gate` tests pass unmodified; `bun run scripts/plan-quality-gate.ts` prints no `plan_budget` key without the flag (asserted by the unchanged exact-keys test).
- [ ] **T5 Prose and marker**: `planner.md` Step 8 adds `--budget` to the Standard-track invocation and one bullet: `plan_over_budget` is advisory, rendered as an `ADVISORY:` row in `## Quality Gate Results`, never `failing_checks`; `plan-template.md` gets the row `| plan_over_budget | PASS \| ADVISORY |`; `worker-schemas.md` extends the advisory-only bullet with `plan_over_budget`; `PLAN_QUALITY_GATE_REQUIRED_MARKERS` gains `'plan_over_budget'`; `config-template.md` rows for the six budget keys state that `wave-plan.ts check` R6 and `plan-quality-gate.ts --budget` read them (and that `max_loc` and `max_criteria` are not applied to a single-issue unit before its plan exists). — **AC**: `grep -c "plan_over_budget"` is >= 1 in each of `src/agents/planner.md` (via its included modules), `src/references/worker-schemas.md`, `src/references/plan-template.md` and `scripts/checks/plan-quality-gate.check.ts`; the `V-PLANGATE-01` grounding check, content-gate (`V-CONTENTGATE-01/02`), playbook-invocation (`V-INVOKE-01`) and gate-resolution checks pass in CI.
- [ ] **T6 Build and CI**: `bun run build` (src and scripts changed: generation, not testing), commit, push, read CI with `gh pr checks <pr> -R CorentinLumineau/blackhole`; on a failure read `gh run view <id> --log-failed -R CorentinLumineau/blackhole` and fix in one batched push. — **AC**: `git status` is clean after the build; every check on the PR head is green, job names and statuses quoted in `worker_json`; the PR body carries `Closes #1791`, `Part of #1679` and `Part of #1785`, and a `## Proof` section.
- [ ] **T7 Scout Check**: improve one thing inside the diff, or record "code already clean". — **AC**: an Improvement Record line in the PR body.

## Sprint Contract
Done means: the issue AC holds as passing CI tests (an oversized unit at step `implement` is refused with R6 and the budget named; the same unit at `router` or `plan` is allowed); the red-first condition (3 x `size:l` summed past `max_loc`) is shown red on the base and green after; a singleton `size:xl` is not refused on labels alone; `plan-quality-gate.ts --budget` reports `plan_budget` and the default output is unchanged; docs and generated trees ship in the same PR; CI is green on the pushed head. No test is run locally (owner rule); CI is the verifier. Estimated 250-350 changed lines including tests, one PR, after #1789 merges.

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
