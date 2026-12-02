---
type: plan
summary: "Plan: clean up worktree and local/remote branch after a campaign PR merges (#1769)"
status: current
review_trigger: "on issue-close #1769"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1769

## Objective
Add `scripts/merged-branch-cleanup.ts` (backed by pure/testable helpers in `scripts/lib/merged-branch-cleanup.ts`) to sweep local campaign worker branches (`isCampaignWorkerBranch`) whose PR is merged with no open PR remaining, safely removing clean non-main/non-cwd worktrees, deleting local branches only when their tip equals the merged PR head SHA, and deleting remote branches when present unless used as base by an open PR (reporting remote failures non-fatally). Wire it into `src/references/phase-loop.md` step 4.8 and `src/agents/orchestrator.md` turn-start hygiene, and rebuild generated plugin outputs.

## Touch-Paths
- `scripts/merged-branch-cleanup.ts`
- `scripts/merged-branch-cleanup.test.ts`
- `scripts/lib/merged-branch-cleanup.ts`
- `scripts/lib/merged-branch-cleanup.test.ts`
- `src/references/phase-loop.md`
- `src/agents/orchestrator.md`
- `documentation/plans/plan-clean-up-worktree-and-branch-after-campaign-pr-merges.md`
- `documentation/INDEX.md`

## Documentation Impact
- `src/references/phase-loop.md` (add step 4.8 after 4.7)
- `src/agents/orchestrator.md` (wire `merged-branch-cleanup.ts` into turn-start Git & Worktree Hygiene)
- `documentation/plans/plan-clean-up-worktree-and-branch-after-campaign-pr-merges.md` + `documentation/INDEX.md`
- Compiled output trees updated via `bun run build`

## Critical Files
- `scripts/lib/campaign-branch.ts`
- `scripts/lib/claim-cli.ts`
- `scripts/lib/forge-adapter/types.ts`
- `scripts/lib/argv-flags.ts`

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run existing campaign-branch and forge-adapter tests before edits. — **AC**: `bun test scripts/lib/campaign-branch.test.ts` passes before edits.
- [ ] **Write Failing Tests**: Author unit and CLI tests covering merged cleanup, open PR skip, closed-unmerged skip, dirty worktree refusal, main/cwd worktree refusal, local tip mismatch refusal, stacked-child base protection, and non-fatal remote delete failure. — **AC**: `scripts/lib/merged-branch-cleanup.test.ts` and `scripts/merged-branch-cleanup.test.ts` fail before implementation lands.
- [ ] **Implement Cleanup Module and CLI**: Implement `scripts/lib/merged-branch-cleanup.ts` and `scripts/merged-branch-cleanup.ts` using `isCampaignWorkerBranch`, `ForgeAdapter`, and `parseFlags`. — **AC**: All unit and CLI tests pass.
- [ ] **Wire Docs and Rebuild**: Add step 4.8 to `src/references/phase-loop.md` and wire into `src/agents/orchestrator.md`, carry plan doc, and run `bun run build`. — **AC**: `bun run build` and `bun run verify` pass 100%.
