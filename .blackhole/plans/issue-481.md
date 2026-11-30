---
issue: #481
plan_base_commit: ac80755
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #481

## Objective

Repair three `documentation/` citations that quote or point at the literal sentence **"commit
the ADR inside the issue's own PR"**, formerly at `src/agents/planner.md:288-291`. PR #475
removed that sentence (replaced by ADR-021 staging language) and has since merged — verified: the
current `src/agents/planner.md:288` is mid-sentence in subsection 6 ("Refactoring Impact
Analysis"), unrelated to the quote. The three citing files each need a **different** repair
depending on whether their citation is historical rationale (reword to past tense) or a live
pointer (update to current reality) — see Task Breakdown for the per-file classification.

**Verified count**: exactly 3 files quote the sentence or its `planner.md:288-291` citation —
confirmed via `grep -rn "commit the ADR\|planner.md:288-291" documentation/`. No fourth file
matches. This matches the issue's claim; no correction needed.

## Touch-Paths

- `documentation/decisions/ADR-021-durable-artifact-staging.md`
- `documentation/audits/documentation-framework-alignment.md`
- `documentation/decisions/INDEX.md`

`documentation/INDEX.md` (root index) is in scope only if a repair renames or moves a file. No
repair below does either — all three fixes are in-place prose edits — so **no root-INDEX row
change is required** (verified: the audit file's existing root-INDEX row at
`documentation/INDEX.md:15` already resolves to its unchanged path; `ADR-021-....md` and
`decisions/INDEX.md` are indexed via the per-folder `documentation/decisions/INDEX.md`, not the
root index, per existing convention).

## Documentation Impact

This entire issue *is* the documentation impact — no separate companion-file surface is touched.
`ARCHITECTURE.md`, `DESIGN.md`, and `AGENTS.md` are unaffected (no code, no UI, no agent-roster
change). Two governing conventions shape the repairs below: (1) an ADR's own root-cause
narrative is *supposed* to describe a past, now-fixed problem — past tense is correct there, not
a defect to remove (`doc-governance.md`, this repo's V-DOCFACT-01 concern in reverse: prose must
not read as a *current*-state claim once the code it describes has moved); (2)
`documentation/decisions/INDEX.md` rows are living summaries — every other row describes the
*current* shipped mechanism, not a frozen intermediate state, so its ADR-021 row is held to a
stricter "must resolve" bar than the two ADR/audit prose sites.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Confirm `bun run verify` is green and `bun test` passes,
  matching the stated baseline (52/52 checks, 1107/0 tests) on `plan_base_commit: ac80755`, via
  `with-test-lock`. — **AC**: both commands' output quoted in the completion evidence, matching
  the stated counts (or the actual counts, if verification surfaces drift — report either way).

- [ ] **Fix 1 — `documentation/decisions/ADR-021-durable-artifact-staging.md` (historical
  rationale, reword to past tense)**: Lines 41-42 read: *"The planner and investigator run in
  Phase 2. `planner.md:288-291` instructs the planner to 'commit the ADR inside the issue's own
  PR' — an instruction that cannot be followed, because at that moment there is no branch and no
  PR."* This is the ADR's own root-cause narrative — it is *supposed* to describe a past,
  now-fixed problem (that is the ADR's entire point), so the fix is tense and citation framing,
  not content removal. Change `instructs` → `instructed`, `cannot be followed` → `could not be
  followed`, `there is no branch` → `there was no branch`, and qualify the citation so it is
  legible as a pre-#475 baseline reference rather than an assertion about current
  `planner.md` content — e.g. append `(baseline prior to PR #475; see Resolution below)` or
  equivalent, consistent with how the rest of the ADR's Evidence table already cites file:line
  pairs. Do not alter the surrounding Evidence table (`phase-plan.md`, `phase-implement.md`
  citations) — those files and lines are unaffected by #475 and remain accurate present-tense
  citations. — **AC**: `grep -n "instructs the planner to" documentation/decisions/ADR-021-durable-artifact-staging.md`
  returns no match (tense corrected); the paragraph still reads coherently as the ADR's stated
  root cause; `bun run scripts/checks/adr-status.check.ts` (or `bun run verify`) still passes for
  this file (frontmatter/status untouched).

- [ ] **Fix 2 — `documentation/audits/documentation-framework-alignment.md` (historical /
  evidence-at-time-of-audit, reword to past tense)**: Lines 138-141 (§3.1 "Correction — the design
  route is unwired too") read: *"`planner.md:288-291` instructs the planner to 'promote this
  design note into `documentation/decisions/ADR-{NNN}-{slug}.md`... commit the ADR inside the
  issue's own PR' — no orchestrator file write, no draft/final flip, merge is the approval."* The
  file already carries a `> **Disposition (2026-08-06)**` banner (lines 21-33) stating the audit
  is closed out and every finding routed to ADR-021/issues — so no new disposition note is
  needed, only the local tense of this one quote. Change `instructs` → `instructed` and `merge is
  the approval` → `merge was the approval`, so the quote reads as evidence captured at audit time,
  not a live claim about current `planner.md` content. — **AC**: `grep -n "instructs the planner to"
  documentation/audits/documentation-framework-alignment.md` returns no match in §3.1; the
  existing Disposition banner and routing table (lines 21-33) are left untouched.

- [ ] **Fix 3 — `documentation/decisions/INDEX.md:24` (live pointer, update to post-#475
  reality)**: The ADR-021 row's summary currently reads: *"...repairs ADR-010 D5's unexecutable
  delivery mechanism (Phase 2 has no worktree/branch/PR, so `planner.md:288-291`'s 'commit inside
  the issue's PR' cannot run); ..."*. Unlike the two ADR/audit files above, every other row in
  this table describes the *current* shipped mechanism, not a frozen historical narrative — so
  this row must stop asserting a still-checkable `planner.md:288-291` citation (it no longer
  resolves to that quote) rather than merely shifting tense. Rewrite the parenthetical to drop the
  dead line-number citation and the quoted fragment, describing the fixed problem generically and
  durably — e.g. *"(Phase 2 has no worktree/branch/PR, so the planner's `ready` branch could not
  commit the ADR directly into the issue's PR)"* — wording that stays true regardless of future
  line drift in `planner.md`. Keep the rest of the row (summary of D1-D6, V-code renumbering,
  etc.) unchanged — this is a single-clause edit. — **AC**: `grep -n "planner.md:288-291"
  documentation/decisions/INDEX.md` returns no match; the row's total line count and adjacent
  rows are otherwise byte-identical (diff-scoped to the one clause); the table still renders as
  valid Markdown (`bun run verify`'s doc-health check does not regress).

- [ ] **Verify no fourth citation was missed**: Re-run `grep -rn "commit the ADR\|planner.md:288-291\|planner\.md:28[89]\b" documentation/`
  after the three edits above. — **AC**: zero remaining matches anywhere under `documentation/`.

- [ ] **Verify Integrity**: Run `bun run verify` and `bun test` (via `with-test-lock`) after all
  three edits. — **AC**: `bun run verify` reports the same or better check count than the 52/52
  baseline (doc-health / ADR-status checks in particular must still pass); `bun test` reports
  1107 pass / 0 fail (docs-only change, no test count regression expected).

Definition of done: all three citations (`ADR-021-durable-artifact-staging.md`,
`documentation-framework-alignment.md`, `decisions/INDEX.md`) no longer quote or cite
`planner.md:288-291` as if it still contains "commit the ADR inside the issue's own PR"; the two
ADR/audit prose sites are reworded to past tense (historical-rationale repair); the INDEX.md row
is rewritten to drop the dead citation entirely (live-pointer repair); `bun run verify` stays
green at parity with the 52/52 baseline and `bun test` stays at 1107/0.
