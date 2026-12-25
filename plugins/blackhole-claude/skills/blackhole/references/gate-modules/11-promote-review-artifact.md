## Promote Review Artifact (ADR-021 D3, issue #445)

Invoked at **merge-readiness** (after LGTM and CI-green, before `gh pr merge`) — **not** at initial
PR open. The `reviewer` never authors this artifact (`reviewer.md` denies `Write`, `Edit` and
`Delete` — ADR-021 A2).

*   **Gate**: identical kill switch to § Carry Staged Artifacts — `docs_governance.enabled`
    must resolve `true`; otherwise skip entirely (zero
    `route: review` manifest entries, zero promotion spawn).
*   **Run** (plugin repo): `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/promote-review-artifact.ts --ledger <ledger> --issue <N>
    --pr <P> --branch <branch> --head <sha> --out-dir .blackhole/staged/<issue>/` —
    renderer SSOT: `scripts/lib/promote-review-artifact.ts` (ledger rows for `issue_ref`, final
    iteration selection, `recheck[]` resolution per plan).
    **Consumer worktree** (issue #687): the script lives in the vendored plugin — invoke with
    `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/promote-review-artifact.ts --ledger
    <consumer>/.blackhole/findings-ledger.json …` or `scripts/consumer-promote-review.sh` from the
    consumer repo (resolves `vendor/blackhole` or `BLACKHOLE_PLUGIN_ROOT`).
*   **Stage**: write CLI outputs under `.blackhole/staged/<issue>/` and append one manifest entry
    for `review.md` (`route: "review"`, `produced_by: "implementer"`, `sub_mode: null`,
    `target_kind: "new_file"`, `declared_at`: now in ISO 8601, `staged_path`, `target_path`) via `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stage-manifest.ts append --manifest <abs repo-root>/.blackhole/staged/<issue>/manifest.json --issue <N> --entry-json '<entry json>'` (atomic `.tmp` + rename, never a shell redirect; exit 1 means refused, fix and re-run; an entry containing an apostrophe goes in a file passed as `--entry-file <path>`). No `documentation/INDEX.md` `append_row` entry — the root index
    is regenerated at carry time (issue #832, ADR-031 Phase 2), so the CLI's `index-row.md` is
    not staged.
*   **Carry**: run the § Carry Staged Artifacts branches for the new entries; commit and push on the
    PR branch before merge proceeds (`phase-loop.md` § Merge protocol step 2.5). That push moves the
    head, so CI runs again before the merge (step 2.7).
*   **Verify (issue #806)**: merge-readiness never trusts the staged manifest for this — a
    manifest entry is written by the same party (`implementer`) the check exists to verify, so
    `check-review-artifact.ts` no longer reads it at all (`manifestHasReviewRoute` was removed
    outright). Before merge, run `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/check-review-artifact.ts
    --config <abs> --issue <N> --ledger <abs findings-ledger.json> --pr <P>
    --branch <branch> --head <sha> --repo-root <abs repo-root> --diff-file <abs paths.txt>` —
    `--cwd` MUST equal `--repo-root` (issue #798 — pins module resolution to the same tree the
    CLI operates on). Every path-shaped flag must be absolute, or the CLI exits `2` with its
    usage message. `--head` MUST be the SHA passed to `promote-review-artifact.ts` (the reviewed
    head), never the PR's post-promotion head: `review.md` embeds that SHA, and the promotion
    commit itself moves the branch head, so the current head always mismatches. It re-renders the expected review
    markdown from the live findings ledger (`renderReviewMarkdown`) and diffs it against the
    committed file (`merge-gate.md` §5), not merely checking the file exists.
*   **PR-body record**: `Promoted Review Artifact: <target_path> (from ledger issue #N)`.
*   **CI presence check**: the blackhole repository's own `scripts/pr-lint.sh` looks for a review document for any issue a PR links,
    also on a merge path that never runs the campaign gate. A PR carrying `review:pending` (the lane claim puts it on every lane PR
    when it opens, with `GITHUB_TOKEN`: no `labeled` run follows, so the run for `opened` only warns) is only warned: it waits for its review, and the document is promoted after that review and a green CI, so a
    failing check would hold back the push that adds it. Any other PR without the document is warned until `REVIEW_TRACE_FAIL_FROM`
    (2026-12-30) and fails from then on. A PR merged without one says why in its body: `Review: skipped, <reason>`.
*   **Release the label last**: once the push that carries the document has landed, take `review:pending` off the PR
    (`gh api -X DELETE repos/<owner/name>/issues/<P>/labels/review:pending`; a PR without the label needs nothing). Never before: the
    check of the head without the document would fail, and CI must be green on the head the promotion push produces (step 2.7).
    Under `merge_mode: leave-open`, or when no document is promoted (`docs_governance.enabled` is not `true`), the label stays until
    the PR says `Review: skipped, <reason>` in its body.

### Adopted-entry carry (`adopted.stage: carry`, ADR-084)

When invoked by the `promote-artifact` drain step for an adopted entry at `adopted.stage: carry`,
carry the staged retroactive plan onto the adopted PR branch (review-artifact promotion above is
unchanged and does not run here; same `docs_governance.enabled` kill switch applies):

1.  Check out the remote branch tip in a detached worktree where no hook of that branch runs:
    `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/review-worktree.ts --repo <abs repo-root> --commit origin/<head_ref> --path <abs scratch>/wt-<N>`.
2.  Re-read `gh pr view <P> --json state,headRefName,headRefOid`, and abort unless `state` is
    `OPEN`, `headRefName` equals `adopted.head_ref`, and `headRefOid` equals the checked-out
    `HEAD` SHA.
3.  Run `scripts/carry-staged-artifacts.ts` against `<scratch>/wt-<N>`, then commit the carried
    artifact(s) and regenerated `documentation/INDEX.md`.
4.  Push with `git push origin HEAD:refs/heads/<head_ref>` only — never pass a force flag; a
    non-fast-forward rejection aborts.
<!-- GENERATED by scripts/build.ts from src/references/gate-modules/11-promote-review-artifact.md — do not hand-edit -->
