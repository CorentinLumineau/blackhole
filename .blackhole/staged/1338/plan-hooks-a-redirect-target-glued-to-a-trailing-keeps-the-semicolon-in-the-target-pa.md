---
type: plan
summary: "Regression-pin plan for issue 1338: redirect targets glued to a clause separator in the bash write guard"
status: current
review_trigger: "on file change"
created: 2026-11-23
last_updated: 2026-11-23
---

# Plan - Issue #1338

## Objective
Issue #1338 reports that a redirect target glued to a clause separator (`> f;`, `> f&&`, `>f|cat`) keeps the separator in the target path. **Verified on main (13c34e83): the wrong-path defect is not reproducible.** `evaluateBashWriteTargets` already scopes `findRedirectTargets` to one clause at a time (`bash-write-target-guard.js:1732`, fed by the quote-aware `clauseRanges`, lines 233-254), so `REDIRECT_RE`'s `(\S+)` can never reach past an unquoted `;`, `&` or `|`. The observed 0.30.1 false deny came from an older whole-command scan. This is not a PR #1360 effect (that PR changed cp/install/mv operands, #1347), and `git log` shows no hooks commit named for it.

Probe run on main (one-off `bun run`, throwaway worktree), command -> verdict:
- `echo x > <wt>/f;`, `echo x > <wt>/f; echo y`, `echo x > <wt>/f&&echo y`, `echo x ><wt>/f|cat`, `echo x > <wt>/f&`, `(echo x > <wt>/f)` -> `null` (allowed, correct)
- same shapes against the main clone (`> <main>/f;`, `&&true`, `>…|cat`) -> `block / bash-outside-assigned-worktree` (correct)
- `echo x > "<wt>/f;x"`, `'<wt>/f;x'`, `<wt>/f\;x` -> `null` (quoted/escaped `;` stays literal, correct)

So there is no red-first failing input on main. Honest scope: pin the behaviour with regression rows (the issue's row list) so a future splitter or `REDIRECT_RE` change cannot reintroduce it. No source change, so no `templates/hooks/**` diff and **no `package.json` version bump** (V-PLUGIN-01 does not fire). If the implementer finds any row red on main, stop and re-plan (see Stop Conditions); the fix would then be in `templates/hooks/**` and would need a version bump, a merge-time owner gate (`needs-chef`).

Pareto: Gain 4 (regression pin on a security guard, closes a stale open issue), Effort 1 (one test file) -> Priority 4 x 10 = 40 >= 30.

### Related finding, out of scope (file separately, do not fold in)
A quoted target containing whitespace (`> "<wt>/f; "`, `> "<wt>/a b"`) returns `warn / bash-write-target-unresolvable` on main for in-worktree AND main-clone paths, because `REDIRECT_RE` captures `\S+` and cuts a quoted target at the first space (`bash-write-target-guard.js:449`). This is fail-safe (never a wrong-path allow) but an outside-worktree quoted-with-space write degrades from block to warn. It is the issue's `> "f; "` row, but it is a whitespace-in-quoted-target defect, not a separator one; do not pin its current warn tier as expected behaviour. Recommend a separate issue.

## Touch-Paths
- `scripts/hooks-bash-write-redirect-separators.test.ts` (new; tests only)

Untouched, explicitly out of scope: `templates/hooks/**`, `package.json`, and open hook-guard issues #1284, #1342, #1344, #1347, #1350, #1353, #1366.

## Documentation Impact
None — tests only; no behaviour, public interface or hook README change.

## Task Steps
1. Create `scripts/hooks-bash-write-redirect-separators.test.ts`, modelled on `scripts/hooks-bash-write-redirects.test.ts` (`withLinkedWorktree`, `guard().evaluateBashWriteTargets`).
2. Allow rows, target inside the worktree, each expecting `null`: `echo x > T;`, `echo x > T; echo y`, `echo x > T&&echo y`, `echo x >T|cat`, `echo x > T&`, `(echo x > T)`.
3. Deny rows, same shapes with T under the main clone, each expecting `{tier:'block', pattern_id:'bash-outside-assigned-worktree'}`.
4. Literal rows: `echo x > "T;x"`, `echo x > 'T;x'`, `echo x > T\;x` inside the worktree expect `null`; the same under the main clone expect block (proves the `;` stays in the path rather than ending it).
5. Confirm each row passes on current main (these are pins, not red tests) and that each fails when `REDIRECT_RE` is run over the whole command instead of per clause (mutation check, run locally on one row only).

## Codebase Conventions
Hook test files are `scripts/hooks-bash-write-*.test.ts`, bun:test, fixtures from `scripts/lib/test-fixtures.ts`. No mocks of the guard internals; call `evaluateBashWriteTargets` through `require` of the live template file.

## Threat screen (STRIDE-lite, `security_review_required: true`)
1. Touches auth/authz? No. 2. Reads or writes user data? No. 3. Adds or modifies an endpoint? No. All three no; Quick Track stands, `threat_screen_passed: true`. The change adds tests to an existing containment guard and alters no runtime code, so it adds no attack surface. The residual weakness (quoted-with-space targets warn instead of block) is pre-existing, out of scope, and fail-safe-by-warn only.

## Execution Strategy & Stop Conditions
- If any allow, deny or literal row is red on main, stop, re-plan as a source fix in `templates/hooks/pretooluse/utils/bash-write-target-guard.js` (needs `package.json` bump, owner gate `needs-chef`).
- If the new file needs a Touch-Path outside the list above, stop and ask.

## Merge-time owner gate
None expected (no version bump). If the implementer re-plans to a source fix, V-PLUGIN-01 requires a `package.json` version bump, which is owner-gated (`needs-chef`).

## Task Breakdown
- [ ] **TDD Baseline Verification**: run only the existing `scripts/hooks-bash-write-redirects.test.ts` through `with-test-lock`. — **AC**: pass count quoted; CI on the pushed head is the full-suite evidence.
- [ ] **Write regression rows**: author the allow, deny and literal rows from Task Steps 2-4. — **AC**: `bun test scripts/hooks-bash-write-redirect-separators.test.ts` shows 0 failures and at least 15 rows (6 allow, 6 deny, 6 literal).
- [ ] **Mutation check**: temporarily scan the whole command in `findRedirectTargets` callsite on one row, confirm red, revert. — **AC**: row fails for the expected reason (target contains `;`), and `git diff --stat` afterward lists only the new test file.
- [ ] **Verify Integrity**: lint/typecheck the new file; push and read CI. — **AC**: CI green on the pushed head, job name and status quoted.

## Sprint Contract
Per-task ACs above. Done = new test file only in the diff, no `templates/hooks/**` or `package.json` change, CI green.
