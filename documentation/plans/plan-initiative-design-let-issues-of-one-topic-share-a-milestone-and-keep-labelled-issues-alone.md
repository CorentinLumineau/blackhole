---
type: plan
status: archived
outcome: implemented
summary: "Two optional pr_sizing keys: topic_issues joins issues of one topic into a milestone, solo_labels keeps labelled issues alone"
review_trigger: "on issue-close #4159"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan - Issue #4159

## Objective
A backlog of small unrelated issues can share milestones by topic, and a label can keep an issue in a pull request of its own. Both are off unless a repository sets them.

## Touch-Paths
- `scripts/lib/pr-sizing.ts`, `scripts/lib/wave-group.ts`, `scripts/lib/pareto-order.ts`, `scripts/wave-plan.ts`
- `scripts/lib/group-plan.ts`, `scripts/group-check.ts`
- The test files beside them, and `scripts/lib/initiative-design.test.ts`
- `src/references/config-template.md`, `src/references/queue-dag.md`, `src/references/phase-handle.md`, `src/references/phase-plan.md`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`
- `src/agents/planner.md`, `fixtures/evals/fixtures.lock.json`, `scripts/pr-sizing-docs-contract.test.ts`
- Generated mirrors

## Documentation Impact
`config-template.md` registers both keys. `phase-handle.md` and `queue-dag.md` say what they change. ADR-085 gains § Topic join and an amendment. `phase-plan.md` names the new `solo-label` finding, and the finding itself says to return it. `planner.md` returns it instead of fixing it.

## Design
- The topic join is a second pass of `groupBySurface`. It moves whole units, so the surface result is never split and two existing milestones never merge.
- `solo_labels` sits in `needsOwnPr`, which the design, the proposed groups and the milestone units already share.
- One `fits` call with the smaller of the two limits covers the budgets, a smaller `max_issues` override and a unit already above the limit.
- No new rule for unknown sizes or paths: the join reads what the surface rule reads.
- Rejected: a lower `join_threshold`. It is fixed for every repository and stops at no number of issues.

## Task Breakdown
1. Read and validate both keys. Done when each wrong value is refused with its full key path.
2. Keep labelled issues alone in the design, the wave plan and the group check. Done when each campaign uses its own labels.
3. Join by topic after the surface rule. Done when the limit and the budgets hold, and a second `--extend` adds nothing.
