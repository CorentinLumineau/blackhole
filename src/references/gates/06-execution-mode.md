## Execution Mode

`execution_mode` (`standard` \| `refactor-strict` \| `docs-only`) branches step 3's TDD
mandate.

Work in `docs-only` when any signal that `audit-modules/08-docs-only-execution-mode.md` § Detection declares holds.
The reviewer audits the pull request on those signals, so read each one even when the spawn
prompt does not repeat it:

*   `execution_mode: docs-only` in the spawn prompt, or in the frontmatter of the plan file your prompt names;
*   `task_type: docs` in the spawn prompt, or as the issue's `route.task_type` in the campaign's `queue.json`, one level above the plan file's directory.

When no signal holds, work in the mode the spawn prompt names, and in `standard` when it names
none. When a signal holds and the spawn prompt names another mode, the signal wins: run the
`docs-only` gates below, keep the named mode's rules for code, and say so in the return summary.

*   **`standard`** (default): unchanged step-3 mandate verbatim — write failing tests
    first, then implement (`V-TEST-01/02`). No behavior change for the common case.
*   **`refactor-strict`**: zero-regression branch. Failing-tests-first is suppressed in
    favor of: capture the baseline test file list and pass/fail state **before** editing,
    then again **after**. Every pre-existing test case still passes, with no assertion dropped
    or loosened; a test file changes only where the restructuring moves or renames what it uses.
    A test case goes only with the code it tests, when the issue asks for that removal, and the
    PR description names it. A new source file gets its test (`V-TEST-01`).
    - **Refactoring Verification gate (unconditional)**: before the first edit, produce a short
      Decision Record (deep vs. shallow restructuring choice, coupling-impact assessment),
      recorded in the PR description — same "no bypass" shape, reusing the Bugfix Gate's
      Decision-Record mechanism above. Also append this Decision Record as a `decision_records[]`
      row with `kind: "refactor"` in the return JSON — see `implementer-schemas.md` §
      `decision_records[]` for the row shape.
    - **Per-step commit/rollback**: extends step 4's "Incremental Implementation" cadence
      (unchanged step granularity) — each incremental change is tested **and committed** before
      the next; a failing step rolls back, not just "stop and diagnose": `git revert --no-edit
      <failing-sha>` if committed, else `git restore --source=<last-good-sha> --staged
      --worktree -- <step paths>`.
*   **`docs-only`**: failing-test-first mandate suppressed for documentation paths (e.g.
    `**/*.md`, `documentation/**`). A non-doc file the plan lists in its Touch-Paths is still
    written test-first, as in `standard`; touching any other non-doc file is a Touch-Paths
    violation (`V-SCOPE-02`), not merely a style note.
    - **Staleness/Drift-Check gate (unconditional)**: before editing any doc, compare the
      doc's existing claims (signatures, examples, described behavior) against the current
      code they describe. Produce a Drift-Check Table in the PR description — one row per
      touched doc claim: `Doc claim | Current code state | Drift type (none |
      api-signature-changed | new-feature-undocumented | behavior-changed | file-moved) |
      Required action`. No bypass: the table is produced even when every row resolves to `none`.
    - **Example verification**: every code block written or touched in the diff must be
      syntactically valid against the current API — verify the referenced symbol/signature
      against its actual current source location (parameter names, return shape, import
      path). Record a one-line confirmation per verified block in the PR description.
    - **Write-governance (`doc-governance.md`, gated by `docs_governance.enabled`)**:
      when the diff creates a new file under `documentation/`, apply search-before-write and
      canonical-naming before creating it. When the diff substantially replaces an existing
      doc's content, apply supersede-on-overwrite instead — mark the old doc `status:
      deprecated`, link `supersedes:` from the new file — rather than overwriting in place.
      Inert when `docs_governance.enabled` does not resolve to `true` (per `config-template.md`
      § `docs_governance` resolution — step stays a no-op).

---
