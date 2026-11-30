---
issue: #130
plan_base_commit: 7c32c17
track: standard
---

# Plan - Issue #130

## Objective

Add a structural verify check — `checkDesignTrackTemplate` (`V-DESIGN-01`) — to
`scripts/verify.ts` that asserts `src/agents/planner.md` still declares all 8 required Design
Track section headings. This is the exact regression-proofing Decision Record 2 of
`.blackhole/plans/issue-115.md` deliberately deferred out of #115's scope ("file a follow-up
issue after this PR merges, do not fold it in here") because the root cause of the original gap
(#94/#101 shipping a thin "ADR-lite" note with the real x-design substance silently dropped) was
that nothing automated caught the drop for weeks. This check closes that gap for good: any future
edit to `planner.md`'s Design Track section that drops a required heading now fails `bun run
verify` immediately.

**Pareto**: Gain 6 (regression-proofs against the exact silent-content-drop failure mode that
triggered the full ADR-004 fidelity audit) × (11 − Effort 2) = 54 ≥ 30. Proceeding.

## Touch-Paths

- `scripts/verify.ts` — new `checkDesignTrackTemplate` check function + registration in `main()`.
- `src/references/ground-truth.md` — bump `verify_check_count` 18 → 19; add the new check's row
  to the "Verify checks" table.
- `scripts/verify.design-track.test.ts` — **new file**, not listed in the issue's declared
  Touch-Paths but required by `V-TEST-01/02` (new logic must be tested, tests written first).
  Colocating the test next to `verify.ts` matches this project's established convention
  (`scripts/verify.build.test.ts`, `scripts/verify.checkpoint.test.ts` already exist this way) —
  this repo's own precedent overrides the generic global "tests go in `tests/`" guidance at this
  touchpoint (`V-INT-01`). See Decision Record below.

**Explicitly out of scope**: `src/references/blackhole-vcodes.md`. `V-DESIGN-01` is a
**check-ID**, not a content V-code — the existing check IDs (`V-TOOLS-01`, `V-DELEG-01`,
`V-BUILD-01`, `V-GROUND-01`, etc.) are a separate namespace from the rows in
`blackhole-vcodes.md`, and none of those existing check IDs appear in that table either. Adding a
row there is unnecessary and would be scope creep (`V-SCOPE-02`).

**No `bun run build` regen needed**: confirmed `scripts/build.ts` does not reference
`ground-truth.md` or `verify.ts` in `AGENT_MD_FILES`/`AGENT_YAML_FILES` — neither file is part of
the per-target distribution pipeline. Only `bun test` and `bun run verify` gate this change.

## Critical Files

- `scripts/verify.ts` — this is the CI gate script for the entire backlog campaign; every
  in-flight issue's PR depends on `bun run verify` passing. Two failure modes to guard against
  when editing:
  1. Forgetting to add the `checkDesignTrackTemplate();` call inside `main()` — the check would
     exist but never run, silently passing 0 assertions.
  2. Letting `results.length` (now 19 after registration) drift out of sync with
     `ground-truth.md`'s `verify_check_count` — `main()`'s existing drift guard
     (`if (results.length !== expectedChecks) console.warn(...)`) only warns, it does not fail
     the exit code, so this drift is easy to introduce silently. Update both files in the same
     commit.

## Codebase Conventions

| Concern | Established pattern | Where |
|---|---|---|
| Structural check shape | A named `const checkX = () => { ... read one or more src files ...; if (errors.length) fail('V-CODE', detail); else pass('V-CODE'); }` function, called once from `main()` in registration order | `scripts/verify.ts` `checkDelegationContracts` (lines 117–143) — issue's own named mirror target |
| Pure-function extraction for testability | Check functions with non-trivial matching logic export a pure, side-effect-free helper (no `fs` reads, no `fail`/`pass` calls) that the impure `checkX` wrapper calls; the pure helper is what gets unit-tested, the wrapper itself is exercised end-to-end by `bun run verify` against the real files, not by a unit test | `extractCheckpointTemplateKeys` (verify.ts:631, tested in `verify.checkpoint.test.ts`), `detectBuildOutputDrift`/`evaluateBuildCheck` (verify.ts:704/716, tested in `verify.build.test.ts`) |
| Ground-truth registration | Any new check bumps `ground-truth.md`'s `verify_check_count` and adds a row to the "Verify checks" table with a one-line description | `src/references/ground-truth.md` § Verify checks (verified by `checkGroundTruth`/`V-GROUND-01`, though that function does not itself count `main()`'s registered checks — the `expectedChecks` comparison in `main()` does) |
| File-read helper | Use the existing `read(rel: string)` helper (`path.join(root, rel)` + utf-8 read) rather than a fresh `fs.readFileSync` call | `scripts/verify.ts` line 22 |
| Colocated test files | `scripts/<name>.test.ts` sits next to `scripts/<name>.ts`, imported via `bun:test` `describe`/`test`/`expect`, testing exported pure functions with inline string fixtures | `scripts/verify.build.test.ts`, `scripts/verify.checkpoint.test.ts`, `scripts/doctor.test.ts` |

**Convention this issue must reuse verbatim, not reinvent** (`V-INT-01`): the exact heading
strings the check asserts must be copied verbatim from `src/agents/planner.md`'s Design Track
file template (lines 233–258), not re-derived from the issue body's shorthand. The issue body
writes "Options+Trade-off Matrix" (no space); the actual heading in `planner.md` is
`## Options + Trade-off Matrix` (with spaces on both sides of `+`). Use the file's exact text —
the `## Design Track file template` fenced block, source of truth for the artifact shape:

```
## Requirements Framing
## Options + Trade-off Matrix
## Adversarial Evaluation
## Component Decomposition
## Design Principles Validation
## Refactoring Impact Analysis
## Assumption Audit
## Gate
```

## Database/API Schema Changes

None. This issue adds a build/verify-time structural assertion only — no runtime schema, no
`worker-schemas.md` JSON envelope change, no `fixtures/worker-json/*` change. `V-API-01` is
satisfied by this explicit no-change declaration.

## Execution Strategy & Stop Conditions

- If the 8 heading strings extracted from `planner.md`'s current fenced template block do not
  literally match the 8 names in this plan's Codebase Conventions section (e.g. because #115 or a
  later PR changed the heading text after this plan was written) — **STOP** and re-extract from
  the live file rather than hand-editing the plan's list to match; the check's whole purpose is
  to assert what the file *actually* says, not what a past plan assumed.
- If adding `checkDesignTrackTemplate()` makes `bun run verify`'s check count diverge from
  `ground-truth.md`'s `verify_check_count` (the `main()` drift-warning fires) — **STOP**, do not
  ship with the warning present; fix by ensuring exactly one new registration and one `+1` count
  bump.
- If matching is done with a naive substring/`.includes()` check and any of the 8 headings would
  produce a false-negative on a legitimately reordered-but-complete template (e.g. someone
  resequences the sections without dropping content) — this is **acceptable and intentional**:
  the check enforces presence, not order (mirrors `checkDelegationContracts`'s own presence-only
  regex pattern, `V-KISS-01` — do not add order-checking complexity the issue does not ask for).
- If `bun run verify` surfaces pre-existing, unrelated failures on the up-to-date `origin/main`
  baseline — do not expand scope to fix them (`V-SCOPE-01`); report and escalate instead.

### Decision Record (Hard Choice Protocol)

**Context**: the issue's declared Touch-Paths (`scripts/verify.ts`,
`src/references/ground-truth.md`) do not list a test file, but this plan's track was explicitly
escalated to Standard because new verification logic needs test coverage (`V-TEST-01/02`).

**Alternatives**:
(a) Skip a dedicated unit test; rely solely on `bun run verify`'s own pass/fail output against
the real `planner.md` as the "test."
(b) Add `scripts/verify.design-track.test.ts` exporting and unit-testing a pure
`findMissingDesignTrackHeadings` helper with synthetic fixtures (a complete fixture and a
fixture missing one or more headings, modeling the exact #94/#101 failure shape), following the
`verify.build.test.ts`/`verify.checkpoint.test.ts` precedent.

**Choice**: (b).

**Rationale**: (a) is the easy path but it means the only thing exercising the new matching logic
is `bun run verify` against whatever `planner.md` currently says — there is no regression test
proving the check actually *fails* when a heading is missing, which is the one behavior this
whole issue exists to guarantee. A future edit to the matching logic (e.g. switching from
`.includes()` to a regex) could silently break detection with nothing catching it. (b) costs one
small test file and directly mirrors two already-established sibling patterns in the same
directory, so it is not a new convention, just consistent application of an existing one.

**Confidence**: High.

## Task Breakdown

- [ ] **TDD Baseline Verification**: On `7c32c17` (this plan's base commit, `origin/main`
      up to date), run `bun test && bun run verify` and confirm both are fully green. Record pass
      counts as the regression baseline before any edit.
- [ ] **Write Failing Tests**: Create `scripts/verify.design-track.test.ts` importing
      `findMissingDesignTrackHeadings` (and the exported `DESIGN_TRACK_REQUIRED_HEADINGS` list)
      from `./verify.ts` — these exports do not exist yet, so the test file fails to
      import/compile at this point (red state). Cover at minimum:
      1. All 8 headings present in a synthetic fixture → returns `[]`.
      2. One heading missing (e.g. drop `## Adversarial Evaluation`) → returns exactly that
         heading in the missing list.
      3. Multiple headings missing, modeling the #94/#101 thin-ADR-lite shape (e.g. only
         `Options + Trade-off Matrix` and `Gate` present) → returns all the others as missing.
      4. Heading text with the wrong spacing (e.g. `## Options+Trade-off Matrix` without spaces)
         is treated as missing — proves the check is exact-string, not fuzzy, so a
         near-miss rename doesn't silently pass.
- [ ] **Implement Minimal Logic** (restricted to the declared Touch-Paths):
  - In `scripts/verify.ts`, add near `checkDelegationContracts` (same content-audit neighborhood):
    ```ts
    // V-DESIGN-01: Design Track template in planner.md declares all 8 required section headings
    export const DESIGN_TRACK_REQUIRED_HEADINGS = [
      '## Requirements Framing',
      '## Options + Trade-off Matrix',
      '## Adversarial Evaluation',
      '## Component Decomposition',
      '## Design Principles Validation',
      '## Refactoring Impact Analysis',
      '## Assumption Audit',
      '## Gate',
    ];

    export const findMissingDesignTrackHeadings = (
      content: string,
      required: string[] = DESIGN_TRACK_REQUIRED_HEADINGS,
    ): string[] => required.filter((heading) => !content.includes(heading));

    const checkDesignTrackTemplate = () => {
      const content = read('src/agents/planner.md');
      const missing = findMissingDesignTrackHeadings(content);
      if (missing.length) {
        fail('V-DESIGN-01', `planner.md missing Design Track headings: ${missing.join(', ')}`);
      } else {
        pass('V-DESIGN-01');
      }
    };
    ```
  - Register the call in `main()`, immediately after `checkDelegationContracts();` (adjacent
    conceptually — both audit `planner.md`/agent content structure).
  - Confirm `bun run verify`'s existing `results.length !== expectedChecks` guard still lines up
    (it will, once `ground-truth.md` is bumped in the next step).
- [ ] **Update `ground-truth.md`**: bump `**verify_check_count:** 18` → `19`; add a row to the
      "Verify checks" table, e.g. immediately after the `V-DELEG-01` row:
      `| V-DESIGN-01 | Design Track template in planner.md declares all 8 required section headings |`.
- [ ] **Verify Integrity**: `bun test` green (new test file passes, all existing tests
      unaffected) and `bun run verify` green (19/19 checks pass, no drift warning). Confirm the
      real `src/agents/planner.md` (unmodified by this issue) currently satisfies the new check —
      it should, since #115 already restored the 8-heading template; this is the check's
      steady-state "all green" proof, not a regression it needs to fix.
- [ ] **PR**: branch `blackhole/issue-130`; PR body includes `Closes #130` (`V-GIT-01`); confirm
      diff is restricted to `scripts/verify.ts`, `src/references/ground-truth.md`, and
      `scripts/verify.design-track.test.ts` (`V-SCOPE-02`).

## Sprint Contract

Done when:
- `bun test` exits 0, including the new `scripts/verify.design-track.test.ts` cases (all 4
  scenarios above pass).
- `bun run verify` exits 0 with 19/19 checks passing (`V-DESIGN-01` included, no
  `results.length !== expectedChecks` warning in output).
- `src/references/ground-truth.md`'s `verify_check_count` reads `19` and its "Verify checks"
  table lists `V-DESIGN-01` with a one-line description.
- `checkDesignTrackTemplate` is registered inside `scripts/verify.ts`'s `main()` and exercises the
  real `src/agents/planner.md` (not a fixture) at verify time.
- No file outside `scripts/verify.ts`, `src/references/ground-truth.md`, and
  `scripts/verify.design-track.test.ts` is touched.
- PR description contains `Closes #130`.
