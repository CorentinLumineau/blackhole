---
type: review
summary: "Review artifact for issue #2946 (LGTM)"
status: current
review_trigger: "on file change"
created: 2026-12-23
last_updated: 2026-12-23
issue: 2946
---

# Review: `claude/issue-2946` (0ee9f3f)

**Verdict: LGTM** — 0 BLOCK, 3 WARN at merge-readiness.

Diff: PR #2974, branch `claude/issue-2946`.

## Quality gates — campaign review aggregate

| Gate | Result |
|---|---|
| Findings ledger | 3 BLOCK/WARN row(s) for issue #2946 |

## Findings

| # | file:line | V-code | Severity | Finding |
|---|---|---|---|---|
| 1 | `e2e/scenarios/epic-to-stacked-milestone-prs/golden/queue.json:39` | V-SCOPE-02 | **WARN** | Commit 0ee9f3f1 edits nine e2e goldens. e2e/scenarios/** is not in the plan's Touch-Paths and the plan has no Scope Amendments section; add a widen entry or the path. The edits follow directly from the change: with `pr_facts.draft: false` removed, each of the nine files equals its 9c3593e4 version, and the PR body has a matching Golden: line for each. |
| 2 | `scripts/route-artifacts.ts:47` | V-PARETO-02 | **WARN** | Tooling defect outside this diff. `--phase pr` requires every staged new_file target to be in the PR diff, so it refuses this PR, the second for issue #2946, over the `route: review` file that #2947 already merged. The merge-time carry check may print the same refusal until a new review artifact for this PR is committed. Accept a target that is already identical on the base branch, or check only promised routes. |
| 3 | `scripts/wave-plan.ts:193` | V-PARETO-02 | **WARN** | Narrow case, verify before acting. `heldPrs` is built from every entry, done ones included. A group member closed while the shared PR is still a draft keeps its old `pr_facts.draft: true`, because scripts/lib/forge-sync.ts:572 carries `pr_facts` over and done entries are never refreshed. If that held PR is later marked ready, the wave plan still leaves it out while claim.ts counts it. Building `heldPrs` from non-done entries only would close it. [low-confidence finding: verify before acting — confidence 70] |
