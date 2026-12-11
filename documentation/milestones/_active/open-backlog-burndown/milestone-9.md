---
type: plan
summary: "M9 of open-backlog-burndown: a pure initiative-design function clusters ready issues that carry no initiative into topic milestones (topic first, then pr-sizing affinity), orders them by stored Pareto priority with dependencies first, checks each against the group budgets, and a read-only script prints the proposal (part of #2173); the phase-handle, epic-orchestration and clarify-gates prose rows cut to a follow-up so the raw diff fits the budgets"
status: current
review_trigger: "on milestone completion"
created: 2026-12-11
last_updated: 2026-12-11
plan_base_commit: 8fdd57f78ce02b514a17016e05b348ce5150df90
related:
  - documentation/milestones/_active/open-backlog-burndown/README.md
  - documentation/milestones/_active/open-backlog-burndown/discovery.md
---

# M9: Initiative design step, topic clustering

Milestone M9 of initiative `open-backlog-burndown`. Track: Standard. Base: `M8`
(`initiative/open-backlog-burndown-m8`, PR #2195, head `8fdd57f7`), itself stacked on M7
(`initiative/open-backlog-burndown-m7`, PR #2192). Issues: #2173 (kept), dropped: none.
After M8 squash-merges, rebase with
`git rebase --onto origin/main initiative/open-backlog-burndown-m8 initiative/open-backlog-burndown-m9`.

This PR is `Part of #2173`, never `Closes`: the closing slice is M10 (just-in-time claim,
re-clustering, plan reuse). The milestone definition also lists three prose files (`phase-handle.md`,
`epic-orchestration.md`, `clarify-gates.md`); they are cut to a follow-up (see `scopeCut`) because every
`src/references/` edit regenerates 9 committed mirror copies, so one such file alone is 10 files of the
12 allowed. The code and the interim contract in ADR-085 land here.

`plan_base_commit` is the recorded M8 head (`headSha` in the initiative checkpoint); the planner had no
shell to run `git rev-parse`. The implement stage re-checks drift against
`initiative/open-backlog-burndown-m8` (or `origin/main` once M8 merged) before it edits.

## Objective

A pure function `designInitiative` takes the queue's issues and the fixed `PR_SIZING_BUDGETS` and returns a
proposal: the `ready` issues that carry no initiative, clustered into topic milestones (topic first, then the
existing affinity weights of `pr-sizing.ts`), ordered by stored Pareto priority with dependencies first, each
multi-issue milestone checked against the group budgets through `checkGroupPlan` (the engine behind
`group-check.ts`). `scripts/initiative-design.ts` prints the proposal as JSON and writes nothing. A queue
with no candidate prints `milestones: []` and exits 0. The owner sign-off gate and the phase-handle prose
that tells the orchestrator when to run the step ship in the follow-up; until then ADR-085 § Contract is the
reference.

### Issue source

The planner had no shell and could not run `gh issue view 2173`; `.blackhole/plans/issue-2173*.md` and
`.blackhole/staged/2173/` do not exist in the main checkout, so there is no earlier plan to reuse. The
criteria below come from the M9 milestone definition, the owner direction recorded in `owner-decisions.json`
(2026-12-11, "#2173 as filed") and `discovery.md`. The implement stage reads the #2173 body first and adds a
test for any criterion this table lacks.

### Design decisions (the contract this PR fixes)

1. **Candidates.** An entry is a candidate when `status` is `ready`, it has no `initiative` and no
   `milestone_id` (M7 fields), no `pr`, no `dispatch` stamp, no `park_kind`, no label starting `in-progress:`
   or `agent:` (a lane owns it), `drainStep` is null and `readyHold` is null (both reused from
   `pareto-order.ts`). Any other `ready` entry is listed in `excluded` with a reason (`has-initiative`,
   `has-pr`, `claimed`, `held`, `unmet-dependency`). Entries that are not `ready` do not appear.
2. **Unmet dependency.** A candidate whose `depends_on` names an issue that is neither done (`DONE_STATUSES`)
   nor itself a candidate is excluded `unmet-dependency`; the rule repeats until no candidate changes, so a
   dependent of an excluded issue is excluded too.
3. **Topic first.** `topicOf(issue)` returns, in order: `epic:<epic_parent>`; `plan:<milestone_plan_id>`;
   the sorted `app:*` labels joined with the sorted `kind/*` labels (`app:x|kind/y`; a `kind/*` label alone is
   not a topic); else null. Pass 1 groups the candidates of one topic with `proposeGroups` and relaxed
   thresholds (`join_threshold` 0, `mean_threshold` 0, budgets unchanged), so a topic packs by the budgets
   (`max_issues`, `max_criteria`, `max_loc`, `max_domains`) and affinity only picks among groups that fit. A
   topic with more work than one PR holds becomes several milestones. Different topics never share a
   milestone in pass 1.
4. **Affinity second.** Pass 2 runs `proposeGroups` with the real thresholds over the issues left alone after
   pass 1 (a null topic, a one-issue topic, a budget remnant), so `touch_paths`, forge milestone and
   `depends_on` signals join them across topics. `proposeGroups` never groups an issue with no parsed
   acceptance criteria (`ac_count` 0 or absent); such an issue stays a one-issue milestone. `root_cause` has
   no queue source and scores 0 (`affinityScore`).
5. **Budget check.** `milestoneBudget(milestone, issues, sizing)` renders a synthetic plan text (`## Issues`
   with one `### #N` block per member and `ac_count` criterion lines, `## Group Size` with `loc` from
   `unitLoc`, `files` from the distinct `touch_paths`, `domains` from `domainsOf`) and calls
   `checkGroupPlan`; only `over-budget` findings are kept, because no tests exist at design time (the real
   `group-check.ts` runs on the milestone's own plan at the plan stage). A one-issue milestone is skipped, as
   `runGroupCheck` skips it.
6. **Order.** `priority` of a milestone is the sum of its members' stored `pareto.priority` (never
   recomputed); `effort` is the sum of `pareto.effort`; an unscored member adds 0 and is listed in
   `unscored`. A milestone depends on another when one of its members lists an open member of the other in
   `depends_on`. Selection repeats: among milestones whose dependencies are all emitted, take the highest
   `priority`, then the lowest `effort`, then the lowest lead number. If none is ready (a cycle) take the best
   of the rest and list their ids in `cycles`. Ids `M1..Mn` follow the emitted order; `depends_on` holds ids.
7. **Output shape.** Each milestone is `{id, issues, touch_paths, depends_on, pr: null, status: 'pending'}`
   (the M7 `InitiativeMilestone`) plus `topic`, `priority`, `effort`, `unscored`, `budget: {ok, findings}`.
   The proposal is `{candidates, milestones, excluded, cycles}`. Pure: no I/O, no clock, input not mutated.
8. **Read-only script.** `scripts/initiative-design.ts [--campaign-dir <dir>]` reads `queue.json`, prints the
   proposal, never writes. Exit 0 when `cycles` is empty and every `budget.ok` is true; exit 1 when the
   proposal carries a cycle or a budget finding (still printed); exit 2 on a usage error or an unreadable
   queue. Recording the proposal into `queue.json` and labelling issues is M10, never this PR.

## Acceptance criteria to tests

Tests first: each row is a failing test before its code exists.

| AC | Criterion | Test |
|----|-----------|------|
| AC-1 | Only `ready` entries with no initiative, no `milestone_id`, no `pr`, no `dispatch`, no `park_kind`, no `in-progress:*`/`agent:*` label and no hold are candidates; each other `ready` entry is in `excluded` with its reason; a non-ready entry is absent | `initiative-design.test.ts` `describe('candidates')`, one test per reason |
| AC-2 | Topic first: two issues sharing `epic_parent`, or sharing `app:*` plus `kind/*` labels, land in one milestone with no `touch_paths` overlap; issues of different topics do not share a milestone in pass 1; a `kind/*` label alone is not a topic | three tests |
| AC-3 | Affinity second: two topic-less singletons with overlapping `touch_paths` and the same forge `milestone` (score 55) join; two with no shared signal stay apart | two tests |
| AC-4 | A 7-issue topic yields at least two milestones, each within `max_issues`, `max_criteria`, `max_domains` and summed size LOC `max_loc`; an issue with `ac_count` 0 is a one-issue milestone | two tests |
| AC-5 | Every multi-issue milestone reports `budget.ok: true`; `milestoneBudget` on a hand-built 6-issue milestone returns an `over-budget` finding naming `issues 6 exceeds 5`; a one-issue milestone is skipped; a non-`over-budget` finding (unmapped criterion) never surfaces | three tests (the failing input proves the check can fail) |
| AC-6 | Milestones come out by summed stored `pareto.priority` descending, then summed effort ascending, then lead number; priority is the stored value, never recomputed; an unscored member adds 0 and is listed in `unscored` | two tests |
| AC-7 | Dependencies first: a milestone whose member depends on a member of another is emitted after it even when its own priority is higher, and its `depends_on` holds that milestone's id; a done dependency adds no edge | two tests |
| AC-8 | An unmet dependency on a non-candidate open issue excludes the dependent, transitively (`unmet-dependency`); a dependency on a candidate does not | two tests |
| AC-9 | A cross-milestone dependency cycle does not throw: every milestone is emitted and the cycle ids are in `cycles` | one test |
| AC-10 | Deterministic and pure: the same input gives deep-equal output, the input object is not mutated, an empty candidate set gives `milestones: []`; a proposal embedded in an `initiatives` section of a fixture queue is accepted by M7's `validateStateWrite` | three tests |
| AC-11 | CLI: prints the proposal JSON and exits 0 on a fixture queue; `queue.json` is byte-identical after; a proposal with a cycle exits 1 and still prints; an unknown flag or a missing queue exits 2 | `scripts/initiative-design.test.ts`, `Bun.spawnSync` like `group-check.test.ts` |
| AC-12 | The design step contract (candidate rule, topic rule, order rule, output shape, exit codes) is in ADR-085 § Contract; the phase-handle rows land in the follow-up | `bun run verify`, `adr-status.check.ts` and doc-health green |

## Task Breakdown

- [ ] **T1 Tests first (red).** `scripts/lib/initiative-design.test.ts` (AC-1 to AC-10) and
  `scripts/initiative-design.test.ts` (AC-11), with a fixture builder for queue entries (labels,
  `epic_parent`, `touch_paths`, `ac_count`, `size`, `pareto`, `depends_on`). Acceptance: red because the
  module does not exist; all pre-existing tests unchanged and green.
- [ ] **T2 Candidates and exclusions.** `scripts/lib/initiative-design.ts`: `candidatesOf(issues)` returning
  `{candidates, excluded}` with the transitive unmet-dependency rule. Reuse `drainStep`, `readyHold`
  (`pareto-order.ts`) and `DONE_STATUSES` (`campaign-status/queue.ts`). Acceptance: AC-1, AC-8 green.
- [ ] **T3 Clustering.** `topicOf` and the two `proposeGroups` passes from `wave-group.ts` (no edit to that
  file). Acceptance: AC-2, AC-3, AC-4 green.
- [ ] **T4 Budget check.** `milestoneBudget` over `checkGroupPlan` (`group-plan.ts`), `unitLoc` and `domainsOf`
  (`unit-size.ts`). Acceptance: AC-5 green, including the failing input.
- [ ] **T5 Order and output.** Selection loop, ids, `depends_on` ids, `cycles`, the exported
  `designInitiative(issues, sizing)`. Acceptance: AC-6, AC-7, AC-9, AC-10 green.
- [ ] **T6 CLI.** `scripts/initiative-design.ts` with `parseFlags` / `unknownFlagKeys`, `readJsonFile`, the
  `import.meta.main` try/catch and exit codes 0/1/2; `PR_SIZING_DEFAULTS` for the budgets (no config read).
  Acceptance: AC-11 green.
- [ ] **T7 ADR-085 contract and verify.** Add a `### Design step` subsection to ADR-085 § Contract (take the
  real filename from M7), then `bun test scripts/lib/initiative-design.test.ts scripts/initiative-design.test.ts scripts/lib/pareto-order.test.ts scripts/lib/wave-group.test.ts`,
  `bun run verify`, `bun run scripts/generate-doc-index.ts --check`. No `bun run build`: no `src/` file
  changes. Acceptance: AC-12 green.

## Critical Files

| File | Change | Why critical |
|------|--------|--------------|
| `scripts/lib/initiative-design.ts` | new pure module: candidates, topic, clustering, budget, order | The proposal the owner signs off; a wrong cluster ships a wrong milestone |
| `scripts/initiative-design.ts` | new read-only CLI | Only entry point; must never write queue state |
| `scripts/lib/initiative-design.test.ts`, `scripts/initiative-design.test.ts` | tests | Prove the rules, including the failing budget input |
| `documentation/decisions/ADR-085-initiatives-in-queue-state.md` | Design step subsection | Interim contract until the prose follow-up |

Read, not changed: `pareto-order.ts` (`drainStep`, `readyHold`), `wave-group.ts` (`proposeGroups`),
`pr-sizing.ts` (`PR_SIZING_DEFAULTS`, `affinityScore`), `group-plan.ts` (`checkGroupPlan`), `unit-size.ts`
(`unitLoc`, `domainsOf`).

## Touch-Paths

Raw diff equals this list: no `src/` file, so `bun run build` is not run and there are no mirrors.

- `scripts/lib/initiative-design.ts`
- `scripts/lib/initiative-design.test.ts`
- `scripts/initiative-design.ts`
- `scripts/initiative-design.test.ts`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`

## Size estimate (binding budgets: 12 files, 600 lines, 5 issues, 3 domains)

| Budget | Limit | Estimate | Basis |
|--------|-------|----------|-------|
| Files, raw diff | 12 | 5 | Touch-Paths list; 0 mirrors |
| Files, plan measure | 12 | 5 | same list |
| Changed lines, raw diff | 600 | about 480 | initiative-design.ts 150, its test 170, CLI 60, CLI test 80, ADR 20 |
| Issues | 5 | 1 | #2173 |
| Domains | 3 | 1 | `scripts` (`documentation/` is no domain) |
| Plan tasks | 12 | 7 | T1 to T7 |

`scopeCut`: `src/references/phase-handle.md` (the design step and the one owner sign-off gate per
initiative), `src/references/epic-orchestration.md` (cross-reference) and `src/references/clarify-gates.md`
(gate content: the Executive Summary rows for the initiative gate). Cause: each `src/references/` edit
regenerates 9 committed mirror copies (`.agents/build`, `.claude`, `.cursor`, `codex-skills`, `plugins/*`,
`references`, `skills`), so one `src/` file plus the 4 code files is 14 files and the three together are
over 30. Follow-up: one docs-only issue per `src/` file (each 10 files, a few lines), the first carrying
phase-handle.md. #2173 stays open until M10 merges, so this PR is `Part of #2173`. M10 adds `phase-plan.md`
and `orchestrator-dispatch.md` edits with the same mirror cost: file those as separate docs PRs too.

## Codebase Conventions

| Touchpoint | Convention | Source |
|------------|------------|--------|
| Pure scheduling logic | Pure functions over `Issues`; no I/O in `scripts/lib`; the CLI wires I/O | `scripts/lib/wave-group.ts:11-62`, `scripts/lib/pareto-order.ts:19` |
| Grouping | Reuse `proposeGroups` and its `fits` budgets; never a second packing loop | `scripts/lib/wave-group.ts:41` |
| Budgets and weights | `PR_SIZING_BUDGETS` and `affinityScore` from `pr-sizing.ts`, never restated | `scripts/lib/pr-sizing.ts:42,144` |
| Group budget check | `checkGroupPlan` is the budget engine behind `group-check.ts`; reuse it, do not copy `BUDGET_KEYS` | `scripts/lib/group-plan.ts:78-142`, `scripts/group-check.ts:16-21` |
| Held and drain tests | `drainStep` and `readyHold` as the candidate predicate | `scripts/lib/pareto-order.ts:49,79` |
| Done test | `DONE_STATUSES` from `campaign-status/queue.ts`, never a restated list | `scripts/lib/pareto-order.ts:1,21` |
| Stored priority | `pareto.priority` is the forge-sync value; never recompute | `scripts/lib/pareto-order.ts:136-139` |
| CLI | `parseFlags` / `unknownFlagKeys`, `readJsonFile`, `import.meta.main` try/catch, usage error exit 2, findings exit 1 | `scripts/group-check.ts:52-67`, `scripts/wave-plan.ts:3-6,27` |
| CLI test | `Bun.spawnSync(['bun','run',SCRIPT,...])` and `withTempDir` | `scripts/group-check.test.ts:10-13` |
| Errors | no fifth `UsageError`; a local `fail` like `group-check.ts` | `discovery.md` Caution |
| Initiative types | `InitiativeMilestone`, `INITIATIVE_STATUSES`, `MILESTONE_STATUSES` imported from M7, not redeclared | `scripts/lib/campaign-status/types.ts`, `queue.ts` (M7) |
| Naming | `milestone` is the forge title; `milestone_plan_id` the epic plan; `milestone_id` the initiative milestone | `discovery.md` § Architecture Constraints |
| Build outputs | Edit `src/` only and run `bun run build`; this PR edits no `src/` file | `blackhole-protocol.md` |

## Dependency Blast-Radius

| Changed File | Downstream Consumers | Blast Radius |
|--------------|----------------------|-------------|
| `scripts/lib/initiative-design.ts` (new) | `scripts/initiative-design.ts`, its two tests; M10 imports it later | LOW: no existing consumer |
| `scripts/initiative-design.ts` (new) | none until the orchestrator prose (follow-up) calls it | LOW |
| ADR-085 | `adr-status.check.ts`, `doc-health.check.ts`, `generate-doc-index.ts` | LOW |

Imports are read-only: `pareto-order.ts`, `wave-group.ts`, `pr-sizing.ts`, `group-plan.ts`, `unit-size.ts`
and `campaign-status/queue.ts` are not edited, so their consumers (wave planning, review, status) are
untouched. **Overall blast radius**: LOW.

## Blast Radius

| Surface | Outside the diff | Why it matters |
|---------|------------------|----------------|
| Callers | none yet; the orchestrator prose that runs the step is in the follow-up | an unreferenced script is inert, not a regression |
| Consumers | M10 (re-checks and labels a milestone's issues), the follow-up prose | the output shape is the M7 `InitiativeMilestone` plus extras; M10 reads `issues`, `depends_on`, `topic` |
| Config | none (no new config key; V-CONFIG-02 not triggered; budgets from `PR_SIZING_DEFAULTS`) | |
| Data | the live `queue.json` (143 forge `milestone` entries): read only | must be byte-identical after a run |
| CI | `bun run verify` (doc-health, adr checks, V-INVOKE-01 playbook check), the `bun test` suite | green on the stacked branch |

**Safety fact** (required), quoted in the PR body under `## Blast-Radius Evidence`:

1. `executed: sha256sum <copy of live .blackhole>/queue.json` before and after
   `bun run scripts/initiative-design.ts --campaign-dir <copy of live .blackhole>`: identical hashes, valid JSON proposal on stdout.
2. `executed: bun test scripts/lib/initiative-design.test.ts scripts/initiative-design.test.ts scripts/lib/pareto-order.test.ts scripts/lib/wave-group.test.ts`: new suites green, pre-existing suites unchanged and green.
3. `executed: bun run verify`: green with no generated-tree drift.

## Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| The budget check is vacuous: the synthetic plan text always passes, so an over-budget milestone is signed off (V-UNFALSIFIABLE-01) | HIGH | AC-5 runs a 6-issue milestone through `milestoneBudget` and requires the `over-budget` finding; filtering keeps only `over-budget` so a real budget finding is never dropped |
| M7 or M8 types or enums are missing on the base (not rebased, renamed) | MEDIUM | Stop Condition 2; never redeclare them |
| The topic rule over- or under-groups the live backlog, and the owner signs a poor proposal | MEDIUM | the proposal shows `topic`, members, priority and budget per milestone; the sign-off gate (follow-up prose) is the control; rules are table-driven and tested |
| The script writes queue state by accident | MEDIUM | no write import in the module; AC-11 and safety fact 1 compare bytes |
| An issue another lane holds is proposed (#1929, #1791 precedent) | MEDIUM | AC-1 excludes `in-progress:*`, `agent:*`, `pr`, `dispatch`; M10 re-checks at claim time, the proposal is advisory |
| Docs rows only in ADR-085 until the follow-up (V-DOCSYNC-01 flag) | MEDIUM | declared in `scopeCut`; follow-up filed at the checkpoint |
| Size over 600 lines | LOW | estimate 480; Stop Condition 3 |
| Name drift `milestone` / `milestone_plan_id` / `milestone_id` | LOW | fixtures carry all three keys on one entry |

## Stop Conditions

The executor halts and reports instead of pushing on when:

1. The AC-5 failing input does not produce an `over-budget` finding: fix `milestoneBudget`, never weaken the
   test or widen the filter.
2. M7's `InitiativeMilestone` type or the `initiative` / `milestone_id` entry fields are absent on the base:
   stop and rebase on `initiative/open-backlog-burndown-m8`; do not redeclare them.
3. `git diff --stat` shows a `src/` file or a generated tree, more than 12 files, or more than 600 changed
   lines: report the cut, never override the cap.
4. A criterion needs an edit outside the Touch-Paths (for example exporting a helper from `wave-group.ts`):
   halt and file an issue.

## Execution Strategy

**Pattern**: Sequential, one implementer, one PR on `initiative/open-backlog-burndown-m9` stacked on M8.
Tests before code. No parallel agents: every task shares the `DesignedMilestone` type.

| Agent | Task(s) | Model | Delegation Contract |
|-------|---------|-------|---------------------|
| implementer | T1, T2, T3, T4, T5 | sonnet | **Objective**: tests first, then candidates, clustering, budget check, ordering in `initiative-design.ts`. **Output format**: commits plus quoted red then green `bun test` output. **Scope**: the two `scripts/lib/initiative-design*` files only. **Tool guidance**: `bun test <file>`; read-only use of `proposeGroups`, `checkGroupPlan`, `drainStep`. **Stop condition**: AC-1 to AC-10 green. |
| implementer | T6, T7 | sonnet | **Objective**: the CLI, its test and the ADR-085 subsection. **Output format**: commits; PR with `Part of #2173`, `## Proof`, `## Blast-Radius Evidence`, the AC table, the cut rows. **Scope**: `scripts/initiative-design*.ts`, the ADR file. **Tool guidance**: `bun run verify`, `bun run scripts/generate-doc-index.ts --check`. **Stop condition**: every Sprint Contract box checked. |
| reviewer | review | sonnet | **Objective**: review the diff against AC-1 to AC-12. **Output format**: `ai-review` verdict. **Scope**: read-only. **Tool guidance**: none. **Stop condition**: verdict recorded. |

**Parallelization**: none. Commits: Conventional Commits
(`feat(initiative): cluster ready issues into topic milestones`). No AI attribution lines. PR body says
`Part of #2173`.

## Sprint Contract

### Machine-verifiable
- [ ] `bun test scripts/lib/initiative-design.test.ts scripts/initiative-design.test.ts scripts/lib/pareto-order.test.ts scripts/lib/wave-group.test.ts` passes, pre-existing tests unchanged.
- [ ] `bun run verify` exits 0; `bun run scripts/generate-doc-index.ts --check` exits 0.
- [ ] Safety fact 1: `queue.json` byte-identical after a run on a copy of the live campaign dir.
- [ ] `git diff --stat <base>...HEAD` lists only the Touch-Paths, at most 600 changed lines, no `src/` file, no generated tree.
- [ ] `git diff <base>...HEAD | grep -c '^+.*TODO'` prints 0.
- [ ] `bun run scripts/initiative-design.ts --campaign-dir <fixture>` prints `milestones` with `id`, `issues`, `depends_on`, `topic`, `priority`, `budget`.

### Human-verifiable
- [ ] PR body says `Part of #2173`, quotes the Blast-Radius Evidence and names the three cut `src/references/` rows.
- [ ] ADR-085 § Contract matches the candidate rule, the topic rule and the exit codes in `initiative-design.ts`.

Out of scope, owned elsewhere: just-in-time claim, the `in-progress:initiative` label, re-clustering that
never changes a started milestone, recording milestones into `queue.json` and plan reuse (M10); the pilot
comparison reader (M11); per-initiative budget keys and any change to `pr_sizing.mode` (owner decision after
the pilot); the phase-handle, epic-orchestration and clarify-gates prose (follow-up).

## Quality Gate (plan-quality-checklist)

| Check | Result |
|-------|--------|
| 1 Measurable acceptance criteria per task (blocking) | pass: AC-1 to AC-12 mapped to tests; each task states acceptance |
| 2 Touch-paths within budget | pass: 5 files, about 480 lines, 1 domain, 7 tasks |
| 3 Tests before code | pass: T1 precedes T2 to T7 |
| 4 Risks with mitigations | pass: one HIGH, Stop Conditions emitted |
| 5 Blast radius with executed proof | pass: three executed facts named |
| 6 Dependencies and order | pass: depends on M8 (stacked, M7 types needed) |
| 7 Reuse before new code | pass: `proposeGroups`, `checkGroupPlan`, `affinityScore`, `drainStep`, `readyHold`, `DONE_STATUSES`, `unitLoc`, `domainsOf` reused; no packing loop copied |
| 8 Codebase Conventions populated (blocking) | pass: table above |

Open item, not a marker: the #2173 body was not readable by the planner (no shell); the implement stage
reconciles it with AC-1 to AC-12 first. The file was written with a single Write call because the planner has
no `mv`; `bun run scripts/generate-doc-index.ts --write` is left to the checkpoint step.
