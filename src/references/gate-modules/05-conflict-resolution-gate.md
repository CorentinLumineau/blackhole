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
*   **Stacked child**: never rebase, cherry-pick or force-push it. Merge the branch the Objective
    names into it: the parent branch per `merge-conflict-protocol.md`
    § Stacked child while its parent is open, or the target branch per that file's
    § Stacked child after its parent merges. The rebase below is for every other branch.
*   **Git mechanics**: in the issue's `wt-<issue>` worktree (or, under `route.worker_isolation`, the worker's isolation worktree (`phase-implement.md` § Blocked worktrees)), `git fetch origin <target_branch>`, then attempt
    rebase or cherry-pick per `merge-conflict-protocol.md` § Attempt strategy. Classify and resolve
    mechanical hunks per `merge-conflict-protocol.md` § Classification rule — never restate that
    rule here.
*   **Post-resolution rebuild** (mandatory): after any successful rebase, cherry-pick or merge, run the
    project's build command once (matching `phase-loop.md` step 3's generic phrasing — "the
    project's build command... if applicable") and commit the result if it changed. A rebuild that
    Check scope (`phase-implement.md` § Quality gate (pre-PR)) forbids locally is left to CI.
*   **Quality gate**: run the project's lint and test commands before push, within the same Check
    scope — same bar as a normal implement session.
*   **Push**: `git push --force-with-lease` (a plain `git push` for a stacked child) to the existing `blackhole/issue-N` branch (explicit
    refspec per `phase-implement.md` § Explicit Git Targeting Gate).
*   **Ledger**: append one `V-MERGE-03` (INFO) row per mechanically-resolved hunk per
    `merge-conflict-protocol.md` § Ledger recording.
*   **Semantic escalation**: on any semantic hunk after both attempts are exhausted (or on a
    genuine semantic conflict on Attempt 1), `git rebase --abort` (or `cherry-pick --abort`, `merge --abort`),
    return `status: blocked`, `escalation_trigger: "merge_conflict_semantic"`, and a non-empty
    `conflict_hunks[]` (`implementer-schemas.md` § `conflict_hunks[]`) — never a silent partial state.
