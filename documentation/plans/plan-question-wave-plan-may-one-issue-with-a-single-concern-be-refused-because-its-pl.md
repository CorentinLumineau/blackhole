---
type: plan
summary: "question(wave-plan): may one issue with a single concern be refused because its plan is large?"
status: archived
outcome: implemented
review_trigger: "on issue-close #3190"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3190"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3190

## Objective
One issue is never refused at the implement step because its plan is large (owner decision of 2026-12-28, option 1). The overrun stays an advisory at plan time, and a unit of two or more issues is judged as today.

## Touch-Paths
- `scripts/lib/unit-size.ts`
- `scripts/lib/unit-size.test.ts`
- `scripts/plan-quality-gate.ts`
- `scripts/lib/pr-sizing.ts`
- `scripts/lib/wave-plan.ts`
- `scripts/lib/wave-plan.test.ts`
- `scripts/lib/wave-plan-rules.test.ts`
- `scripts/wave-plan.test.ts`
- `src/agents/planner.md`
- `src/references/config-template.md`
- `fixtures/evals/workers/planner-low-roi-gate/**`
- `fixtures/evals/fixtures.lock.json`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`
- `documentation/runbooks/pr-sizing-consumer-gate.md`

The generated copies follow from `bun run build` and are committed with it.

## Critical Files
- `scripts/lib/unit-size.ts`
- `scripts/plan-quality-gate.ts`

## Codebase Conventions
- `unit-size.ts` is pure: callers pass the sizing and the measured plan.
- The advisory and the refusal read the same figures (`measurePlan`) and the same budgets (`sizingForIssue`).
- A test that pinned the old rule is rewritten to the owner's rule; the group case it also covered stays covered by a test of its own.
- Never edit a generated copy; edit `scripts/` and `src/` and build.

## Database/API Schema Changes
None. `plan_budget` and the violation objects keep their fields.

## Design Decisions
- **`planOverruns(plan, sizing)` measures; `checkUnitSize` refuses.** Today the advisory is made by calling the refusal with one invented member. With the owner's rule that call would always be silent, so the measure gets its own function and both sides use it.
- **`checkUnitSize` returns nothing for fewer than two members.** `max_issues` is a positive integer, so it never refused one issue anyway.
- **Rejected: a flag on `checkUnitSize` that the advisory sets.** It would keep the two meanings in one function.
- **The V-WAVE-01 row stays as it is.** It names `checkUnitSize` for the rule, and a changed row makes the recorded reviewer runs stale. `planner.md` is named by the issue, so the one recorded planner run that reads it is recorded again.
- **The advisory keeps its limits**, also the 12 plan tasks for a milestone of one issue.

## Acceptance Criteria
- [ ] AC1: `checkUnitSize` gives no refusal for one issue on plan files, domains or tasks - test: `scripts/lib/unit-size.test.ts::one issue is never refused, whatever its plan measures`
- [ ] AC2: a group of two or more is judged as today - test: `scripts/lib/unit-size.test.ts::a group with a plan past files, domains and tasks is refused on all three`
- [ ] AC3: the plan-time advisory still names the overrun for one issue - test: `scripts/plan-quality-gate.test.ts::planBudget measures paths, domains and tasks and names the exceeded budgets`
- [ ] AC4: the command accepts one issue with a 13-file plan and refuses a group with one - test: `scripts/wave-plan.test.ts::one issue whose plan touches 13 files is accepted at implement`

## Task Breakdown
- [ ] **T1 Tests** - rewrite the specs that pin the old rule and add the group cases. - **AC**: AC1 and AC4 fail on the base commit.
- [ ] **T2 Code** - `planOverruns`, `checkUnitSize`, `planBudget`, and the comments of `unit-size.ts`, `pr-sizing.ts` and `wave-plan.ts`. - **AC**: AC1 to AC4; `scripts/plan-quality-gate.test.ts` does not change.
- [ ] **T3 Texts** - `planner.md`, `config-template.md` and a dated amendment in ADR-085; `bun run eval:record --only planner-low-roi-gate`. - **AC**: no text says that one issue is refused on its plan.
- [ ] **T4 Build** - `bun run build`. - **AC**: a second build changes no file.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |

## Sprint Contract
Done when the head is green in CI, an independent review found no open blocker, and no group is judged differently than before.
