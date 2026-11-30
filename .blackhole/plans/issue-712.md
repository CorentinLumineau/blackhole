---
issue: #712
plan_base_commit: f28dcee5
track: standard
task_type: feature
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #712

## Objective

Close the RC-E self-disclosure gap named in the v0.21.0 retrospective (`documentation/architecture/retrospective-blackhole.md` §§ Phase 2 RC-E, Phase 3 P8): PR #408 knowingly reversed ADR-007's R3′ decision ("no file split" for `orchestrator.md`) but recorded that reversal only in a gitignored plan file (`.blackhole/plans/issue-366.md`), never in ADR-007 itself or `documentation/decisions/INDEX.md`. This issue (1) records that specific reversal as a dated ADR-007 amendment, (2) gives future plans a declared field to make the *same* kind of reversal self-disclosing, (3) adds a two-legged machine check (`V-ADR-06`) that catches both a declared-but-unstamped reversal and an undeclared one written straight into tracked prose, and (4) gives the `docs` kaizen hunt kind a third band that catches the #408 shape specifically — an undisclosed reversal recorded only in a local, gitignored plan file.

Reserved code: `documentation/plans/plan-retrospective-v0.21.0-remediation.md`'s R-09 row explicitly pre-assigns **`V-ADR-06`** to this issue. Verified against the live table: `src/references/blackhole-vcodes.md` documents `V-ADR-01..03` only, but `scripts/checks/adr-status.check.ts` already *implements* `V-ADR-04` (`checkAdrSupersededLifecycle`) and `V-ADR-05` (`checkAdrNumbering`), undocumented in the table — a pre-existing, out-of-scope doc/code drift (see § Execution Strategy risk 2). `V-ADR-06` is genuinely the next free number by both the epic table's reservation and a live code scan.

## Touch-Paths

- `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md`
- `documentation/decisions/INDEX.md`
- `src/references/plan-template.md`
- `src/agents/implementer.md`
- `scripts/checks/adr-supersession.check.ts` (new)
- `scripts/verify.adr-supersession.test.ts` (new)
- `src/references/blackhole-vcodes.md`
- `src/references/hunt/docs.md`
- `scripts/lib/build/facts.ts` (`VCODE_TABLE_ROW_COUNT`; `EXPECTED_CHECK_COUNT` only if #704/R-01 has not merged by implement time — see § Execution Strategy risk 4)

## [If docs_governance.enabled] Documentation Impact

- `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` — new `## Post-acceptance amendments` section, one dated entry for R3′'s #408 reversal. Direct edit inside Touch-Paths; no new file, no search-before-write obligation.
- `documentation/decisions/INDEX.md` — ADR-007's row 11 summary cell gains a short "; R3′ amended — see § Post-acceptance amendments" clause. Direct edit inside Touch-Paths.
- No new `documentation/` file is created by this issue — the `docs_governance.md` canonical-naming/frontmatter obligations do not apply.

## [Standard Only] Critical Files

Pre-existing files this plan edits (verified present on disk at `plan_base_commit`, none created by this plan):

- `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` (167 lines; append after `## References`, line 161-166)
- `documentation/decisions/INDEX.md` (ADR-007 row is line 11)
- `src/references/plan-template.md` (170 lines; frontmatter block lines 6-13)
- `src/agents/implementer.md` (645 lines; `## Carry Staged Artifacts` section is lines 367-448, 82 LOC)
- `src/references/blackhole-vcodes.md` (107 lines; table rows end at line 103)
- `src/references/hunt/docs.md` (116 lines; `## Territory bands` at line 18, `## Scan heuristics` at line 30)
- `scripts/lib/build/facts.ts` (176 lines; `VCODE_TABLE_ROW_COUNT` line 31, `EXPECTED_CHECK_COUNT` line 153)

## [Standard Only] Codebase Conventions

| Touchpoint | Convention | Evidence |
|---|---|---|
| New verify-check module shape | Pure exported logic functions + one thin `checkX(): CheckResult` wrapper + a `runChecks(): CheckResult[]` domain entrypoint; `scripts/verify.ts` glob-discovers it — no registry edit | `scripts/checks/vocabulary.check.ts:156-168`, `scripts/checks/adr-status.check.ts` (both `V-VOCAB-01`/`V-ADR-0N` domains) |
| Multi-leg WARN-severity check aggregation | Both legs feed **one** `CheckResult` under the one V-code id, with per-leg messages joined `'; '` — never two rows for one code | `scripts/checks/vocabulary.check.ts:156-164` (`checkVocabulary`, 4 vocab specs → 1 result) |
| ADR/INDEX parsing | Reuse `parseIndexTableRows`/`parseIndexStatusMap` (`scripts/lib/check-common.ts`) and `extractSupersessionCitation` (`scripts/checks/adr-status.check.ts`) — never a second hand-rolled table/frontmatter parser (`V-INT-02`) |
| Tree walking | `walkMdFilesAbs`/`walkFilesAbs` (`scripts/lib/check-common.ts` / `scripts/lib/fs.ts`) — never a local recursive walker (ADR-007 R6) |
| Self-hosting-only existence gate | Absent `.blackhole/plans/` directory (a fresh, non-self-hosting checkout) degrades to a logged no-op, not a failure — same convention `doc-governance.md` § Doc-Tree Health Signal uses for `doc-health.check.ts` | `doc-governance.md` "Existence-gated" clause; `hunt/docs.md` § Scan heuristics "Absent-INDEX degradation" |
| Test fixtures | `scripts/lib/test-fixtures.ts`'s `withTempDir` helper for any filesystem-backed fixture case; pure functions get direct in-memory unit tests where no filesystem is needed | `scripts/lib/test-fixtures.ts`; `scripts/checks/adr-status.check.ts`'s pure `findInvalidAdrStatuses`/`findAdrIndexMismatches` etc. |

## [Standard Only] Database/API Schema Changes

- **New optional plan frontmatter key**: `supersedes_adr: [ADR-NNN, ...] | null` in `src/references/plan-template.md`'s Standard/Quick frontmatter block. Backward compatible — absent/`null` is today's behavior for every existing plan.
- **New V-code**: `V-ADR-06` (WARN) — `src/references/blackhole-vcodes.md` table row, `Primary enforcement site: scripts/checks/adr-supersession.check.ts`.
- **`scripts/lib/build/facts.ts` counters**: `VCODE_TABLE_ROW_COUNT` (line 31) increments by 1 (new `V-ADR-06` row) — re-derive the live baseline via the table parser at implement time, do not hand-copy this plan's research count (see § Execution Strategy risk 3). `EXPECTED_CHECK_COUNT` (line 153) increments by 1 **only if** `#704`/R-01 (which retires this constant) has not yet merged — check the constant's presence in `facts.ts` at implement time before touching it (§ Execution Strategy risk 4).

## [Standard Only] Execution Strategy & Stop Conditions

1. **Risk — `V-ADR-06` claimed by sibling issue #711 (R-08) first.** Both #711 and #712 are independent Wave-0 items that each mint a new `V-ADR-0N` check, and #711's own issue text says "use the next free `V-ADR-` number" without a fixed reservation. **Mitigation (concrete)**: before writing the check, re-scan `src/references/blackhole-vcodes.md` for the highest existing `V-ADR-NN` row. If `V-ADR-06` is still free, use it (matches the epic table's explicit reservation for R-09). If #711 has already landed and claimed `V-ADR-06`, use the next free number instead (`V-ADR-07`) and note the deviation from the epic table in the PR description's Reuse Check line, so the reader isn't confused by a mismatched code.
2. **Risk — `blackhole-vcodes.md` already undocuments `V-ADR-04`/`V-ADR-05`.** Discovered during this plan's research: `adr-status.check.ts` implements both, but the table never got the rows. **Mitigation**: out of this issue's scope (`V-SCOPE-01/02` — unrelated pre-existing drift, not part of R-09's AC). Do not fix it here. Log a `new_findings[]` entry (`kind: bug`, gain ~4, effort ~1) so the orchestrator can file a follow-up issue.
3. **Risk — hand-copied `VCODE_TABLE_ROW_COUNT` baseline drifts from the live count.** This plan's own research count (94 rows via a naive line scan) does not match the declared `89` — that gap is itself the pre-existing symptom this whole remediation wave exists to fix, and manually re-deriving it risks compounding the drift. **Mitigation**: at implement time, import and run the existing table parser (`parseVcodeTableRows`, `scripts/lib/check-common.ts`) against the live file to get the true current row count, then declare `count + 1`. If the current `bun run scripts/verify.ts` `V-GROUND-01`/row-count check is *already* failing before this PR's change, log a `new_findings[]` entry instead of silently correcting unrelated rows.
4. **Risk — `EXPECTED_CHECK_COUNT` bump conflicts with R-01's retirement of the constant.** R-01 (#704, same Wave 0) removes `EXPECTED_CHECK_COUNT` entirely; landing order is "any order" per the dependency graph. **Mitigation**: at implement time, `grep` `facts.ts` for `EXPECTED_CHECK_COUNT` before editing — present, bump it by 1 (one new check file, one new `CheckResult`); absent (R-01 already merged), skip this sub-task, no action needed.
5. **Risk — content-gate budget ceiling on `implementer.md`.** Verified headroom before adding content: file is 645/755 LOC (110 headroom), `## Carry Staged Artifacts` section is 82/371 LOC (289 headroom) — the ~10-15 line addition fits comfortably. **Mitigation**: re-run `scripts/checks/content-gates.check.ts`'s logic locally after the edit (via the project's own test command) to confirm no regression; never raise the budget itself (ground rule 4).
6. **Risk — leg 2's phrase regex false-positives on this PR's own new prose.** The new `blackhole-vcodes.md` V-ADR-06 row description and this plan file itself legitimately contain the trigger words ("supersedes", "reverses") near "ADR-007"/"ADR-\d+". **Mitigation**: leg 2 excludes `documentation/decisions/` (per the AC) and scans only `src/**/*.md` and `documentation/**/*.md` outside that folder — `blackhole-vcodes.md` lives under `src/references/`, so verify with a fixture built from the literal new row text as part of the leg-2 test suite before considering the check complete; if it false-positives on the new row itself, narrow the regex's word-boundary handling rather than excluding `src/references/blackhole-vcodes.md` by name (that would create a second, undocumented scan-exclusion list — `V-INT-03`).

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run the project's test suite first to verify all existing tests pass before modifying any codebase files. — **AC**: baseline suite run, pass/fail counts quoted in the completion evidence.
- [ ] **Write Failing Tests — `adr-supersession.check.ts`**: Author `scripts/verify.adr-supersession.test.ts` using `scripts/lib/test-fixtures.ts`'s `withTempDir` for filesystem-backed cases, covering: leg 1 (declared `supersedes_adr` with a matching amendment citing the issue → pass; without one → WARN naming the plan and ADR; absent `.blackhole/plans/` directory → logged no-op, not a failure); leg 2 (a tracked `.md` file containing a trigger phrase near `ADR-\d+` with a matching `## Post-acceptance amendments` section → pass; without one → WARN naming `file:line`; `documentation/decisions/` files excluded even when they contain the phrase) (`V-TEST-01/02`). — **AC**: new tests exist and fail for the expected reason (module does not exist yet) before implementation lands.
- [ ] **Implement `scripts/checks/adr-supersession.check.ts`**: Pure functions `extractSupersedesAdrDeclarations`, `hasPostAcceptanceAmendmentCitingIssue`, `findDeclaredSupersessionViolations` (leg 1); `extractPhraseScanCitations`, `hasPostAcceptanceAmendmentSection`, `findPhraseScanViolations` (leg 2, regex `/(supersedes|reverses|contrary to|do not amend).*ADR-\d+/i`, scoped to `src/**/*.md` + `documentation/**/*.md` excluding `documentation/decisions/`); one `checkAdrSupersession(): CheckResult` wrapper aggregating both legs under id `V-ADR-06` (joined `'; '` detail on any violation, matching `vocabulary.check.ts`'s `checkVocabulary` shape); `runChecks(): CheckResult[]` exporting `[checkAdrSupersession()]`. — **AC**: previously-failing tests now pass; `bun run scripts/verify.ts` picks up the new check via glob discovery with no registry edit.
- [ ] **ADR-007 — Post-acceptance amendments**: Append a `## Post-acceptance amendments` section after `## References` (end of file) with one dated entry recording R3′'s reversal by #408 — cites issue #408 and this issue (#712), states the reversal is accepted on condition the split-off files are budgeted (R-02/#705), and points at `retrospective-blackhole.md` § RC-E for the detection-gap context. — **AC**: `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` contains the new section citing `#408`; leg 1's test fixture built from this exact text passes.
- [ ] **`documentation/decisions/INDEX.md` — ADR-007 summary update**: Append a short clause to row 11's summary cell noting R3′ was amended, pointing at the new section. — **AC**: row 11 summary text includes the amendment clause; `V-ADR-02` (frontmatter/INDEX status agreement) remains unaffected (status stays `accepted` — this is a decision-table amendment, not a status change).
- [ ] **`plan-template.md` — `supersedes_adr` frontmatter key**: Add `supersedes_adr: [ADR-NNN, ...] | null` to the Standard/Quick frontmatter block (after the `ui_gate` line), with a one-line comment describing when to set it and what it triggers. — **AC**: the template's frontmatter block includes the new key; a plan omitting it remains valid (optional, defaults to absent/`null`).
- [ ] **`implementer.md` — declared-supersession stamping**: Add a new bullet inside `## Carry Staged Artifacts` (independent of the manifest.json branch, since `supersedes_adr` is read from the plan's own frontmatter already available via `<PLAN_CONTEXT>`, not staged): when `supersedes_adr` is non-empty, before opening the PR, append one dated bullet per named ADR to that ADR's `## Post-acceptance amendments` section (create the section at file end if absent), citing this issue number and a one-sentence reason from the plan's Objective, then update that ADR's `documentation/decisions/INDEX.md` summary cell. Idempotency: skip an ADR whose amendments section already cites this issue number (re-spawn safe, same discriminator shape as the existing `append_row` guard). — **AC**: `implementer.md` documents the trigger, the write target, the idempotency rule, and the INDEX update — matching leg 1's check expectations exactly (V-ADR-06 leg 1 is the acceptance test for this bullet's contract).
- [ ] **`hunt/docs.md` — third band, undisclosed local reversal**: Add a heuristic 3 under `## Scan heuristics` — bands by the existing generic `hunt_state.kinds.docs.bands_done` mechanism (reuse, no new field): scan local `.blackhole/plans/*.md` (gitignored, present only during a live campaign) for the same trigger phrases near `ADR-\d+`, and check whether `documentation/decisions/INDEX.md` shows a matching status/summary change for that ADR. `CONFIRMED` only after read-verifying both the plan file and the current INDEX row. `hunter.md` is not touched — this reuses the existing hunter mechanism verbatim (`hunt/docs.md`'s own § opening sentence). Add the calibration-table row and finding file/line convention row (the plan file itself, line 1) per the file's existing per-heuristic table shape. — **AC**: `hunt/docs.md` gains the third heuristic, its calibration row, and its file/line convention row; `hunter.md` diff is empty.
- [ ] **`blackhole-vcodes.md` — `V-ADR-06` row**: Add the table row (see § Execution Strategy risk 1 for the number itself) with rule text covering both legs and `Primary enforcement site: scripts/checks/adr-supersession.check.ts`. — **AC**: row present, formatted like the adjacent `V-ADR-0N` rows; `vcode-severity-sync.check.ts`/`vcode-citation.check.ts` (existing checks) pass against it.
- [ ] **`facts.ts` counters**: Bump `VCODE_TABLE_ROW_COUNT` per § Execution Strategy risk 3; conditionally bump `EXPECTED_CHECK_COUNT` per risk 4. — **AC**: `V-GROUND-01`/row-count checks pass; `bun run scripts/verify.ts` check count matches the declared constant (or the constant is correctly absent, per risk 4).
- [ ] **Verify Integrity**: Verify all tests and lints are clean (use the project's test and lint commands); confirm `bun run build` regenerates all mirrored trees for the touched `src/` files and commit source + regenerated output together (`V-BUILD-01`). — **AC**: full suite green, lint clean, build diff clean (regenerated output committed), both quoted in the completion evidence.

## Sprint Contract

One PR closes all four AC legs from issue #712 in a single reviewable diff — matches the epic's "one item = one reviewable PR" sizing (`size:s`) and this issue has no cross-file coupling that would force a split (each touch point is additive and independently testable). `supersedes_adr: null` in this plan's own frontmatter — this plan does not itself reverse any ADR decision, it only builds the mechanism that would detect one.

## [Standard Only] Quality Gate Results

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
