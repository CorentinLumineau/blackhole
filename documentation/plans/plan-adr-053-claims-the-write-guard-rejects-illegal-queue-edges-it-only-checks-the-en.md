---
type: plan
summary: "Plan for issue 2436: amend ADR-053's Queue transition row to say the write guard refuses only out-of-enum status/phase values and that all 11 QUEUE_TRANSITIONS edges are taken by an exhaustive enumeration with no fast-check, and correct the sibling e2e plan's fast-check sentence; docs only, no guard change"
status: archived
outcome: implemented
review_trigger: "on issue-close #2436"
created: 2026-12-15
last_updated: 2026-12-15
related:
  - documentation/decisions/ADR-053-behaviour-e2e-suite.md
  - documentation/plans/plugin-e2e-behaviour-suite.md
---

# Plan - Issue #2436

## Objective

ADR-053's coverage-matrix row "Queue transition" says illegal queue edges are "rejected by the write guard" and names
"fast-check model-based sequences". Both claims are false at head: `validateStateWrite`
(`scripts/lib/state-write-guard.ts`) refuses only an out-of-enum `status`/`phase` value (and the `in-flight` receipt
rule), so `merged -> ready` is accepted; and the queue-edge test is an exhaustive enumeration of the 11
`QUEUE_TRANSITIONS` edges with no `fast-check` (`scripts/lib/e2e/queue-model.test.ts`, shipped by #2439).

**Decision (owner, autonomy full, not re-opened): option 2, docs only.** Amend the documents to state what the code
does; do not add edge-legality enforcement to the guard. Pareto: Gain 5, Effort 2, Priority 5 x 9 = 45, above the 30
knee; planned. Routed R-00369 (docs, quick, docs_impact true).

## Touch-Paths
- `documentation/decisions/ADR-053-behaviour-e2e-suite.md`
- `documentation/plans/plugin-e2e-behaviour-suite.md`

The issue body's `touch_paths` (`scripts/lib/state-write-guard.ts`, `scripts/lib/campaign-status/queue.ts`) are read-only
here: option 2 changes no code, so neither is modified.

## Documentation Impact

- Found by grep for "illegal edges rejected" / "fast-check model-based" over `documentation/`:
  - `documentation/decisions/ADR-053-behaviour-e2e-suite.md:197` (the claim): amended in place, plus a dated entry
    under its existing `## Post-acceptance amendments` (the convention ADR-053 already uses, entry dated 2026-12-15).
  - `documentation/plans/plugin-e2e-behaviour-suite.md:138` (S4 task list, `status: current`): says "plus a fast-check
    model-based queue sequence" and "every legal queue edge is taken"; corrected to the exhaustive walk.
- Not touched, with reason: `documentation/investigations/research-plugin-e2e-testing.md:189,206` is dated research
  evidence (a recommendation, not a claim about shipped behaviour); the archived plan
  `plan-e2e-s4c-review-sleep-design-staged-scenarios-and-model-based-queue-edges.md` records this very gap as a
  historical observation; `documentation/runbooks/e2e-suite.md` has no match.
- `documentation/INDEX.md` rows are reproduced from frontmatter at carry time; no hand edit.

## Task Steps

1. In ADR-053 line 197, replace the "Covered when" cell `**Every legal edge taken** in a scenario; illegal edges
   rejected by the write guard` with text stating: the write guard (`scripts/lib/state-write-guard.ts`) refuses
   out-of-enum `status`/`phase` values; every one of the 11 `QUEUE_TRANSITIONS` edges is taken through the real write
   path by `scripts/lib/e2e/queue-model.test.ts`; edge legality itself is not enforced at write time. Replace the
   Tier cell `T2 (edge log + fast-check model-based sequences)` with `T2 (edge log + exhaustive edge enumeration)`.
2. Append one bullet to ADR-053 `## Post-acceptance amendments` (2026-12-15): the Queue transition row corrected to the
   guard's real contract (enum membership only) and the exhaustive 11-edge enumeration without fast-check; edge-legality
   enforcement is a possible future change that would need its own issue.
3. In `plugin-e2e-behaviour-suite.md` line 138, replace "plus a fast-check model-based queue sequence" with "plus an
   exhaustive queue-edge walk (no fast-check; see ADR-053 Post-acceptance amendments)".

## Scout Check

One improvement inside the diff: keep the amended cells in the table's existing column format so the markdown table
still renders (verified by the AC below).

## Task Breakdown

- [ ] **T1 ADR row amended** (Step 1). — **AC**: `grep -c "illegal edges rejected by the write guard" documentation/decisions/ADR-053-behaviour-e2e-suite.md` returns `0` (scope: that file, no exemptions); `grep -n "edge legality itself is not enforced at write time" documentation/decisions/ADR-053-behaviour-e2e-suite.md` returns exactly one line inside the Queue transition row (also naming `queue-model.test.ts` and `state-write-guard.ts`); `grep -c "fast-check model-based sequences" documentation/decisions/ADR-053-behaviour-e2e-suite.md` returns `0`.
- [ ] **T2 Amendment entry** (Step 2). — **AC**: `grep -n "2026-12-15" documentation/decisions/ADR-053-behaviour-e2e-suite.md` returns two lines under `## Post-acceptance amendments` (the existing D4 entry and the new one), the new one containing `QUEUE_TRANSITIONS` and no issue number (change history lives in the commit; the PR carries `Closes #2436`).
- [ ] **T3 Sibling plan corrected** (Step 3). — **AC**: `grep -c "fast-check model-based queue sequence" documentation/plans/plugin-e2e-behaviour-suite.md` returns `0` (scope: that file, no exemptions); `grep -c "exhaustive queue-edge walk" documentation/plans/plugin-e2e-behaviour-suite.md` returns `1`.
- [ ] **T4 Doc hygiene**. — **AC**: `bun run scripts/doc-health.ts` (or the repo's documented doc-health check, run by CI) reports no new finding on the two touched files; the ADR table row still has the same number of `|` columns as its neighbours (`sed -n 197p ... | tr -cd '|' | wc -c` equals the same count for line 196). No local test suite is run (CI verifies).

Done when T1-T4 ACs hold, the PR body carries `Closes #2436` and states option 2 (docs only, no guard change), and CI is green on the pushed head.
