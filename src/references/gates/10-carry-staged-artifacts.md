## Carry Staged Artifacts (unconditional, ADR-021 D2)

Referenced from step 6 "Verify & Open PR" above (same reference-not-restate pattern as the
Companion-doc sync bullet). Promotes artifacts staged at thinking time
(`planner`/`investigator`, `blackhole-state.md` § Staging, ADR-021 D1) into their
`documentation/` targets, committed inside this issue's own PR. The manifest shape guard,
`target_kind` dispatch, 9-row frontmatter rewrite mapping, and `append_row` dedup for both
discriminator shapes are mechanized by `scripts/carry-staged-artifacts.ts` (issue #715, R-10) —
this section states only what the script does not decide.

*   **Gate**: `docs_governance.enabled` resolves
    `true` per `config-template.md` § `docs_governance.enabled` (the SSOT for the absent-block
    default); otherwise this entire section is inert. The script enforces this itself: it reads
    `<staging-root>/.blackhole/config.json` (override with `--config <path>`), prints `[]` and
    writes nothing when the gate is inert.
*   **Search-before-write** (investigator `new_file` entries only — the one live-repo judgment
    the script cannot make): before the script writes a rewritten doc to `target_path`, check
    whether an existing doc at the target directory already covers the same concern; if so,
    update it in place (bump `last_updated`, preserve its original `created`) instead of letting
    the script create a duplicate.
*   **Invoke**: `bun run --cwd <this worktree's absolute path> scripts/carry-staged-artifacts.ts
    --manifest {repo_root}/.blackhole/staged/<issue>/manifest.json --repo-root <this worktree's
    absolute path> --staging-root {repo_root}` (optional `--config <path>`; `--package-root <plan package_root>` when the plan sets one, which also admits that package's `documentation/**` and `ARCHITECTURE.md`) — `--cwd` MUST equal `--repo-root` (pins module
    resolution to the worktree, issue #798). `{repo_root}` is the main-clone path used for the plan
    file (§ "Plan artifact paths (worktree rule)"); `staged_path` entries live only there
    (`blackhole-state.md` § Staging), so `--staging-root` points there while `--repo-root` and
    `--cwd` stay the worktree (issue #760).
    Prints the carried target paths as JSON. Absent manifest ⇒ `[]`, exit 0 (nothing was staged
    for this issue). A manifest that **exists but is zero-byte or fails to parse as JSON** exits
    1 — distinct from absent (issue #558): a staging write failed, so treating it as "nothing staged"
    would silently drop artifacts. On exit 1,
    stop: log a `new_findings[]` row (`kind: bug`) citing the manifest path, return
    `status: blocked`, and do not open the PR as carried — never skip the carry and continue
    (the script itself never writes to the ledger; the sole manifest writer is
    `scripts/stage-manifest.ts`). A malformed individual entry
    (missing field, out-of-enum `target_kind`) is reported on stderr and skipped without failing
    the run; log each such line as its own `new_findings[]` row (`kind: bug`). A declared
    `staged_path` missing under `--staging-root` also exits 1 — the message names both roots and
    the entry index, never a bare ENOENT; log it the same way as the zero-byte case above. A staged `decisions-index-row.md` must match the target index
    header's column count (blackhole header) or one of its two recognised row shapes (ADR-style
    header), or the carry refuses it and exits 1 too; every entry is checked before any file is written,
    so a refusal leaves the worktree untouched (issue #1478) — fix the fragment and re-run.
*   **Existing `new_file` targets**: rewritten when `route: review` (a fresh ledger render) or
    unchanged since merge-base(base ref, HEAD). Preserved, with a stderr `preserved entries[<i>]`
    line, when this PR added or changed it or ownership cannot be determined. Not a bug finding:
    keep its `Carried Artifact:` line if it is in the PR diff and merge newer staged content by
    hand. `--base-ref <ref>` (default `origin/<target_branch>`, else `main`): a stacked PR passes
    the parent branch; fix it when `ownership unknown` hits a target outside the PR diff.
*   **Status handling** (`doc-governance.md` § Status Vocabulary and Transitions): a verbatim `new_file` has an aliased `status` collapsed to the enum, and a `route: plan` entry lands `status: archived` plus `outcome: implemented`, in place, because the plan's issue closes in this PR.
*   **What the script dispatches** (not restated here): `new_file` entries copy verbatim except an
    investigator analyze/investigate note, which gets the 9-row frontmatter rewrite (working-note
    schema → `doc-governance.md` lifecycle schema). `append_row` entries dedup idempotently: for
    `documentation/decisions/INDEX.md` the header picks the key — blackhole header
    (`path | summary | ...`) on the row's `path` column value (`appendIndexRowIfAbsent`), ADR-style
    header (first column `ADR`) on the `ADR-\d+` token (`appendAdrIndexRowIfAbsent`), both sorted
    byte-order, never `localeCompare` (`doc-governance.md` § INDEX.md Maintenance); when
    `target_path === "ARCHITECTURE.md"` (`## Active Constraints`, a bullet list) on the
    citation suffix, the trailing `(ADR-{NNN})` or `(analyze: issue #N)` that `planner.md` step 4's
    near-duplicate check already uses (`V-INT-02`). An `append_row` for `documentation/INDEX.md` is
    skipped as retired (regenerated, issue #832). `target_path` is allowlisted (`documentation/**`,
    root `ARCHITECTURE.md`; issue #784), and a write-step failure skips that one entry with a
    reason, never the rest of the manifest.
*   **Commit**: carried files land in the same PR (same commit as the code change, or a
    dedicated `docs: promote staged artifacts for issue #N` commit within the same PR) — never
    a separate PR, never an orchestrator write.
*   **Check that nothing was left behind** (`V-AUTO-03`), after the last commit and before every
    hand-back of an issue that has a route. Run each line as its own command; `<base>` is the ref the
    PR targets, as for `--base-ref`:
    ```bash
    mkdir -p "{repo_root}/.blackhole/.tmp"
    git -C "<this worktree>" diff --name-only <base>...HEAD > "{repo_root}/.blackhole/.tmp/changed-<N>.txt"
    bun run scripts/route-artifacts.ts --issue <N> --campaign-dir "{repo_root}/.blackhole" --phase pr --diff-file "{repo_root}/.blackhole/.tmp/changed-<N>.txt"
    ```
    A consumer repo pins `--cwd <plugin root>` on the last command. Exit 1 prints its reasons: do what each
    one says, carry again, commit and repeat the check. A target named as missing is carried all the same
    when `<base>` already holds the staged text below the frontmatter, or when search-before-write updated another document
    for it: name both in the PR body and go on. With any other reason left, return `status: blocked` with
    the output, never a hand-back. Exit 2 is a wrong call: correct it. `append_row` targets are not checked
    here; the reviewer's audit covers them.
*   **PR-body record** (mirrors the Reuse Check Gate pattern — falsifiable, produced even on
    the negative case): one line per carried artifact, `Carried Artifact: <target_path>
    (<target_kind>, from <route>)`, or `Carried Artifacts: none (no manifest for this issue)`
    when nothing was staged. No new `implementer-schemas.md` return field — the PR-body record is
    the falsifiable evidence.
*   **Do not delete** `.blackhole/staged/<issue>/` after carrying — it remains as campaign
    state so the reviewer audit (`reviewer.md` § Staged Artifact Carry Audit, `V-AUTO-02`) has stable data to diff
    against, and so a resumed session after interruption can re-derive what was already carried
    via the script's idempotent dedup.
*   **Declared-ADR-supersession stamping** (`V-ADR-06` leg 1, independent of the manifest.json
    branch above — `supersedes_adr` is read directly from the plan's own frontmatter, already
    available via `<PLAN_CONTEXT>`, never staged). When the plan's `supersedes_adr` is
    non-empty, before opening the PR: for each named `ADR-NNN`, append one dated bullet to that
    ADR's `## Post-acceptance amendments` section (create the section at file end if absent),
    citing this issue number and a one-sentence reason drawn from the plan's Objective; then
    update that ADR's `documentation/decisions/INDEX.md` summary cell with a short "amended —
    see § Post-acceptance amendments" clause. **Idempotency**: skip an ADR whose amendments
    section already cites this issue number — re-spawn safe, same discriminator shape as the
    `append_row` guard above.
