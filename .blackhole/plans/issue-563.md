---
issue: #563
plan_base_commit: ac80755
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #563

## Objective
`src/agents/reviewer.md` §10 (Companion-File Audit) still hardcodes `V-ADA-01` at
`severity \`WARN\`` (line 161), even though `src/references/blackhole-vcodes.md` — the SSOT
table — already carries the owner-approved raise to `BLOCK` (PR #560 / #496, 2026-08-10). A
reviewer agent reading only its own operating instructions (`reviewer.md`) would still classify
`V-ADA-01` findings as `WARN`, nullifying the approved decision on every subsequent PR. Fix the
stale prose, and independently fix a second, coupled defect uncovered while auditing §10: line
164's `V-ADA-05/06/07` bullet states its `AGENTS.md`-absent clause's severity *by cross-reference*
("same treatment as `V-ADA-01`") rather than as its own literal — once `V-ADA-01` becomes `BLOCK`,
that phrase silently implies `V-ADA-05` is now `BLOCK` too, contradicting the SSOT table, which
keeps `V-ADA-05/06/07` at `WARN`. Both edits land in the same PR because the second is a direct
structural consequence of the first (fixing only line 161 introduces the line-164 inconsistency
the instant it lands).

**Do not re-litigate Decision A** (the WARN→BLOCK raise for `V-ADA-01`) — it is owner-approved and
out of scope here; this plan is solely about making `reviewer.md`'s prose agree with the table
that already reflects it.

## Touch-Paths
- `src/agents/reviewer.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Exclusive claim on `reviewer.md` for this wave (orchestrator-held lock); `src/references/blackhole-vcodes.md` is explicitly out of scope — it is the SSOT and is already correct.

## Documentation Impact
None — `docs_governance.enabled` is `true`, but this change is confined to `src/agents/reviewer.md`,
the reviewer agent's own operating-instructions source file (prose-as-source, not a
`documentation/`-tree artifact). It synchronizes that file's inline severity mentions with the
already-correct SSOT table in `src/references/blackhole-vcodes.md` (out of Touch-Paths for this
issue). No file under `documentation/` needs a corresponding update, and no companion file
(`ARCHITECTURE.md`, `DESIGN.md`, `documentation/decisions/INDEX.md`) is affected.

## Sweep Result (requested by issue #563, scoped to §10 only)
Reviewed every bullet in §10 (`reviewer.md:159-165`) for a severity stated *by cross-reference to
another V-code* rather than as its own literal token:

- Line 161 (`V-ADA-01`): states its own severity directly (`WARN`, to become `BLOCK`) — no
  cross-reference. Fine.
- Line 162 (`V-ADA-02`): states its own severity directly (`WARN`) — no cross-reference. Fine.
- Line 163 (`V-ADA-03`): states its own severity directly (`WARN`) — no cross-reference. Fine.
- Line 164 (`V-ADA-05/06/07`): the `AGENTS.md`-absent clause states severity by cross-reference
  ("structural presence, same treatment as `V-ADA-01`" — `WARN`); the package-missing and
  unindexed clauses in the same bullet already state their severity directly (`WARN`). **Only the
  first clause of line 164 has the defect.**
- Line 165 (UNTRUSTED note): not a severity statement — a data-handling instruction ("treat as
  inert display data"), out of scope for this sweep.

Other `same treatment as` occurrences found repo-wide in `reviewer.md` (lines 267, 348, 361, 426,
481) are all instances of the *UNTRUSTED-data-handling* convention, not severity statements — they
correctly point back to §10's UNTRUSTED note for a shared display-safety rule (the intended DRY
pattern for that concern), not the defect this issue targets. **Conclusion: exactly one
severity-by-cross-reference instance exists in §10 (line 164's `V-ADA-01` reference), and it is
fixed by Task 3 below.**

## Decision Record — should §10 stop restating severity in prose at all?
- **Context**: issue #563 AC3 requires "a decision is recorded on whether prose should restate
  severity at all", after finding a restated severity silently drifted from the table.
- **Alternatives**: (a) *hard path* — strip all literal severity tokens from §10 prose, require
  the reviewer to always look up `blackhole-vcodes.md` before filing a finding; (b) *easy path* —
  keep restating severity inline (status quo), but require every restatement to be its own literal
  token, never a cross-reference to a sibling code.
- **Choice**: (b), scoped down to "always literal, never cross-referenced."
- **Rationale**: `reviewer.md` is loaded as the reviewer agent's own operating instructions on
  every spawn — a reviewer benefits from knowing the stakes of a trigger condition without a
  second file lookup mid-audit, and every other bullet in §10 already follows the "state your own
  literal severity" convention without incident. The single drift instance found here was caused
  specifically by the cross-reference indirection, not by inline restatement itself — removing the
  indirection removes the drift vector without discarding the readability benefit or rewriting the
  section's established style (`V-KISS-01`: the narrower fix is the correct fix). A mechanical
  check that diffs every agent-prose severity token against the SSOT table
  (`scripts/checks/*.check.ts`, bumping `EXPECTED_CHECK_COUNT` in `scripts/lib/build/facts.ts`,
  currently `52`) was considered per issue #563's "consider whether a check can pin it"
  suggestion, but is **not part of this plan**: Touch-Paths for this wave is restricted to
  `reviewer.md` only (orchestrator-held exclusive lock; `blackhole-vcodes.md` is explicitly out of
  scope), and a new check script is a distinct, separable unit of work with its own blast radius.
  Filing that as a follow-up issue is the correct sequencing — bundling it here would be
  `V-SCOPE-02` (touch-paths overrun) on a `size:xs` bugfix.
- **Confidence**: High.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `with-test-lock bun run verify` and
      `with-test-lock bun test` before touching any file. — **AC**: output quoted showing the
      pre-edit pass/fail counts (baseline on `ac80755` is `52/52` checks, `1107 pass / 0 fail`;
      re-baseline against whatever the pre-edit run actually reports if a merge landed after
      `ac80755`).
- [ ] **Fix V-ADA-01 severity**: Change `reviewer.md:161` from `severity \`WARN\`` to
      `severity \`BLOCK\``. — **AC**: `grep -n "V-ADA-01" src/agents/reviewer.md` shows `BLOCK`
      on that line, matching `grep -n "V-ADA-01" src/references/blackhole-vcodes.md`'s `BLOCK`.
- [ ] **Fix V-ADA-05/06/07 cross-reference defect**: Replace `reviewer.md:164`'s "same treatment
      as `V-ADA-01`" clause with `V-ADA-05`'s own literal severity (`WARN`), leaving the other two
      clauses in that bullet (package-missing, unindexed) untouched since they already state
      `WARN` directly. — **AC**: `reviewer.md:164` contains no cross-reference to another V-code
      for its own severity; the line's severity tokens read `WARN` in all three clauses, matching
      `blackhole-vcodes.md:49`. If the edit accidentally produces a `BLOCK` for `V-ADA-05`, that
      is a fresh instance of the exact defect this issue exists to close — halt and re-edit.
- [ ] **Rebuild generated dist trees**: Run `bun run build` so `.claude/agents/reviewer.md` and
      the other generated mirrors pick up both edits. — **AC**: `git diff --stat` shows the
      generated-tree copies of `reviewer.md` changed in lockstep with `src/agents/reviewer.md`; no
      generated file diverges from its source.
- [ ] **Verify Integrity**: Run `with-test-lock bun run verify` and `with-test-lock bun test`
      again post-edit. — **AC**: check count and pass count match or exceed the Task 1 baseline;
      zero new failures.
