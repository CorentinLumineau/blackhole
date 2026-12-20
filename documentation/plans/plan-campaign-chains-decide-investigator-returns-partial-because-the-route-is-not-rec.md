---
type: plan
summary: "Tell the decide-mode investigator the route is recorded after it returns so needs_analysis issues reach the planner"
status: archived
outcome: implemented
review_trigger: "on issue-close #2611"
created: 2026-12-20
last_updated: 2026-12-20
adopted_pr: 2613
---
# Plan - Issue #2611

## Objective
Stop `campaign-chains` decide mode from losing every `needs_analysis` issue to an investigator that returns `partial`. Retroactive plan for the already-open PR #2613 (adopted, ADR-084): the diff adds an `INVESTIGATOR_UNRECORDED_ROUTE` constant to `workflows/campaign-chains.js` (plus its compiled copies `.claude/workflows/` and `plugins/blackhole-claude/workflows/`) and appends it to the investigator prompt in `decideOne`, with a test in `workflows/campaign-chains.test.ts`. Pareto 7 x (11-3) = 56, above the gate.

Root cause: the investigator prompt carried no notice that the route is recorded only after it returns (the workflow never writes state; the orchestrator runs `record-route.ts` serially afterwards), unlike the planner prompt, which already says so. The investigator therefore found no `route` block or `route.revision` in `queue.json`, stamped `computed_at_revision: null`, returned `partial`, and the workflow mapped that to `outcome: "error"` without reaching the planner. Harder alternative considered: accept `partial` from an investigator whose only gap is the missing revision, which masks genuine partials and moves the check into the workflow. Resolving finding F-01775 (V-AUTO-03, BLOCK) is what this plan is for; F-01766 and F-01767 are deferred to #2615 and are not planned here.

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerated copies of `workflows/campaign-chains.js`: `.claude/workflows/campaign-chains.js`, `plugins/blackhole-claude/workflows/campaign-chains.js`)
- the promoted review artifact under `documentation/` (carried staged artifact)

## Documentation Impact
None — internal workflow prompt fix; no companion or consumer doc changes (route docs_impact false).

## Task Steps
1. **Investigator prompt notice (already in PR #2613)**: `INVESTIGATOR_UNRECORDED_ROUTE` tells the investigator the route is recorded after it returns, that a missing route block or `route.revision` is expected, to skip the `route-artifacts.ts --phase dispatch` check and to return complete once evidence is gathered; `decideOne` appends it to the investigator prompt. — **AC**: in `workflows/campaign-chains.js`, the prompt built for each investigator sub-mode contains `route is not recorded yet`, `do not return partial` and `record-route`.
2. **Regression test (already in PR #2613)**: `workflows/campaign-chains.test.ts` asserts the three phrases above on the investigator prompt for a `needs_analysis` issue. — **AC**: the test fails when `INVESTIGATOR_UNRECORDED_ROUTE` is removed from the prompt and passes with it; run scoped through `with-test-lock`, that one file only.
3. **Generated copies**: both compiled copies of `campaign-chains.js` carry the same constant and prompt change. — **AC**: after `bun run build`, `git status` shows no uncommitted generated-tree changes and the PR diff includes both copies.
4. **F-01775 (V-AUTO-03, BLOCK) plan and manifest**: stage this plan (`.blackhole/plans/issue-2611.md`, `.blackhole/staged/2611/plan-*.md` and its manifest entry) so `route-artifacts.ts --phase pr` finds a staged plan for route R-00384. — **AC**: `bun run scripts/route-artifacts.ts --issue 2611 --campaign-dir .blackhole --phase dispatch` exits 0.
5. **Root-Cause Decision Record (V-FIX-01)**: add a Root-Cause Decision Record section to PR #2613's body naming the root cause above and the harder alternative (accept `partial` when the only gap is the missing revision). — **AC**: `gh pr view 2613 --json body` contains a Root-Cause Decision Record section.
6. **Verify integrity**: local lint/typecheck of the touched files and one focused spec only; push and read CI for the full suite (ci-first-verification). — **AC**: CI on the pushed head is green, job names and statuses quoted.

## Sprint Contract
Close #2611 via PR #2613 once F-01775 is resolved (staged plan present, Root-Cause Decision Record in the PR body); no change outside Touch-Paths.
