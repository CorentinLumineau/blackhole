# Initiative outcome (ADR-085)

For the implementer whose spawn Objective names an initiative with a `plan_file`.

The pull request that ships a milestone also carries its result, so the plan and the code land together. This does
not depend on `docs_governance.enabled`: the plan file is the owner's own plan.

*   **Run** right after the pull request is open, before you report it, so the review sees the commit:
    `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/initiative-plan.ts --initiative <id> --milestone <M> --pr <P>
    --closes <every issue the PR closes, comma-separated> --worktree <abs worktree> --campaign-dir <abs repo-root>/.blackhole [--notes "<one line>"]`
*   **Commit and push** the `file` it prints. When git shows no change in it, the result is already committed.
*   **`state: started`** with an `open` list is normal while other pull requests of the milestone are still to
    come. Exit 1 because somebody else took or started the milestone: report it, change nothing.
*   **Conflict** in the plan file: take the target branch's version and run the command again.
*   **Milestones named under `unrecorded`** in your spawn Objective: run the command once for each, without `--closes`.
*   Never write the plan file in the main checkout, and never edit a result by hand.
