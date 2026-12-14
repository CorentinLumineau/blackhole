## Plan Drift Check (conditional)

When the plan frontmatter carries `plan_base_commit`, before opening the PR:

*   Read `plan_base_commit` from the plan YAML frontmatter and `target_branch` from `.blackhole/config.json` (default `main`).
*   **Off-target base guard (BLOCK)**: when `origin/<target_branch>` exists (after `git -C <main-clone> fetch origin <target_branch>`), verify `git -C <main-clone> merge-base --is-ancestor <plan_base_commit> origin/<target_branch>` (or run `bun run --cwd <abs repo-root> scripts/merge-base-guard.ts --mode plan-base --base-commit <plan_base_commit> --target-branch <target_branch> --repo-root <abs main-clone>`). If `plan_base_commit` is **not** an ancestor of `origin/<target_branch>` (for example, stamped from an unmerged local checkpoint branch), refuse to branch from or open a PR off that contaminated base — rebase/re-create the worktree branch onto `origin/<target_branch>` or return `status: blocked` so unmerged off-target commits never enter the PR.
*   For each declared Touch-Path glob, run `git -C <main-clone> diff --name-only <plan_base_commit>..origin/<target_branch> -- <pathspec>` (falling back to local `HEAD` only when no `origin/<target_branch>` ref exists) using git pathspec rules — directory paths with a trailing `/` for directories.
*   If any Touch-Path file changed on `<target_branch>` since the plan was stamped, emit a `Plan Drift Check:` PR-body line listing the drifted paths and recommend a planner re-run.
*   Touch-Path drift itself is **Advisory WARN only** — never return `status: blocked` on drift alone (only an off-target `plan_base_commit` blocks).

---
