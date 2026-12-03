---
type: plan
summary: "Plan for naming the record-route step and fix-round respawn skip in the dispatch playbooks"
status: archived
outcome: implemented
review_trigger: "on issue-close #1900"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1900

## Objective
Make the dispatch playbooks name the record-route step (`scripts/record-route.ts`, merged in PR #1894 for #1706) and state that a fix-round respawn has no new router return, so Record runs only when a router worker returned one. State on origin/main ccdc2015: `src/references/orchestrator-dispatch.md` § Dispatch route-artifact gate already lists Record as step 1 but never says when it is skipped; `src/references/phase-implement.md` `## Checklist` never mentions record-route at all (its Route-artifact gate line is line 8, the Fix round line is line 21; the issue's "lines 8 and 16" are stale). Pareto: Gain 4, Effort 2, Priority 36 (>= 30).

Scope split: the issue's third bullet (export `idNumber` once from `scripts/lib/route-artifacts.ts` and reuse it in `scripts/lib/record-route.ts:25`, duplicated at `route-artifacts.ts:21`) is a code change marked low confidence. It is routed docs, so it is out of this plan's Touch-Paths and goes to a separate issue (deferred finding F-01172).

## Touch-Paths
- `src/references/phase-implement.md`
- `src/references/orchestrator-dispatch.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
None beyond the Touch-Paths: both files are the documentation. No companion file (`ARCHITECTURE.md`, `documentation/decisions/INDEX.md`) changes; no new file under `documentation/` is created by the implementer (the durable plan copy is carried by the carry step).

## Task Steps
1. `src/references/phase-implement.md` `## Checklist`: insert one line immediately before the Route-artifact gate line: record the router return only when a router worker returned one: `bun run scripts/record-route.ts --campaign-dir <abs repo-root>/.blackhole --issue <issue> --route-file <path>`; exit 1 = return refused, both files untouched, do not continue; point to `orchestrator-dispatch.md` § Dispatch route-artifact gate step 1 instead of restating its behavior.
2. Same file, the `Fix round (review_iteration >= 1)` checklist line: append that a fix-round respawn has no new router return, so skip the Record step.
3. `src/references/orchestrator-dispatch.md` § Dispatch route-artifact gate step 1: add one sentence: Record runs only when a router worker returned a route this turn; a fix-round respawn (`review_iteration >= 1`) has no new router return, so skip step 1 (steps 2-4 unchanged).
4. Run `bun run build` once so the generated dist trees match the sources (CI `verify` checks drift); do not hand-edit any compiled tree.
5. Keep within `phase-implement.md`'s declared ADR-021 A3 section threshold (the `## Checklist` section stays <= 59 lines, `scripts/lib/build/facts.ts`) and the content-gate budgets.

## Acceptance Criteria
- **AC1**: `grep -c 'record-route' src/references/phase-implement.md` is >= 1, and the matching line sits inside the `## Checklist` fenced block above the line containing `route-artifacts.ts`.
- **AC2**: In `src/references/phase-implement.md`, the Fix round checklist line contains the words `no new router return` (or the identical phrase added to step 1 of orchestrator-dispatch.md) and `Record`.
- **AC3**: `src/references/orchestrator-dispatch.md` step 1 of § Dispatch route-artifact gate contains `fix-round respawn` and `no new router return`, and still lists steps 1-4 in order (grep for `**Record**`, `**Gate**`, `**Claim**`, `**Spawn**` in that order).
- **AC4**: `git diff --name-only origin/main` lists only the two Touch-Paths plus generated dist trees from `bun run build`; no `scripts/**` file changed (V-SCOPE-02).
- **AC5**: After `bun run build`, `git status --porcelain` shows no further change, and every committed copy of `phase-implement.md` / `orchestrator-dispatch.md` (e.g. `skills/blackhole/references/`, `plugins/blackhole/skills/blackhole/references/`) contains the new `record-route` text.
- **AC6**: CI `verify` is green on the PR head (job name and status quoted as evidence); `## Checklist` section size does not exceed the 59-LOC ADR-021 A3 threshold.

## Verification
Local (ci-first, through `with-test-lock`, each under a minute): the AC1-AC3 greps, `bun run build`, then AC4 and AC5 via `git diff --name-only origin/main` and `git status --porcelain`. Never run the full suite locally; the CI `verify` run on the pushed head is the evidence.

## Marker notes
No `[NEEDS CLARIFICATION]` markers. Assumption stated: skipping Record on a fix-round respawn leaves the gate reading the route already in `queue.json` (recorded at the original dispatch); the wording must not claim the gate or claim steps are skipped as well.
