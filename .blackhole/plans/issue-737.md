---
issue: #737
plan_base_commit: 2fe253e90f4b9634890f0c710c578bd15777fd02
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #737

## Objective
`selectReviewFindings()` / `renderReviewMarkdown()` in `scripts/lib/promote-review-artifact.ts`
count `status: "deferred"` ledger rows toward the promoted review artifact's BLOCK/WARN totals
and verdict, inverting the outcome on every PR that carries a deferred finding (a deferred
finding is by definition filed elsewhere and non-blocking). Fix: exclude deferred rows from the
counted verdict while keeping them visible in the artifact's disclosure section, in a dedicated
"Deferred" table so a reader can see they were raised without them poisoning the LGTM/CHANGES
REQUESTED verdict.

## Touch-Paths
- `scripts/lib/promote-review-artifact.ts`
- `scripts/promote-review-artifact.test.ts` — **not** `scripts/lib/promote-review-artifact.test.ts`
  as the queue entry's touch-path guessed. The repo's actual, live convention (verified by
  reading the file) places this suite as a sibling of the CLI wrapper `scripts/promote-review-artifact.ts`,
  not under `scripts/lib/`; that file already exists and already imports and exercises both
  `renderReviewMarkdown` and `selectReviewFindings` from `./lib/promote-review-artifact.ts`.
  Creating a second, new test file at the queue's stated path would duplicate the existing
  fixture-loading harness and introduce a second test-location pattern for the same module
  (V-INT-03) — this plan extends the existing file instead. Flagged, not a
  `[NEEDS CLARIFICATION]` marker: the correction is unambiguous from the file that already
  exists on disk, no product/UX judgment is involved, and Touch-Paths declaration is this
  agent's own authority (`planner.md` Step 8, `V-SCOPE-02`).
- `fixtures/promote-review-artifact/deferred-only-ledger.json` (new fixture file — single
  deferred WARN row, the issue #706/PR #732 shape the issue body cites)
- `fixtures/promote-review-artifact/deferred-multi-ledger.json` (new fixture file — two deferred
  WARN rows, the issue #717/PR #750 shape the orchestrator notes flagged as a second good
  fixture)

Also read, not modified: `fixtures/promote-review-artifact/multi-iteration-ledger.json` (existing
fixture, reused unmodified for the "genuinely open BLOCK still blocks" regression check —
`F-00002` in that fixture is `status: "open"`, `severity: "BLOCK"`).

## Documentation Impact
`documentation/reviews/*.md` — the artifact this module renders. No change to that folder's
schema, naming, or lifecycle frontmatter conventions is required; this fix only corrects which
rows this module's own logic counts before it writes the `Verdict:` line and the findings
tables into that markdown. `ARCHITECTURE.md` / `DESIGN.md` / `AGENTS.md`: not affected — this is
a pure-function bugfix inside one existing module, no new component, no new public surface.

Durable plan promotion (ADR-021 D3, `docs_governance.write_governance: true`): this plan is
additionally staged at `.blackhole/staged/737/plan-discovery-promote-review-artifact-ts-counts-deferred-ledger-rows-toward-the-revi.md`
plus an INDEX row fragment for `documentation/INDEX.md` (schema detected via
`scripts/detect-doc-schema.sh index documentation/INDEX.md` → `schema=blackhole`, i.e. the
5-column `path | summary | type | status | review_trigger` table). See § Staged Artifacts below.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run the existing promote-review-artifact suite before
  touching anything, to capture the true pre-change baseline. — **AC**: `bun test scripts/promote-review-artifact.test.ts scripts/verify.staging-promotion.test.ts`
  exits 0 and the run's output is quoted in the completion evidence (both files import
  `scripts/lib/promote-review-artifact.ts` directly, so both are the relevant baseline, not
  just the touched test file).

- [ ] **Write failing tests for the deferred-row bug** (`V-TEST-01/02`): add two new fixture
  ledgers and three new test cases to `scripts/promote-review-artifact.test.ts`, all of which
  must fail against the current (unfixed) `scripts/lib/promote-review-artifact.ts`:
  1. `fixtures/promote-review-artifact/deferred-only-ledger.json` — one finding,
     `issue_ref: 706`, `pr_ref: 732`, `severity: "WARN"`, `vcode: "V-GROUND-01"`,
     `status: "deferred"`, `deferred_to_issue: 704`, `phase: "review"`. Assert
     `renderReviewMarkdown(...)` for issue 706 / PR 732 produces `out.verdict === 'LGTM'` and
     `out.markdown` contains the deferred row's `vcode` (visible in disclosure).
  2. `fixtures/promote-review-artifact/deferred-multi-ledger.json` — two findings,
     `issue_ref: 717`, `pr_ref: 750`, both `severity: "WARN"`, `vcode: "V-DOC-06"`,
     `status: "deferred"`, `deferred_to_issue: 736`, distinct `file`/`line`/`id`. Assert
     `out.verdict === 'LGTM'` and both findings' `file:line` appear in `out.markdown`.
  3. Extend the existing `renderReviewMarkdown` describe block: assert that
     `selectReviewFindings(fixtureLedger, 445, 901)` against the existing
     `multi-iteration-ledger.json` fixture still returns `['F-00002']` (open BLOCK,
     unaffected — regression guard for the AC's "genuinely open row still blocks" case) and
     that `renderReviewMarkdown` for that same input still yields
     `'**Verdict: CHANGES REQUESTED**'` (already asserted by the current suite — keep it, do
     not weaken it).
  — **AC**: `bun test scripts/promote-review-artifact.test.ts` run against the pre-fix source
  shows cases 1 and 2 failing (`out.verdict === 'CHANGES REQUESTED'` instead of the expected
  `'LGTM'`) and case 3 passing unchanged; quote the red output in the completion evidence
  before touching `scripts/lib/promote-review-artifact.ts`.

- [ ] **Fix `scripts/lib/promote-review-artifact.ts`**: in `renderReviewMarkdown`, partition the
  `findings` returned by `selectReviewFindings` into `blocking = findings.filter(f => f.status !== 'deferred')`
  and `deferred = findings.filter(f => f.status === 'deferred')`. Compute `blockers`/`warns` (and
  therefore `verdict`) from `blocking` only, never from the full `findings` array. Render the
  existing `## Findings` table from `blocking` only (unchanged shape/columns). When
  `deferred.length > 0`, render one additional table headed `### Deferred (not counted toward
  verdict)` listing every deferred row with an added `Deferred to` column sourced from a new
  optional `deferred_to_issue?: number | null` field on the `LedgerFinding` type (mirrors the
  real ledger schema — `.claude/skills/blackhole/references/findings-ledger.md` line 42:
  `deferred_to_issue` is required whenever `status: deferred`). Update the `Quality gates` table's
  `Findings ledger` row to report `blocking.length` (the count that actually drove the verdict)
  plus a `, N deferred` suffix when `deferred.length > 0`, so the row and the verdict line never
  disagree with each other again. `selectReviewFindings()` itself needs no change — it already
  passes deferred rows through untouched (that was never the part of the pipeline that dropped
  them); the miscount is entirely in `renderReviewMarkdown`'s counting step. — **AC**: all three
  new test cases from the previous task now pass; `bun test scripts/promote-review-artifact.test.ts scripts/verify.staging-promotion.test.ts`
  exits 0, full output quoted in the completion evidence.

- [ ] **Verify Integrity**: `bun test scripts/promote-review-artifact.test.ts scripts/verify.staging-promotion.test.ts`
  green; confirm no other file changed (`git status --porcelain` limited to the four Touch-Paths
  files above). Do **not** run `bun run build` or `bun run verify` for this change —
  `scripts/lib/promote-review-artifact.ts` is a plain script module, not a Touch-Path listed in
  any `CONTENT_GATE_BUDGETS` entry (`scripts/lib/build/facts.ts`), and it compiles to no
  generated distribution tree (V-BUILD-01's "edits under `src/`/`templates/` regenerate
  committed build trees" rule does not apply here — confirmed by reading `CONTENT_GATE_BUDGETS`
  and finding no `scripts/lib/promote-review-artifact.ts` / `scripts/lib/*.ts` glob entry
  matching it; the only `scripts/lib/*` budget entry is `scripts/lib/build/*.ts`, a different
  subtree). — **AC**: both test files exit 0; `git status --porcelain` output quoted and shows
  only the four Touch-Paths files.

## Sprint Contract
Definition of done = every task's stated **AC** above satisfied, all quoted with fresh command
output in the completion evidence (`mercure-verification-evidence.md` 5-step gate: IDENTIFY the
two test files → RUN them before and after the fix → READ full output → VERIFY pass/fail counts
→ only then CLAIM done). No task in this plan falls back to the blanket "all tests and linters
pass" phrasing — every one carries its own narrower AC above.

## Execution Strategy & Stop Conditions
- If the pre-fix baseline (`TDD Baseline Verification` task) does not pass cleanly on
  `main` at `2fe253e9`, halt and report the pre-existing failure rather than fixing it inline —
  it is outside this issue's scope (`V-SCOPE-01`).
- If the two new red tests (deferred-only, deferred-multi) do **not** fail against the unfixed
  source, stop: the bug reproduction is wrong, not the fix — do not proceed to the fix step
  until the fixtures genuinely reproduce `CHANGES REQUESTED` on a deferred-only ledger.
- If fixing the counting logic causes the existing `multi-iteration-ledger.json` assertion
  (`CHANGES REQUESTED` for issue 445/PR 901, open BLOCK `F-00002`) to flip to `LGTM`, stop and
  revert: that is the over-correction the issue's third AC explicitly forbids — do not weaken or
  delete that assertion to make the suite pass.
- If `scripts/verify.staging-promotion.test.ts` (a second, independent consumer of
  `renderReviewMarkdown`) fails after the fix, stop and inspect: it uses the same fixture and
  its own frozen expectations may need the identical partition fix reflected, not a suppressed
  assertion.

## Staged Artifacts (ADR-021 D3)
Config: `docs_governance.enabled: true`, `docs_governance.write_governance: true` → durable plan
staging applies on this Quick-track plan per `planner.md` Step 8.
- `scripts/detect-doc-schema.sh index documentation/INDEX.md` → `schema=blackhole` (5-column
  `path | summary | type | status | review_trigger`).
- Durable plan body staged at:
  `.blackhole/staged/737/plan-discovery-promote-review-artifact-ts-counts-deferred-ledger-rows-toward-the-revi.md`
  (campaign-only frontmatter keys `plan_base_commit`, `track`, `task_type`,
  `threat_screen_passed`, `ui_gate` stripped; lifecycle frontmatter added per
  `doc-governance.md` § Lifecycle Frontmatter).
- INDEX row fragment staged at `.blackhole/staged/737/plan-index-row.md`.
- Manifest entries appended to `.blackhole/staged/737/manifest.json`
  (`route: "plan"`, `produced_by: "planner"`, `sub_mode: null`; `target_kind: "new_file"` for the
  plan body, `target_kind: "append_row"` for the INDEX row).
- Carry-step (`implementer.md` § Carry Staged Artifacts) copies both into `documentation/` and
  commits them inside this issue's own PR — not done by this planner spawn.

## Ruling Check (ADR issue #422)
Read `documentation/reference/product-principles.md` at `rulings_revision: 5`. Four `active`
rulings on file (R-001 documentation-integration-floor, R-00x merge-mode-no-default,
decision-gates-carry-an-executive-summary, campaign-implements-actionman-reviews). None govern
review-artifact verdict-counting logic; this fix strengthens documentation-artifact correctness,
which is aligned with, not in tension with, R-001's documentation-floor spirit. No conflicts.
