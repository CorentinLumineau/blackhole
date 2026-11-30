---
issue: #675
plan_base_commit: 465b2be211593faa6617c28aba108ea4d3718be1
track: quick
task_type: bugfix
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #675

## Objective

Fix `needsAgentsSymlinkRepair` / `repairAgentsSymlink` in `scripts/lib/companion-file-sync.ts`
(implement-time Companion-file Sync, `V-ADA-05` repair path) so a root `AGENTS.md` that already
exists as a **distinct regular file** (not a `CLAUDE.md` symlink — e.g. Cursor Cloud
instructions in a consumer repo) is left untouched instead of being unlinked and replaced with a
symlink to `CLAUDE.md`. A genuinely broken/misdirected symlink still gets repaired; only the
"regular file already there" case is now skipped.

## Touch-Paths

- `scripts/lib/companion-file-sync.ts`
- `scripts/companion-file-sync.test.ts`
- `src/references/companion-file-sync.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `src/references/companion-file-sync.md` § Triggers, "Root `V-ADA-05`" table (~lines 53-64) —
  the `File state` predicate row currently reads "Root `AGENTS.md` absent, a regular file, or a
  symlink whose resolved target is not `CLAUDE.md`". Update to: "Root `AGENTS.md` absent, or a
  symlink whose resolved target is not `CLAUDE.md` — a regular, non-symlink `AGENTS.md` is left
  untouched (not repaired)." This is a same-PR doc fix for the trigger table this bug report
  cites as already-wrong (V-DOCSYNC-01).

## Task Steps

1. **TDD baseline** — Run `bun test scripts/companion-file-sync.test.ts` and quote the pass/fail
   count before making any change (baseline currently has a test that asserts the buggy
   behavior — see step 3).

2. **Fix `needsAgentsSymlinkRepair` (`scripts/lib/companion-file-sync.ts:111-123`)** — Change the
   guard so a root `AGENTS.md` that exists and is **not a symlink** (regular file, or any other
   non-symlink entry — `fs.lstatSync(agentsPath).isSymbolicLink() === false`) returns `false`
   ("no repair needed" / "not our repair target"), instead of the current `true`. Keep the
   existing behavior for the two cases that must still trigger repair: `AGENTS.md` absent →
   `true`; `AGENTS.md` is a symlink whose resolved target is not `CLAUDE.md` → `true`.
   [NEEDS CLARIFICATION: the function's current dead-ish branch (`if (!stat.isSymbolicLink())
   return true` after the `isFile()` check) also covered non-file, non-symlink entries (e.g. a
   directory named `AGENTS.md`). This plan folds that case into "leave untouched" too — same as
   a regular file — since the issue's AC only distinguishes "distinct regular file" from
   "correct/incorrect symlink" and a directory is at least as clearly "not our repair target" as
   a plain file. Flagging in case the issue author wants directory-shaped `AGENTS.md` treated as
   still-needing-repair, which would need a narrower `stat.isFile() && !stat.isSymbolicLink()`
   check instead of the broader `!stat.isSymbolicLink()` check this plan proposes.]

3. **Fix `repairAgentsSymlink` (`scripts/lib/companion-file-sync.ts:140-178`)** — Defense in
   depth for direct callers (the function is exported and unit-tested independently of
   `needsAgentsSymlinkRepair`'s gate): when `AGENTS.md` exists and `fs.lstatSync(agentsPath)` is
   **not** a symlink, return `[]` immediately — do not call `fs.unlinkSync`, do not touch
   `CLAUDE.md`, do not create the symlink. Move the existing `if (!fs.existsSync(claudePath))
   { ... create CLAUDE.md ... }` block to run only after this early-return check (so a skipped
   repair does zero filesystem writes, not a partial CLAUDE.md-created-but-AGENTS.md-untouched
   state). Keep the existing broken-symlink branch (`stat.isSymbolicLink()` true, wrong target →
   `fs.unlinkSync` then recreate) unchanged — that case is still a legitimate repair target, not
   a "distinct regular file".

4. **Update the existing test that encodes the bug**
   (`scripts/companion-file-sync.test.ts:111-126`, `'broken AGENTS.md + agent-surface diff
   creates CLAUDE.md and symlink'`) — this test's fixture writes a **regular file** (`'stale
   regular file\n'`) to `AGENTS.md` and currently asserts it gets replaced with a symlink; that
   assertion is exactly the bug. Rewrite it to assert the new, correct behavior: a regular-file
   `AGENTS.md` is left untouched by `runCompanionFileSync` even when the diff has an
   agent-surface trigger (`needsAgentsSymlinkRepair` returns `false`; no `CLAUDE.md` created; no
   repairs returned; `AGENTS.md` content and file-type unchanged on disk). Rename the test title
   to reflect the new semantics (e.g. `'regular-file AGENTS.md is left untouched — not repaired
   even with agent-surface diff'`).

5. **Add a new test for the still-valid repair case** — a **broken/misdirected symlink** (e.g.
   `AGENTS.md` symlinked to some other file, or a dangling symlink target) with an agent-surface
   diff still triggers `needsAgentsSymlinkRepair(repo) === true` and `runCompanionFileSync`
   produces the `CLAUDE.md` + `AGENTS.md`-resymlinked repairs. This preserves coverage for the
   genuine repair path now that the "regular file" fixture (step 4) no longer exercises it.

6. **Update `src/references/companion-file-sync.md`** per the Documentation Impact section
   above.

7. **Build + verify** — `bun run build` (dist trees for `src/references/companion-file-sync.md`
   per `scripts/lib/build/targets.ts`), then `bun run verify` and `bun test
   scripts/companion-file-sync.test.ts` (plus the full `bun test` suite once, per Quality
   Gates); quote pass/fail counts in completion evidence.

## Sprint Contract

All tasks pass when: `needsAgentsSymlinkRepair` returns `false` for an existing non-symlink
`AGENTS.md` (Task 2 AC); `repairAgentsSymlink` performs zero filesystem writes when called
against an existing non-symlink `AGENTS.md` (Task 3 AC); the rewritten test in
`scripts/companion-file-sync.test.ts` passes and asserts the untouched-file behavior (Task 4 AC);
the new broken-symlink test passes and asserts the repair still fires (Task 5 AC); the doc
Triggers table matches the corrected code (Task 6 AC); `bun run build && bun run verify && bun
test scripts/companion-file-sync.test.ts` all pass with zero regressions (Task 1/7 AC — baseline
vs. final pass/fail counts quoted).

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/companion-file-sync.test.ts` before
  any edit. — **AC**: pass/fail counts quoted in completion evidence (baseline expected: all
  current tests pass, including the soon-to-be-rewritten bug-encoding test).
- [ ] **Fix `needsAgentsSymlinkRepair`**: Regular-file (non-symlink) `AGENTS.md` returns `false`.
  — **AC**: `needsAgentsSymlinkRepair(repo)` returns `false` when `AGENTS.md` is a plain regular
  file at `repo`, and still returns `true` for absent-file and wrong-target-symlink cases
  (existing coverage in `scripts/companion-file-sync.test.ts`).
- [ ] **Fix `repairAgentsSymlink`**: Early-return no-op on non-symlink `AGENTS.md`. — **AC**:
  calling `repairAgentsSymlink(repo, name)` against a repo with a regular-file `AGENTS.md`
  returns `[]`, leaves `AGENTS.md`'s content/type unchanged, and does not create `CLAUDE.md`.
- [ ] **Rewrite bug-encoding test**: Update
  `'broken AGENTS.md + agent-surface diff creates CLAUDE.md and symlink'` in
  `scripts/companion-file-sync.test.ts`. — **AC**: renamed test passes, asserting
  `runCompanionFileSync` produces no repairs and leaves the regular-file `AGENTS.md` untouched.
- [ ] **Add broken-symlink repair test**: New test in `scripts/companion-file-sync.test.ts`. —
  **AC**: a symlinked-but-wrong-target `AGENTS.md` with an agent-surface diff still produces
  `CLAUDE.md` + re-symlinked `AGENTS.md` repairs (`needsAgentsSymlinkRepair` returns `true`
  beforehand).
- [ ] **Update `src/references/companion-file-sync.md`**: Correct the Root `V-ADA-05` Triggers
  table's `File state` predicate row. — **AC**: row text no longer claims a regular-file
  `AGENTS.md` is a repair trigger; matches Task 2/3's corrected code.
- [ ] **Verify Integrity**: `bun run build && bun run verify && bun test
  scripts/companion-file-sync.test.ts`. — **AC**: build succeeds with no diff outside declared
  dist trees, `verify` clean, full `companion-file-sync.test.ts` suite green.
