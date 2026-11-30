---
issue: #766
plan_base_commit: 7b483dd5bf287aac03e611d5dbbaf4e441cf3007
track: quick
task_type: bugfix
rulings_checked_at: 5
ruling_conflicts: []
---

# Plan: V-ADR-06 leg 2 cannot see root companion files (issue #766)

## Objective

`collectPhraseScanViolations` (`scripts/checks/adr-supersession.check.ts`, V-ADR-06 leg 2) only
scans `src/**/*.md` and `documentation/**/*.md` (excluding `documentation/decisions/`). Root
companion files — `ARCHITECTURE.md`, `AGENTS.md`, `README.md` — sit outside both roots and are
never scanned, even though `ARCHITECTURE.md` is the single file most likely to carry an
undisclosed ADR reversal (it holds the `## Active Constraints` section that ADR-021 D1 staging
deposits ADR-provenance bullets into). Widen leg 2 to scan the three root companion files as an
explicit file list — not a directory walk — so build-output copies under `.claude/`, `.cursor/`,
`plugins/`, `skills/`, `codex-*`, `.agents/build/` remain excluded by construction, exactly as
issue #712 intentionally scoped the original walk.

## Touch-Paths

- `scripts/lib/companion-file-sync.ts` — add one new exported constant naming the root companion
  file set (see Codebase Conventions below for why this file is the correct home).
- `scripts/checks/adr-supersession.check.ts` — leg 2's `collectPhraseScanViolations` consumes the
  new constant to add the three root files to its scan set.
- `scripts/verify.adr-supersession.test.ts` — regression tests (see Test Plan).
- `src/references/blackhole-vcodes.md` — correct the V-ADR-06 row's stated scope (`V-DOCFACT-01`)
  — plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact

None — this widens an existing check's scan roots and corrects its own V-code table row
(`src/references/blackhole-vcodes.md`, a Touch-Path above); no other companion or consumer doc
describes V-ADR-06's leg-2 scope in prose.

## Root-Cause Decision Record (`task_type: bugfix`)

- **Context**: V-ADR-06 leg 2's file collection was scoped in #712 to `src/**/*.md` +
  `documentation/**/*.md` (excluding `documentation/decisions/`); that scoping never included the
  three root companion files, which are outside both roots.
- **Root cause**: the original AC (#712) enumerated `src/` and `documentation/` as "the tracked
  prose surfaces that discuss ADR reversals" and did not consider repo-root files as a third,
  distinct surface — not a regression, a genuine coverage gap in the original scope.
- **Alternatives**: (a) widen the walk to the full repo root — rejected by #712 and reaffirmed
  here: `walkMdFilesAbs(repoRoot)` would recurse into every generated build-output tree and
  re-match each dist copy of every `src/**/*.md` file, producing duplicate findings per target
  tree (`.claude/`, `.cursor/`, `plugins/`, `skills/`, `codex-*`, `.agents/build/`); (b) add the
  three root files as an explicit, non-recursive list — chosen, matches the AC and the existing
  `companion-file-sync.ts` shape for this exact file set.
- **Fix**: add the three root companion files to leg 2's scan set as explicit `path.join(repoRoot,
  name)` entries (existence-checked, not walked).
- **Confidence**: High — the check's own architecture already separates "walk a directory" from
  "check a named file" (see `needsArchitectureRepair`/`needsAgentsSymlinkRepair` in
  `companion-file-sync.ts`), so this fix reuses an established shape rather than inventing one.

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| Root companion file identity | `scripts/lib/companion-file-sync.ts` already owns per-file logic for `ARCHITECTURE.md` (`needsArchitectureRepair`) and `AGENTS.md` (`needsAgentsSymlinkRepair`), and is the file the issue names as the pattern source | `scripts/lib/companion-file-sync.ts` |
| Directory walk vs. explicit list | `collectPhraseScanViolations` already mixes `walkMdFilesAbs` (directories) with the exclusion filter for `documentation/decisions/` — adding explicit root-file entries to the same `files` array is additive, not a new mechanism | `scripts/checks/adr-supersession.check.ts:139-145` |
| Repo-root abs-path resolution | `root` from `./check-utils.ts`, `path.join(repoRoot, name)` — same idiom `findAdrFileByNumber`/`needsArchitectureRepair` already use | `scripts/checks/adr-supersession.check.ts`, `scripts/lib/companion-file-sync.ts` |
| Test fixtures | `withTempDir` (`scripts/lib/test-fixtures.ts`) for filesystem-backed collector tests — same pattern the existing `collectPhraseScanViolations` describe block already uses | `scripts/verify.adr-supersession.test.ts` |

**V-INT-02 resolution (no existing single constant names all three files today)**: verified by
direct search — `scripts/lib/companion-file-sync.ts` references `'ARCHITECTURE.md'` and
`'AGENTS.md'` as separate literals in distinct functions (existence checks, template lookups);
no file in the repo currently exports an array/constant naming `['ARCHITECTURE.md', 'AGENTS.md',
'README.md']` as one set. The issue's "same shape ... already uses for this exact set" refers to
the explicit-file-list *shape* `companion-file-sync.ts` uses per-file, not a pre-existing combined
constant. To satisfy the AC's spirit (a single canonical source, not two independent
declarations) without expanding scope into refactoring every existing literal in that file: add
**one new** exported constant, `ROOT_COMPANION_MD_FILES`, to `companion-file-sync.ts` (the file
that already owns root-companion-file domain knowledge), and have `adr-supersession.check.ts`
import it. This is the smallest change that gives future consumers one place to look, and it does
not touch `needsArchitectureRepair`/`needsAgentsSymlinkRepair`'s existing per-file literals —
those serve different concerns (existence/creation, not "the set") and refactoring them is out of
this issue's scope (`V-SCOPE-01`).

## Task Breakdown

1. **Add `ROOT_COMPANION_MD_FILES` to `scripts/lib/companion-file-sync.ts`.**
   Export `export const ROOT_COMPANION_MD_FILES = ['ARCHITECTURE.md', 'AGENTS.md', 'README.md']
   as const;` near the top of the file, with a one-line comment citing issue #766 as the reason
   this is now a named export (previously implicit across two functions' literals).
   — **AC**: `grep -q "ROOT_COMPANION_MD_FILES" scripts/lib/companion-file-sync.ts` and the
   exported array's 3 values match `ARCHITECTURE.md`, `AGENTS.md`, `README.md` exactly (asserted
   in a new unit test, see Task 4).

2. **Widen `collectPhraseScanViolations` in `scripts/checks/adr-supersession.check.ts`.**
   Import `ROOT_COMPANION_MD_FILES` from `../lib/companion-file-sync.ts`. Inside
   `collectPhraseScanViolations`, resolve each name to `path.join(repoRoot, name)`, keep only
   the ones that `fs.existsSync` (a consumer repo may lack `AGENTS.md`, for instance), and
   concatenate that list into the existing `files` array alongside the `walkMdFilesAbs` results
   — no change to the directory-walk calls themselves.
   — **AC**: a temp-dir fixture with a trigger phrase in root `ARCHITECTURE.md` and no matching
   amendments section produces exactly one `PhraseScanCitation` naming `ARCHITECTURE.md:<line>`
   (Test Plan item 1).

3. **Correct the V-ADR-06 row in `src/references/blackhole-vcodes.md`.**
   Update the row's leg-2 description from "prose under `src/**/*.md` or
   `documentation/**/*.md` (excluding `documentation/decisions/`)" to also name the three root
   companion files scanned by explicit list. Word the addition so it does not itself contain a
   V-ADR-06 trigger phrase (`supersedes`/`reverses`/`contrary to`/`do not amend`) adjacent to an
   `ADR-\d+` token — the existing self-scan regression test
   (`verify.adr-supersession.test.ts`'s "blackhole-vcodes.md is scanned and produces no
   self-triggering citation") must keep passing unmodified.
   — **AC**: `bun test scripts/verify.adr-supersession.test.ts` passes, including the existing
   self-scan guard test, after the row edit.

4. **Add regression tests to `scripts/verify.adr-supersession.test.ts`.**
   Add to the existing `describe('collectPhraseScanViolations (leg 2, filesystem-backed)')` block:
   - a test with a trigger phrase in a temp-dir root `ARCHITECTURE.md` and no amendments section
     on the cited ADR, asserting the single returned violation's `relPath` is `ARCHITECTURE.md`
     and `line` matches the phrase's line — this test must fail against the pre-fix
     `collectPhraseScanViolations` (verify by running it against `git stash`'d Task 2 before
     landing Task 2, or by temporarily reverting the import) and pass after.
   - a test with the same trigger phrase written to both a temp-dir root `ARCHITECTURE.md` and a
     `.claude/ARCHITECTURE.md` under the same temp dir (simulating a build-output dist copy),
     asserting `collectPhraseScanViolations` returns exactly one violation (the root file only) —
     proving the explicit-list approach does not introduce a repo-root walk that would
     double-count dist-tree copies.
   — **AC**: both new tests pass; `bun test scripts/verify.adr-supersession.test.ts` shows 0
   failures, count of tests increased by exactly 2.

## Test Plan (TDD)

1. **RED**: write the two new tests from Task 4 first, against the current (unfixed)
   `collectPhraseScanViolations`. The root-`ARCHITECTURE.md` test must fail (no violation
   returned, because the file is never scanned pre-fix). Capture the failure output as the RED
   evidence.
2. **GREEN**: implement Tasks 1-2 (constant + widened scan). Re-run
   `bun test scripts/verify.adr-supersession.test.ts` — all tests, including the two new ones and
   the pre-existing `runChecks`/self-scan test, must pass.
3. **Row correction**: implement Task 3, re-run the same test file to confirm the self-scan guard
   test still passes with the corrected row text.
4. **Full regression**: `bun run verify` (repo-wide check suite) to confirm no other check
   (`companion-docs.check.ts`, `doc-health.check.ts`) regresses from the new export.

## Execution Strategy & Stop Conditions

- If adding `ROOT_COMPANION_MD_FILES` to `companion-file-sync.ts` creates an import cycle with
  `scripts/checks/adr-supersession.check.ts` (verified: `companion-file-sync.ts` only imports
  from `./fs.ts` and `./check-common.ts`, never from `scripts/checks/*`, so no cycle is expected)
  — if `bun test` reports a circular-import error, abort Task 2's import and instead export the
  constant from a new, dependency-free module (e.g. `scripts/lib/root-companion-files.ts`) that
  both `companion-file-sync.ts` and `adr-supersession.check.ts` import from; re-run the full test
  file before proceeding.
- If the dist-tree-duplicate test (Task 4, second test) fails because `fs.existsSync` on a
  `.claude/ARCHITECTURE.md` path inside the temp fixture is somehow picked up by the existing
  `walkMdFilesAbs(srcDir)` call (it should not be, since `srcDir` is `<repoRoot>/src`, not
  `<repoRoot>/.claude`) — halt and re-inspect `walkMdFilesAbs`'s root argument before touching
  the explicit-list code; do not loosen the test's assertion to make it pass.
- If `bun run verify` surfaces a new failure outside `V-ADR-06` after this change (e.g.
  `inline-schema-drift.check.ts` reacting to the new export), stop and file the failure's cause in
  Task Breakdown before proceeding — do not silence or skip the failing check.

## Sprint Contract

Every Task Breakdown item above carries its own machine-verifiable AC; there is no task relying
solely on "all tests and linters pass" as its sole definition of done. The blanket suite run
(`bun test scripts/verify.adr-supersession.test.ts`, then `bun run verify`) is the final
composite gate, run after all four tasks land.

## References

- Issue: #766
- Prior scoping: `.blackhole/plans/issue-712.md` (original leg-2 AC, deliberately narrow)
- Enforcement site: `scripts/checks/adr-supersession.check.ts`
- V-code table: `src/references/blackhole-vcodes.md` (V-ADR-06 row)
- Pattern source: `scripts/lib/companion-file-sync.ts`
