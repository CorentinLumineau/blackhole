---
issue: #498
plan_base_commit: ac80755
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #498

## Objective

Fix two hygiene defects deferred from the PR #494 review (issue #462):

1. `documentation/reference/check-utils-blast-radius.md` asserts a stale, hand-maintained
   `read()`-importer count and a stale total-consumer count. Both are wrong — and wrong by more
   than the issue text describes (see Evidence below).
2. `scripts/checks/doc-health.check.ts`'s `parseRootIndexRows` is a third inline pipe-table row
   parser. Determine, with evidence, whether it should be consolidated with an existing shared
   utility or left inline with a recorded decision (F-00036 precedent).

Both must land as measured facts, not re-derived guesses — a third hand-fixed number is the same
defect class as #558 (`jq empty`) and #562 (silent pattern miss), just in a different file.

## Evidence (measured on `plan_base_commit: ac80755`, live grep — not the doc, not the issue body)

**Three-way count disagreement on the `read()`-importer claim:**

| Source | Count |
|---|---|
| Doc prose (`check-utils-blast-radius.md:91`) | 13 |
| Doc's own table rows (count the `read` cells) | 14 |
| Live grep (`grep -lE "import \{ [^}]*\bread\b[^}]*\}" scripts/checks/*.check.ts`) | **18** |

The live count (18) is authoritative — it is the only one of the three actually measured against
source. The doc's table itself is stale, not just its count line: the table lists only 23
`*.check.ts` modules, but the repo now has **28**. Five modules import from `check-utils.ts` and
are entirely absent from the table:

| Missing module | Imports | Role |
|---|---|---|
| `claude-native-settings.check.ts` | `root`, `CheckResult` | `V-CLAUDESETTINGS-01` — Claude native settings checks |
| `gate-content-contract.check.ts` | `read`, `CheckResult` | `V-GATECONTENT-01` — R-003 Gate Content Contract checks |
| `plan-quality-gate.check.ts` | `root`, `read`, `CheckResult` | `V-PLANGATE-01/02/03` — Plan quality gate checks |
| `test-integrity.check.ts` | `read`, `CheckResult` | `V-TEST-10` — Test integrity checks |
| `worker-git-safety.check.ts` | `read`, `CheckResult` | `V-GITSAFE-01` — Worker git safety checks |

Of these 5, 4 import `read` (raising the true read-importer count from the table's 14 to 18) and
1 (`claude-native-settings.check.ts`) is `root`-only.

**A fourth, independently stale number** compounds the picture: `check-utils.ts:2`'s own header
comment says *"Dependency blast-radius (21 direct consumers)"* — a third value, also wrong,
maintained independently of the doc and already disagreeing with it before this plan even starts.
Corrected total: **28 `*.check.ts` domain modules + `verify.ts` (type-only) = 29 direct
consumers.**

**Conclusion for Defect 1**: this is not an off-by-one to patch — the table needs a full refresh
(5 new rows, corrected totals, corrected read-importer count), and the two independently
hand-maintained counts (`check-utils.ts` header comment, blast-radius doc) must be brought into
agreement so they stop drifting apart. Per the issue's own suggestion, the prose statement in the
"Change-impact summary" table row should stop asserting an independent number and instead point
at the table it is describing, so a future refresh cannot recreate the same drift by hand-editing
one without the other.

**Defect 2 — evidence on which parser actually duplicates which:**

Read all three implementations (`scripts/checks/doc-health.check.ts:73-84`
`parseRootIndexRows`, `scripts/checks/adr-status.check.ts:48-59` `parseIndexStatusMap`,
`scripts/checks/parity-matrix.check.ts:21-28` `splitRow`). The issue's own hypothesis — that
`parity-matrix.check.ts`'s `splitRow` is the "closer-shaped" overlooked candidate — does not hold
up against the code:

- `parseRootIndexRows` (doc-health) and `parseIndexStatusMap` (adr-status) are the **actual**
  near-duplicate: both operate on the identical 5-column `documentation/*/INDEX.md` schema
  (`path | summary | type | status | review_trigger`), both use the identical technique
  (`line.split('|').map(c => c.trim())` on the *whole* line, producing phantom leading/trailing
  empty cells, guarded by `cells.length < 6`, columns read from `cells[1..5]`). The literal
  duplicated block is 4 lines per site (the loop header + trim/startsWith + split + length-guard)
  — under `V-DRY-01`'s 10-line BLOCK threshold, `V-DRY-02` WARN territory at most.
- `splitRow` (parity-matrix) is a **different technique on a different schema**: it requires the
  line to both start *and* end with `|`, strips those outer pipes before splitting (so it
  produces *no* phantom empty cells — callers index from `cells[0]`, not `cells[1]`), and
  operates on a 7-column schema (`id | kind | mechanism | blackhole | status | priority |
  verified`). It is also embedded in a header-row-discovery / separator-row-validation /
  table-boundary-detection algorithm (`isHeaderRow`, `isSeparatorRow`, `parseMatrixTable`) that
  neither `doc-health` nor `adr-status` need — they filter by row content (`ADR-` prefix, or
  `path`/separator exclusion), never by scanning for a header row mid-document.

**Conclusion for Defect 2**: the real near-duplicate is `doc-health.check.ts` +
`adr-status.check.ts`, not `doc-health.check.ts` + `parity-matrix.check.ts`. This plan's granted
Touch-Paths cover only one of those two files (`doc-health.check.ts`) — `adr-status.check.ts` is
not in scope. Extracting a shared helper into `scripts/lib/check-common.ts` for a single in-scope
consumer (`doc-health.check.ts` alone) would itself be the `V-YAGNI-03` defect the issue warns
against (single-consumer abstraction). The correct in-scope action is: **leave the parser inline,
record the decision** (mirroring ledger finding `F-00036`'s disposition for `parseJsonObject`),
and flag the properly-scoped consolidation (both files together) as a fast-follow recommendation
rather than force it through a mismatched Touch-Path grant. See `[NEEDS CLARIFICATION]` below.

## Touch-Paths

- `scripts/checks/check-utils.ts` — fix the header comment's stale consumer count (corrects the
  routing contract's stated `scripts/lib/check-utils.ts` path typo; the file lives at
  `scripts/checks/check-utils.ts` — confirmed via `find scripts -iname "check-utils*"`, single
  hit).
- `scripts/checks/doc-health.check.ts` — add the Defect-2 decision-record comment above
  `parseRootIndexRows`; no functional change.
- `documentation/reference/check-utils-blast-radius.md` — full consumer-table refresh (see
  Evidence).
- `scripts/verify.doc-health.test.ts` — no new test needed (see Task Breakdown's TDD adaptation
  note); existing 13-case `parseRootIndexRows` suite is the regression guard and must stay green
  after the comment-only edit.

**Not in Touch-Paths, not modified**: `documentation/INDEX.md` (exclusive claim held by sibling
worker #481), `scripts/lib/build/facts.ts` (exclusive claim held by #558),
`scripts/checks/adr-status.check.ts` (would be required for a full Defect-2 consolidation — see
`[NEEDS CLARIFICATION]`).

## [docs_governance.enabled] Documentation Impact

`check-utils-blast-radius.md` is the sole target doc; this is an in-place update to an existing
canonical file (search-before-write is trivially satisfied — the doc already exists at its
canonical path, no new file is created). No other companion doc (`ARCHITECTURE.md`, `DESIGN.md`,
`documentation/decisions/INDEX.md`) is affected — this fix touches neither architecture decisions
nor design tokens, only a reference doc's own numeric accuracy.

## Critical Files

- `scripts/checks/check-utils.ts` — shared verify wire-format module, HIGH blast radius (29
  direct consumers per corrected count); the edit here is comment-only (no code change), but the
  file's own review sensitivity warrants listing it here in addition to Touch-Paths.

## Codebase Conventions

| Convention | Where established | Applied how |
|---|---|---|
| Decision-record comment style for "considered consolidating, chose not to" | `findings-ledger.json` `F-00036` (`parseJsonObject` vs `readJsonFile`) | New comment above `parseRootIndexRows` follows the same shape: name the candidate considered, state the concrete reason it doesn't fit, name what would justify revisiting |
| Issue/finding citations embedded in source comments | Established throughout `scripts/checks/*.check.ts` (e.g. `doc-health.check.ts:8` "Issue #462", `test-integrity.check.ts:1` "issue #518") | New comment cites issue #498 and `F-00036` by id, matching local idiom — this repo's own comment-discipline convention already diverges from the generic no-issue-numbers-in-comments guidance, and the new comment follows the established local pattern rather than introduce a third style |
| `rg "from ['\"].*check-utils" scripts --glob '!wt-*'` as the doc's own refresh command | `check-utils-blast-radius.md:104-106` "Maintenance" section | Re-run verbatim to produce the refreshed table below; no new tooling introduced |

## Database/API Schema Changes

None — no schema, no `CheckResult` shape change. Comment-only and documentation-only edits.

## [NEEDS CLARIFICATION: Defect 2's true near-duplicate pair falls partly outside this issue's Touch-Paths]

Evidence above shows the actual near-duplicate is `doc-health.check.ts` +
`adr-status.check.ts`, not `doc-health.check.ts` + `parity-matrix.check.ts` as the issue text
guessed. This plan's granted Touch-Paths authorize editing only `doc-health.check.ts` among the
three check files. Two resolutions were considered:

- **(Chosen, in-scope)** Leave `parseRootIndexRows` inline, record the decision in a comment, and
  recommend a fast-follow issue scoped to both `doc-health.check.ts` and `adr-status.check.ts`
  together (so any extraction has 2 real consumers from the start, not 1 — avoiding a
  freshly-created `V-YAGNI-03` single-consumer abstraction).
- **(Rejected)** Extend this plan's Touch-Paths to include `adr-status.check.ts` and consolidate
  now. Rejected because touch-path scope is a Phase-2 grant (`V-SCOPE-02`) this plan does not have
  authority to widen unilaterally — the orchestrator would need to re-grant it.

Proceeding with the Chosen option. If the orchestrator prefers the second option, `Task Breakdown`
Task 3 below would need `scripts/checks/adr-status.check.ts` added to Touch-Paths before
implementation starts.

## Execution Strategy & Stop Conditions

- If a live re-grep at implementation time (`rg "from ['\"].*check-utils" scripts --glob
  '!wt-*'`) returns a different module count than the 28 measured in this plan (e.g. a module
  landed or was removed between planning and implementation), **stop and re-measure** — do not
  carry this plan's numbers forward uncritically; that is exactly the defect being fixed.
- If `bun test` regresses below 1107 pass / 0 fail, or `bun run verify` regresses below 52/52,
  after the comment-only edits, **abort and revert** — this plan makes no functional change, so
  any regression indicates an unintended side effect (e.g. a syntax error in the added comment
  breaking module parsing).
- If coverage on `scripts/checks/doc-health.check.ts` or `scripts/checks/check-utils.ts` drops
  below the measured baseline below, **abort** — `V-TEST-09` treats this as BLOCK; a comment-only
  change should never move a coverage percentage.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Confirm the pre-change baseline is green. — **AC**: `bun run
  verify` reports `52/52 checks passed`; `bun test` reports `1107 pass / 0 fail`. Both already
  measured on `plan_base_commit: ac80755` via `with-test-lock` (see Verification Evidence below) —
  re-run once more immediately before starting the edit to catch drift since planning.

- [ ] **TDD adaptation note (no new production logic)**: This issue introduces no new logic —
  Defect 1 is a documentation-accuracy fix, Defect 2 is a decision-record comment with zero
  functional change to `parseRootIndexRows`. The standard "write failing tests first" step does
  not apply to a comment/prose-only change; the existing `scripts/verify.doc-health.test.ts`
  suite (13 cases already covering `parseRootIndexRows`, confirmed present at lines 91-182) is
  the regression guard. — **AC**: `scripts/verify.doc-health.test.ts` passes unchanged, byte-for-
  byte same assertions, before and after the comment addition (diff the test file: zero changes
  expected).

- [ ] **Refresh `check-utils-blast-radius.md`**: Re-run `rg "from ['\"].*check-utils" scripts
  --glob '!wt-*'` per the doc's own Maintenance section; add the 5 missing consumer rows
  (`claude-native-settings.check.ts`, `gate-content-contract.check.ts`,
  `plan-quality-gate.check.ts`, `test-integrity.check.ts`, `worker-git-safety.check.ts`) with
  their `Imports`/`Role` columns per the Evidence section's table; update the "Count:" line from
  `23 *.check.ts domain modules + verify.ts = 24` to `28 *.check.ts domain modules + verify.ts =
  29`; update the "Change-impact summary" table's `read()` row from the hardcoded `"13 modules
  importing read (see table)"` phrasing to a phrasing that does not assert an independent number
  — e.g. `"Modules importing read() — see the Imports column in the consumer table above"` — so
  the prose cannot re-diverge from the table by a future hand-edit of only one of the two. —
  **AC**: the doc's table has exactly 28 domain-module rows plus `verify.ts`; grep-counting rows
  whose `Imports` column contains `read` yields 18; the prose no longer states an independent
  numeric read-importer claim.

- [ ] **Fix `check-utils.ts`'s header comment**: Update line 2's `"Dependency blast-radius (21
  direct consumers)"` to the corrected `29` so the module's own self-description agrees with the
  refreshed doc it points to (closing the fourth stale-number source found during Evidence
  gathering). — **AC**: `scripts/checks/check-utils.ts:2` states `29 direct consumers`, matching
  `check-utils-blast-radius.md`'s refreshed "Count:" line exactly.

- [ ] **Record the Defect-2 decision in `doc-health.check.ts`**: Add a comment immediately above
  `parseRootIndexRows` (line 73) citing issue #498 and `F-00036`, stating: (a) the near-duplicate
  is with `adr-status.check.ts`'s `parseIndexStatusMap`, not `parity-matrix.check.ts`'s
  `splitRow` (different technique, different schema, table-boundary detection `doc-health`
  doesn't need); (b) consolidating is out of this issue's Touch-Paths (would require touching
  `adr-status.check.ts` too) and a single-consumer extraction here would itself be `V-YAGNI-03`;
  (c) a fast-follow issue scoped to both files together is the recommended path if this is
  revisited. No functional change to the function body. — **AC**: the comment exists, cites both
  `#498` and `F-00036`, and `parseRootIndexRows`'s exported behavior is byte-identical (existing
  13-case test suite passes unchanged).

- [ ] **Verify Integrity**: Full-suite verification through `with-test-lock` (mandatory —
  `check-utils.ts` fans out to all 28 domain check modules, so a scoped run cannot be the gate for
  a change to this file). — **AC**: `with-test-lock bun run verify` reports `52/52 checks
  passed`; `with-test-lock bun test --coverage --coverage-reporter=text` reports `1107 pass / 0
  fail` with `scripts/checks/check-utils.ts` and `scripts/checks/doc-health.check.ts` coverage at
  or above the measured baselines below.

## Sprint Contract

Every task above carries a machine-verifiable AC; no task's completion is judged by prose
impression. Definition of done for the issue as a whole: the three measured counts (prose count,
table-row count, live-grep count) agree at 18/28/29 across `check-utils-blast-radius.md` and
`check-utils.ts`'s header comment, the Defect-2 decision is recorded with a citable rationale, and
`bun run verify` / `bun test` are unchanged at 52/52 and 1107/0.

## Verification Evidence (measured this session, `plan_base_commit: ac80755`, via `with-test-lock`)

- `with-test-lock bun run verify` → **52/52 checks passed**.
- `with-test-lock bun test --coverage --coverage-reporter=text` → **1107 pass / 0 fail**, 60
  files, 2795 `expect()` calls.
- Coverage baseline for touched files (full-suite run, not scoped — required per Execution
  Strategy above):
  - `scripts/checks/check-utils.ts`: **100.00% funcs / 100.00% lines**.
  - `scripts/checks/doc-health.check.ts`: **100.00% funcs / 98.56% lines** (line 165 uncovered,
    pre-existing, unrelated to this change).
  - For context only (not a Touch-Path, no regression risk introduced by this plan):
    `scripts/checks/adr-status.check.ts` is at 73.68% funcs / 53.68% lines;
    `scripts/checks/parity-matrix.check.ts` is at 100.00% funcs / 94.79% lines;
    `scripts/lib/check-common.ts` is at 80.00% funcs / 86.21% lines.
- `V-TEST-09` gate: post-change coverage on `check-utils.ts` and `doc-health.check.ts` must be
  `>=` the two percentages above — a comment-only change should reproduce them exactly.

## [Standard Only] Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — N/A, no schema change |
| `ac_mapping` | PASS — every Task Breakdown item carries a machine-verifiable AC |
| `critical_files_exist` | PASS — `scripts/checks/check-utils.ts` resolves via `find scripts -iname "check-utils*"` (confirmed above) |
| `mitigation_concrete` | PASS — Execution Strategy stop conditions are all testable if/then triggers (count mismatch, suite regression, coverage drop), no vague "monitor"/"watch for" language |
