---
issue: #482
plan_base_commit: c26fa70f619d06a68ed76e423fc5ed41c654c99d
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
---

# Plan - Issue #482

## Objective

Add a structural `bun run verify` check that pins the ADR-021 durable-artifact staging
contract — `.blackhole/staged/<issue>/manifest.json`'s field names and enum values, as
documented in `src/references/blackhole-state.md` § Staging — so a future unrelated edit to
`planner.md`, `investigator.md`, or `blackhole-state.md` cannot silently drift the schema
issues #467 and #468 both depend on while `bun run verify` stays green.

**Pareto gate**: reaffirms the issue's own filing score. Gain 6 (medium — closes a real,
concretely-demonstrated drift vector between three files two downstream issues depend on),
Effort 3 (small — one new check module + one test file + a hot-locked constant bump + two
one-line doc backlinks, all read-only static-file analysis, no runtime component).
Priority = 6 × (11 − 3) = **48** ≥ 30. Passes with margin; proceeding.

## Verified prerequisite state

- **Dependency satisfied**: issue #465 / PR #475 (ADR-021 D1) is merged — the full staging
  contract already exists at `src/references/blackhole-state.md` lines 94-183 (§ Staging,
  `### `.blackhole/staged/<issue>/manifest.json``), read at this plan's base commit `c26fa70`.
  Nothing in this plan changes that contract's *content* — it only adds enforcement.
- **The contract has two normative surfaces inside `blackhole-state.md` itself**, both must
  agree and both are read by the new check:
  1. A fenced ` ```json ` example (lines 108-160) — 5 `entries[]` objects demonstrating real
     field/value combinations.
  2. A 3-column `| Field | Values | Notes |` markdown table (lines 173-183) — 9 rows: `issue`,
     `updated_at`, and 7 `entries[].*` rows, four of which (`route`, `sub_mode`, `produced_by`,
     `target_kind`) carry an explicit backtick-delimited enum in the Values column (e.g.
     `` `analyze` \| `investigate` \| `design` \| `brainstorm` ``); the other five carry a bare
     type descriptor (`number`, `ISO8601`, `string`) with no enum to check.
- **Producer literals confirmed by direct grep against `src/agents/*.md`** (the files that
  *emit* manifest entries at campaign runtime — prose instructions to the `planner`/
  `investigator` agents, not executable code):
  - `src/agents/investigator.md:84-86` — `` `route: investigate` ``, `` `sub_mode: investigate` ``,
    `` `produced_by: investigator` ``, `` `target_kind: append_row` ``.
  - `src/agents/investigator.md:131-132` — `` `sub_mode: analyze` ``, `` `route: analyze` ``.
  - `src/agents/investigator.md:81` — `` `sub_mode: investigate` `` (this one names the
    *investigation-note's own* frontmatter `sub_mode` key, not the manifest field — harmless
    ambiguity, see Task Breakdown note below; both enums happen to be compatible so this can
    never produce a false failure).
  - `src/agents/planner.md:44-45` — `` `route: "analyze"` ``, `` `sub_mode: "analyze"` ``,
    `` `produced_by: "planner"` `` (this last span's opening `` `produced_by: `` and closing
    `` "planner"` `` sit on either side of a hard-wrapped line break in the source — the
    backtick code span itself is unbroken; a parser that matches per-line rather than against
    the whole file text would miss it), `` `target_kind: "append_row"` ``.
  - `src/agents/planner.md:341` — `` `target_kind: "append_row"` `` (repeat mention).
  - No literal `` `target_kind: "new_file"` `` (or unquoted equivalent) exists in either
    producer file today — only prose references to the bare word `new_file`. This is expected
    and not a gap the check should manufacture: the check validates only the field:value pairs
    producers actually declare, it never requires full enum coverage (the table's own `brainstorm`
    route value is explicitly documented as "reserved... not populated yet", so a
    full-coverage requirement would immediately false-fail on that value).
  - Manually cross-checking every literal above against the field table's enum sets: **all
    pass today** — confirms the new check will not fail against the current tree (no pre-existing
    drift to fix as a side quest; this plan's scope is enforcement only, per the issue).
- **Shared-parser search performed before deciding to write a new one** (`V-INT-02`/`V-INT-03`
  compliance check, per the delegation brief): `scripts/lib/check-common.ts` exports exactly two
  markdown-table-row parsers today, `parseIndexTableRows` (the 5-column
  `documentation/**/INDEX.md` schema, extracted at issue #573 for its two real call sites,
  `doc-health.check.ts` and `adr-status.check.ts`) and `parseVcodeTableRows` (the
  `blackhole-vcodes.md` V-code table, 4+ cell shape). Neither fits this table: column count
  differs (3 vs. 5/6), and — the more important reason — `blackhole-state.md`'s Values column
  contains markdown-escaped pipes (`` \| ``) to separate enum alternatives; both existing parsers
  do a naive `line.split('|')`, which would shred an escaped pipe into extra cells and misparse
  every enum row. A new, narrower parser is required; see Task Breakdown for its exact contract.
  It stays **local** to the new check module (not added to `check-common.ts`) since it has
  exactly one caller today — extracting a shared helper for a single consumer would be premature
  abstraction (`V-YAGNI-01`), the same one-caller-stays-local judgment `check-common.ts`'s own
  extraction history already follows (each existing helper cites 2+ real call sites at time of
  extraction).
- **Check-module and test conventions confirmed** by reading `scripts/checks/adr-status.check.ts`
  / `scripts/verify.adr-status.test.ts` and `scripts/checks/single-writer.check.ts` /
  `scripts/verify.single-writer.test.ts` as templates: `verify.ts` glob-discovers
  `scripts/checks/*.check.ts` (no central registry — adding a file is the whole registration
  step), each module exports pure, independently-unit-testable helper functions plus a
  `runChecks(): CheckResult[]` entrypoint, and each test file exercises the pure helpers against
  synthetic pass/fail fixtures **and** finishes with a small "`runChecks()` against the real
  `src/` files" block asserting the exact id(s) returned and that the check currently passes
  against the live tree (adr-status: 3 ids from 1 module; single-writer: 1 id from 1 module).
- **Hot-file lock confirmed**: `.blackhole/config.json` → `wave_scheduling.hot_files_max_one_per_wave`
  lists `scripts/lib/build/facts.ts` (and, separately, `src/references/blackhole-vcodes.md` —
  **not** touched by this plan, see Touch-Paths). `EXPECTED_CHECK_COUNT` is declared once at
  `scripts/lib/build/facts.ts:147`, currently `61`, and is the sum of every `CheckResult` every
  module's `runChecks()` returns (not a per-file count — `adr-status.check.ts` alone contributes
  3). The config's own rationale note and constraint list state, verbatim: *"EXPECTED_CHECK_COUNT
  is set from a live verify run, never hand-arithmetic."* **Issue #482 holds this lock for the
  current wave** — this plan's edit to `facts.ts` is authorized, not scope creep, and is limited
  to that single constant.
- **F-code convention confirmed**: `src/SKILL.md`'s `## Campaign audit mode` section carries an
  `| F-code | Check |` table (e.g. `F-STOP-01 | ... (scripts/checks/stop-mode.check.ts's
  assertNoOrphanedInFlight ...)`) — a read-only audit-report row that cites the underlying
  `scripts/checks/*.check.ts` module by name. This is a distinct, higher-level mechanism from
  `bun run verify`'s per-module `V-XXX-NN` ids (confirmed no other row in
  `blackhole-vcodes.md` uses the `V-STAGE-*`/`V-ADR-*`/`V-WRITE-*` internal-check namespace —
  that table is reserved for campaign-facing review V-codes, a different namespace entirely).
  Issue #482's AC #3 ("wired into `bun run verify` with an F-code") is satisfied by doing both:
  the `bun run verify` check gets its own `V-STAGE-01`/`V-STAGE-02` ids (following the
  established internal-check convention), and one new `F-STAGE-01` row is added to `src/SKILL.md`
  citing the check module, mirroring the `F-STOP-01` precedent exactly.
- **Doc-backlink convention confirmed**: `src/references/doc-governance.md` § ADR Status Enum
  ends with the standalone line `` Enforced by `scripts/checks/adr-status.check.ts`. `` — the
  established pattern for a doc section that a `verify.ts` check now enforces. This plan adds
  the identical one-line backlink to `blackhole-state.md` § Staging, immediately after its
  field table.
- **Rulings ledger checked**: `documentation/reference/product-principles.md`,
  `rulings_revision: 4`. Three `active` rulings (R-001 documentation-integration-floor, R-002
  merge-mode-no-default, R-003 decision-gates-carry-an-executive-summary) — none constrains this
  plan: it adds no `documentation/` file, does not touch `merge_mode`, and poses no
  `AskUserQuestion`/`AskQuestion` gate. `ruling_conflicts: []`.

## Touch-Paths

- `scripts/checks/staging-schema.check.ts` — **new file**. Two `CheckResult`s: `V-STAGE-01`
  (manifest field/enum contract self-consistency inside `blackhole-state.md`) and `V-STAGE-02`
  (producer conformance — `planner.md`/`investigator.md` literals against that same contract).
- `scripts/verify.staging-schema.test.ts` — **new file**. Synthetic fixtures for both the
  passing and the drifted case (per the issue's own AC #4), plus a real-tree sanity block.
- `scripts/lib/build/facts.ts` — **hot-locked, held by #482 this wave**. Single-line edit:
  bump `EXPECTED_CHECK_COUNT` (currently `61`, line 147) to the live count printed by
  `bun run scripts/verify.ts` after the new module is wired in — never hand-computed. Do not
  touch any other constant in this file (e.g. `VCODE_TABLE_ROW_COUNT`, `DOC_HEALTH_THRESHOLDS`
  are out of scope and must be left exactly as found).
- `src/SKILL.md` — one new row in the `## Campaign audit mode` F-code table: `F-STAGE-01`,
  citing `scripts/checks/staging-schema.check.ts`, mirroring the existing `F-STOP-01` row's
  phrasing/format.
- `src/references/blackhole-state.md` — one new line after the manifest field table (after line
  183, before `### Write protocol extension`): `` Enforced by
  `scripts/checks/staging-schema.check.ts`. `` — mirrors `doc-governance.md` § ADR Status Enum's
  identical backlink convention. **No other edit to this file** — the contract's content is
  correct today and is not part of this issue's scope.
- plus all generated dist trees per `scripts/lib/build/targets.ts` (compiled output of
  `src/SKILL.md` and `src/references/blackhole-state.md` — do not hand-enumerate or hand-edit
  `.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`, `plugins/`).

**Explicitly not touched**: `src/agents/planner.md`, `src/agents/investigator.md` (read-only
inputs to the new check — their content is correct today, confirmed above), and
`src/references/blackhole-vcodes.md` (the campaign-facing V-code table; this issue's new ids
live in the internal `bun run verify` namespace, not that table — no row addition needed there).

## Documentation Impact

`docs_governance.enabled: true` in `.blackhole/config.json`, so this section is populated per
plan-template convention.

None beyond the two one-line backlinks already listed under Touch-Paths (`src/SKILL.md`'s new
F-code row, `blackhole-state.md`'s new "Enforced by" line) — this issue adds enforcement for an
existing, already-documented contract; it does not change `ARCHITECTURE.md`, `DESIGN.md`,
`documentation/decisions/INDEX.md`, or any file under `documentation/`, and defines no new public
API or schema of its own.

## API/Schema Baseline

No runtime API or database schema is added, removed, or changed by this issue. The "schema"
being pinned is the **existing**, already-shipped `.blackhole/staged/<issue>/manifest.json`
contract documented in `blackhole-state.md` (field names: `issue`, `updated_at`,
`entries[].route`, `entries[].sub_mode`, `entries[].produced_by`, `entries[].declared_at`,
`entries[].staged_path`, `entries[].target_path`, `entries[].target_kind`; enum-bearing fields:
`route` ∈ {`analyze`, `investigate`, `design`, `brainstorm`}, `sub_mode` ∈ {`research`,
`investigate`, `analyze`, `null`}, `produced_by` ∈ {`planner`, `investigator`}, `target_kind` ∈
{`new_file`, `append_row`}). This plan adds static enforcement that the contract's two
in-repo normative surfaces (the doc's own JSON example + field table, and the producer prompts'
literal declarations) never silently disagree with each other — it does not alter any of the
values above, and does not validate a live runtime `manifest.json` file (which is gitignored
campaign state, never committed to the repo tree, so it cannot be scanned at `bun run verify`
time — the same reasoning `F-STOP-01`'s existing precedent already states for `queue.json`).

## Critical Files

- `scripts/lib/build/facts.ts` — pre-existing, hot-file-locked (one worker per wave per
  `.blackhole/config.json` `wave_scheduling.hot_files_max_one_per_wave`). Issue #482 holds the
  lock this wave. Edit only `EXPECTED_CHECK_COUNT`; read and preserve every other constant
  exactly as found.

## Execution Strategy & Stop Conditions

- If the live `bun run scripts/verify.ts` count (after the new module lands) is derived by
  hand-arithmetic (`61 + 2`) instead of read directly from the tool's own output or
  `runVerifyChecks().length`, **halt and re-derive from a live run** before committing the
  `facts.ts` edit — this is the exact mistake `.blackhole/config.json`'s
  `wave_scheduling` rationale names as the cause of prior merge collisions on this file.
- If `V-STAGE-01` or `V-STAGE-02` fails against the current, unmodified tree once implemented
  (i.e. the check itself is correct but reveals pre-existing drift this plan did not anticipate),
  **halt and re-derive the check's regex/parsing logic** rather than editing
  `blackhole-state.md`, `planner.md`, or `investigator.md` to force a pass — this issue's scope
  is enforcement of the existing contract, not a change to it; a forced pass by editing the
  producer files would silently launder real drift instead of catching it.
- If implementing this check surfaces that `parseIndexTableRows` or `parseVcodeTableRows` *can*
  cleanly parse the 3-column field table after all (e.g. a future refactor of either shared
  helper changes its escaping behavior), **stop and reuse it** instead of keeping the new local
  parser — re-run the "shared parser search" reasoning above before assuming the local parser is
  still justified.
- Before running `bun run build` / `bun run scripts/verify.ts` / `bun test`: self-gate per
  `.blackhole/config.json` `resource_policy.testlock_carveout` — refuse to start when
  `MemAvailable < 2000MB` (retry after a short wait instead), and run at most one such process at
  a time, campaign-wide. The carve-out permits skipping the `with-test-lock` wrapper for this
  repo specifically, but not skipping the memory pre-flight check.

## Task Breakdown

- [ ] **TDD Baseline Verification**: run `bun run scripts/verify.ts` and `bun test`, respecting
  the resource pre-flight gate above, to record the current green baseline — in particular the
  literal current check count (`N/N checks passed`) and confirm `EXPECTED_CHECK_COUNT` (`61`)
  matches it, before any edit. — **AC**: both commands' pass/fail output quoted in the completion
  evidence, including the literal printed check-count line.

- [ ] **Write failing tests first** (`scripts/verify.staging-schema.test.ts`), importing
  not-yet-existing exports from `scripts/checks/staging-schema.check.ts` (`V-TEST-01/02`):
  - Pure-helper fixtures for: (a) `parseManifestFieldTable` — a synthetic 3-row table snippet
    (one enum row like `route`, one nullable-enum row like `sub_mode`, one bare-type row like
    `issue`) parses into the correct `{field, enumValues}` shape, with `enumValues: null` for the
    bare-type row; (b) a **passing** self-consistency fixture (synthetic `blackhole-state.md`-shaped
    text whose JSON example and field table agree) → zero violations; (c) a **drifted**
    self-consistency fixture (JSON example uses a `route` value, e.g. `"unpublished"`, absent from
    the field table's enum) → a non-empty violation naming the offending field/value; (d) a
    **passing** producer-conformance fixture (synthetic `planner.md`/`investigator.md`-shaped text
    using only documented enum values) → zero violations; (e) a **drifted** producer-conformance
    fixture (synthetic text declaring `` `route: "made_up_route"` ``) → a non-empty violation
    naming the offending field/value and, ideally, which fixture file it came from.
  - `runChecks()` sanity test: returns exactly 2 results, ids `V-STAGE-01` and `V-STAGE-02`, in
    that order.
  — **AC**: `bun test scripts/verify.staging-schema.test.ts` fails (module does not exist yet) —
  the failure output is quoted in the completion evidence as the TDD red step.

- [ ] **Implement `scripts/checks/staging-schema.check.ts`** to turn the tests above green.
  Exact algorithm (no ambiguity left for the implementer to re-derive):
  1. **Row parser** (`parseManifestFieldTable(content: string)`): split each `blackhole-state.md`
     line matching `/^\s*\|/` on the regex `/(?<!\\)\|/` (pipe not preceded by a backslash — the
     Values column's `` \| `` enum separators must survive the split intact). Trim each cell.
     Skip a row unless its Field cell (index 1) starts with a literal backtick character — this
     single filter excludes both the header row (`Field`, no backtick) and the separator row
     (`---`, no backtick) without a second regex. Strip the surrounding backticks from the Field
     cell to get the field name (e.g. `` `entries[].route` `` → `entries[].route`). For the
     Values cell (index 2): if it contains **any** backtick character, extract every
     backtick-wrapped substring via `[...values.matchAll(/`([^`]+)`/g)].map(m => m[1])` as the
     enum array (this naturally ignores the `` \| `` separators — they are never inside a
     backtick pair); otherwise (no backtick at all — `number`, `ISO8601`, `string`) the field has
     no enum, record `null`.
  2. **JSON example extraction** (`extractManifestExampleJson(content: string)`): locate the
     first ` ```json\n([\s\S]*?)\n``` ` fenced block in `blackhole-state.md` (there is exactly
     one) and `JSON.parse` its contents.
  3. **Field-name self-consistency** (`findManifestFieldNameMismatch`): from the parsed example,
     build the declared field-name set — top-level keys minus `entries`, plus the union of every
     `entries[i]` object's own keys prefixed `entries[].`. Compare (symmetric difference, "never
     a boolean" idiom — same shape as `ground-truth.check.ts`'s `findRosterScanMismatch`) against
     the field-table's field names. Return a descriptive mismatch string or `null`.
  4. **Enum self-consistency** (`findManifestExampleEnumViolations`): for every `entries[i]`
     object and every field with a non-`null` enum in the table (`route`, `sub_mode`,
     `produced_by`, `target_kind`), assert the example's literal value (including the literal
     JSON `null` for `sub_mode`, matched against the table's `null` token) is a member of that
     field's enum array. Collect violations as descriptive strings; `[]` means pass.
  5. **`V-STAGE-01`**: combines 3 + 4 against `read('src/references/blackhole-state.md')` alone
     (a pure internal-document consistency check).
  6. **Producer literal extraction** (`extractProducerFieldValueLiterals(content: string)`):
     apply `` /`(route|sub_mode|produced_by|target_kind):\s*"?([A-Za-z_]+|null)"?`/g `` against
     the **whole file content as one string** (not line-by-line — `\s*` must be free to match a
     hard-wrapped newline inside a single backtick span, per the `planner.md:44-45` case verified
     above) for both `read('src/agents/planner.md')` and `read('src/agents/investigator.md')`.
  7. **Producer conformance** (`findProducerEnumViolations`): for every extracted literal, assert
     it is a member of the corresponding field's enum array from the table (same membership test
     as step 4). Collect violations as descriptive strings naming the field, value, and source
     file; `[]` means pass.
  8. **`V-STAGE-02`**: runs 6 + 7 against both producer files, checked against the field table
     parsed from `blackhole-state.md`.
  9. `runChecks(): CheckResult[]` returns `[checkManifestSelfConsistency(), checkProducerConformance()]`.
  All parsing/matching helpers above are named exports (independently unit-testable, matching
  `adr-status.check.ts`'s convention) — `runChecks` itself has no test-only surface beyond what
  the pure helpers already expose.
  — **AC**: `bun test scripts/verify.staging-schema.test.ts` passes, all 6+ cases from the
  previous task green; `bun run scripts/verify.ts` includes `✓ V-STAGE-01` and `✓ V-STAGE-02` in
  its output (both passing against the current, unmodified `blackhole-state.md`/`planner.md`/
  `investigator.md`).

- [ ] **Bump `EXPECTED_CHECK_COUNT` — red→green cycle, live count only**: after the new module is
  wired in, run `bun run scripts/verify.ts` and read its own printed warning
  (`Warning: expected 61 checks, ran <N>`) or the final summary line — do not compute `61 + 2` by
  hand. Edit `scripts/lib/build/facts.ts:147` to set `EXPECTED_CHECK_COUNT` to the printed `<N>`.
  Re-run to confirm the warning is gone. — **AC**: the exact "expected 61 checks, ran N" warning
  line is quoted verbatim from the pre-edit (red) run; the post-edit (green) run's output is
  quoted showing no count-mismatch warning; a diff of `facts.ts` shows exactly one changed line.

- [ ] **Add the `F-STAGE-01` row to `src/SKILL.md`** (`## Campaign audit mode` table), and the
  one-line "Enforced by" backlink to `src/references/blackhole-state.md` (immediately after the
  manifest field table, before `### Write protocol extension`), per the exact conventions
  confirmed above. — **AC**: `grep -c 'F-STAGE-01' src/SKILL.md` returns `1`;
  `grep -c 'Enforced by .scripts/checks/staging-schema.check.ts.' src/references/blackhole-state.md`
  returns `1`.

- [ ] **Rebuild dist trees**: run `bun run build` so `src/SKILL.md` and
  `src/references/blackhole-state.md`'s edits propagate to every generated target declared in
  `scripts/lib/build/targets.ts`. — **AC**: `git status --porcelain` after the build shows changes
  only under this plan's declared Touch-Paths and their generated trees — no file outside scope
  is modified (`V-SCOPE-02`).

- [ ] **Verify Integrity**: run `bun run scripts/verify.ts` and `bun test` one final time,
  end-to-end, respecting the resource pre-flight gate. — **AC**: both commands exit 0; full
  pass/fail summary quoted in the completion evidence, including the now-matching check count and
  `✓ V-STAGE-01` / `✓ V-STAGE-02` lines.

## Sprint Contract

| Task | AC | Result |
|---|---|---|
| Write failing tests | `bun test scripts/verify.staging-schema.test.ts` fails (module absent) | pending |
| Implement `staging-schema.check.ts` | All test cases green; `bun run scripts/verify.ts` shows `✓ V-STAGE-01`/`✓ V-STAGE-02` | pending |
| Bump `EXPECTED_CHECK_COUNT` | Live "expected N, ran M" warning quoted red, then gone green; exactly 1 changed line in `facts.ts` | pending |
| Add `F-STAGE-01` row + `blackhole-state.md` backlink | Both `grep -c` ACs return `1` | pending |
| Rebuild dist trees | `git status --porcelain` shows only declared Touch-Paths changed | pending |
| Verify Integrity | Full suite green, exit 0, quoted | pending |

Every task above carries its own machine-verifiable AC; none falls back to the blanket "all
tests and linters pass" phrasing.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS — explicit file list above, no wildcard |
| `schema_baseline` | PASS — API/Schema Baseline section states no runtime schema change; the existing documented contract's field/enum values are restated for citation only |
| `ac_mapping` | N/A — Step 8's `ac_mapping` check is Standard-track only; every task above nonetheless carries a `— **AC**:` line as a quality practice |
| `critical_files_exist` | PASS — `scripts/lib/build/facts.ts` (the only Critical Files entry) exists on disk, confirmed by direct read at plan time |
| `mitigation_concrete` | PASS — every Execution Strategy bullet pairs its condition with a named "halt and ..." action; no bare "monitor"/"watch"/"be careful" language |

## References

- Issue: #482, filed as a deferred WARN from PR #475's review (issue #465, ADR-021 D1), ledger
  finding `V-PARETO-02`, Priority 48.
- Dependency (merged): issue #465 / PR #475 — establishes the staging contract this issue
  enforces. `.blackhole/plans/issue-465.md` not read (not needed — the shipped contract in
  `blackhole-state.md` at this plan's base commit is the authoritative, current source).
- Downstream consumers of the pinned contract (not touched by this plan, cited for context):
  issue #467 (implementer carry-step, frontmatter rewrite), issue #468 (V-AUTO-02 → BLOCK,
  audited against the staged manifest).
- Contract source: `src/references/blackhole-state.md` § Staging (lines 94-183 at base commit
  `c26fa70`).
- Producer sources: `src/agents/planner.md` (§4.8 Trigger A / Step 4 Trigger B), `src/agents/investigator.md`
  (`analyze`/`investigate` sub-modes, Companion INDEX row subsections).
- Check/test convention precedents: `scripts/checks/adr-status.check.ts` /
  `scripts/verify.adr-status.test.ts`; `scripts/checks/single-writer.check.ts` /
  `scripts/verify.single-writer.test.ts`; `scripts/checks/ground-truth.check.ts`'s
  `findRosterScanMismatch`/`findRowCountMismatch` "never a boolean" idiom.
- Shared-parser non-fit rationale: `scripts/lib/check-common.ts`'s `parseIndexTableRows` /
  `parseVcodeTableRows` (both examined, neither reused — see Verified prerequisite state).
- F-code precedent: `src/SKILL.md` `## Campaign audit mode`, `F-STOP-01` row.
- Doc-backlink precedent: `src/references/doc-governance.md` § ADR Status Enum, closing
  "Enforced by `scripts/checks/adr-status.check.ts`." line.
- Hot-file lock + live-count rule: `.blackhole/config.json` `wave_scheduling`
  (`hot_files_max_one_per_wave`, rationale note).
- Resource pre-flight gate: `.blackhole/config.json` `resource_policy.testlock_carveout`.
- Rulings ledger: `documentation/reference/product-principles.md`, `rulings_revision: 4` — R-001,
  R-002, R-003 all `active`, none in conflict with this plan.
