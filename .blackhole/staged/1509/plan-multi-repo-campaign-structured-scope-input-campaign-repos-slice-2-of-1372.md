---
type: plan
summary: "Plan for issue 1509: halted and recommended closed - the campaign.repos[] slice depends on multi-repo model A, which the owner rejected on 2026-11-26 (PR 1514 and slice 6 closed), its allocateWorkers prerequisite is not on main, and priority is 20"
status: current
review_trigger: "on issue-close #1509"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1509

## Objective

Add a structured `campaign.repos[]` input (path, forge, merge contract, state-store kind), register it in config-template and config-registration, claim it in a launch row (ADR-058), and wire `allocateWorkers` into the spawn round.

**Planning halts here. Recommended disposition: close (not planned / superseded by the owner's 2026-11-26 ruling).** Three independent reasons, each with evidence:

1. **The slice is built on a model the owner rejected.** #1509 says "ADR-061 picks model A, one orchestrator and many repos". That ADR never reached main. PR #1514 (slice 1: the ADR plus `allocateWorkers`) was closed unmerged on 2026-11-26. Owner decision of that date: "keep the 2026-11-23 ruling of one blackhole session per repository (#1372 model B). This PR proposes ADR-062, model A (one orchestrator over many repos), which contradicts that ruling." The same decision closed slice 6 (#1513) as not planned: "This issue only applies to a multi-repo session (model A)". #1509 depends on model A exactly as #1513 did, and was left open only because the decision text named #1513 and #1514.
2. **Its stated prerequisites do not exist on `origin/main` (9ddde441).** `scripts/lib/multi-repo-budget.ts` and `allocateWorkers` exist only on the closed branch `origin/blackhole/issue-1372`. `grep -rn allocateWorkers` over the tracked tree (excluding generated trees) returns nothing. Implementing the slice would mean reviving the rejected slice 1 inside this PR.
3. **Pareto gate.** Gain 5, Effort 7: Priority = 5 x (11 - 7) = 20, below 30 (Step 5). The owner comment of 2026-11-25 asking to raise priority predates the 2026-11-26 ruling and asks for the model A behaviour ("one run, both repos, one union ranking") that the ruling declined.

## Touch-Paths

None. No source edit is planned. (If the owner reverses the ruling, see Contingency below; the Touch-Paths would then be written by a fresh plan.)

## Documentation Impact

None - no code or doc change planned. The only artifact is the staged plan record, carried at `documentation/plans/plan-multi-repo-campaign-structured-scope-input-campaign-repos-slice-2-of-1372.md` (search-before-write done: no existing doc on main covers this concern; `plan-multi-repo-campaign.md` exists only on the closed branch).

## Task Steps

1. Orchestrator closes #1509 as not planned, citing the 2026-11-26 owner decision, and treats #1510, #1511, #1512 the same way: they are slices 3, 4 and 5 of the same model A and carry no comment. Their closure is the orchestrator's call; this plan only flags them. [NEEDS CLARIFICATION: the relayed owner message "it should be about all campaign, not only this one ... blackhole plugin should be better aware" is ambiguous. If it means "support several repos in one run", it reverses the 2026-11-26 ruling, which needs a fresh owner decision (and ADR) before any slice is planned. If it means the plugin should notice a repo's open decisions sooner, it is not this issue.]

Contingency (only if the owner reverses the ruling; not a task of this plan): first land slice 1 (ADR for model A, `allocateWorkers` recovered from `origin/blackhole/issue-1372`, which already has the seed-every-repo fix), then this slice: `campaign.repos[]` row in `src/references/config-template.md` and config-registration, a `LAUNCH_ROW_CLAIMS` entry (ADR-058, `scripts/lib/campaign-status/launch-config-rows.ts`), a launch-gate Repos row, and `allocateWorkers` called once per spawn round after `workersAllowed`. Owner-gated paths: none (this repo has no `contributor-contract.json`).

## Sprint Contract

Done means: the orchestrator has the disposition and its evidence. No acceptance criterion applies because no code task exists.
