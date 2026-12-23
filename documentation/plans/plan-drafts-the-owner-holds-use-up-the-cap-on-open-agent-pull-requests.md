---
type: plan
summary: "Drafts the owner holds use up the cap on open agent pull requests"
status: archived
outcome: implemented
review_trigger: "on issue-close #2946"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2946"
track: quick
supersedes_adr: null
---

# Plan - Issue #2946

## Objective
A draft that an answered owner decision holds takes no room under the cap on open agent pull requests, in `claim.ts` and in the wave plan. The cap keeps its value, 6 by default, for every other pull request.

## Touch-Paths
- `scripts/claim.ts`
- `scripts/claim.test.ts`
- `scripts/wave-plan.ts`
- `scripts/wave-plan.test.ts`
- `scripts/lib/open-pr-cap.ts`
- `scripts/lib/owner-hold.ts`
- `scripts/lib/owner-hold.test.ts`
- `scripts/lib/pareto-order.ts`
- `scripts/lib/pr-drain.ts`
- `scripts/lib/forge-adapter/gitlab.ts`
- `scripts/lib/forge-adapter/gitlab.test.ts`
- `scripts/lib/forge-sync.ts`
- `scripts/lib/forge-sync.test.ts`
- `scripts/lib/campaign-status/types.ts`
- `schemas/queue.json`
- `e2e/scenarios/*/golden/queue.json` (the nine that hold `pr_facts`)
- `src/references/config-template.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/queue-dag.md`
- `.agents/build/**`, `.claude/skills/**`, `.cursor/**`, `plugins/**`, `references/**`, `skills/**` (generated)

## Documentation Impact
`config-template.md`, `orchestrator-dispatch.md` and `queue-dag.md` state the new rule.

## Critical Files
- `scripts/lib/owner-hold.ts`
- `scripts/claim.ts`

## Codebase Conventions
- One definition of "this pull request is held": `answeredPrHolds`, which `pr-drain.ts`, `claim.ts` and `wave-plan.ts` call.
- Decisions that cannot be read in full hold nothing in `claim.ts`, so every pull request counts: the strict side.
- Generated copies come from `bun run build`, never from a hand edit.

## Database/API Schema Changes
`pr_facts` in `schemas/queue.json` gains an optional boolean `draft`. A queue without it stays valid; absent means not read.

## Execution Strategy & Stop Conditions
- The forge sync records the draft state in `pr_facts.draft`, and the wave plan leaves out a held pull request only when that is `true`. Between two syncs the plan can be behind; `claim.ts` reads the forge and has the last word.

## Issue acceptance criteria and checks
| # | criterion | check |
|---|---|---|
| 1 | A held draft does not count, in `claim.ts` and in the wave plan; the decision may name the pull request or its issue | `claim.test.ts`: "a draft an owner decision holds does not count toward the cap"; `wave-plan.test.ts`: the held case of the cap test; `owner-hold.test.ts`: `answeredPrHolds` |
| 2 | A later answer that releases the hold, or marking the pull request ready, makes it count again | the refused cases of the same `claim.test.ts` test; `wave-plan.test.ts`: the not-draft and unknown cases of the cap test; `forge-sync.test.ts`: "an open PR records whether it is a draft" |
| 3 | The cap stays 6 for everything else | the existing cap tests, unchanged |

## Task Breakdown
- [x] **Share the hold check** as `answeredPrHolds`, taken from `pr-drain.ts`. — **AC**: `pr-drain.test.ts` passes unchanged.
- [x] **Leave held drafts out of the count** in `claim.ts`. — **AC**: rows 1 and 2 hold.
- [x] **Read the draft state on GitLab too**, as on GitHub and Gitea. — **AC**: `gitlab.test.ts` reads it.
- [x] **Leave held pull requests out of the wave plan's count**. — **AC**: row 1 holds.
- [x] **Record the draft state in the forge sync** and require it in the wave plan. — **AC**: row 2 holds in the wave plan too; an unknown draft state counts.
- [x] **State the rule** in the three references. — **AC**: each names the exception.

## Sprint Contract
Done means the acceptance criteria of the six tasks above.
