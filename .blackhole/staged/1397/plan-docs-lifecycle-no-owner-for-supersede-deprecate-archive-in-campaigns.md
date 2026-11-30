---
type: plan
summary: "Plan giving the deprecated-to-archived step an owner: a native doc-curate script, a fourth docs hunt heuristic for deprecated docs past the window, and the implementer-task procedure in doc-governance; blocked by #1396"
status: current
review_trigger: "on issue-close #1397"
created: 2026-11-29
last_updated: 2026-11-29
---

# Plan - Issue #1397

## Objective
Give the deprecated-to-archived step an owner in campaigns. Today `doc-governance.md` § Supersede-on-Overwrite calls the move "a deliberate curate step" and names no actor; `V-DOCHEALTH-03` only prints deprecated-past-window as an advisory string (blackhole's own tree only) and `hunt/docs.md` never looks at aging. Decision (issue body, no owner comment exists): (1) one deterministic native curate script that plans and applies the archival, (2) a fourth `docs` hunt heuristic that finds deprecated docs past the window in a consumer tree and files them through the normal V-PARETO-02 path, (3) the filed issue becomes an ordinary implementer task whose procedure is stated in `doc-governance.md`, with mercure `/x-docs curate --apply` as an optional delegate when installed. Out of scope: the proposal's "search-before-write replacement" hunt check (that is #1392's matcher territory, not archival), moving `decisions/**` ADRs (separate status enum, never archived), rewriting prose markdown links.

## Touch-Paths
- `scripts/lib/doc-curate.ts` (new: pure planning/rewrite functions)
- `scripts/doc-curate.ts` (new: CLI, `--repo-root`, dry-run default, `--apply`)
- `scripts/lib/doc-curate.test.ts`, `scripts/doc-curate.test.ts` (new)
- `scripts/checks/doc-health.check.ts` (only: import-site reuse; export `findStaleDeprecatedDocs` already exported, so edit only if a shared type is needed; otherwise untouched)
- `src/references/hunt/docs.md` (heuristic 4, calibration row, banding row, heuristic 2 archived-target clause)
- `src/references/doc-governance.md` (§ Supersede-on-Overwrite: name the owner and the two execution paths)
- `src/references/gates/06-execution-mode.md` (write-governance bullet: curate-task procedure, one sentence plus pointer)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`; no hand edits)

Sequencing dependency: **blocked by #1396** (the `_archive/` terminus and `isArchivedDocPath` in `scripts/lib/doc-index-generate.ts`; not on origin/main at base, `isExcludedPath` still names only `milestones/_archived/`). Task 1 imports that predicate. If #1396 is not merged when this is implemented, return blocked naming it; do not duplicate the predicate (V-DRY-01). `src/references/artifact-contract.md` and the archive sentence in `doc-governance.md` ~line 91 are #1396's edits; this plan edits only the owner sentence adjacent to them, so rebase onto #1396 and re-read that paragraph before editing (parallel-edit rule).

No owner-gated paths: this repo has no `contributor-contract.json`; no workflow, secret, deploy or gate-code path is touched.

## Documentation Impact
`src/references/doc-governance.md`, `src/references/hunt/docs.md`, `src/references/gates/06-execution-mode.md` (above); generated copies follow from the build. Search-before-write considered: no new `documentation/` file is created by the implementation; the staged plan body is delivered by the carry step. `documentation/INDEX.md` is unaffected (generated; no new live doc).

## Critical Files
- `scripts/lib/doc-index-generate.ts`
- `scripts/checks/doc-health.check.ts`
- `src/references/hunt/docs.md`
- `src/references/doc-governance.md`
- `src/references/gates/06-execution-mode.md`
- `scripts/lib/build/facts.ts`

## Codebase Conventions
- Reuse, do not re-derive: the aging rule is `findStaleDeprecatedDocs` (`scripts/checks/doc-health.check.ts:138`) with `DOC_HEALTH_THRESHOLDS.deprecationWindowDays` (`scripts/lib/build/facts.ts:211`, 90). Never hardcode 90 (V-DRY-01, Numeric-fact SSOT).
- Frontmatter parse: `parseMdFrontmatter` / `parseFrontmatterFields` (`scripts/lib/build/content.ts:78,84`); tree walk: `walkMdFilesAbs` (`scripts/lib/check-common.ts`); INDEX regeneration: `renderRootIndexFile(existing, docsDir)` (`scripts/lib/doc-index-generate.ts:93`); archive predicate from #1396. Docs dir is a parameter, never `root` (the `doc-health.check.ts` `DOCS_DIR` is blackhole-pinned and unusable cross-repo, see `hunt/docs.md` intro).
- CLI shape: `parseFlags`/`requireFlag` (`scripts/lib/argv-flags.ts`), `--repo-root <abs>` existence check as in `scripts/doc-health-signal.ts:72-80`; invoked from consumers as `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/doc-curate.ts --repo-root <abs>` (same wording as `blackhole-state.md:360-362`).
- Dry-run is the default; `--apply` is explicit. Archival keeps frontmatter intact; the only edits are `status: archived`, `last_updated: <today>`, and the file move to `documentation/_archive/<original path under documentation/>`.
- Move mechanics: plain `fs.renameSync` plus mkdir; the CLI never calls git (the implementer's commit records the rename). Excluded from candidates: `decisions/**` (ADR enum), `INDEX.md`, anything already under an archive segment.
- Hunt: heuristics there are agent-driven and read-verified (`V-HUNT-01`); heuristic 4 consumes the script's dry-run JSON as its verification read. Severity within the hunter enum `LOW | MEDIUM | HIGH | BLOCK`; `V-DOCHEALTH-03` is WARN in `blackhole-vcodes.md:80`, so heuristic 4 uses LOW-MEDIUM, never BLOCK (contrast heuristics 1-2).
- Tests: single-file `bun test <file>`, fixture trees in `os.tmpdir()` as in `scripts/doc-health-signal.test.ts`.

## Database/API Schema Changes
None. New CLI output contract (JSON, stdout, `version: 1`), the only interface this plan adds:

```
{ "version": 1, "window_days": <number>, "candidates": [
  { "path": "<rel to documentation/>", "last_updated": "YYYY-MM-DD",
    "destination": "_archive/<path>", "supersedes_referrers": ["<rel path of doc whose supersedes: names this one>"] } ] }
```
Exit 0 with an empty `candidates` array when nothing is stale or the repo has no `documentation/`. `--apply` prints the same JSON plus `"applied": true`. Exit 1 on a usage error (missing/invalid `--repo-root`).

## Execution Strategy & Stop Conditions
- If `isArchivedDocPath` is absent from `scripts/lib/doc-index-generate.ts` at implement time, stop and return blocked naming #1396; do not add a local copy.
- If `--apply` on the fixture leaves the moved doc in the regenerated root INDEX (archive exclusion not honoured), abort and fix the exclusion dependency instead of filtering rows locally.
- If a candidate's `last_updated` is missing or unparseable, skip it and list it under `skipped`, never guess a date (mirrors `findStaleDeprecatedDocs` ignoring NaN).
- If rewriting a referrer's `supersedes:` would alter any other frontmatter key's bytes, revert that file and report it, then ship the rest.
- If memory is below the 2.5 GB floor before a test or build, wait 60 s and re-check, up to 30 min, then return blocked naming the floor.

## Task Breakdown
- [ ] **T1 Failing tests first**: write `scripts/lib/doc-curate.test.ts` covering (a) stale deprecated doc beyond the window yields a candidate with destination `_archive/<path>`, (b) a deprecated doc inside the window, a `current` doc, a `decisions/` doc, and an already-archived doc yield none, (c) a doc with `supersedes: old/path.md` where `old/path.md` is a candidate lists it in `supersedes_referrers` and the rewrite maps the value to `_archive/old/path.md`. — **AC**: `bun test scripts/lib/doc-curate.test.ts` fails with a missing-module/symbol error before T2 and passes after.
- [ ] **T2 Pure lib**: add `scripts/lib/doc-curate.ts` exporting `planArchival(docs, windowDays, now)` and `rewriteSupersedesRef(frontmatterText, from, to)`; candidate selection calls the existing `findStaleDeprecatedDocs`, window comes from `DOC_HEALTH_THRESHOLDS`, archive exclusion from `isArchivedDocPath`. — **AC**: `bun test scripts/lib/doc-curate.test.ts` passes; `grep -n "90" scripts/lib/doc-curate.ts` returns nothing; `grep -c "findStaleDeprecatedDocs" scripts/lib/doc-curate.ts` is at least 1.
- [ ] **T3 CLI tests then CLI**: write `scripts/doc-curate.test.ts` against a tmp fixture tree (dry-run leaves the tree byte-identical; `--apply` moves the file, sets `status: archived` and today's `last_updated`, rewrites the referrer's `supersedes:`, regenerates `documentation/INDEX.md` with no row for the moved path; a repo without `documentation/` exits 0 with empty candidates; missing `--repo-root` exits 1), then add `scripts/doc-curate.ts`. — **AC**: `bun test scripts/doc-curate.test.ts` fails before the CLI exists and passes after; running the CLI dry-run twice on the fixture prints identical JSON.
- [ ] **T4 Hunt heuristic 4**: in `src/references/hunt/docs.md` add heuristic 4 "Deprecated doc past the window, not archived" (hunter runs `doc-curate.ts --repo-root <abs>` dry-run and treats each candidate as `CONFIRMED` only after re-reading the doc's frontmatter), a per-directory banding row (`documentation/<folder>`), a `file`/`line` row (doc path, `1`), and a calibration row (gain 4-6, effort 2-3, severity LOW-MEDIUM, worked example scored per V-PARETO-02); amend heuristic 2 so a `supersedes:` target resolving under an archive segment with `status: archived` is not a finding; update the severity-reconciliation bullets to say heuristic 4 is never BLOCK. — **AC**: `grep -c "Deprecated doc past the window" src/references/hunt/docs.md` is 1; `bun run verify` exits 0 (quote output); the worked example's arithmetic equals Gain x (11 - Effort) and is at least 30.
- [ ] **T5 Name the owner**: in `src/references/doc-governance.md` § Supersede-on-Overwrite state that a filed `docs` finding from heuristic 4 is an ordinary implementer task, executed with mercure `/x-docs curate --apply` when that skill is installed, otherwise `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/doc-curate.ts --repo-root <abs> --apply`; keep "not an automatic delete" wording (no campaign step archives without a filed task). Add one sentence plus pointer in `src/references/gates/06-execution-mode.md` write-governance bullet. — **AC**: `grep -n "doc-curate.ts" src/references/doc-governance.md src/references/gates/06-execution-mode.md` matches in both files; `grep -n "automatic delete" src/references/doc-governance.md` still matches.
- [ ] **T6 Build and verify**: `bun run build` twice, then `bun run verify`; run only the two scoped test files, one at a time. — **AC**: second build leaves no `git status --short` diff beyond the first; `bun run verify` exits 0 with output quoted; no file outside Touch-Paths and generated trees modified.

No `facts.ts` value is bumped by this plan (no new V-code, no new check module, `EXPECTED_CHECK_COUNT` untouched); the implementer re-reads live counts if verify says otherwise.

## Sprint Contract
Per-task ACs above are the contract. Done = T1-T6 ACs met, `bun run verify` green, dry-run on blackhole's own `documentation/` prints valid JSON (expected empty candidates today).

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |

Pareto: Gain 5, Effort 4, Priority 5 x 7 = 35 (>= 30, proceeds). Rulings: R-001 (documentation-integration-floor) supports, no active ruling conflicts. Challenge noted: the strongest case against is "advisory V-DOCHEALTH-03 plus a manual `/x-docs curate` is enough"; rejected because it is blackhole-tree-only, has no consumer-tree reach, and names no owner, which is the issue's whole gap.
