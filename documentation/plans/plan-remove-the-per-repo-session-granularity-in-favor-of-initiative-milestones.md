---
type: plan
summary: "Remove the per-repo session granularity layer; milestones are the only grouping"
status: archived
outcome: implemented
review_trigger: "on issue-close #3208"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3208"
track: standard
supersedes_adr: null
---

# Plan - Issue #3208

## Objective
One mechanism groups issues into a pull request: an initiative milestone, or `pr_sizing.mode: milestone`. The second one, a per-repo session granularity with its own config block, CLI and handoff file, is removed.

## Touch-Paths
- `scripts/lib/orchestrator-session*.ts`, `scripts/session-*.ts` (deleted with their specs)
- `scripts/lib/pareto-order.ts`, `scripts/lib/pareto-order.test.ts`
- `scripts/wave-plan.ts`
- `scripts/doctor.ts`, `scripts/doctor.test.ts`
- `scripts/lib/campaign-status/overview.ts`, `scripts/lib/campaign-status/types.ts`, `scripts/lib/campaign-status/campaign-dashboard.test.ts`
- `scripts/lib/e2e/coverage.ts`, `scripts/lib/e2e/coverage.test.ts`
- `src/SKILL.md`, `src/references/*.md`
- `documentation/decisions/**`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
The reference of the layer and its ADR are deleted, and every pointer to them. `queue-dag.md` says that the two milestone forms are the only grouping. The playbooks name the recorded group where they spoke of a session unit.

## Codebase Conventions
- The planner reads grouping budgets from `pr_sizing` through `resolveEffectiveMode`.
- A group is `group_id`, `group_lead` and `group_members` on the queue entries. The worktree of a group is the worktree of its `group_lead`; a round on its open pull request may be keyed by another member.

## Dependency Blast-Radius
The removed module has five importers outside specs. All are rewired or deleted here.

| Consumer | What happens |
|---|---|
| `scripts/lib/pareto-order.ts` | groups in effective `milestone` mode only |
| `scripts/wave-plan.ts` | passes no session |
| `scripts/doctor.ts` | the check of the block goes |
| `scripts/lib/campaign-status/overview.ts` | the status row goes |
| the command of the layer | deleted with it |

## Task Breakdown
- [x] **Delete the layer**: the module, the CLI, their specs, the reference and the ADR. — **AC**: a search of the tree for the config key, the CLI and the pilot list finds nothing.
- [x] **Unwire it**: planner, wave CLI, doctor check, status row, script tier route, config template. — **AC**: in effective `issue` mode related issues stay one unit each, and in effective `milestone` mode they form one unit.
- [x] **Texts**: the group replaces the session unit in the playbooks. — **AC**: worktree, linkage and recovery steps say what a group does.
- [x] **Keep the pipeline**: route, design, plan, implement, review and CI steps do not change. — **AC**: the specs of the wave planner, milestones and doctor pass; the conformance run passes.

## Risks
| Risk | Mitigation |
|------|------------|
| A config whose owner added the optional block still carries it | Nothing reads it any more, so it is inert. The pull request has an upgrade note |
| A repo that relied on the batch default stops grouping | Expected: `pr_sizing.mode: milestone` or an initiative milestone groups now. Named in the upgrade note |

## Rollback
Revert the pull request.
