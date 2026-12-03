---
type: plan
summary: "Plan for turning an epic into milestone plans, one plan and one PR per milestone (issue #1852)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1852"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1852

## Objective
Turn an epic into milestone plans: one goal, one plan and one PR per milestone, instead of one plan per child (milestone M5 of #1679). Layered milestones carry a stacking dependency, independent ones do not. `epic-orchestration.md` documents milestone-as-unit; `pr_sizing.mode: issue` (and the effective mode, which stays `issue` while `PR_SIZING_ENGINE_ACTIVE` is false) keeps today's per-child plans. The queue field `milestone_plan_id` (registered in M1) records which milestone plan a child belongs to.

Depends on #1792 (open, PR #1842): it owns the revert-unit split rule and edits `epic-orchestration.md`; this plan builds on that text and must be implemented after it merges.

Pareto: Gain 6 x (11 - Effort 4) = 42 (>= 30, proceed).

## Touch-Paths
- `scripts/lib/epic-milestones.ts` (new, pure grouping function)
- `scripts/lib/epic-milestones.test.ts` (new, fixture test)
- `scripts/epic-milestones.ts` (new, thin CLI: JSON in, JSON out; ADR-003, a pure function of JSON is a script)
- `src/references/epic-orchestration.md`
- `src/references/queue-dag.md` (the `milestone_plan_id` row only)
- `src/references/planner-tracks/02-standard-track.md` (one conditional bullet)
- `src/agents/planner.md` (one-line pointer only if the content-gate budget allows; otherwise untouched)
- `scripts/pr-sizing-docs-contract.test.ts` (add milestone-as-unit doc assertions)
- `documentation/**` only if Documentation Impact below requires it
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`src/references/epic-orchestration.md` and `queue-dag.md` are the docs. No new file under `documentation/`; search-before-write considered, the concern already lives in `epic-orchestration.md`. ADR-005 sibling doc: none to supersede.

## Critical Files
- `src/references/epic-orchestration.md`
- `src/references/queue-dag.md`
- `src/references/planner-tracks/02-standard-track.md`
- `scripts/lib/pr-sizing.ts`
- `scripts/pr-sizing-docs-contract.test.ts`

## Codebase Conventions
- Pure logic lives in `scripts/lib/<name>.ts` with a sibling `<name>.test.ts` (bun:test), and a thin `scripts/<name>.ts` CLI; prose holds only judgment (ADR-003). Reuse `readPrSizing` / `resolveEffectiveMode` from `scripts/lib/pr-sizing.ts` for the mode switch; never re-read config keys by hand (V-INT-02).
- Doc-contract tests use the `section()` helper in `scripts/pr-sizing-docs-contract.test.ts`; replace/add tests there rather than a new harness.
- Queue field rows are registered in `queue-dag.md` § Per-issue fields and typed on `QueueIssue` (`scripts/lib/campaign-status/types.ts`, already has `milestone_plan_id`); the orchestrator is the sole queue writer, so the planner returns the id and children, never writes `queue.json`.
- Milestone vocabulary follows Mercure `x-initiative`: milestone = goal + plan + PR; milestone ids are `<epic>-m<k>`.
- `epic-orchestration.md` section numbering is stable and cited elsewhere: add a new section at the end of the numbered list rather than renumbering.

## Design Decisions
- **Grouping key**: each child carries a one-line `goal` (taken from the child's `Part of` / scope line by the planner). Children sharing a `goal` form one milestone. Split milestones only on separately-revertable concerns (rule from #1792): the planner must not create two milestones from one revert unit.
- **Layering**: milestone B `depends_on` milestone A when any child of B has `depends_on` a child of A. Layered milestones get `stack_on: <A id>` (the existing stacking mechanism, V-STACK-02); milestones with no cross-edge get `stack_on: null`. Cycles between milestones are an error (exit 1), reported with the member ids.
- **One plan, one PR**: a milestone plan is a single `plans/issue-<lead>.md` file (lead = the lowest-numbered child in topological order, matching `group_lead`), whose frontmatter adds `milestone_plan_id` and `children: [..]`; every child's `plan_path` points to it. This reuses the existing branch naming `blackhole/issue-<lead>` and the single-PR `Closes #a, #b` flow with no new path convention.
- **Mode switch**: `mode: issue` returns one plan per child (unchanged). Effective mode `issue` (engine inactive, `consumer_gate_ready` false) therefore keeps today's behaviour, so this change is inert for existing campaigns until the grouping engine ships.
- Rejected alternative: a new planner track for epics. Accretion Guard (ADR-004) forbids a 6th track; a bullet in the Standard Track module is enough.

## Task Breakdown

1. **Red-first fixture test** `scripts/lib/epic-milestones.test.ts`.
   - Epic fixture with 4 children across 2 goals (children 11, 12 goal A; 13, 14 goal B; no cross edges) in `milestone` mode returns exactly 2 milestones, each listing its children and `stack_on: null`.
   - Layered fixture (13 `depends_on` 12) gives milestone B `stack_on` milestone A.
   - `mode: issue` returns 4 per-child plans, each with its own single child and no milestone id.
   - Cycle fixture exits with an error naming the milestones.
   - **AC**: `bun test scripts/lib/epic-milestones.test.ts` fails before the implementation exists and passes after, with 2 milestones for the 2-goal fixture and 4 plans in issue mode.

2. **Implement** `scripts/lib/epic-milestones.ts` (`planEpicMilestones(children, mode)`) and CLI `scripts/epic-milestones.ts` (reads `{children, mode}` JSON, resolves mode through `resolveEffectiveMode(readPrSizing(config))` when `--config` is passed, prints the plan list).
   - **AC**: the CLI prints `milestone_plan_id` as `<epic>-m<k>`, `lead` (lowest number in topological order), `children`, and `stack_on` for each milestone; verified by the fixture test's CLI-shaped assertion on the returned object.

3. **Docs: milestone-as-unit** in `src/references/epic-orchestration.md`: a new section "Milestones as the unit" stating that under effective `pr_sizing.mode: milestone` the planner returns one milestone plan per goal (not per child), layered milestones stack, `milestone_plan_id` is set on each child by the orchestrator from the planner return, and under `mode: issue` each child keeps its own plan. Update § 4 and § 5 with one sentence each pointing to it. Do not renumber existing sections.
   - **AC**: `scripts/pr-sizing-docs-contract.test.ts` asserts the section heading, the strings `milestone_plan_id`, `stack_on` and `mode: issue`, and passes.

4. **Docs: queue-dag + planner module**: update the `milestone_plan_id` row in `queue-dag.md` (written by the orchestrator from a planner milestone-plan return when effective mode is `milestone`); add one conditional bullet to `planner-tracks/02-standard-track.md` ("Epic milestones": when the issue is an epic with children and effective mode is `milestone`, invoke `scripts/epic-milestones.ts`, write one plan per milestone, return each child's `milestone_plan_id`). Touch `planner.md` only with a one-line pointer, and only if `bun run verify`'s content-gate leaves headroom.
   - **AC**: the doc-contract test asserts the `queue-dag.md` row mentions the planner return and the standard-track module names `scripts/epic-milestones.ts`; `bun run build` regenerates dist trees with no drift (CI `verify`).

5. **Replace the `test.todo`** in `scripts/pr-sizing-docs-contract.test.ts` that this milestone makes true (the epic-to-milestones doc assertions), leaving the other todos for M2 and the router.
   - **AC**: no new `test.todo` is added; the milestone doc test is a real `test(...)` and passes in CI.

## Execution Strategy & Stop Conditions
- Implement only after #1792 has merged; if `epic-orchestration.md` on the base still lacks the revert-unit text, stop and park on #1792 rather than writing a duplicate of its rule.
- If the content-gate check reports `src/agents/planner.md` or `02-standard-track.md` over budget, halt and move the text into `epic-orchestration.md` instead of raising a ceiling.
- If the grouping needs more than the `goal` and `depends_on` inputs (for example affinity scoring), abort and defer to the grouping-engine milestone; this plan is not the engine (V-YAGNI-01).
- If `bun run build` shows dist drift beyond generated trees, revert the build and regenerate; do not hand-edit dist.
- Verification is CI-first; no local full suite. Locally only the one scoped test file.

## Dependency Blast-Radius
Interfaces changed: one `queue-dag.md` row (doc only) and one new standalone script. Consumers: `scripts/pr-sizing-docs-contract.test.ts` (updated here) and the field's existing registration test (unchanged). Fewer than 3 affected consumers, so no table.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
- ac_mapping: PASS
- critical_files_exist: PASS
- mitigation_concrete: PASS
