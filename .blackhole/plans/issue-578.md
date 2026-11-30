---
issue: #578
plan_base_commit: de0c14f
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #578

## Objective

`.gitignore:6` is a bare `build/`, which matches a directory named `build` at any depth,
including `scripts/lib/build/` — a tracked source directory holding the repo's Numeric-fact
SSOT (`facts.ts`). A new file dropped into that directory is silently skipped by `git add -A`
(exit 0, no warning), which will bite the moment `facts.ts` is next split (already targeted by
open issues #545 and #482). Fix: root-anchor the pattern to `/build/` so it only matches a
repo-root `build/` directory, and pin the fix with a colocated test that fails today and passes
after the fix.

**Design decisions verified empirically (`de0c14f`, reproduced in a scratch worktree — see
Task 1 evidence), not assumed:**

1. **`!.agents/build/` (line 12) stays.** Root-anchoring `/build/` no longer matches
   `.agents/build/` (it's not root-level), but `.agents/*` (line 10) independently matches every
   direct child of `.agents/`, `.agents/build/` included. Removing the negation would silently
   re-ignore `.agents/build/` through the *other* pattern. Verified by constructing a 3-line
   gitignore (`/build/`, `.agents/*`, `!.agents/build/`) in an isolated scratch git repo: with the
   negation, `.agents/build/probe.ts` is NOT ignored; deleting the negation line and re-running
   the identical check, it IS ignored (`.gitignore:2:.agents/*`). The negation is load-bearing for
   a pattern unrelated to the one this issue fixes.
2. **`/dist/` gets root-anchored too**, same PR. No tracked `dist/` path exists today so this is
   currently a no-op, but it is the same one-character latent trap in the same file the issue
   itself flags as the reason #558/#562/#565 became real incidents — leaving a known-identical
   collision unfixed in a file already being edited for the sibling case fails the spirit of the
   fix for zero added effort (not a V-YAGNI-01 violation: this isn't a speculative feature, it's
   closing the same defect class the diff is already touching).

## Touch-Paths
- `.gitignore`
- `scripts/verify.gitignore-scope.test.ts` (new colocated test — not a registered check module,
  so it does not bump `EXPECTED_CHECK_COUNT` in `scripts/lib/build/facts.ts`, which is hot-file
  locked to sibling PR #576/#558 this wave)

## Documentation Impact
None — this is a one-character `.gitignore` anchoring fix plus a colocated regression test. No
file under `documentation/` describes `.gitignore` scope conventions, and neither
`ARCHITECTURE.md` nor `AGENTS.md` references ignore-pattern behavior. Matches the route's
`docs_impact: false`.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run scripts/with-test-lock.ts -- bun test` (or the
  project's equivalent `with-test-lock` wrapper invocation) to confirm the pre-change baseline.
  — **AC**: output quoted showing **52/52 checks** and **1112 tests / 0 fail**, matching the
  stamped `plan_base_commit: de0c14f` baseline.

- [ ] **Write Failing Test**: Add `scripts/verify.gitignore-scope.test.ts`. It must assert that
  `git ls-files | git check-ignore --no-index --stdin` (run with `spawnSync`, `cwd:
  path.resolve(import.meta.dirname, '..')`, matching this repo's existing `detect-frontend.test.ts` /
  `detect-monorepo.test.ts` convention for shelling out to git) produces **empty stdout** on the
  live repo. **`--no-index` is mandatory** — `git ls-files | git check-ignore --stdin` (without
  it) always returns empty because git exempts already-tracked files from ignore rules, which is
  exactly why this collision went unnoticed; the test must use `--no-index` to see it. **The `-v`
  flag must NOT be added** — verified empirically that `-v` also prints paths whose *decisive*
  matching pattern is a negation (e.g. `.gitignore:16:!.gemini-plugin/plugin.json
  .gemini-plugin/plugin.json`), which are not actually ignored; adding `-v` would produce a false
  positive on that unrelated, correctly-configured negation and the test must not regress it.
  — **AC**: run the new test against the current (unfixed) `.gitignore` and confirm it fails,
  listing the 9 `scripts/lib/build/*.ts` paths as the violation (reproduced manually via
  `git ls-files | git check-ignore --no-index --stdin` on `de0c14f`, which lists exactly those 9
  files).

- [ ] **Implement Minimal Fix**: In `.gitignore`, change line 5 `dist/` → `/dist/` and line 6
  `build/` → `/build/`. Do not touch line 10 (`.agents/*`) or line 12 (`!.agents/build/`) — see
  Objective, Design decision 1, for why the negation is still required after this change.
  — **AC**: `git check-ignore -v --no-index scripts/lib/build/facts.ts` reports no match (empty
  output, exit 1); the test from the previous task now passes.

- [ ] **Verify Probe-File Staging**: Create a throwaway file under `scripts/lib/build/` (e.g.
  `scripts/lib/build/__probe.ts`) and run `git add scripts/lib/build/__probe.ts` **without** `-f`.
  Confirm it stages cleanly, then remove it from the index and disk before finishing (`git reset
  HEAD scripts/lib/build/__probe.ts && rm scripts/lib/build/__probe.ts`) so no stray file is left
  behind.
  — **AC**: `git add` exits 0 with no "ignored by one of your .gitignore files" warning; `git
  status --porcelain` is clean after cleanup.

- [ ] **Verify Integrity**: Re-run the full suite through `with-test-lock`.
  — **AC**: **52/52 checks** still pass (unchanged — no new registered check module was added,
  per scope boundary), and the full test count is **1113 / 0 fail** (1112 baseline + the 1 new
  test in `scripts/verify.gitignore-scope.test.ts`). Quote both counts in the completion evidence.

## Sprint Contract

Definition of done for this issue is exactly the five ACs above: baseline captured, a test that
demonstrably fails against the unfixed `.gitignore` and passes against the fixed one, the
one-line-times-two `.gitignore` edit with the negation left untouched (with reasoning recorded),
a manual probe-file staging confirmation, and a clean full-suite re-run at 52 checks / 1113 tests.
No task in this plan falls back to the blanket "all tests and linters pass" definition — every
task carries its own narrower AC.
