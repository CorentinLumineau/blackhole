---
issue: 1794
type: plan
summary: "Plan for grouping related issues into one LLM-sized unit: affinityScore, one slot per group, R6 missed-group refusal, guarded group_* fields, engine flip (wave-plan slice S8b)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1794"
created: 2026-12-03
last_updated: 2026-12-03
---
# Plan - Issue #1794

## Objective
Slice S8b of the wave-plan redesign (#1679, design approved by the owner 2026-12-02 on #1785): group related issues into one LLM-sized unit, one slot, one plan, one PR with a `Closes` per member.

Deliverables: `affinityScore` (scores only) in `scripts/lib/pr-sizing.ts`; a pure group proposer that uses it under the `pr_sizing` budgets; one slot per group in `planWave`; R6 missed-group refusal in `checkProposal` (milestone mode only); `group_*` fields written through the state-write guard; `PR_SIZING_ENGINE_ACTIVE` flipped to `true` (effective mode stays `issue` until `consumer_gate_ready` and `ac_tag_pattern` hold, so no existing config changes behaviour). An issue whose body has zero parsed checkboxes (`ac_count` 0 or absent) stays a singleton.

Pareto note: the issue's own score is gain 5 x (11 - 6) = 25, under the 30 filing floor. Planned anyway because it is an owner-approved slice of the #1785/#1679 design, not a hunt-origin filing; no archival recommended.

Dependency: this slice builds on `planWave` (#1788) and `checkProposal` / `scripts/wave-plan.ts` (#1789, open at plan time; #1788 also open). Neither `scripts/wave-plan.ts` nor `scripts/lib/wave-plan.ts` exists on the plan base. Do not dispatch until #1789 is merged. Owner concept gate before merge (per the issue): hold the PR for the owner's concept approval; do not auto-merge.

## Touch-Paths
- `scripts/lib/pr-sizing.ts` (affinityScore, flip `PR_SIZING_ENGINE_ACTIVE`)
- `scripts/lib/pr-sizing.test.ts`
- `scripts/lib/wave-group.ts` (new: pure `proposeGroups`)
- `scripts/lib/wave-group.test.ts` (new)
- `scripts/lib/pareto-order.ts` (planWave: one slot per group; as merged by #1788)
- `scripts/lib/pareto-order.test.ts`
- `scripts/lib/wave-plan.ts` (R6 in `checkProposal`; as merged by #1789)
- `scripts/lib/wave-plan.test.ts`
- `scripts/wave-plan.ts` and `scripts/wave-plan.test.ts` (read `readPrSizing`/`resolveEffectiveMode`, pass them to plan and check; CLI-level red tests)
- `scripts/lib/state-write-guard.ts` (group_* coherence rule)
- `scripts/lib/state-write-guard.test.ts`
- `scripts/pr-sizing-docs-contract.test.ts` (turn the `Step 5 orders groups` todo into a test)
- `src/references/queue-dag.md` (group_id row, Step 5 note)
- `src/references/config-template.md` (the "not in this release" engine wording)
- `documentation/plans/plan-feat-waves-group-related-issues-into-one-llm-sized-unit.md` (staged durable plan, carried by the implementer)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/queue-dag.md` and `src/references/config-template.md`: engine-active wording; `group_*` now written. Update in the same PR (V-DOCSYNC-01).
- `documentation/decisions/INDEX.md`: None, no new ADR; the design is ADR-NNN of #1789's wave-plan ADR, which this slice only cites.
- New file under `documentation/`: only the staged plan body (search-before-write: `doc-related.ts` returned no related docs and no duplicate plan).

## Critical Files
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/pr-sizing.ts`
- `scripts/lib/campaign-status/types.ts`

## Codebase Conventions
- Typed readers throw `Error` starting with the full key path; `readPrSizing` (`scripts/lib/pr-sizing.ts:90`) already supplies `weights`, `join_threshold` (40), `mean_threshold` (25), `max_*`, `size_loc`. Reuse; add no config keys (`config-template.md` § pr_sizing).
- Weight keys already declared: milestone_plan 60, root_cause 50, epic 40, touch_paths 30, forge_milestone 25, depends_on 20, area_label 10, task_type 5. `affinityScore(a, b, weights)` sums the weights of the signals two `QueueIssue` entries share, reading `milestone_plan_id`, `epic_parent`, `milestone`, `depends_on` (either direction), `labels` (area label), `route.task_type`. Touch-path overlap goes through `touchPathsOverlap` (`scripts/lib/stack-parent.ts:44`), never re-implemented (V-INT-02). `root_cause` has no source field in `QueueIssue` (`campaign-status/types.ts`); it scores 0 and a test pins that, no new field.
- Group fields already reserved on `QueueIssue`: `group_id`, `group_lead`, `group_members`, `milestone_plan_id` (`types.ts:58-61`); guard accepts them today (`state-write-guard.test.ts:767`). `ac_count` is already parsed by forge sync (`scripts/lib/forge-sync.ts:160`).
- Guard pattern for new field rules: follow `ledgerEnumError` (an unchanged legacy entry passes; only new or changed entries are checked).
- Pure function lives in `scripts/lib/`, CLI in `scripts/` using `parseFlags` (`scripts/lib/argv-flags.ts`, V-ARGV-01). Tests: bun test, red-first, no network.
- Exits for check: 0 ok / 1 refused (prints expected plan) / 2 usage / 3 cannot check (#1789 contract).
- Effective mode via `resolveEffectiveMode` only; never read `sizing.mode` directly in dispatch code.

## Database/API Schema Changes
Queue entry fields, no new keys (all reserved in `types.ts`):
- `group_id: string` (e.g. `grp-<lead>`), `group_lead: number`, `group_members: number[]` (sorted ascending, includes lead, lead = lowest issue number), identical on every member entry.
- Guard rule (`issues` leg of `state-write-guard.ts`), applied only to new or changed entries: `group_id`, `group_lead`, `group_members` are all present or all absent; `group_lead` is in `group_members`; members are unique positive integers; each member key exists in the written queue and carries the same `group_id`; `group_members.length <= 1` is refused (a group has 2+ members, singletons carry no group fields).
- `proposeGroups(issues, sizing, candidates) -> { lead, members, score }[]` is a pure export of `scripts/lib/wave-group.ts`. `PR_SIZING_ENGINE_ACTIVE` goes `false` to `true`.

## Execution Strategy & Stop Conditions
- If `scripts/lib/wave-plan.ts` or `planWave` is absent on the base when implementation starts, then halt and return blocked on #1789 (and #1788).
- If `resolveEffectiveMode` returns `milestone` for a config that omits `consumer_gate_ready` after the flip, then revert the flip and stop (the flip must not change any existing config).
- If a grouped unit would exceed `max_issues`, `max_criteria`, `max_loc` (sum of `size_loc` per member) or `max_domains`, then do not merge that member into the group; it stays a separate unit.
- If a member has `ac_count` of 0 or absent, then it stays a singleton regardless of score.
- If `check` in milestone mode finds a proposal split that `proposeGroups` would merge, then it exits 1 with `should be one unit`; in effective issue mode R6 must not run.
- If the diff exceeds about 400 changed lines, then stop and split the docs/guard work into its own PR.

## Task Breakdown
- [ ] **Write failing tests first** (red against today's code, CI shows the red commit): `affinityScore` pair cases; `proposeGroups` budgets and zero-checkbox singleton; `planWave` one slot per group; R6 CLI cases; guard group_* coherence. — **AC**: each new test file fails for the expected reason (missing export or exit-code mismatch) before implementation lands.
- [ ] **affinityScore**: add pure `affinityScore(a, b, weights)` to `scripts/lib/pr-sizing.ts`; signals as in Codebase Conventions; scores only, no side effects, no grouping. — **AC**: a unit test shows two entries sharing `epic_parent` and overlapping `touch_paths` score `weights.epic + weights.touch_paths` (70 by default), two unrelated entries score 0, and the root_cause signal contributes 0.
- [ ] **proposeGroups**: new `scripts/lib/wave-group.ts`, greedy single-link clustering of candidates in ascending issue order: join when pair score >= `join_threshold` and the group's mean pairwise score >= `mean_threshold`, subject to the four budgets and the zero-checkbox rule; lead = lowest number. — **AC**: tests show the 2-issue epic+touch-path case yields one group of two, an over-`max_issues` set splits at the cap, and an issue with `ac_count` 0 is returned as a singleton.
- [ ] **One slot per group**: `planWave` consumes `proposeGroups` only when `resolveEffectiveMode(sizing).effective === 'milestone'`; a group is one unit and takes one slot (test_slots too if heavy). — **AC**: with milestone effective, two grouped issues occupy one slot of `slots`; with issue effective the same two issues are two units occupying two slots.
- [ ] **R6 missed-group refusal**: `checkProposal` refuses, in effective milestone mode only, a proposal whose separate units `proposeGroups` would merge, message contains `should be one unit` and names both issues; `scripts/wave-plan.ts check` exits 1 with it. — **AC**: separate proposal in milestone mode exits 1 with `should be one unit`; the grouped proposal exits 0; the same separate proposal in issue mode exits 0.
- [ ] **group_* through the guard**: on an accepted receipt the wave step writes `group_id`/`group_lead`/`group_members` to every member via the guarded write protocol; add the coherence rule to `state-write-guard.ts`. — **AC**: guard tests refuse a lead outside members, a one-member group, mismatched `group_id` across members, and a partial triple; they install a coherent group and an unchanged legacy entry.
- [ ] **Flip the engine**: `PR_SIZING_ENGINE_ACTIVE = true`; update `pr-sizing.test.ts` expectations and the docs wording in `queue-dag.md` and `config-template.md`; convert the `test.todo` in `pr-sizing-docs-contract.test.ts` into a real test. — **AC**: `resolveEffectiveMode` with `consumer_gate_ready: false` still returns `effective: issue` with that reason listed and without `grouping engine not active`; with `consumer_gate_ready: true` and `ac_tag_pattern` set it returns `milestone`; no remaining text says the engine is "not in this release".
- [ ] **Verify via CI**: push once and read the CI run (no local full suite; at most one scoped spec per touched file, through `with-test-lock`). — **AC**: CI run on the pushed head is green; job names and statuses quoted in the PR evidence; PR body has `Closes #1794` and holds for the owner concept gate.

## Sprint Contract
Per-task ACs above are the contract. Done when the issue's AC holds: two issues sharing an epic and touch-paths form one unit in milestone mode and two in issue mode, and the red-first pair holds (separate proposal in milestone mode exits 1 `should be one unit`; grouped exits 0).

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

Files the diff touches beyond the Touch-Paths above, each needed by the change itself:

- `src/references/epic-orchestration.md` and its generated copies: the milestone-as-unit section (`milestone_plan_id`) the grouping engine reads.
- `scripts/lib/unit-size.ts` and `scripts/lib/unit-size.test.ts`: the R6 size measures and the shared `domainsOf(paths)` helper that `measurePlan` and `wave-group.ts` both use.
- `scripts/doctor.test.ts`: the effective-mode message changed once the engine became active.
