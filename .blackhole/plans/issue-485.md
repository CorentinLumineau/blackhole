---
issue: 485
plan_base_commit: b2e764a
track: quick
task_type: bugfix
ui_gate: null
rulings_checked_at: 4
---

# Plan: review-aggregate dedup key silently discards a same-file:line regression

## Objective

Implement the **approved design** (`.blackhole/plans/issue-485-design.md`, owner comment
[#485](https://github.com/CorentinLumineau/blackhole/issues/485#issuecomment-5214212237)):
**Option 2** (never merge a new finding across a `recheck[]` `verdict: fixed` prior finding —
the prior finding is excluded from the collision set before dedup, so a same-key new finding
always survives as its own row) **paired with Option 4's fail-loud fallback**, scoped narrowly
to the one failure mode Option 2 can degrade into: a `recheck[]` entry naming a `finding_id`
that cannot be linked to any prior finding's `id`. That linkage failure is surfaced in a new
`unresolved_recheck` output field and forces `lgtm: false` — it is never silent.

Folds in the second manifestation the owner recorded on the same issue: `lgtm` computation is
also recheck-unaware today (a resolved prior BLOCK row still counts toward `blockers_count`
after its recheck verdict says `fixed`). Both manifestations share one root cause — the aggregate
ignores `recheck[]` entirely — and one fix surface (`resolveRecheckExclusions`, wired once into
`aggregateReview`).

## Touch-Paths

- `scripts/review-aggregate.ts`
- `scripts/review-aggregate.test.ts`
- `src/references/review-core.md`
- `src/references/findings-ledger.md`
- `src/references/phase-review.md`
- `src/references/worker-schemas.md`

plus all generated dist trees per `scripts/lib/build/targets.ts` (for the four `src/references/*.md`
sources above only — `scripts/review-aggregate.ts`/`.test.ts` are not build sources).

Binding per the owner's approval comment: all four `src/references/*.md` surfaces above ship in
this same PR — the aggregate script and its docs must never disagree on the dedup/LGTM semantics.

## Critical Files

- `scripts/review-aggregate.ts` — feeds `review-core.md` § LGTM definition item 2 directly
  (`lgtm: true` + `blockers_count === 0` is a necessary condition for merge). A defect here
  silently authorizes or blocks a merge; treat with the same care as an auth/merge-gate file.

## Codebase Conventions

| Convention | Where established | How this change follows it |
|---|---|---|
| "Recognize a prior pass's artifact, don't re-collide with it" idempotency pattern | `LOW_CONFIDENCE_CAVEAT_RE` / `applyConfidenceGate`, `scripts/review-aggregate.ts:59-67,96-118` | `resolveRecheckExclusions` is the same shape of logic applied to a second signal (`recheck[]` verdicts instead of a regex marker) — reuse, not a new pattern (design §5 Pattern-check row) |
| `AggregateOutput` fields are additive/non-breaking | `blockers_count`, `pareto_candidates` were both added to the same output shape previously without a breaking change | `unresolved_recheck` follows the same additive-field convention; always present (empty array default), documented in `worker-schemas.md` § Review aggregate's field table |
| One `describe` block per concern in the test file | `describe('confidence gate ...')`, `describe('confidence gate idempotency ...')`, `describe('confidence band boundary ...')` in `scripts/review-aggregate.test.ts` | New tests go in a new `describe('recheck-aware dedup and lgtm (issue #485)', ...)` block, not interleaved into unrelated existing blocks |
| Regression tests reference the issue in their title, not in a source comment | Existing test titles: `'... (round-1 review fix)'` | New test titles append `(issue #485)`; no issue-number comment inside `review-aggregate.ts` itself (`V-DOC-06`) |
| `review-core.md` is the canonical spec; `phase-review.md`/`findings-ledger.md` reference it | `review-core.md:3` — "Canonical definitions ... referenced by `phase-review.md` and `reviewer`" | Update `review-core.md` first as the semantic SSOT, then the two referencing docs, in that order |

## Database/API Schema Changes

All changes are additive to the internal script/worker-JSON contract; no ledger file schema
field is added (this plan does **not** implement Option 1's `review_iteration` discriminator).

| Type | Field | Change |
|---|---|---|
| `Finding` (`scripts/review-aggregate.ts`) | `id?: string` | New optional field — the ledger `F-NNNNN` id, carried through `--prior-file` rows |
| `ReviewerInput` (`scripts/review-aggregate.ts`) | `recheck?: RecheckEntry[]` | New optional field, mirrors `worker-schemas.md` § Reviewer `recheck` (already emitted by `reviewer` today; the script never read it) |
| `AggregateOutput` (`scripts/review-aggregate.ts`) | `unresolved_recheck: UnresolvedRecheckEntry[]` | New **required** field (always present; `[]` when nothing is unresolved) — the fail-loud fallback's visible surface |
| `RecheckEntry` (new type) | `{ finding_id: string; verdict: 'fixed' \| 'not_fixed'; evidence: string }` | Mirrors `worker-schemas.md:536-539` shape exactly |
| `UnresolvedRecheckEntry` (new type) | `{ finding_id: string; verdict: string; reason: string }` | `reason` is a fixed diagnostic string, not free text — see Task 3 |

`worker-schemas.md` § Review aggregate's output JSON example and field table gain the new
`unresolved_recheck` row (Task 6). `worker-schemas.md` § Reviewer / `recheck` gains a note that
`--prior-file` rows must carry the ledger `id` for Option 2's linkage to resolve (Task 6).

## Task Breakdown

1. **Extend types** in `scripts/review-aggregate.ts`: add `id?: string` to `Finding`; add
   `recheck?: RecheckEntry[]` to `ReviewerInput`; define `RecheckEntry` and
   `UnresolvedRecheckEntry` types; add `unresolved_recheck: UnresolvedRecheckEntry[]` to
   `AggregateOutput`.
   **AC**: `grep -n "id?: string" scripts/review-aggregate.ts` matches inside the `Finding` type
   block; `grep -n "RecheckEntry\|UnresolvedRecheckEntry\|unresolved_recheck" scripts/review-aggregate.ts`
   returns at least 4 matches; `bun run scripts/review-aggregate.ts` (no args) still prints its
   usage message and exits 1 (no syntax break).

2. **Write the 3 failing regression tests first** (TDD — `V-TEST-02`) in a new
   `describe('recheck-aware dedup and lgtm (issue #485)', ...)` block in
   `scripts/review-aggregate.test.ts`:
   - Test A (primary manifestation, exact turn-3 shape per issue AC1): one prior BLOCK finding
     with `id: 'F-00046'`, a `recheck: [{ finding_id: 'F-00046', verdict: 'fixed', ... }]`, and a
     new reviewer finding sharing the same `(vcode, file, line, issue_ref)` key but a different
     `summary`. Assert `result.findings` has length 1, `result.findings[0].summary` equals the
     *new* summary (not the round-1 text), `result.blockers_count === 1`.
   - Test B (second manifestation, LGTM recheck-awareness): two prior BLOCK findings each with an
     `id`, both named `fixed` in `recheck[]`, reviewer's own `findings: []`. Assert
     `result.blockers_count === 0`, `result.lgtm === true`, `result.findings` has length 0.
   - Test C (fail-loud fallback): `recheck: [{ finding_id: 'F-99999', verdict: 'fixed', ... }]`
     where no prior finding carries `id: 'F-99999'`. Assert `result.unresolved_recheck` has
     length 1 with `finding_id: 'F-99999'`, and `result.lgtm === false`.
   **AC**: run `bun test scripts/review-aggregate.test.ts` against the current (pre-fix)
   `HEAD` — Tests A and B FAIL (Test A: wrong summary survives; Test B: `blockers_count` is 2,
   `lgtm` is `false`); Test C FAILS (`result.unresolved_recheck` is `undefined`, `.toHaveLength`
   throws). Paste the failing-run output into the PR description per the issue's AC1 requirement
   ("must FAIL against `main` before the fix").

3. **Implement `resolveRecheckExclusions`** in `scripts/review-aggregate.ts` and wire it into
   `aggregateReview`:
   ```ts
   function resolveRecheckExclusions(
     prior: Finding[],
     recheck: RecheckEntry[],
   ): { resolvedPrior: Finding[]; unresolved: UnresolvedRecheckEntry[] } {
     const fixedIds = new Set(
       recheck.filter((r) => r.verdict === 'fixed').map((r) => r.finding_id),
     );
     const matchedIds = new Set(prior.filter((f) => f.id && fixedIds.has(f.id)).map((f) => f.id!));
     const unresolved = [...fixedIds]
       .filter((id) => !matchedIds.has(id))
       .map((finding_id) => ({
         finding_id,
         verdict: 'fixed',
         reason: 'no prior finding matched finding_id — linkage could not be resolved',
       }));
     const resolvedPrior = prior.filter((f) => !f.id || !matchedIds.has(f.id));
     return { resolvedPrior, unresolved };
   }
   ```
   In `aggregateReview`: compute `resolveRecheckExclusions(priorFindings, reviewer.recheck ?? [])`
   before `applyConfidenceGate`; use `resolvedPrior` (not the raw prior array) as the left operand
   of the `[...resolvedPrior, ...stamped]` merge; compute
   `lgtm = status === 'complete' && blockers_count === 0 && unresolved.length === 0`; return
   `unresolved_recheck: unresolved` in the output. `not_fixed`-verdict entries are intentionally
   excluded from the exclusion/unresolved logic — `review-core.md` § Recheck mode rule 5 already
   requires the reviewer to emit a corresponding `BLOCK` `findings` entry for those, so no
   special-casing is needed here (would duplicate existing behavior — `V-DRY-01`).
   **AC**: `bun test scripts/review-aggregate.test.ts` — Tests A, B, C from Task 2 now PASS; all
   pre-existing tests in the file (run the full file) still PASS (zero regressions).

4. **CLI fail-loud visibility**: in the `import.meta.main` CLI block, after computing `result`,
   if `result.unresolved_recheck.length > 0`, write one line to `process.stderr` naming the count
   and pointing at the `unresolved_recheck` field — stdout JSON output and exit code are
   unaffected (the orchestrator still needs the JSON on stdout to route the phase).
   **AC**: manual CLI run with a fixture reviewer-file containing an unresolvable `recheck` entry
   prints a non-empty stderr line containing the string `unresolved_recheck`, while stdout still
   parses as valid JSON (`... | jq -e 'has("unresolved_recheck")'` exits 0).

5. **Full regression run**: run the complete `scripts/review-aggregate.test.ts` suite.
   **AC**: `bun test scripts/review-aggregate.test.ts` exits 0, all tests green (pre-existing +
   the 3 new tests from Task 2). Quote the passing summary line in the PR description
   (Verification Evidence Gate — no completion claim without fresh output).

6. **Update `worker-schemas.md`**:
   - § Review aggregate: add `unresolved_recheck` to the JSON example and the field table
     (`{ finding_id, verdict, reason }[]`, required, may be empty).
   - § Reviewer / `recheck`: add one sentence — `--prior-file` rows passed to
     `review-aggregate.ts` must carry the ledger `id` field for a `recheck[]` `verdict: fixed`
     entry to resolve; a missing/mismatched `id` surfaces in `unresolved_recheck`, not silently.
   **AC**: `grep -n "unresolved_recheck" src/references/worker-schemas.md` returns at least 2
   matches (example + field table); `grep -n "prior-file.*id\|ledger \`id\`" src/references/worker-schemas.md`
   matches the new sentence under § Reviewer / `recheck`.

7. **Update `review-core.md`**:
   - § Dedup key: state that a same-key collision where the prior finding's ledger `id` appears
     in the reviewer's `recheck[]` with `verdict: fixed` is **not** merged — the prior finding is
     excluded before the exact-key dedup runs, so a same-key new finding is always a fresh row.
   - § Recheck mode, rule 6 (LGTM interaction): add one clause noting `review-aggregate.ts` now
     excludes a `recheck`-resolved prior finding from `blockers_count` — this is *why* rule 6's
     "zero unresolved BLOCK rows in `findings`" condition is met once every named finding is
     genuinely fixed, not despite it.
   - § Aggregate invocation: state explicitly that `--prior-file` rows must include each
     finding's ledger `id` (today undocumented per the design's Assumption Audit #2).
   **AC**: `grep -n "recheck" src/references/review-core.md | wc -l` is strictly greater than its
   pre-change baseline (21 matches at plan time — verify with the same command before editing);
   `grep -n "ledger \`id\`\|prior-file" src/references/review-core.md` matches the new
   § Aggregate invocation sentence.

8. **Update `findings-ledger.md`**: § Write protocol step 3's jq dedup-check predicate must
   ignore `resolved` rows when checking for an existing same-key row — add
   `and (.status == "open" or .status == "deferred")` to the existing predicate (mirrors the
   V-ADA-01/V-ADA-05 exception already in this file at lines 78-88, same status-scoping idea).
   Without this, a new distinct finding at the same key as an already-resolved prior finding
   would be silently skipped at ledger-append time even after `review-aggregate.ts`'s in-memory
   fix — the exact "second, independent enforcement... fixed only half the pipeline" risk the
   design's Blast Radius item 4 names. Add one sentence to § Status transitions noting a
   `recheck[]` `verdict: fixed` prior row transitions `open → resolved` before the orchestrator
   runs this step-3 check for the current append batch.
   **AC**: `grep -n 'status == "open" or .status == "deferred"' src/references/findings-ledger.md`
   matches at least 2 occurrences (the existing V-ADA exception + the new step-3 predicate).

9. **Update `phase-review.md`**: replace the checklist line
   `- [ ] Aggregate output → ledger append (phase: review)` with an expanded line (or an indented
   sub-bullet immediately under it) stating: before appending, (a) transition any prior ledger
   row named `fixed` in the aggregate's consumed `recheck[]` to `status: resolved`; (b) if
   `unresolved_recheck` is non-empty, do not silently proceed — surface it to the coordinator via
   the existing blocked-iteration/escalation path rather than treating the run as a normal
   `changes_requested` iteration.
   **AC**: `grep -n "unresolved_recheck" src/references/phase-review.md` matches at least 1 line;
   `grep -n "resolved.*recheck\|recheck.*resolved" src/references/phase-review.md` matches the
   new sub-bullet.

## Design Decisions

Approved design: `.blackhole/plans/issue-485-design.md` — **Option 2 (never merge across a
`recheck` verdict) paired with Option 4's fail-loud fallback**, scoped to the `finding_id` ↔
ledger `id` linkage-failure case only (not full content-similarity scoring — that remains
out of scope per the design's own V-KISS-01/V-YAGNI-01 note on why Option 5 was rejected). Full
option comparison, trade-off matrix, adversarial evaluation, and assumption audit live in the
design artifact and are not restated here. This plan's only design-level addition beyond the
approved artifact: the exact field shapes (`unresolved_recheck`, `RecheckEntry`,
`UnresolvedRecheckEntry`) and the write-time ledger-check status-filter needed to close the
Blast Radius item 4 gap the design flagged as highest-risk.

## References

- Design artifact: `.blackhole/plans/issue-485-design.md`
- Owner approval: [issue #485 comment](https://github.com/CorentinLumineau/blackhole/issues/485#issuecomment-5214212237)
- `scripts/review-aggregate.ts`, `scripts/review-aggregate.test.ts`
- `src/references/review-core.md` § Dedup key, § Recheck mode, § Aggregate invocation
- `src/references/findings-ledger.md` § Write protocol, § Status transitions
- `src/references/phase-review.md` checklist
- `src/references/worker-schemas.md` § Review aggregate, § Reviewer / `recheck`
- `documentation/reference/product-principles.md` (`rulings_revision: 4`) — no conflicting active ruling
