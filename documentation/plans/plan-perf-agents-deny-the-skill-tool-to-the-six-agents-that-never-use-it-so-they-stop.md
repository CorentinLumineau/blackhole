---
type: plan
summary: "perf(agents): deny the Skill tool to the six agents that never use it, so they stop loading the skill list"
status: archived
outcome: implemented
review_trigger: "on issue-close #3015"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#3015"
---

# Plan - Issue #3015

## Objective
The six agents that never use a skill start without the list of all skills, and a check keeps it that way.

## Touch-Paths
- `src/agents/{auditor,hunter,investigator,planner,reviewer,router}.md`
- `scripts/checks/agents.check.ts`
- `scripts/verify.agents.test.ts`
- `scripts/verify.audit-route.test.ts`
- `src/references/{orchestrator-dispatch,recovery-protocol}.md`
- `src/references/gate-modules/11-promote-review-artifact.md`
- `fixtures/evals/**` (new recordings)
- the generated trees of `bun run build`

## Documentation Impact
Texts that quote the denied tools of one of the six agents name `Write`, `Edit` and `Delete` where that is their point, and no longer call it the whole list.

## Critical Files
- `scripts/checks/agents.check.ts`
- `src/agents/reviewer.md`

## Codebase Conventions
- `AGENT_TOOL_POLICY_DENY_MATRIX` is the one source of the denied tools; an agent has no `tools:` list.
- `src/` is edited, the plugin trees are generated.
- A changed agent file makes the recordings of its fixtures stale; they are recorded again, never edited.

## Database/API Schema Changes
None.

## Execution Strategy & Stop Conditions
- Stacked on #2820, which changes the same check and adds the fixtures.
- If a recorded fixture no longer holds, stop and find out whether the skill list was needed before changing anything else.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | Six agents deny `Skill`, and the policy demands it | `verify.agents.test.ts`; removing `Skill` from one agent makes the agents check fail |
| 2 | `implementer`, `orchestrator` and `coordinator` are unchanged | the diff has none of the three |
| 3 | No text sends one of the six to the `Skill` tool | search of `src/agents` and the references they load |
| 4 | The recorded fixtures still hold | `eval:replay` on new recordings |

## Task Breakdown
- [ ] **Demand `Skill` in the policy and read it from the `disallowedTools` line**. — **AC**: rows 1 and 2 hold.
- [ ] **Correct the texts that quote the list**. — **AC**: row 3 holds.
- [ ] **Record the fixtures of the six agents again**. — **AC**: row 4 holds.

## Sprint Contract
Done means the acceptance criteria of the three tasks above.

## Scope Amendments
- 2026-12-23 — widen — `src/references/shadcn-skill.md` — it sends the planner to a skill, which the planner can no longer call.
- 2026-12-23 — widen — `documentation/reference/enforcement-inventory.json` — generated from `fixtures/evals/coverage-map.json`, where one proof text said more than its recording shows.
