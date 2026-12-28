---
type: plan
summary: "The initiative design groups issues by surface and no longer cuts a milestone by its number of issues"
status: archived
review_trigger: "on issue-close #3840"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3840"
outcome: implemented
track: standard
supersedes_adr: null
---

# Plan - Issue #3840

## Objective
`initiative-design.ts` puts the issues that touch one surface in one milestone, whatever their number, and keeps unrelated issues apart.

## Root cause
Two rules in the design ignore what the issues touch. `cluster()` packs a label topic with both affinity thresholds at 0, so any two issues with the same labels fit together. `max_issues: 5` then cuts every group, and `max_criteria: 12` cuts it again at four or five issues.

A third rule hides behind them: issues without a topic join on a shared path only when both are `xs` or `s` and name the same file. For any other pair an overlapping path scores 30 and the threshold is 40, so in a repository without `app:*` labels, such as this one, a shared surface mostly makes no milestone.

## Design decisions
- **One grouping function for every issue**, `groupBySurface`: a narrowed path in common, a shared `area` label, or the normal join threshold, which one epic, one milestone plan, or a dependency inside one forge milestone reaches.
- **No milestone waits on itself.** A join is refused when a `depends_on` path leaves the group and comes back. The check looks at every topic at once, because such a path can run through another topic. `--apply` refuses a design with a cycle, so one bad join would block the whole initiative. A refused group is tried again after each join, because the group it waited on may be inside by then.
- **Paths that say nothing do not count**: the config's default paths and broad patterns, as the stacking of pull requests already treats them.
- **An issue that links two groups makes them one.** The greedy single link kept them apart.
- **`MILESTONE_BUDGETS`** replaces the issue and criteria limits for a milestone of an initiative; lines, files and domains stay. It sits in `sizingForInitiative`, which the later checks already call, so none of them refuses what the design proposed. A lone issue keeps the global `max_criteria`, because there it limits the tasks of one plan and not the number of issues.
- **An issue without a size label counts as `m`** while grouping. It counted as 0 lines, which without an issue limit would let a milestone grow for ever.
- **An owner override of `max_issues` still works**, up to 20. It can now only make a milestone smaller.
- **Not changed**: an issue without acceptance criteria stays alone, because a group plan maps every criterion to a test. The playbook says to write the criteria into the issue.
- **Not changed**: `proposeGroups`, the grouping of a wave without an initiative.

## Touch-Paths
- `scripts/lib/wave-group.ts`
- `scripts/lib/wave-group.test.ts`
- `scripts/lib/pr-sizing.ts`
- `scripts/lib/pr-sizing.test.ts`
- `scripts/lib/initiative-design.ts`
- `scripts/lib/initiative-design.test.ts`
- `scripts/lib/stack-parent.ts`
- `scripts/lib/wave-plan.test.ts`
- `scripts/initiative-design.ts`
- `scripts/initiative-design.test.ts`
- `scripts/lib/wave-plan-rules.ts`
- `scripts/group-check.ts`
- `scripts/plan-quality-gate.ts`
- `scripts/plan-quality-gate.test.ts`
- `src/references/config-template.md`
- `src/references/worker-schemas.md`
- `src/references/phase-handle.md`
- `src/references/queue-dag.md`
- `documentation/runbooks/pr-sizing-consumer-gate.md`
- `documentation/decisions/ADR-085-initiatives-in-queue-state.md`

The generated copies follow from `bun run build`.

## Dependency Blast-Radius
`sizingForInitiative` and `sizingForIssue` change their signature and their budgets.

| consumer | class | note | verification |
|---|---|---|---|
| `scripts/initiative-design.ts` | BREAKING | reads the milestone budgets, takes the initiative or null | `executed: initiative-design.ts on a queue of 12 xs issues → one milestone, exit 0` |
| `scripts/lib/wave-plan-rules.ts` (R6) | BREAKING | passes the number of members | `executed: checkUnitSize with sizingForIssue → 7 s issues of an initiative pass, 8 exceed max_loc` |
| `scripts/group-check.ts` | BREAKING | passes the number of members | `executed: runGroupCheck with 6 issues → no budget finding with an initiative, max_issues without one` |
| `scripts/plan-quality-gate.ts` | BREAKING | passes the number of `group_members` | `executed: planBudget with 40 tasks → over for a lone issue, not over for a group` |
| `scripts/lib/initiative-design.ts` | TRANSPARENT | gets the sizing from its caller | `executed: designInitiative on 3000 random dependency graphs → no cycle` |

## Documentation Impact
ADR-085 § Design step and an amendment, the design step in `phase-handle.md`, the budgets in `config-template.md`, `worker-schemas.md`, `queue-dag.md` and the sizing runbook.

## Issue acceptance criteria, red tests and mutations

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | Grouping by path or area inside a topic, no packing at threshold 0 | `initiative-design.test.ts`: same labels with disjoint paths give two milestones; `wave-group.test.ts`: a shared `area` label joins, a `kind` label does not, default and broad paths do not | treat every pair of a topic as related; count default paths |
| 2 | `max_issues` does not split a group that fits the other budgets | `initiative-design.test.ts` (CLI): 12 issues give one milestone, and an override of 6 gives two of 6 | read `PR_SIZING_DEFAULTS` in the script |
| 3 | 12 overlapping `xs` issues give one milestone | `initiative-design.test.ts`: with and without a topic, 3 criteria each | keep `max_criteria` at 12 |
| 4 | The later checks accept it | `wave-plan.test.ts`: 7 claimed `s` issues pass R6, 8 are refused on `max_loc`, 7 without an initiative are refused on `max_issues` | leave `sizingForInitiative` as it was |
| 4b | A lone issue keeps its task limit | `pr-sizing.test.ts`, `plan-quality-gate.test.ts`: 13 tasks are over for one issue and not for two | give every entry with an initiative 60 |
| 5 | A milestone still ends | `wave-group.test.ts`: 25 `xs` give 20 and 5; 4 unlabelled give 3 and 1 | count an unlabelled issue as 0 lines |
| 6 | No design waits on itself | `wave-group.test.ts`: a chain that leaves a surface and returns; `initiative-design.test.ts`: two pairs that wait on each other, in one topic and across two | drop `waitsOnItself`; group each topic on its own |

## Task Breakdown
- [ ] **Failing tests**: rows 1 to 5. — **AC**: each fails on the base commit.
- [ ] **Budgets**: `MILESTONE_BUDGETS` in `sizingForInitiative`, read by the design script. — **AC**: rows 2 to 4.
- [ ] **Grouping**: `groupBySurface`, called once for all topics. — **AC**: rows 1, 5 and 6.
- [ ] **Documentation**: the files above. — **AC**: no text still says that the design packs a topic by the budgets.

## Execution Strategy & Stop Conditions
- If a consumer of `sizingForInitiative` other than the size checks needs the old limits, stop.

## Rollback
Revert the pull request. A milestone that is already in a queue stays valid.
