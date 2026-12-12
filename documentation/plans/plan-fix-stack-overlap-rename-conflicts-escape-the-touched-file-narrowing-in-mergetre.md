---
type: plan
summary: "Make mergeTreeVerdict's touched-file narrowing rename-aware so rename conflicts stay conflicts"
status: archived
outcome: implemented
review_trigger: "on issue-close #2281"
created: 2026-12-11
last_updated: 2026-12-11
---

# Plan - Issue #2281

## Objective
`mergeTreeVerdict` (`scripts/lib/stack-overlap.ts:120`) must not call a pair clean when a rename-vs-edit or rename-vs-rename conflict is reported under a path absent from the `touched` intersection (PR A `x`->`y`, PR B `x`->`z`).

Approach: when `touched` is given, widen it inside `mergeTreeVerdict` with the rename sources and targets of each side. The function already holds `git`, `a` and `b`: run `git merge-base a b`, then `git diff --name-status -M --diff-filter=R <base> <rev>` per side and add both columns of every `R` line, for the side whose paths already overlap the other (simplest: add them for both sides, then conflicts are filtered against the widened set). Any git failure on this probe leaves `touched` unwidened would be unsafe, so a failed probe disables narrowing (treat `touched` as undefined). The `files` lists from the REST/refs snapshot stay untouched, so no snapshot or API change.

## Touch-Paths
- `scripts/lib/stack-overlap.ts`
- `scripts/lib/stack-overlap.test.ts`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
None. Internal helper; the `mergeTreeVerdict` doc comment is updated in place.

## Task Steps
1. Write failing real-git tests in the `mergeTreeVerdict (real git)` describe (`stack-overlap.test.ts:281`), using its `git`/`runner` helpers and `touched = sharedFiles(...)`-style sets built from each branch's plain `--name-only` list (new names only): rename-vs-rename (`x`->`y` vs `x`->`z`) and rename-vs-edit (`x`->`y` vs edit of `x`) must return `conflict`. Keep the existing touched-narrowing tests (lines 351, 390) green.
2. In `mergeTreeVerdict`, build the widened touched set from rename probes; fall back to no narrowing if a probe fails. Update its doc comment (`:117`).
3. Verify: `bun test scripts/lib/stack-overlap.test.ts`, typecheck, lint.

## Task Breakdown
- [ ] **TDD Baseline Verification**: run `bun test scripts/lib/stack-overlap.test.ts` first. — **AC**: pass/fail counts quoted.
- [ ] **Write Failing Tests**: rename-vs-rename and rename-vs-edit real-git fixtures. — **AC**: both fail on current code with `clean` instead of `conflict`.
- [ ] **Implement**: rename-aware touched widening in `mergeTreeVerdict`, edits only in Touch-Paths. — **AC**: new tests pass, existing narrowing tests (disjoint stale-base conflict stays clean) still pass; no file outside Touch-Paths modified.
- [ ] **Verify Integrity**: full suite, typecheck and lint. — **AC**: all green, output quoted.

## Sprint Contract
Issue AC1: rename sources and targets count toward the `touched` intersection. AC2: real-git rename-vs-rename and rename-vs-edit fixtures stay conflicts.
