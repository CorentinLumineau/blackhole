## Plan Drift Check (conditional)

When the plan frontmatter carries `plan_base_commit`, before opening the PR:

*   Read `plan_base_commit` from frontmatter and `target_branch` from config (default `main`).
*   **Off-target base (BLOCK)**: after `fetch origin <target_branch>`, verify `git -C <main-clone> merge-base --is-ancestor <plan_base_commit> origin/<target_branch>`; if false, rebase onto `origin/<target_branch>` or return `status: blocked`.
*   Diff each Touch-Path via `git -C <main-clone> diff --name-only <plan_base_commit>..origin/<target_branch> -- <pathspec>` (trailing `/` for dirs).
*   If any drifted, emit `Plan Drift Check:` in the PR body (**Advisory WARN only** — never block on drift alone).

---
