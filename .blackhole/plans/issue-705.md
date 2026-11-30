---
plan_base_commit: 100b812455d171c7b27bd9a8b09cb9525306b13a
track: quick
task_type: refactor
---

# Plan — Issue #705: budget the three orchestrator split-off files in CONTENT_GATE_BUDGETS

## Objective

`CONTENT_GATE_BUDGETS` in `scripts/lib/build/facts.ts` has no entry for
`src/references/orchestrator-dispatch.md`, `src/references/orchestrator-runtime.md`, or
`src/references/orchestrator-delegation.md` — the three files issue #408 split out of
`src/agents/orchestrator.md`. They have grown ungated ever since. Seed all three at measured ×
1.2 (the same policy every other row already follows), extend the `facts.ts` measurement-table
comment, and extend `scripts/verify.content-gates.test.ts` to cover the new rows. Do not touch
any existing budget value (R-02, part of the v0.21.0 retrospective remediation epic #703).

## Touch-Paths

- `scripts/lib/build/facts.ts`
- `scripts/verify.content-gates.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts` — this PR does not touch
  `src/**` prose or templates, only `scripts/**`, so no regenerated tree output is expected; the
  `bun run build` step in Execution Strategy below is a verification no-op check, not an expected
  diff.

## Documentation Impact

None — this PR adds data-file rows and a test to `scripts/**` only; it does not touch
`src/references/*.md` prose, so no build-target regeneration and no companion-doc consumer is
affected. The `facts.ts` measurement-table **comment** (not a separate doc) is itself part of the
Touch-Paths edit, not a documentation-impact consumer.

## Codebase Conventions

Follow the existing `CONTENT_GATE_BUDGETS` seeding convention verbatim (`facts.ts:73-117`, doc
comment lines 79-104): each row is `{ maxSectionLoc, maxFileLoc }`, seeded at *current measured
value × 1.2, rounded up*, sourced from `parseSectionLineCounts` (default `/^## /` boundary,
`scripts/checks/content-gates.check.ts`) for `maxSectionLoc` and total non-trailing-newline line
count for `maxFileLoc`. Do not introduce a new measurement method or a differently-shaped row —
this is a pure data-table extension of an existing, working pattern (V-INT-01/V-INT-03).

Measured at this plan's base commit `100b812455d171c7b27bd9a8b09cb9525306b13a` (re-derive at
implement time per Ground rule 7 — do not copy these numbers if the base commit has moved):

| File | Metric | Measured | × 1.2 seed (rounded up) |
|---|---|---:|---:|
| `src/references/orchestrator-dispatch.md` | max `##` section LOC | 49 | 59 |
| `src/references/orchestrator-dispatch.md` | total file LOC | 333 | 400 |
| `src/references/orchestrator-runtime.md` | max `##` section LOC | 130 | 156 |
| `src/references/orchestrator-runtime.md` | total file LOC | 202 | 243 |
| `src/references/orchestrator-delegation.md` | max `##` section LOC | 177 | 213 |
| `src/references/orchestrator-delegation.md` | total file LOC | 177 | 213 |

(`orchestrator-delegation.md`'s single `## 5-Field Delegation Contract` heading sits on line 1,
so its one section spans the whole file — max-section and total-file LOC are numerically equal;
this is expected, not a measurement error.)

## Critical Files

None — `facts.ts` is a hot file per this campaign's `hot_files_max_one_per_wave`
(`blackhole-protocol.md`), but it is not a "highly sensitive pre-existing touchpoint" in the
Critical-Files sense (no auth/db-client/config-secret role); it is already listed under
Touch-Paths and this diff only appends three map entries plus three comment-table rows — no
existing row's semantics change.

## Task Steps

1. **Add three `CONTENT_GATE_BUDGETS` rows.** In `scripts/lib/build/facts.ts`, append (do not
   reorder or edit existing rows):
   ```ts
   'src/references/orchestrator-dispatch.md': { maxSectionLoc: 59, maxFileLoc: 400 },
   'src/references/orchestrator-runtime.md': { maxSectionLoc: 156, maxFileLoc: 243 },
   'src/references/orchestrator-delegation.md': { maxSectionLoc: 213, maxFileLoc: 213 },
   ```
   Re-measure both metrics for all three files at the actual implement-time base commit before
   writing the numbers (Ground rule 7) — do not copy the table above verbatim if `git rev-parse
   HEAD` differs from `100b812455d171c7b27bd9a8b09cb9525306b13a`.
   — **AC**: `grep -n "orchestrator-dispatch.md\|orchestrator-runtime.md\|orchestrator-delegation.md" scripts/lib/build/facts.ts`
   shows all three new keys inside the `CONTENT_GATE_BUDGETS` object, and `git diff
   scripts/lib/build/facts.ts` shows no line changed inside any of the 8 pre-existing
   `CONTENT_GATE_BUDGETS` entries.

2. **Extend the measurement-table comment.** In the same file, add three rows to the `// | File /
   class | Metric | Measured | × 1.2 seed |` comment table (lines ~88-104) — one
   `maxSectionLoc`-row and one `maxFileLoc`-row per new file, using the re-measured values from
   Step 1, in the same `| path | metric | measured | seed |` shape as the existing rows.
   — **AC**: `sed -n '73,120p' scripts/lib/build/facts.ts` shows the three new files each with two
   comment-table rows (measured + seed columns populated, not blank).

3. **Extend `scripts/verify.content-gates.test.ts`'s declared-keys assertion.** The `'covers
   exactly the 8 declared keys'` test (`toEqual([...].sort())`) must become `'covers exactly the
   11 declared keys'`, with the three new paths added to its expected array.
   — **AC**: `grep -n "declared keys" scripts/verify.content-gates.test.ts` shows the string `11`;
   `grep -n "orchestrator-dispatch.md\|orchestrator-runtime.md\|orchestrator-delegation.md"
   scripts/verify.content-gates.test.ts` matches inside that test's expected-array literal.

4. **Verify zero false positives against the real repo state.** The existing `'every covered
   file/glob passes its budget against the current repo state'` test in the same file already
   iterates `Object.entries(CONTENT_GATE_BUDGETS)` generically — no test-body edit is needed for
   it to pick up the three new rows, but it must pass.
   — **AC**: run `bun test scripts/verify.content-gates.test.ts` (single-file, memory-frugal —
   do NOT run the full suite for this xs change) and confirm `0 fail`.

5. **Full verification pass.** Per this campaign's binding `V-BUILD-01` sequence: tests first
   (done in Step 4), then `bun run build` (expected no-op diff — this PR touches no `src/**`
   file, confirm `git status --porcelain` shows no tree under `.claude/`, `.cursor/`, `skills/`,
   `codex-*`, `.agents/build/`, `plugins/` changed), then `bun run verify`.
   — **AC**: `bun run verify` reports `V-CONTENTGATE-01: ok` and `V-CONTENTGATE-02: ok` (or an
   advisory-only warn detail, never a hard failure) for all 11 `CONTENT_GATE_BUDGETS` keys, and
   `git status --porcelain` after `bun run build` shows changes confined to the two Touch-Paths
   files (no build-output tree diff).

## Execution Strategy & Stop Conditions

- Re-measure `maxSectionLoc`/`maxFileLoc` for all three files at the implementer's actual base
  commit before writing any number — if the implement-time measurement differs from this plan's
  table (because the base commit moved), use the re-measured value; if a re-measured value would
  make an already-passing existing row fail (a section grew past its own budget in the interim),
  **halt and report** rather than silently widening an unrelated row — that is out of this
  issue's scope (`facts.ts` § Ground rule 4, no existing row changes).
- If `bun test scripts/verify.content-gates.test.ts` fails after the row/test edits, **halt and
  report** the failing assertion text — do not adjust the seeded numbers to force a pass; a
  failing test after correct-formula seeding means the measurement was wrong, not the test.
- If `bun run build` produces any diff under a generated-dist tree, **halt and report** — this
  change touches `scripts/**` only and must not regenerate any `src/**`-derived output; a diff
  there signals an out-of-scope edit slipped in.
- `EXPECTED_CHECK_COUNT`/`VCODE_TABLE_ROW_COUNT` bump: **not applicable** — this issue adds no
  new check and no new V-code row (Ground rule 2's bump instruction is conditional on those; this
  PR is a pure data-table extension of an existing check).

## Sprint Contract

| Task | AC |
|---|---|
| 1. Add three `CONTENT_GATE_BUDGETS` rows | 3 new keys present; 8 pre-existing entries byte-for-byte unchanged (`git diff` scoped check) |
| 2. Extend measurement-table comment | 3 files × 2 rows (section + file LOC) added to the comment table |
| 3. Extend declared-keys test to 11 | Test string says 11; all 3 new paths present in its expected array |
| 4. Zero-false-positive verification | `bun test scripts/verify.content-gates.test.ts` → 0 fail |
| 5. Full verification pass | `bun run verify` → `V-CONTENTGATE-01`/`02` both `ok`; `bun run build` produces no dist-tree diff |

No task lacks a narrower AC than "all tests and linters pass" — the per-task ACs above are the
definition of done.

## Rulings check

`documentation/reference/product-principles.md` read at `rulings_revision: 5`. Three
`active`-status rulings present (documentation-integration floor, merge-mode-no-default,
decision-gates-executive-summary) plus one `Applied dispositions` entry
(`campaign-implements-actionman-reviews`) — none govern content-gate budget values, `facts.ts`
edits, or test-file scope. No conflict.
