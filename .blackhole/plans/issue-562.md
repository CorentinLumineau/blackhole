---
issue: #562
plan_base_commit: ac80755
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
ruling_conflicts: []
---

# Plan - Issue #562

## Objective

`CHECK_TS_SECTION_PATTERN` (`scripts/checks/content-gates.check.ts:53`) requires the whole check
declaration — `(): CheckResult => {` — on a single line. `scripts/checks/gate-content-contract.check.ts:9`'s
`checkGateContentContract` spans its parameter list across three lines, so it never matches: the
file yields **zero detected sections** and its 68-LOC `maxSectionLoc` budget is silently
unenforced. Fix section detection for that file and close the general failure-mode (a
`.check.ts` file with zero detected sections passes identically to one within budget) without
widening the pattern with another special case.

## Pre-implementation verification (done during planning, ac80755)

Confirmed directly against `ac80755` rather than trusting the issue's line citation (per this
repo's live cluster of stale-line-citation issues, #481/#564/#565):

- `scripts/checks/gate-content-contract.check.ts:9-11` — signature confirmed 3-line:
  `export const checkGateContentContract = (` / 2 param lines / `): CheckResult => {`.
- `scripts/checks/content-gates.check.ts:53` — current pattern confirmed:
  `/^(export )?const check\w+\s*=\s*\(\):\s*CheckResult(\[\])?\s*=>\s*\{/`.
- **Additional pre-existing zero-section instance found during investigation, not in the issue
  text**: `scripts/checks/checkpoint.check.ts:62`'s `checkCheckpointAlignment` is an
  expression-bodied arrow (`(): CheckResult =>` with no trailing `{`, body is a `return`-less
  multi-line call). The current pattern requires a literal `=> {` at end of line, so this line
  never matches either — `checkpoint.check.ts` currently has **zero detected sections**, same
  failure mode as this issue's file, just a different syntax variant. `scripts/checks/codex-build.check.ts`
  has two more expression-bodied checks (`checkCodexManifest` line 176, `checkCodexAgentFiles`
  line 186) that also miss today, though that file's other 3 checks do match so it isn't a
  zero-section file overall.
- Verified with a standalone regex probe (not committed) that a single widened pattern —
  `/^(export )?const check\w+\s*=\s*\(/` (anchor on the declaration's opening `(`, drop the
  requirement to also match the closing `): CheckResult => {` on the same line) — matches all of:
  block-bodied single-line, exported single-line (#559's fix), multi-line-signature (this
  issue), and expression-bodied (checkpoint.check.ts / codex-build.check.ts). Ran this pattern
  against every current `scripts/checks/*.check.ts` file: **zero files left with zero detected
  sections, zero newly-exposed section exceeding the 68-LOC budget**. Confirms the fix is safe
  to land without a follow-up budget conversation.

## Design Decision (Hard Choice Protocol)

**Context**: A `.check.ts` file with zero detected sections passes its budget gate silently.
This is the third instance since #554 (two resolved by #559, this one, plus one found here that
wasn't in the issue).

**Alternatives**:
- *Easy path*: widen `CHECK_TS_SECTION_PATTERN` again to also accept a multi-line parameter list
  (regex balancing/lookahead for the closing `): CheckResult`). Fixes only this file; the
  `checkpoint.check.ts` / `codex-build.check.ts` expression-bodied gap stays live and
  undiscovered until it bites — the issue's own framing of "second widening" concern, restated.
- *Hard path A*: loosen the pattern to anchor only on the semantic invariant that matters for
  section boundaries — "a `check*`-named top-level const is being assigned via `(`" — and stop
  trying to also validate the closing signature shape on the same line. This is a genuine
  simplification (shorter regex, one anchor instead of four chained clauses), not another
  special case stacked on top.
- *Hard path B*: parse structurally (TS AST) instead of by regex. Rejected as disproportionate —
  `V-KISS-01`/`V-PARETO-01`: a full parser for a line-count budget gate is >3x the complexity for
  a problem Hard Path A already solves within the existing regex approach.
- *Belt-and-suspenders*: add a **zero-detected-sections-is-itself-a-violation** check for
  `.check.ts` targets, on top of Hard Path A.

**Choice**: Hard Path A (loosen the pattern to the true invariant) **plus** the
zero-sections-is-a-violation guard, scoped only to targets where `boundaryPatternFor` selects
`CHECK_TS_SECTION_PATTERN` (i.e. `.check.ts` files) — never to `scripts/lib/build/*.ts`, whose
existing zero-section state under the markdown boundary pattern is legitimate (no `##` headers
in TS, out of scope for this issue) and would false-positive if the guard applied indiscriminately.

**Rationale**: Hard Path A alone already fixes every currently-known instance (verified above)
and is *simpler* code than what it replaces, so it isn't "harder" in the on this fix cost more
today sense — it is strictly better on both axes. The guard is the actual hard-path cost: it is
extra machinery for a problem Hard Path A has already solved for every known case today. It earns
its place because this is the **third recorded instance** of the identical failure mode (silent
pass on zero detection) within one campaign, plus a fourth found by this planning pass that
nobody had flagged yet — a real, observed recurrence, not speculative hardening (the
distinction #558's `min-priority`/`kaizen` precedent draws between "class fixed, no check" and
"class fixed, pinned by a check"). Per `V-KISS-01`/`V-YAGNI-01` (BLOCK here), the guard is scoped
to exactly the shape of the problem — one `if (sections is empty) push violation` inside the
existing loop — not a new file, module, or abstraction.

**Confidence**: High on Hard Path A (empirically verified against every current file, zero
regressions). Medium-high on including the guard — it is justified by repeated recurrence, but
is this plan's one judgment call open to the reviewer's challenge.

## Touch-Paths

- `scripts/checks/content-gates.check.ts` — widen `CHECK_TS_SECTION_PATTERN` (line 53); add the
  zero-detected-sections violation inside `checkContentGate()` (lines ~98-112).
- `scripts/verify.content-gates.test.ts` — add fixtures for the multi-line-signature case, the
  expression-bodied-arrow case, and the new zero-section-violation behavior.
- Explicitly **not** `scripts/lib/build/facts.ts` — no `CONTENT_GATE_BUDGETS` value changes.
  Per the delegation contract, that file is reserved this wave for #558; this fix needs no
  numeric change there anyway (confirmed above: no newly-exposed over-budget section).

## Documentation Impact

None — this is an internal `scripts/checks/` detection-logic fix with no public interface,
schema, or `documentation/` touchpoint. The load-bearing rationale already lives as an inline
comment at `CHECK_TS_SECTION_PATTERN`'s definition (updated in place per V-DOC-05 — one canonical
site, not restated at each call site).

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` and `bun test` through `with-test-lock`
  and confirm the current green baseline (52/52 checks, 1107/1107 tests) before touching any
  file. — **AC**: baseline command output quoted, both counts match ac80755's reported baseline
  exactly.
- [ ] **Write Failing Tests**: Add to `scripts/verify.content-gates.test.ts`:
  1. A multi-line-signature fixture (`export const checkFoo = (\n  param: string,\n): CheckResult => {`)
     asserting `parseSectionLineCounts` detects one section spanning the full declaration —
     fails against the current pattern, passes after the widen.
  2. An expression-bodied-arrow fixture (`const checkFoo = (): CheckResult =>\n  helper(...);`,
     no trailing `{`) asserting the same — pins the `checkpoint.check.ts`/`codex-build.check.ts`
     case found during planning so it doesn't silently regress later.
  3. A zero-sections-violation fixture: a synthetic `.check.ts` content string with no line
     matching `CHECK_TS_SECTION_PATTERN` at all, asserting `checkContentGate`-equivalent logic
     (test via a new exported helper or via `findContentGateViolations`'s call site — implementer's
     choice, whichever keeps the function pure and testable per this file's existing pattern)
     reports a violation naming the target file.
  — **AC**: all three new tests exist and fail for the expected reason (pattern mismatch /
  missing guard) before the implementation task below lands.
- [ ] **Implement Minimal Fix**: In `scripts/checks/content-gates.check.ts`:
  1. Replace `CHECK_TS_SECTION_PATTERN`'s value with `/^(export )?const check\w+\s*=\s*\(/`,
     updating its doc comment to state the new, simpler invariant (declaration name + opening
     paren only — no longer requires the closing signature shape on the same line) and to
     reference this issue's discovery inline per V-DOC-05 (one canonical site).
  2. Inside `checkContentGate()`, after computing `sections` for a target whose
     `boundaryPatternFor(target)` resolved to `CHECK_TS_SECTION_PATTERN` (i.e. `target.endsWith('.check.ts')`),
     push a violation when `Object.keys(sections).length === 0`, naming the target file.
  — **AC**: the three failing tests above now pass; `bun run verify` still reports 52/52 (no
  newly-exposed over-budget section per the planning-time probe); no file outside Touch-Paths
  modified.
- [ ] **Verify Integrity**: Re-run `bun run verify` (52/52) and `bun test` (test count must be
  ≥1107 pass, 0 fail — 3 new tests added) through `with-test-lock`. — **AC**: both commands'
  full output quoted in the completion evidence; zero fail count.

## Risks

- If the widened pattern's real-repo probe result (verified during planning, restated in the
  Task Breakdown AC above) turns out stale by implementation time because another PR lands on
  `scripts/checks/*.check.ts` in the interim, the implementer must re-run the probe and, if a
  newly-exposed section now exceeds 68 LOC, **report it** (per the issue's own AC: "report any
  section the fix newly exposes as over-budget rather than hiding it") rather than silently
  raising the budget or reformatting the offending file to fit.
- Confirmed no `scripts/lib/build/facts.ts` edit is needed for this fix; if implementation
  discovers otherwise, STOP per the delegation contract and surface the conflict rather than
  touching that file (#558 holds this wave's sole slot on it).

Definition of done for every task above without a narrower AC: `bun run verify` green (52/52)
and `bun test` green (1107 + 3 new = 1110 pass, 0 fail), both run through `with-test-lock`.
