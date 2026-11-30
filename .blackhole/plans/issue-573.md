---
issue: #573
plan_base_commit: 63d170f
track: quick
task_type: refactor
execution_mode: refactor-strict
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #573

## Objective

Consolidate the duplicated 5-column `INDEX.md` row parser — `doc-health.check.ts`'s
`parseRootIndexRows` and `adr-status.check.ts`'s `parseIndexStatusMap` — into one shared helper in
`scripts/lib/check-common.ts`, following the live precedent PR #591 already set for the same
pipe-table idiom (`parseVcodeTableRows`). Both existing test suites
(`scripts/verify.doc-health.test.ts`, `scripts/verify.adr-status.test.ts`) must pass **unmodified**
— this is a behavior-preserving extraction, not a schema change (`execution_mode: refactor-strict`).

## Touch-Paths

- `scripts/lib/check-common.ts`
- `scripts/lib/check-common.test.ts`
- `scripts/checks/doc-health.check.ts`
- `scripts/checks/adr-status.check.ts`

Explicitly **not** touched: `scripts/checks/check-utils.ts` (holds only `root`/`CheckResult`/`read`
— it is a lower layer `check-common.ts` itself imports from, not the destination for this helper,
see Claims Verified below), `scripts/verify.doc-health.test.ts`, `scripts/verify.adr-status.test.ts`
(existing tests must pass unmodified — new coverage for the shared helper goes into
`check-common.test.ts` instead), `scripts/checks/parity-matrix.check.ts` (explicitly out of scope
per the issue — different technique, different 7-column schema), `scripts/checks/ground-truth.check.ts`
(its `parseVcodeEnforcementSites` parses the V-code table schema, not the `INDEX.md` schema — a
different concern, not part of this issue's acceptance criteria).

## Documentation Impact

None — pure internal refactor of `scripts/checks/` and `scripts/lib/`. No public API, schema, or
config surface changes; no `documentation/` file needs an update. `check-utils.ts` has a dedicated
consumer-count doc (`documentation/reference/check-utils-blast-radius.md`) but this plan does not
modify `check-utils.ts`, so that doc is unaffected.

## Claims Verified

Per the turn-6 retrospective (#575) finding factual errors in prior briefs, every load-bearing
claim below was checked against the live tree before this plan was written.

| Claim | Status | Evidence |
|---|---|---|
| `check-utils.ts` is at `scripts/checks/check-utils.ts` | CONFIRMED | File exists, 10 lines: `root`, `CheckResult` type, `read()` only (`scripts/checks/check-utils.ts:1-10`) |
| Tests are colocated `scripts/**/*.test.ts`, no top-level `tests/` dir | CONFIRMED | `scripts/lib/check-common.test.ts`, `scripts/verify.doc-health.test.ts`, `scripts/verify.adr-status.test.ts` all colocated; `find . -maxdepth 1 -name tests` finds nothing |
| PR #591 extracted `parseVcodeTableRows` "into the shared utils" | **PARTIALLY REFUTED** | `parseVcodeTableRows` lives in `scripts/lib/check-common.ts:73-86`, added by commit `63d170f` (PR #591) — **not** `check-utils.ts`. `check-common.ts:4` imports `root` from `check-utils.ts`, confirming `check-utils.ts` is the lower layer and `check-common.ts` is the correct destination for cross-domain helpers (`check-common.ts:8-11`'s own header comment: "shared cross-domain check helpers extracted from domain `*.check.ts` modules... never any `*.check.ts` module, to avoid import cycles") |
| `parseRootIndexRows` and `parseIndexStatusMap` are the true near-duplicate pair (not `parity-matrix.check.ts`'s `splitRow`) | CONFIRMED | Byte-for-byte identical `split('\|').map(trim)` + `cells.length < 6` guard technique at `doc-health.check.ts:79-82` and `adr-status.check.ts:50-53`. A third, already-flagged precedent for this exact pair exists in a standing comment at `check-common.ts:64-72` and again at `ground-truth.check.ts:142-146` ("this is the third instance of the idiom") |
| "13-case `parseRootIndexRows` suite (`scripts/verify.doc-health.test.ts:91-182`)" | **REFUTED** | Lines 91-182 contain 2 `describe` blocks and exactly **4** `test()` cases: `describe('parseRootIndexRows', …)` (1 test, line 92) + `describe('appendIndexRowIfAbsent …', …)` (3 tests, lines 134/149/161) that exercise `parseRootIndexRows` indirectly. Not 13. The reference-contract obligation stands regardless of the count — all 4 must keep passing unmodified |
| `parseIndexStatusMap` has direct test coverage | CONFIRMED | 1 test, `scripts/verify.adr-status.test.ts:78-92` (`describe('parseIndexStatusMap', …)`) |
| Coverage baseline: `doc-health.check.ts` 100%/98.56%, `adr-status.check.ts` 73.68%/53.68% (funcs/lines) | **NOT RE-VERIFIED** | Per stop condition, this planning pass did not run `bun test`/coverage tooling. Numbers are carried from the issue body as given; the Execution Strategy below states the coverage-safety argument that holds independent of the exact baseline number (line count only decreases at both call sites; no new untested branch is introduced) |

## Real Behavioral Differences Between the Two Callers (must be preserved)

The two parsers are identical in *row-splitting technique* but differ in what they do with the
parsed cells — the shared helper must parse the row and leave interpretation to the caller
(per the issue's explicit instruction not to flatten a real difference into a false one):

1. **Output shape**: `parseRootIndexRows` returns the full 5-field row
   (`{path, summary, type, status, reviewTrigger}`) for every valid row. `parseIndexStatusMap`
   returns only a `Map<filename, status>` — summary/type/reviewTrigger are discarded.
2. **Row selection**: `parseRootIndexRows` excludes a row only via generic header/separator
   detection (`p.toLowerCase() === 'path'` or `/^:?-+:?$/.test(p)`) — every other row, whatever its
   path looks like, is kept (root `documentation/INDEX.md` paths are folder-prefixed, e.g.
   `decisions/ADR-021-....md` or `audits/foo.md`). `parseIndexStatusMap` additionally requires the
   first cell to start with `'ADR-'` — `documentation/decisions/INDEX.md` uses bare ADR filenames
   relative to its own directory, and non-`ADR-`-prefixed rows (which happen to include the header
   and separator too, verified: both `INDEX.md` files use the literal header cell `path`, see
   `documentation/decisions/INDEX.md:3` and `documentation/INDEX.md:3`) are dropped.
3. Because both `INDEX.md` files use the same literal `path` header, the shared helper's generic
   header/separator filter is sufficient for both callers — `parseIndexStatusMap`'s extra `ADR-`
   filter is a caller-side *content* filter, not a row-shape filter, and stays in
   `adr-status.check.ts` as a post-filter over the shared helper's output.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run the project's test suite first (scoped to the four
  touched files' existing suites — `bun test scripts/lib/check-common.test.ts
  scripts/verify.doc-health.test.ts scripts/verify.adr-status.test.ts`) to confirm the pre-change
  baseline is green. — **AC**: baseline pass/fail counts quoted in the completion evidence.

- [ ] **Write the shared helper's new tests first** in `scripts/lib/check-common.test.ts` (new
  `describe('parseIndexTableRows', …)` block, mirroring the existing `describe('parseVcodeTableRows', …)`
  block's shape/style at lines 22-47): cover (a) a mixed-schema fixture returning all 5 fields
  including a folder-prefixed path (e.g. `decisions/ADR-001-x.md`), (b) header/separator rows
  skipped via the generic `path`/dash-only filters, (c) `[]` for content with no valid rows, (d) a
  row whose path does **not** start with `ADR-` is still returned by the shared helper (proves
  the `ADR-` filter is caller-side, not baked into the shared parser — this is the regression
  fixture for the "must preserve the real difference" requirement above). — **AC**: new tests exist
  and fail (helper not yet implemented / import errors) before the next task.

- [ ] **Implement `parseIndexTableRows` in `scripts/lib/check-common.ts`**, placed after the
  existing `parseVcodeTableRows` (matches that function's exact idiom and comment style — same
  `split('|').map(trim)` + `cells.length < 6` guard):

  ```ts
  // Issue #573 (#498 deferral): `documentation/**/INDEX.md`'s 5-column `| path | summary | type |
  // status | review_trigger |` schema is parsed by two near-identical call sites —
  // doc-health.check.ts's parseRootIndexRows (root documentation/INDEX.md, folder-prefixed path)
  // and adr-status.check.ts's parseIndexStatusMap (documentation/decisions/INDEX.md, bare ADR
  // filename in the same column position). Same split('|').map(trim) + length-guard idiom as
  // parseVcodeTableRows above (V-INT-02) — the row-splitting *technique* is shared; the path
  // column's *interpretation* is not (folder-prefixed vs. bare filename) and stays with each
  // caller. Header/separator rows are skipped by the generic 'path' header value and the
  // dash-only separator pattern — both live INDEX.md files use the literal 'path' header cell.
  export const parseIndexTableRows = (
    content: string,
  ): { path: string; summary: string; type: string; status: string; reviewTrigger: string }[] => {
    const rows: { path: string; summary: string; type: string; status: string; reviewTrigger: string }[] = [];
    for (const line of content.split('\n')) {
      if (!line.trim().startsWith('|')) continue;
      const cells = line.split('|').map((c) => c.trim());
      if (cells.length < 6) continue;
      const p = cells[1];
      if (!p || p.toLowerCase() === 'path' || /^:?-+:?$/.test(p)) continue;
      rows.push({ path: p, summary: cells[2], type: cells[3], status: cells[4], reviewTrigger: cells[5] });
    }
    return rows;
  };
  ```

  — **AC**: the new `parseIndexTableRows` tests from the prior task now pass.

- [ ] **Rewire `doc-health.check.ts`** to consume the shared helper without changing its public
  surface (the test file at `scripts/verify.doc-health.test.ts:16` imports `parseRootIndexRows` by
  name and must not need an import change):

  ```ts
  import { parseIndexTableRows } from '../lib/check-common.ts';
  ```

  Replace the local `parseRootIndexRows` function body (lines 77-88) with a direct re-export —
  keep the `RootIndexRow` type declaration (line 75) exactly as-is (it is structurally identical
  to `parseIndexTableRows`'s inline return type, so the re-export type-checks without change):

  ```ts
  export const parseRootIndexRows = parseIndexTableRows;
  ```

  Delete the now-superseded local implementation and its inline comment block (lines 68-74's
  deferral comment is superseded by this very consolidation — replace it with a one-line pointer
  to the new home, not a restatement of the schema, per `V-DOC-05`):

  ```ts
  // Issue #573: shared with adr-status.check.ts via parseIndexTableRows (check-common.ts).
  ```

  — **AC**: `scripts/verify.doc-health.test.ts` passes unmodified (all `parseRootIndexRows`,
  `appendIndexRowIfAbsent`, `evaluateIndexDangling`, `evaluateOrphanFiles`,
  `evaluateDocTreeHealth`, and `runChecks` assertions still hold).

- [ ] **Rewire `adr-status.check.ts`** to consume the shared helper via a thin wrapper that
  preserves the exact original signature and behavior (`Map<filename, status>`, `ADR-`-prefix
  filter applied by this caller, not the shared helper):

  ```ts
  import { parseIndexTableRows } from '../lib/check-common.ts';
  ```

  Replace lines 45-59 (comment + `parseIndexStatusMap` body) with:

  ```ts
  // V-ADR-02: keyed by bare ADR filename (documentation/decisions/INDEX.md's own convention,
  // distinct from the root INDEX.md's folder-prefixed paths — see check-common.ts's
  // parseIndexTableRows for the shared row-parsing contract). The ADR- prefix filter is this
  // caller's content filter, not part of the shared row shape.
  export const parseIndexStatusMap = (indexContent: string): Map<string, string> => {
    const rows = new Map<string, string>();
    for (const row of parseIndexTableRows(indexContent)) {
      if (!row.path.startsWith('ADR-')) continue;
      rows.set(row.path, row.status);
    }
    return rows;
  };
  ```

  — **AC**: `scripts/verify.adr-status.test.ts` passes unmodified (`parseIndexStatusMap`,
  `findAdrIndexMismatches`, `checkAdrIndexMatch`/`runChecks` assertions still hold).

- [ ] **Verify Integrity**: Run `bun test scripts/lib/check-common.test.ts
  scripts/verify.doc-health.test.ts scripts/verify.adr-status.test.ts` (scoped — orchestrator owns
  the full `bun run verify`/`bun test` resource gate per this plan's tool guidance) and confirm:
  zero test files added or deleted in the two "reference contract" suites (`refactor-strict`'s
  unmodified-suite requirement), all tests green, no new lint/typecheck errors in the four touched
  files. — **AC**: full scoped-suite pass/fail counts quoted in the completion evidence; `git diff
  --stat` shows zero changes to `scripts/verify.doc-health.test.ts` and `scripts/verify.adr-status.test.ts`.

- [ ] **Scout Check**: within the diff boundary, note whether the deferral comment removed from
  `doc-health.check.ts` (superseded by this consolidation) leaves any other stale
  "deferred/see #498" cross-reference in the touched files — none expected, but confirm. Produce
  the Improvement Record per `mercure-scout-protocol.md` even if the answer is "no improvement
  needed beyond the consolidation itself."

## Execution Notes

- `execution_mode: refactor-strict` is not yet an auto-derived orchestrator dispatch field
  (`implementer.md` § Execution Mode "Non-goal" note) — the orchestrator/spawning agent must pass
  it explicitly at implementer spawn time from this plan's frontmatter. Its consequence: no failing
  tests written first, zero added/deleted test files in `scripts/verify.doc-health.test.ts` /
  `scripts/verify.adr-status.test.ts`, and a short Decision Record (deep-vs-shallow restructuring
  choice + coupling-impact assessment) recorded in the PR description before the first edit
  (`implementer.md` § Refactoring Verification gate).
- Coverage risk (`V-TEST-09`): this extraction only ever *removes* lines from
  `adr-status.check.ts` (the weakest-covered file per the issue's baseline table) and relocates
  them to `check-common.ts`, which gains direct new tests in this same plan. No new untested
  branch is introduced — the `ADR-` prefix filter in the rewired `parseIndexStatusMap` is the same
  conditional that existed before (previously fused into the loop, now a separate `filter`), and
  the existing single test at `scripts/verify.adr-status.test.ts:79` already exercises it (with
  only the true branch, same as before the refactor — no regression, since branch coverage was
  never claimed by the pre-change baseline either).
- Alternative outcome clause (issue's own escape hatch): if implementing this reveals the two
  parsers differ in some way this reading missed, stop, leave them separate, and report the
  distinction — do not force an ill-fitting helper (`V-KISS-03`).
- Pareto: issue states Priority 28 (Gain 4 × (11 − Effort 4)), below the ≥30 default gate. Filed
  and planned anyway per the issue's own never-drop/sunk-cost rationale for an already-identified
  `V-DRY-02` finding; this plan does not treat that as a blocker since planning was explicitly
  commissioned for this issue.
