---
plan_base_commit: ec5c2234408a9994ccd4bf767db5561a418a8dbb
track: quick
task_type: bugfix
---

# Plan: issue #791 — unpinned `localeCompare` in `promote-review-artifact.ts`

## Objective

Replace the locale/ICU-dependent `String.prototype.localeCompare()` comparator at
`scripts/lib/promote-review-artifact.ts:103` with the byte-order-safe form already
established at `scripts/lib/check-common.ts:128` (`byPathByteOrder`, fixed by
PR #790/issue #743), add a regression test that a lowercase-hyphenated-only fixture
set cannot catch, and confirm no other `scripts/` `localeCompare` use needs the same
fix. `check-common.ts` is out of scope — its comparator is already fixed; do not
touch it.

## Touch-Paths

- `scripts/lib/promote-review-artifact.ts` — the comparator at line 103 (AC1)
- `scripts/promote-review-artifact.test.ts` — new regression test (AC2)
- `fixtures/promote-review-artifact/` — new fixture file(s) carrying a case-variant
  and an underscore `file` value (AC2)

No other file needs a code change. The AC3 sweep (below) found no other live
`localeCompare` call in `scripts/` — `check-common.ts`/`check-common.test.ts` only
*mention* `localeCompare` in comments explaining why it was rejected there (issue
#743); they contain no call to fix or exempt.

## Documentation Impact (`docs_governance.enabled: true`)

None — this is an internal comparator bugfix with no public interface, schema, or
companion-doc surface. `queue.json` route already carries `docs_impact: false`.

## Task Steps

1. **AC1 — fix the comparator.**
   In `scripts/lib/promote-review-artifact.ts:103`, replace:
   ```ts
   return a.file.localeCompare(b.file);
   ```
   with the byte-order-safe form used at `scripts/lib/check-common.ts:128`:
   ```ts
   return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
   ```
   **Test**: `scripts/promote-review-artifact.test.ts`'s existing
   `selectReviewFindings` describe block continues to pass unmodified (it currently
   only asserts on `ids.sort()`, not row order, so it does not itself prove the fix
   — AC2's new test is the one that proves it).

2. **AC2 — regression test that current fixtures cannot catch.**
   Every existing `file` value across `fixtures/promote-review-artifact/*.json` is
   lowercase-hyphenated (confirmed by sweep: `scripts/bar.ts`, `scripts/baz.ts`,
   `scripts/foo.ts`, `scripts/lib/concern-slug.ts`,
   `scripts/lib/promote-review-artifact.ts`, `scripts/lib/review-aggregate.ts`,
   `scripts/qux.ts`) — `localeCompare` and byte-order comparison agree on that set,
   so none of them would fail before the fix. Add a new fixture,
   `fixtures/promote-review-artifact/case-and-underscore-ledger.json`, with two
   same-severity `BLOCK` findings differing only in `file`:
   - `"scripts/Zeta.ts"` (capital `Z`)
   - `"scripts/apple_file.ts"` (underscore)

   Under ICU default-locale `localeCompare`, `"a"` (lowercase) commonly sorts before
   `"Z"` in a case-insensitive collation, and `_` collates differently relative to
   letters than its byte value (`0x5F`) would — this is exactly the ICU-vs-byte-order
   divergence `check-common.ts:122-124`'s comment already documents for the sibling
   comparator. Byte-order comparison sorts by UTF-16 code unit: `Z` (0x5A) sorts
   before `a`/`apple_file` (0x61) unconditionally, and `_` (0x5F) has a fixed
   position relative to letters.

   Add to `scripts/promote-review-artifact.test.ts`, in the `selectReviewFindings`
   describe block:
   ```ts
   test('sorts by byte order, not locale collation (case + underscore, issue #791)', () => {
     const selected = selectReviewFindings(caseAndUnderscoreLedger, <issue>, <pr>);
     expect(selected.map((f) => f.file)).toEqual(['scripts/Zeta.ts', 'scripts/apple_file.ts']);
   });
   ```
   **Mutation check, both directions (AC2's own requirement)**:
   - **Fails against `localeCompare`**: temporarily revert the comparator to
     `a.file.localeCompare(b.file)` and confirm this new test fails (default ICU
     collation orders `apple_file.ts` before `Zeta.ts` — case-insensitive, letter
     before underscore-as-separator). Do not leave this revert in place; it is a
     verification step only, run once during implementation and reported in the
     PR, not a permanent test mode.
   - **Passes after the fix**: with the AC1 byte-order comparator in place, the test
     asserts the exact order above and passes.
   Both directions must be demonstrated before this task is considered done —
   record the before/after run output in the PR description.

3. **AC3 — sweep `scripts/` for other unpinned `localeCompare` uses.**
   Already run as part of planning; recorded here so the implementer does not need
   to re-derive it:

   | File:line | Context | Feeds a committed artifact? | Disposition |
   |---|---|---|---|
   | `scripts/lib/promote-review-artifact.ts:103` | `selectReviewFindings` sort comparator | Yes — feeds `documentation/reviews/review-*.md`, a committed artifact | **Fixed by AC1** (this plan) |
   | `scripts/lib/check-common.ts:122-124` | Comment explaining why `localeCompare` was *rejected* in favor of `byPathByteOrder` | N/A — comment text, not a live call | No action — not a `localeCompare` call |
   | `scripts/lib/check-common.test.ts:173` | Comment explaining an ICU collation caveat in a test | N/A — comment text, not a live call | No action — not a `localeCompare` call, and `check-common.ts`/`.test.ts` are explicitly out of scope for this issue |

   No other `.localeCompare(` occurrence exists anywhere under `scripts/`
   (`grep -rn "localeCompare(" scripts/` returns exactly the one line above plus the
   two comment lines). No human-terminal-display-only use exists in `scripts/` to
   exempt — the sweep is exhaustive at "nothing else found," not "found and
   exempted."
   **Test**: re-run `grep -rn "localeCompare(" scripts/` after AC1's edit lands and
   confirm the only remaining `(` — i.e. call-shaped — match is none (the two
   surviving hits are comment prose, no trailing `(`-call). This is the
   grep-to-zero check for this AC.
   - **Scope**: `scripts/` directory, recursive, `.ts`/`.js` files only (matches the
     issue body's stated sweep scope).
   - **Exemption clause**: none declared, because none was needed — every hit found
     was either the AC1 target itself or a non-call comment. A future
     human-terminal-display-only `localeCompare` use added to `scripts/` after this
     PR would be evaluated fresh, not covered by this plan's clean sweep.

4. **AC4 — confirm `check-common.ts` untouched and comparators agree in shape.**
   Do not edit `scripts/lib/check-common.ts` or `scripts/lib/check-common.test.ts`.
   After AC1's edit, both comparators use the identical byte-order form:
   - `scripts/lib/check-common.ts:128`: `(a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)`
   - `scripts/lib/promote-review-artifact.ts:103` (post-fix): `a.file < b.file ? -1 : a.file > b.file ? 1 : 0`
   Same three-way byte-order comparison shape, different field name (`path` vs
   `file`) — no further unification needed (V-KISS-01: introducing a shared helper
   for a 1-line comparator used twice is not justified, V-INT-02 does not apply
   since neither reimplements the other, they're independent call sites with the
   same shape by design).
   **Test**: `git diff --stat` (or the PR's file list) shows zero changes to
   `scripts/lib/check-common.ts` / `scripts/lib/check-common.test.ts`.

## References

- Prior fix for the identical pattern: PR #790 / issue #743
  (`scripts/lib/check-common.ts:128`, `byPathByteOrder`).
- ICU-vs-byte-order rationale already documented in-repo:
  `scripts/lib/check-common.ts:122-124`.
