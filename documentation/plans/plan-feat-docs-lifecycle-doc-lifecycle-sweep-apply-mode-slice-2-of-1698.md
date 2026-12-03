---
type: plan
summary: "Slice 2 of the doc lifecycle sweep: --apply mode that rewrites forge-confirmed stale plans to archived with an outcome and updates the INDEX Status cell"
status: archived
outcome: implemented
review_trigger: "on issue-close #1730"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1730

Slice 2 of 3 of #1698 (apply mode of the doc lifecycle sweep; slice 1 report mode is merged, slice 3 is the phase-loop ledger step). Quick track: one contained writer module plus its CLI flag, no schema change.

## Objective

`scripts/doc-lifecycle-sweep.ts --repo-root <abs> --apply` rewrites, in place, only the docs that slice 1's report lists as `stale_current` AND whose single resolved issue the forge confirms closed. `status` becomes `archived`, `outcome` becomes `implemented` (closed as completed) or `not-planned` (closed as not planned). The matching INDEX Status cell is updated: single-cell edit for a foreign INDEX, whole-file regeneration (same renderer as `generate-doc-index.ts --write`) for blackhole's own. No file is moved or deleted. Default invocation (no `--apply`) stays byte-identical report mode.

Out (per issue): report logic, doc-health wiring, phase-loop step.

Pareto: Gain 5, Effort 5, Priority 30 (>= 30, passes the gate).

## Design decisions

1. **Forge confirmation seam, not an adapter-interface change.** `ForgeIssue` carries no close reason and the three backends differ (`state_reason` exists on GitHub REST only). Adding a method to `ForgeAdapter` for three backends is more than this slice needs (`V-KISS-01`). Instead `doc-lifecycle-apply.ts` takes an injected `ClosedIssuePager = (page: number, perPage: number) => ClosedIssueRow[]` where `ClosedIssueRow = { number, state_reason?: string | null, pull_request?: unknown }` (the REST row subset, a structural subset of `RestIssueRow`). The production pager wraps `runGhApiRestJson('GET', 'repos/<repo>/issues?state=closed&per_page=100&page=N')` (`scripts/lib/forge-adapter/cli.ts`, same endpoint family and `PAGE_SIZE = 100` as `listPaged` in `scripts/lib/forge-adapter/github-rest.ts:179`). Pagination loop lives in the apply module so the test can drive it with a fake pager (AC: boundary crossing). Non-GitHub forges: `--apply` exits 1 with a named reason (Gitea/GitLab expose no close reason; not guessed).
2. **Confirm before any write.** Phase A: sweep (offline), collect wanted issue numbers from `stale_current`, page the closed list until every wanted number is seen or a short page ends it (no forge call at all when nothing is wanted, so a second run is a pure no-op). Phase B: write. A forge error throws in phase A, so a failed run writes nothing.
3. **Confirmation rule.** `state_reason: completed` -> `implemented`; `not_planned` -> `not-planned`; anything else (open, absent from the closed list, `null`, `reopened`) -> not confirmed, doc untouched, listed under `unconfirmed` with a reason.
4. **Eligibility.** Only `stale_current` entries (exactly one resolved issue; ambiguous docs never enter that list, so a doc resolving to two issues is untouched by construction). When the report's `apply_limit` is `issue_key_and_strict_trigger`, entries with `source: 'h1'` are skipped and reported (`h1_over_ambiguity_limit`). `non_enum` and `archived_open` entries are never rewritten here.
5. **INDEX write order = crash-safe convergence.** Foreign INDEX: edit the doc's Status cell first, then the doc (a rerun after a crash still sees the doc stale and re-applies; the cell edit is idempotent). Blackhole-own INDEX (`isRegenerableRootIndex`): regenerate once after all doc writes with `renderRootIndexFile(existing, docsDir)`, written only when at least one doc was applied and the content differs. Absent INDEX: untouched, never created. `generate-doc-index.ts` is hard-wired to blackhole's own `root`, so the apply calls its renderer function directly; same output as `--write`.
6. **Writes** are atomic per file (`<file>.tmp` extension-suffixed, then `renameSync`), line-level frontmatter edit through the existing `rewrite` in `doc-status-vocabulary.ts`, never a reserialize.

## Touch-Paths
- `scripts/lib/doc-lifecycle-apply.ts` (new: `confirmClosedIssues`, `applyLifecycle`, production pager factory)
- `scripts/lib/doc-lifecycle-apply.test.ts` (new)
- `scripts/doc-lifecycle-sweep.ts` (add `--apply`, `--repo` flags; known keys `repo-root`, `queue`, `apply`, `repo`)
- `scripts/doc-lifecycle-sweep.test.ts` (extend: apply flag usage, report-mode output unchanged)
- `scripts/lib/doc-status-vocabulary.ts` (`TERMINAL_OUTCOMES` gains `'not-planned'`; export `archiveDocInContent(content, outcome)`; `archivePlanInContent` delegates with `'implemented'`)
- `scripts/lib/doc-status-vocabulary.test.ts` (extend)
- `scripts/lib/doc-index-generate.ts` (add `setIndexStatusCell(content, relPath, status)` single-cell edit helper)
- `scripts/lib/doc-index-generate.test.ts` (extend)
- `src/references/doc-governance.md` (§ Status Vocabulary and Transitions: `outcome` tokens `implemented`/`not-planned`; transition table row for the sweep's apply mode; one sentence in § Doc-Tree Health Signal pointing at `--apply`)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerated with `bun run build`, never hand-edited)

Owner-gated paths: none. `contributor-contract.json` does not exist on `origin/main`, and no Touch-Path above is a protected or owner-gated file.

## Documentation Impact
`src/references/doc-governance.md` only (status vocabulary, transition ownership row, apply pointer). No new file under `documentation/` beyond the carried plan; search-before-write done: the slice-1 plan `plan-docs-lifecycle-doc-lifecycle-sweep-for-foreign-written-and-existing-docs-slice-2.md` already holds the split plan and is not duplicated.

## Codebase Conventions
- Pure lib + thin CLI: logic in `scripts/lib/*.ts`, `import.meta.main` main in `scripts/*.ts`; flags via `parseFlags`/`requireFlag`/`unknownFlagKeys` (`scripts/lib/argv-flags.ts`, `V-ARGV-01`); boolean flag `--apply` binds as `true` (parseFlags), usage exit 2 (existing `scripts/doc-lifecycle-sweep.ts` shape).
- Reuse, do not reimplement (`V-INT-02`): `sweepDocLifecycle` and its `DocLifecycleSweepReport` (`scripts/lib/doc-lifecycle-sweep.ts`), `rewrite`/`normalizeStatusInContent` line-level frontmatter edit and `STATUS_ALIASES` (`doc-status-vocabulary.ts`), `isRegenerableRootIndex`/`renderRootIndexFile` (`doc-index-generate.ts`), `findTableBlock`/`splitUnescapedPipes` (`check-common.ts`, exported), `runGhApiRestJson` (`forge-adapter/cli.ts`), `readJsonFile` (`scripts/lib/fs.ts`) for `.blackhole/config.json` `repo`/`forge`.
- Data-structure orientation (issue #917): `stale_current` is `StaleCurrentEntry[]` with `path` relative to `documentation/` and `issue` a number (`scripts/lib/doc-lifecycle-sweep.ts:17`, pushed at `:189`; production consumer today is `lifecycle_debt` in the same file). The closed-issue list is keyed by issue `number`; build `Map<number, state_reason>` and look up with `.get(entry.issue)` (the map's key is the issue number, its value the close reason). Pull requests share the issues endpoint and are dropped on `pull_request` presence, as `listIssues` does (`github-rest.ts:179`).
- Tests colocated `*.test.ts`; fixtures built in `makeTempDir` (`scripts/lib/fs.ts`) as in `scripts/doc-lifecycle-sweep.test.ts`.
- Comments: one canonical rationale per concept, no issue numbers in comments (`V-DOC-05/06`).

## Task Steps

NO LOCAL TESTS (owner rule): write each failing test first, then the code, but run nothing; CI on the pushed head is the only verifier. Run `bun run build` once at the end (generation only, a `src/` file changed).

1. **Vocabulary.** Tests in `doc-status-vocabulary.test.ts` first. Add `'not-planned'` to `TERMINAL_OUTCOMES`; add exported `archiveDocInContent(content, outcome)` (rewrite to `archived` + outcome, keeps an existing `outcome:`, `template` exempt); `archivePlanInContent` calls it with `'implemented'`.
   - **AC**: test asserts `archiveDocInContent(doc, 'not-planned')` yields `status: archived` and `outcome: not-planned` with every other byte of the doc unchanged; an existing `outcome: final` line is kept; a `status: template` doc and a doc with no `status:` line are returned byte-identical; `archivePlanInContent` outputs are identical to before for the existing cases.
2. **Index cell helper.** Tests in `doc-index-generate.test.ts` first. `setIndexStatusCell(content, relPath, status)` returns `{ content, changed }`: locate table via `findTableBlock`, columns by header name (`path`, else column 0; `status`, case-insensitive), match row path after stripping a markdown link wrapper and a leading `./` or `documentation/`, replace only the Status cell text keeping its padding; no matching row or no `status` column -> unchanged.
   - **AC**: for a foreign table (extra column, reordered columns, link-style path cells), the diff before/after is exactly one line and, within it, exactly one cell; a path not in the table, or a header without a status column, returns `changed: false` and identical content; an already-`archived` cell returns `changed: false`.
3. **Apply module.** Tests in `doc-lifecycle-apply.test.ts` first (fixture tree + `queue.json` + fake pager). Implement `confirmClosedIssues(pager, wanted, perPage)` and `applyLifecycle(repoRoot, opts)` per Design decisions 2 to 6.
   - **AC**: (a) fixture with confirmed completed, confirmed not-planned, open-on-forge, and absent-from-forge docs: only the first two are rewritten (`outcome: implemented`, `outcome: not-planned`), the others are byte-identical and listed in `unconfirmed`; (b) a doc whose `issue:` key and `# Plan - Issue #N` H1 name different issues is byte-identical after apply; (c) fake pager with `perPage = 2` serving 5 closed issues, wanted numbers on pages 1 and 3, asserts pages 1, 2, 3 were requested (crosses boundaries) and paging stops after a short page; (d) when the fixture's ambiguous ratio exceeds 10% (`apply_limit: issue_key_and_strict_trigger`), an H1-sourced stale doc is left untouched and reported `h1_over_ambiguity_limit` while an `issue:`-key doc is applied; (e) a second `applyLifecycle` run over the result returns empty `applied`, writes no file (mtime/content equal) and calls the pager zero times; (f) file list of the fixture tree (paths) is identical before and after, no `.tmp` residue; (g) pager that throws leaves every file byte-identical.
4. **INDEX integration in apply.** Same test file. Foreign INDEX gets `setIndexStatusCell` per applied doc (before the doc write); a root INDEX that satisfies `isRegenerableRootIndex` is regenerated once via `renderRootIndexFile`; absent INDEX is not created.
   - **AC**: foreign fixture: INDEX diff is one cell per applied doc and nothing else; blackhole-schema fixture: resulting INDEX equals `renderRootIndexFile(existing, docsDir)` of the post-apply tree; no INDEX file appears when none existed; an unapplied run (nothing confirmed) leaves the INDEX byte-identical.
5. **CLI.** Extend `scripts/doc-lifecycle-sweep.ts` and its test first. `--apply` (boolean) runs the apply; `--repo <owner/name>` overrides `.blackhole/config.json` `repo`; without `--apply` stdout stays exactly `JSON.stringify(report)`; with it, stdout is `JSON.stringify({ ...report, apply: { applied, unconfirmed, skipped, index } })`. Missing repo, non-GitHub forge (from config `forge`), or forge error -> exit 1 with a stderr reason, no writes; bad flags -> exit 2.
   - **AC**: CLI test (apply with a missing repo and no config exits 1 and the fixture tree is byte-identical; `--apply` with an unknown extra flag exits 2); the report-mode CLI test from slice 1 passes unmodified (stdout byte-identical).
6. **Docs.** Edit `src/references/doc-governance.md` (status vocabulary adds `not-planned`; transition table row "stale `current` plan whose issue is forge-confirmed closed -> `archived` + outcome, file left in place | `doc-lifecycle-sweep.ts --apply`"; one sentence under the `lifecycle_debt` paragraph). No restated thresholds (`V-DRY-01`).
   - **AC**: `grep -c "not-planned" src/references/doc-governance.md` is at least 1; the 10% figure is not restated (cites `apply_limit`); `bun run build` leaves a diff limited to generated mirrors of that file plus the mirrored `scripts/` copies under `plugins/`.
7. **Regenerate and push.** `bun run build` (src changed, generation not a test), commit, push, read CI on the pushed head (`gh pr checks <pr> -R CorentinLumineau/blackhole`).
   - **AC**: CI run on the pushed head is green; job name and status quoted in `worker_json`; PR body carries `Closes #1730` and a `## Proof` section (`executed: <command> -> <result>` is the CI run, no local test claim).

## Critical Files
- `scripts/lib/doc-lifecycle-sweep.ts`
- `scripts/lib/doc-status-vocabulary.ts`
- `scripts/lib/doc-index-generate.ts`
- `scripts/lib/forge-adapter/github-rest.ts`

## Execution Strategy & Stop Conditions
- If the forge list for a repo cannot expose `state_reason` (non-GitHub), then stop `--apply` with exit 1 and write nothing; do not infer the outcome from a PR.
- If any foreign-INDEX fixture diff touches more than one cell per applied doc, then halt and fix the helper before wiring it; never fall back to regenerating a foreign INDEX.
- If a generated-tree diff after `bun run build` touches files other than mirrors of the Touch-Paths, then stop and re-check `scripts/lib/build/targets.ts`; do not hand-edit dist trees.
- If CI fails on a check outside the Touch-Paths, then diagnose from the job log (`gh run view <id> --log-failed`) and file an issue if unrelated; do not widen scope.

## Threat escalation check
`route.security_review_required: false`; inert. No auth, no user data, no endpoint. The forge call is an authenticated read through the existing `gh` wrapper; no secret is read or printed.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (additive CLI stdout field `apply` only under `--apply`; report-mode output unchanged) |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `touch_paths_ssot_gap` | PASS (build mirrors covered by the dist-trees phrase) |
