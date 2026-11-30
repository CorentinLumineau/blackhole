---
type: plan
summary: "Missing-heading insertion fix for the ARCHITECTURE.md constraint append in the carry-step (issue #1401): append a new Active Constraints section instead of splicing at offset 20"
status: current
review_trigger: "on file change"
created: 2026-11-23
last_updated: 2026-11-23
---

# Plan - Issue #1401

## Objective
`appendConstraintBulletIfAbsent` (`scripts/lib/carry-staged-artifacts.ts:176-188`) must never splice
the staged Active Constraints bullet into the middle of a consumer `ARCHITECTURE.md`. Today
`indexOf('## Active Constraints')` returning `-1` yields `insertAt = -1 + 21 = 20`, so the bullet lands
at character offset 20 (verified on 13c34e83). When the heading is absent, append a new
`## Active Constraints` section at the end of the file containing the bullet; the heading then exists, so
a re-carry dedups on the citation suffix (idempotent). Pareto: Gain 5 x (11 - Effort 1) = 50 (>= 30).

Root cause (V-FIX-01): the insertion offset is computed from `indexOf` without a not-found branch; the
dedup helper `activeConstraintsBullets` (167-174) returns `[]` for a missing heading, so the append
always runs. The caller (`carryManifest`, lines 369-372, passes `''` for an absent file) needs no change:
an empty file also reaches the new branch and yields `## Active Constraints\n<bullet>\n`.

Design decision: append-a-section rather than skip-with-reason. A skip silently drops a constraint the
ADR/analyze route promised to carry (V-AUTO-02/V-AUTO-03 semantics) and exits 1 when it is the only
entry; an appended trailing section leaves every existing byte untouched and is idempotent. If the owner
prefers skip, only the not-found branch changes.

## Touch-Paths
- `scripts/lib/carry-staged-artifacts.ts` — ONLY `appendConstraintBulletIfAbsent` (lines 176-188 on
  13c34e83; line numbers shift after #1390 lands, locate by name). Nothing else in the file: the import
  (line 3), `appendPipeTableRowIfAbsent` (190-203, owned by #1390), the `carryManifest` ternary
  (369-372, owned by #1390) and the root-INDEX handling (owned by #1388) are untouched, so the three
  stacked PRs have disjoint hunks.
- `scripts/lib/carry-staged-artifacts.test.ts` — new tests inside the existing `append_row dedup —
  ARCHITECTURE.md bullet-list discriminator` describe block (lines ~224-257), plus one `carryManifest`
  case; no edits to existing tests.
- No `src/**` file is touched, so no dist regeneration is needed beyond `bun run build` refreshing the
  committed mirror `plugins/blackhole-claude/scripts/lib/carry-staged-artifacts.ts` (per
  `scripts/lib/build/targets.ts`).

## Documentation Impact
None — internal carry-step behaviour; no `documentation/` doc or companion file describes the missing-heading case (route `docs_impact: false`).

## Task Steps
1. **Baseline (TDD)**: pre-flight (`MemAvailable`, load), then run ONLY `scripts/lib/carry-staged-artifacts.test.ts` through `with-test-lock`. — **AC**: pass/fail counts quoted; the full suite and `bun run verify` are left to CI on the PR.
2. **Write failing tests first** in the ARCHITECTURE.md describe block of `scripts/lib/carry-staged-artifacts.test.ts`:
   (a) `'# ARCHITECTURE\n\nSome intro text that is longer than twenty chars.\n'` + bullet -> `appended: true`, content starts with the original text unchanged and ends with `## Active Constraints\n<bullet>`; (b) the same input with the bullet NOT present anywhere before offset ~21 (`content.slice(0, 21)` equals the original's first 21 chars); (c) empty string -> content is `## Active Constraints\n<bullet>\n`; (d) second call on (a)'s output -> `appended: false`, identical content; (e) a `carryManifest` case with an `ARCHITECTURE.md` lacking the heading, asserting the carried file contains the original text verbatim and exactly one `## Active Constraints` heading. — **AC**: (a)-(c) and (e) fail before implementation because the bullet is spliced at offset 20 or no heading exists; (d) is the idempotency guard.
3. **Implement** in `appendConstraintBulletIfAbsent`: after the `alreadyCarried` check, `const at = architectureMd.indexOf(marker)`; when `at === -1` return `{ content: <architectureMd with a single trailing newline ensured, blank line separator when non-empty>, + '## Active Constraints\n' + stagedBullet + '\n', appended: true }`; otherwise the existing splice using `at + marker.length`. Hoist `marker` to the top of the function; no new export, no signature change. — **AC**: tests from step 2 pass in the scoped run; every pre-existing test in the file still passes; `git diff` shows hunks only inside `appendConstraintBulletIfAbsent` in `carry-staged-artifacts.ts`.
4. **Syntax check and mirror**: `bun build scripts/lib/carry-staged-artifacts.ts --no-bundle --outfile=/dev/null` (no tsc/tsconfig/lint script exists), then `bun run build`. — **AC**: transpile exits 0; `git status` shows only `plugins/blackhole-claude/scripts/lib/carry-staged-artifacts.ts` regenerated besides the Touch-Paths.
5. **Verify**: re-run only the scoped test file through `with-test-lock`, push, read the CI run. — **AC**: scoped counts quoted; CI job names and statuses (full suite, `bun run verify`) on the pushed head quoted as final evidence.

## Execution Strategy & Stop Conditions
- If the diff touches `carry-staged-artifacts.ts` outside `appendConstraintBulletIfAbsent`, then stop and revert that hunk (stacking contract with #1390/#1388).
- If any pre-existing test in the ARCHITECTURE.md describe block or `scripts/architecture-constraints-carry-dedup.test.ts` changes outcome, then revert the change and re-derive the not-found branch.
- If the existing-heading path output differs by even one byte from before the change for the heading-present fixtures, then abort and revert.

## Touch-Paths Completeness Advisory
- `scripts/architecture-constraints-carry-dedup.test.ts:45-62` holds a verbatim private copy of `appendConstraintBulletIfAbsent` (same offset-20 defect). It tests the copy, not production code; out of scope here, reported as a finding.
