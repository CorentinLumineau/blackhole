---
type: plan
summary: "Pass repo root, plan path and staged manifest path in the campaign-chains dispatch implement prompt so the implementer carries staged artifacts"
status: archived
outcome: implemented
review_trigger: "on issue-close #2015"
created: 2026-12-06
last_updated: 2026-12-06
---

# Plan - Issue #2015

## Objective
The dispatch implement prompt in `workflows/campaign-chains.js` names no repo root, plan file or staged manifest, so the implementer looks for `.blackhole/staged/` under its worktree, finds nothing and skips the carry step (V-AUTO-02 / V-AUTO-03 on every dispatched PR). Root cause: only the generic `context(it)` string reaches the implementer. Fix: derive the repo root from `campaignDir` (its parent; `campaignDir` is `<repo root>/.blackhole`) and append the absolute plan path, manifest path and staging root to the implement prompt only.

## Touch-Paths
- `workflows/campaign-chains.js`
- `workflows/campaign-chains.test.ts`

## Documentation Impact
None — internal workflow prompt text; no public API or companion doc changes.

## Task Steps
1. Test first (`workflows/campaign-chains.test.ts`, dispatch block "the workflow cannot waive a gate"): with `BASE.campaignDir = '/r/.blackhole'`, capture the `implement` call prompt and assert it contains `/r/.blackhole/staged/9/manifest.json`, `/r/.blackhole/plans/issue-9.md` and `--staging-root /r`. **AC**: test fails before the change, passes after.
2. In `campaign-chains.js` derive `const repoRoot = campaignDir.replace(/\/+$/, '').replace(/\/\.blackhole$/, '')` next to `context` (a campaignDir not ending in `/.blackhole` stays unchanged). **AC**: a trailing-slash campaignDir yields the same paths in a second test case.
3. Add a helper `implementPaths(it)` returning the sentence "Repo root: <repoRoot>. Plan file: <campaignDir>/plans/issue-N.md. Staged manifest: <campaignDir>/staged/N/manifest.json. Run the carry step with --staging-root <repoRoot> from the worktree." and append it to the implement prompt at the `Implement ${context(it)}` call only (router, planner, reviewer prompts unchanged). **AC**: existing label-order and "every agent call is pinned" tests still pass.
4. Out of scope (optional AC 3 of the issue): the pre-return `route-artifacts.ts --phase pr` check is left to a separate issue to keep one reviewable concern; file it via the forge if not already tracked.

## Verification
Run only `bun test workflows/campaign-chains.test.ts` through `with-test-lock`; CI runs the full suite.

## Dependencies
Waits on #2005 (PR #2013 also edits `workflows/campaign-chains.js`); rebase after it merges.
