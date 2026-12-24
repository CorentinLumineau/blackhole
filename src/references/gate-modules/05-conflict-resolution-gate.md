---
section: Conflict Resolution Gate
---
## Conflict Resolution Gate

Orchestrator Step 0.5 (`merge-conflict-protocol.md` § Trigger — Step 0.5) spawns the
`implementer` in conflict-resolution mode when a PR is `CONFLICTING` against its base before merge:
`target_branch`, or the parent branch of a stacked child.
The classification rule and resolution procedures live only in `merge-conflict-protocol.md` —
this section documents the worker-side git mechanics and return shape, not the algorithm.

*   **Trigger**: orchestrator's merge-pipeline Step 0.5 dispatch — a 5-Field Delegation Contract
    whose Objective/Output/Scope/Tools/Stop fields are summarized in
    `merge-conflict-protocol.md` § Worker delegation.
*   **Stacked child or adopted PR**: never rebase, cherry-pick or force-push it. Merge the branch the Objective
    names into it: the target branch for an adopted PR, and for a stacked child the parent branch per `merge-conflict-protocol.md`
    § Stacked child while its parent is open, or the target branch per that file's
    § Stacked child after its parent merges. The rebase below is for every other branch.
*   **Start at the PR's head**: `git rev-parse HEAD` must print the `headRefOid` the Objective names before you
    change anything. Otherwise the worktree does not hold the PR's commits and your push would erase them: open the
    one `merge-conflict-protocol.md` § Worker delegation gives.
*   **Git mechanics**: in that worktree, `git fetch origin <target_branch>`, then attempt
    rebase or cherry-pick per `merge-conflict-protocol.md` § Attempt strategy. Classify and resolve
    mechanical hunks per `merge-conflict-protocol.md` § Classification rule — never restate that
    rule here.
*   **Post-resolution rebuild** (mandatory): after any successful rebase, cherry-pick or merge, run the
    project's build command once (matching `phase-loop.md` step 3's generic phrasing — "the
    project's build command... if applicable") and commit the result if it changed. A rebuild that
    Check scope (`phase-implement.md` § Quality gate (pre-PR)) forbids locally is left to CI.
*   **Quality gate**: run the project's lint and test commands before push, within the same Check
    scope — same bar as a normal implement session.
*   **Push**: to the PR's own head branch, with the push command of `merge-conflict-protocol.md` § Worker delegation
    (`HEAD:refs/heads/<headRefName>`, with a lease on `<headRefOid>`; no lease flag for a stacked child or an adopted PR).
*   **Ledger**: append one `V-MERGE-03` (INFO) row per mechanically-resolved hunk per
    `merge-conflict-protocol.md` § Ledger recording.
*   **Semantic escalation**: on any semantic hunk after both attempts are exhausted (or on a
    genuine semantic conflict on Attempt 1), `git rebase --abort` (or `cherry-pick --abort`, `merge --abort`),
    return `status: blocked`, `escalation_trigger: "merge_conflict_semantic"`, and a non-empty
    `conflict_hunks[]` (`implementer-schemas.md` § `conflict_hunks[]`) — never a silent partial state.
