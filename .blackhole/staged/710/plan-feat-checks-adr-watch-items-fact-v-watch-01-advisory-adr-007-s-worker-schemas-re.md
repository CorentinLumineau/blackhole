---
type: plan
status: current
review_trigger: "on file change"
created: 2026-09-02
last_updated: 2026-09-02
related:
  - documentation/plans/plan-retrospective-v0.21.0-remediation.md
  - documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md
  - documentation/decisions/ADR-021-durable-artifact-staging.md
---

# Plan - Issue #710

## Objective
Give ADR-007's rejected-alternatives revisit trigger ("revisit `worker-schemas.md` at >700 LOC or
any role section >80 LOC") and ADR-021 A3's Stop-condition density warning a machine-checkable
home instead of silent tripping: a declared `ADR_WATCH_ITEMS` fact in `facts.ts`, a new advisory
`V-WATCH-01` check that measures each row against the live files, and the V-code row that names
it. WARN-only (`ok: true` always) — same shape as `V-CONTENTGATE-02`, never blocks.

## Touch-Paths
- `scripts/lib/build/facts.ts` (add `ADR_WATCH_ITEMS` export; bump `VCODE_TABLE_ROW_COUNT` 89 → 90)
- `scripts/checks/adr-watch.check.ts` (new)
- `scripts/verify.adr-watch.test.ts` (new)
- `src/references/blackhole-vcodes.md` (new `V-WATCH-01` row) plus all generated dist trees per
  `scripts/lib/build/targets.ts`

## Documentation Impact
`None — the new fact/check is self-documenting via the V-code row and this file's own durable
copy; no other companion doc (`ARCHITECTURE.md`, `DESIGN.md`,
documentation/decisions/INDEX.md`) is affected by this addition.` A durable plan copy and root
`documentation/INDEX.md` row are staged separately per ADR-021 D3 (see § Staged Artifacts below)
— that staging is the plan-promotion obligation, not a Documentation Impact of the Touch-Paths
themselves.

## Codebase Conventions
- **Declared-fact / independent-scan split (ADR-007 T3/R1′)**: `ADR_WATCH_ITEMS` is a third
  instance of the pattern `facts.ts` already uses for `VCODE_TABLE_ROW_COUNT`,
  `CONTENT_GATE_BUDGETS`, and `DOC_HEALTH_THRESHOLDS` — a declared threshold, checked by an
  independent filesystem read in a sibling `scripts/checks/*.check.ts` module. Never derive the
  declaration from the same scan that verifies it.
- **Reuse `parseSectionLineCounts` (V-INT-02)**: `content-gates.check.ts` already exports a
  fence-aware `##`-boundary section-LOC parser. `adr-watch.check.ts`'s `section_loc` metric
  imports and reuses it rather than re-implementing markdown section splitting — this is exactly
  the "existing codebase utility" `V-INT-02` protects.
- **Check module shape**: one `scripts/checks/<domain>.check.ts` file exporting `runChecks()`
  (auto-discovered by `verify.ts`'s glob — no central registry to edit), following
  `queue-coherence.check.ts`'s and `content-gates.check.ts`'s shape: small pure `find*`/`measure*`
  helper functions, individually exported and unit-tested, called from `runChecks()`.
- **Advisory (`ok: true` always) shape**: mirrors `V-CONTENTGATE-02`/`V-QUEUE-0N` — the
  `CheckResult` always has `ok: true`; `detail` carries the human-readable finding only when at
  least one row is over threshold. Never make this BLOCK — the ledger doesn't need "revisit this
  file" turning into a merge-blocker.
- **Test fixtures**: `scripts/lib/test-fixtures.ts`'s `withTempDir` helper (already used across
  `verify.*.test.ts` files) for a temp-dir fixture with an above-threshold and a below-threshold
  file, per the existing `verify.queue-coherence.test.ts` / `verify.doc-health.test.ts` style
  (small in-memory objects for the pure `find*` functions; a temp dir only where the function
  under test reads from disk).

## Database/API Schema Changes
- `scripts/lib/build/facts.ts` gains:
  ```ts
  export type AdrWatchMetric = 'file_loc' | 'section_loc' | 'section_count';

  export type AdrWatchItem = {
    adr: string;
    file: string;
    metric: AdrWatchMetric;
    threshold: number;
    note: string;
  };

  export const ADR_WATCH_ITEMS: AdrWatchItem[] = [
    { adr: 'ADR-007', file: 'src/references/worker-schemas.md', metric: 'file_loc', threshold: 700,
      note: 'Rejected-alternatives revisit trigger; the live file is already 940 LOC — this watch reports the ADR-007 threshold independently of CONTENT_GATE_BUDGETS\' ratcheted 950-LOC ceiling (#492), so the original number stays visible even after the budget was raised.' },
    { adr: 'ADR-007', file: 'src/references/worker-schemas.md', metric: 'section_loc', threshold: 80,
      note: 'Any single ## role-contract section over 80 LOC — the per-role half of the same rejected-alternatives trigger.' },
    { adr: 'ADR-021', file: 'src/references/phase-implement.md', metric: 'section_loc', threshold: 15,
      note: 'A3 (Stop-condition density): "## Worker prompt must include (5-Field Delegation Contract)" is ~10 LOC today and already flagged as dense; 15 gives one clause of headroom before a future extension should split rather than grow it further.' },
  ];
  ```
  `metric: 'file_loc'` measures the whole file's line count; `metric: 'section_loc'` measures the
  worst-offending `##` section (reusing `parseSectionLineCounts`) — `section_count` is declared in
  the type for schema completeness (issue #710's AC) but has no row yet; the check must accept it
  without crashing (return `ok: true`, no detail, on an item using it) even though no fixture
  exercises it in this PR.
- `VCODE_TABLE_ROW_COUNT` in `facts.ts` moves from `89` to `90` (one new row).
- New `src/references/blackhole-vcodes.md` row (append after `V-BRIEF-02`, the current last row):
  ```
  | V-WATCH-01 | ADR-declared revisit threshold (file/section LOC) tripped — `ADR_WATCH_ITEMS` row over its declared threshold; advisory, never blocks | WARN | scripts/checks/adr-watch.check.ts |
  ```

## Critical Files
None — every touched file is either newly created by this plan or a low-risk, non-security,
non-auth data/config file (`facts.ts`, `blackhole-vcodes.md` are content, not runtime-critical
touchpoints).

## Execution Strategy & Stop Conditions
- `scripts/lib/build/facts.ts` and `src/references/blackhole-vcodes.md` are one-holder-per-wave
  hot files (per spawn contract). Keep the diff to exactly the `ADR_WATCH_ITEMS` block, the
  `VCODE_TABLE_ROW_COUNT` bump, and the single new vcode-table row — if a rebase shows either file
  has moved under another in-flight PR in the interim, re-diff against the new HEAD before editing
  rather than force-pushing over it; if the merge conflict cannot be resolved as a pure append,
  stop and re-plan rather than resolving blind.
- Content-gate budget check: `scripts/lib/build/*.ts` (glob class covering `facts.ts`) has a
  285-line file-LOC budget (`maxFileLoc: 287`) and no section-LOC budget (TS files have no `##`
  headers — `checkZeroSections` explicitly exempts this glob class). `facts.ts` is 165 LOC before
  this change; the `ADR_WATCH_ITEMS` block above adds ~20 LOC, landing at ~185/287 (64%), well
  under both the hard 287-LOC ceiling and the 85%-of-budget `V-CONTENTGATE-02` warn ratio (244
  LOC). If the implementation grows past ~240 LOC in `facts.ts`, stop and re-measure against the
  budget before continuing — do not raise `CONTENT_GATE_BUDGETS` to fit (Ground rule 4/`V-BUILD-01`
  neighbor rule).
  `scripts/checks/*.check.ts` (glob class covering the new `adr-watch.check.ts`) has a 68-LOC
  max-check-function budget and a 218-LOC max-file budget — `queue-coherence.check.ts` (established
  same-shape precedent) lands well under both; if `adr-watch.check.ts`'s `runChecks()` function or
  the whole file approaches either ceiling, split `findAdrWatchViolations` into its own file-scoped
  helper (already planned) before it trips `V-CONTENTGATE-01`.
- Coverage-regression gate (`V-TEST-09`): the new `adr-watch.check.ts` has no pre-change baseline
  (it doesn't exist yet) — the gate applies to `facts.ts`'s changed lines, which are pure additive
  data (no existing branch touched), so no coverage regression is possible there; if any existing
  `facts.ts` export is edited (not just appended to) beyond the `VCODE_TABLE_ROW_COUNT` bump, stop
  and confirm that edit is in scope before continuing.
- `V-CITE-01` (vcode-citation check): the new row's `Primary enforcement site` column value
  (`scripts/checks/adr-watch.check.ts`) must resolve to a file that exists after this PR lands —
  it does, once Task 2 below creates it; if the PR is split such that the vcodes row lands before
  the check file, stop — land both in the same PR (they are, per Touch-Paths above).
- `EXPECTED_CHECK_COUNT`: absent from the live `facts.ts` (confirmed at plan_base_commit — grep for
  `EXPECTED_CHECK_COUNT` in `scripts/lib/build/facts.ts` returns nothing), meaning #704 has already
  retired it. No bump needed for that counter. If `EXPECTED_CHECK_COUNT` has reappeared by
  implement time (a revert, a rebase surprise), bump it there too and note the deviation in the PR
  description — do not silently skip it.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run the project's test suite (scoped: `bun test
  scripts/verify.facts.test.ts scripts/verify.content-gates.test.ts scripts/verify.queue-coherence.test.ts`,
  per the resource-frugal-testing gate — scoped runs while iterating, full suite at most once)
  to verify all existing tests pass before touching any file. — **AC**: baseline scoped-suite run
  reported green (pass/fail counts quoted in completion evidence) before any Touch-Path file is
  edited.
- [ ] **Write failing tests** (`scripts/verify.adr-watch.test.ts`, new): cover (a) `ADR_WATCH_ITEMS`
  shape — every row has `adr`/`file`/`metric`/`threshold`/`note` with `metric` in the declared
  enum; (b) `measureAdrWatchItem`/`findAdrWatchViolations` (or equivalently named exported pure
  function) returns no violation for a fixture file below threshold and one violation naming the
  ADR + measured value for a fixture file above threshold, for both `file_loc` and `section_loc`
  metrics; (c) `runChecks()` returns a single `V-WATCH-01` result with `ok: true` always (both the
  clean and violating fixture cases). — **AC**: `bun test scripts/verify.adr-watch.test.ts` run
  before the check module exists — all new tests fail (module-not-found / undefined export), for
  the expected reason, quoted in completion evidence.
- [ ] **Declare `ADR_WATCH_ITEMS`** in `scripts/lib/build/facts.ts` per § Database/API Schema
  Changes above, plus the `VCODE_TABLE_ROW_COUNT` 89 → 90 bump. — **AC**:
  `bun test scripts/verify.facts.test.ts` (or the nearest existing facts-conformance test) still
  passes; `grep -c "^export const ADR_WATCH_ITEMS" scripts/lib/build/facts.ts` returns `1`.
- [ ] **Implement `scripts/checks/adr-watch.check.ts`**: import `ADR_WATCH_ITEMS` from `facts.ts`
  and `parseSectionLineCounts` from `content-gates.check.ts`; for each row, read the target file
  (SKIP with `ok: true` if the file doesn't exist — never crash `verify.ts`), measure per `metric`,
  and accumulate a warning string (`${adr} — ${file}: measured ${value}, exceeds ${threshold}-LOC
  ${metric} watch threshold (${note})`) for any row over threshold; export `runChecks()` returning
  `[{ id: 'V-WATCH-01', ok: true, ...(warnings.length ? { detail: warnings.join('; ') } : {}) }]`.
  — **AC**: `scripts/verify.adr-watch.test.ts` written in the prior task now passes green.
- [ ] **Add the `V-WATCH-01` row** to `src/references/blackhole-vcodes.md` (exact row text in
  § Database/API Schema Changes above), appended after the current last row (`V-BRIEF-02`). —
  **AC**: `grep -c "^| V-" src/references/blackhole-vcodes.md` returns `90`; `V-CITE-01`'s check
  (`bun test scripts/verify.vcode-citation.test.ts` or `bun run verify` once resource budget
  allows) passes for the new row.
- [ ] **Rebuild and commit dist trees** (`V-BUILD-01`): `bun run build`, then commit `src/`
  sources and every regenerated mirrored file together (facts.ts and adr-watch.check.ts/test.ts
  live under `scripts/`, not `src/`, and are not build-generated — only the
  `src/references/blackhole-vcodes.md` edit propagates to dist trees). — **AC**: `git status
  --porcelain` after `bun run build` shows the regenerated dist-tree copies of
  `blackhole-vcodes.md` (per `scripts/lib/build/targets.ts`) staged alongside the source edit; no
  unrelated file changed.
- [ ] **Full verification** (resource-frugal gate permitting — see completion note below): `bun run
  verify` once memory/load headroom allows (Gate A/B in `resource-frugal-testing.md`); otherwise
  scoped `bun test scripts/verify.adr-watch.test.ts scripts/verify.content-gates.test.ts
  scripts/verify.vcode-citation.test.ts scripts/verify.facts.test.ts` plus a manual `bun run
  scripts/verify.ts` dry pass is acceptable evidence, with the full-suite gap noted in the
  completion evidence. — **AC**: all listed checks report `ok: true`/green, quoted in completion
  evidence; zero `ok: false` results introduced by this diff.

## Sprint Contract
Every task above carries its own `— **AC**:` marker; no task in this plan falls back to the
blanket "all tests and linters pass" default. Definition of done for the issue as a whole: all
six task ACs pass, `ADR_WATCH_ITEMS` has exactly 3 populated rows (plus the `section_count`
metric type declared-but-unused per AC scope), `VCODE_TABLE_ROW_COUNT` is 90, the vcodes table has
90 rows, and `V-WATCH-01`'s primary enforcement site resolves under `V-CITE-01`.

## Staged Artifacts (ADR-021 D3)
Per Step 7 (durable plan staging), `docs_governance.enabled` and `write_governance` both resolve
`true` for this campaign. `scripts/detect-doc-schema.sh index documentation/INDEX.md` returns
`schema=blackhole` (5-column path/summary/type/status/review_trigger schema — matches the live
file). Staged for the implementer's carry-step:
- `.blackhole/staged/710/plan-feat-checks-adr-watch-items-fact-v-watch-01-advisory-adr-007-s-worker-schemas-re.md`
  → `documentation/plans/plan-feat-checks-adr-watch-items-fact-v-watch-01-advisory-adr-007-s-worker-schemas-re.md`
  (`new_file`) — durable copy of this plan, campaign-only frontmatter keys
  (`plan_base_commit`/`track`/`task_type`/`threat_screen_passed`/`ui_gate`) stripped, lifecycle
  frontmatter added (`type: plan`, `status: current`, `review_trigger: "on file change"`,
  `created`/`last_updated`: today).
- `.blackhole/staged/710/plan-index-row.md` → `documentation/INDEX.md` (`append_row`) — one
  5-column row: `plans/plan-feat-checks-adr-watch-items-fact-v-watch-01-advisory-adr-007-s-worker-schemas-re.md
  | ADR-declared revisit-threshold watch: ADR_WATCH_ITEMS fact + V-WATCH-01 advisory check |
  plan | current | on file change`.
Both staged via Bash heredoc + atomic `mv`; two `manifest.json` entries appended
(`route: "plan"`, `produced_by: "planner"`, `sub_mode: null`,
`target_kind: "new_file"` / `"append_row"` respectively) — not committed here; the
`implementer` carry-step commits them inside the issue's PR (ADR-021 D2).

## [Standard-style] Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `ac_mapping` | PASS — every task carries a machine-verifiable `— **AC**:` with an exact command |
| `critical_files_exist` | PASS (N/A — no `## Critical Files` entries) |
| `mitigation_concrete` | PASS — every Execution Strategy bullet pairs its risk to a concrete "if X then stop/re-plan" condition |
| `touch_paths_ssot_gap` | PASS — no companion-doc path implied by task text that isn't already in Touch-Paths or Staged Artifacts |
