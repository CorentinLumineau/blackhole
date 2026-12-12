---
type: plan
summary: "Give the Pattern B orchestrator and unharnessed workers the caller-side design-track critic fan-out"
status: archived
outcome: implemented
review_trigger: "on issue-close #2179"
created: 2026-12-12
last_updated: 2026-12-12
---

# Plan: design-track critic fan-out for Pattern B and unharnessed (issue #2179)

## Objective
A planner spawned with `track: design` on Pattern B (background `orchestrator` spawning workers) or on an unharnessed worker (`scripts/lib/unharnessed-worker.ts`: no subagent tool, preamble says "You cannot spawn subagents") cannot run the two blind critics, so `design-aggregate.ts` sees an empty critic list and fails safe to `blocked`. Document and wire the same caller-side fan-out the `campaign-chains` decide workflow already runs (#2138, `.claude/workflows/campaign-chains.js` `designOne`, lines 219-268), reusing the existing `design_stage: draft` / `design_stage: promote` directives in `planner-tracks/04-design-track.md`. No new directive, agent or script.

Pareto: Gain 5, Effort 4 (reference prose only, no script logic), Priority 5 x (11 - 4) = 35 (>= 30). The issue's own label says effort 6; the re-estimate drops it because the mechanism (`design_stage`, `design-aggregate.ts`) already exists and this change only states the caller sequence.

## Touch-Paths
- `src/references/orchestrator-dispatch.md` (new `## Caller-side Design Fan-out (Pattern B and unharnessed)` section after § Design Autonomy Dispatch)
- `src/references/phase-plan.md` (design spawn sentence at the `track: design` staging paragraph points to the new section)
- `src/references/claude-code-native.md` (§ Unharnessed: one bullet, the orchestrator spawns the critics as separate `unharnessed -p` workers)
- `src/references/planner-tracks/04-design-track.md` (name Pattern B and unharnessed as `design_stage` callers; no new directive)
- `src/references/worker-schemas.md` (Design Track Critic: add the Pattern B orchestrator to the caller list)
- `scripts/verify.design-track.test.ts` (assert the new section and its cross-references)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Out of scope: `.claude/workflows/campaign-chains.js` (already done), `scripts/design-aggregate.ts`, `scripts/lib/unharnessed-worker.ts` code (the preamble already tells a worker it cannot spawn; the caller owns the fan-out).

## Documentation Impact
The five `src/references/*` files above are the documentation. `documentation/` ADRs: ADR-010 D4 (design autonomy gate) is cited, not amended; no ADR change. `None` beyond the Touch-Paths.

## Task Steps
1. `orchestrator-dispatch.md`: add the section. Sequence for one `needs_design` issue, run by the orchestrator (Pattern B: Agent/Task spawns; unharnessed: `bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/unharnessed-worker.ts` per child):
   a. spawn `planner` with `track: design`, `design_stage: draft`, and the options-brief, primary-scoring and design-note paths (same as `designPaths` in `campaign-chains.js`);
   b. spawn two blind `planner` critics in parallel, each reading only the options brief, returning the Design Track Critic JSON (`worker-schemas.md`), writing nothing, spawning nothing;
   c. the orchestrator itself writes `{weights, primary, critics:[a,b]}` to the input file (critic JSON is data, copied unchanged) and runs `scripts/design-aggregate.ts --input-file <f> --repo-root <root>`, saving stdout as the verdict file (no model-judgment step: a pure script, ADR-003);
   d. a `ready` verdict with `autonomy.design_autonomy` not `false`: spawn `planner` with `design_stage: promote` and the verdict path; any other verdict: park per § Design Autonomy Dispatch, no promote spawn.
   A missing or malformed critic return, or a `malformed-input` aggregate reason, parks the issue (never treated as `ready`). Add the pointer sentence stating that a planner spawned on a harness without a spawn tool and without a `design_stage` directive is a caller bug, not a reason to self-score.
2. `phase-plan.md`: at the `track: design` spawn paragraph, state the orchestrator spawns the design track through that section whenever it, not the planner, owns spawning (Pattern B always; unharnessed always).
3. `claude-code-native.md` § Unharnessed: add the one bullet; `04-design-track.md` and `worker-schemas.md`: widen the caller wording by one clause each.
4. `scripts/verify.design-track.test.ts`: add assertions (write them first, red): the section heading exists in `src/references/orchestrator-dispatch.md` and mentions `design_stage: draft`, `design_stage: promote`, `design-aggregate.ts`, "Pattern B" and "unharnessed".
5. `bun run build`, then run the Test Strategy commands.

## Acceptance Criteria (machine-verifiable)
- **AC1**: `grep -c "## Caller-side Design Fan-out" src/references/orchestrator-dispatch.md` returns 1, and that section contains `design_stage: draft`, `design_stage: promote`, `design-aggregate.ts`, `Pattern B` and `unharnessed` (checked by the new test).
- **AC2**: `grep -n "Caller-side Design Fan-out" src/references/phase-plan.md src/references/claude-code-native.md` returns one hit in each file.
- **AC3**: `grep -n "Pattern B" src/references/worker-schemas.md src/references/planner-tracks/04-design-track.md` returns at least one hit in each file inside the critic/`design_stage` passages.
- **AC4**: the fan-out stays defined once (`V-DRY-01`): `grep -c "design-aggregate.ts --input-file" src/references/orchestrator-dispatch.md` is at most 1, and no file other than the Touch-Paths changes (`git diff --name-only` outside generated dist trees equals the Touch-Paths).
- **AC5**: `bun test scripts/verify.design-track.test.ts` passes, red before the doc edit and green after; `bun run build` then `bun run verify` pass (dist trees regenerated, not hand-edited).

## Test Strategy
Doc-structure test in `scripts/verify.design-track.test.ts` (existing file, follow its pattern) reading `src/references/orchestrator-dispatch.md`; run red first. No behavioural code changes, so no further unit tests. CI runs `bun run verify`.

## Quality Notes
- Threat screen: `route.security_review_required=false`, inert. UI gate: `route.ui=false`, inert (no `ui_gate` stamp, no `threat_screen_passed` stamp).
- Active-ruling conflicts: none found in `documentation/reference/product-principles.md` for a reference-only change; `ruling_conflicts: []`.
- Stop condition: if `campaign-chains.js` `designOne` and the new section disagree on any path name or the ready/blocked mapping, align the prose to the workflow (the shipped behaviour) rather than the reverse.
