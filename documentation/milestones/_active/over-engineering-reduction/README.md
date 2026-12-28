---
type: plan
summary: "over-engineering-reduction, six milestones that build ADR-147 (one land command) and ADR-148 (one usage gate): order, dependencies, exit conditions and approval rule"
status: current
review_trigger: "when a milestone lands, when the order changes, or when ADR-147 or ADR-148 is amended"
created: 2026-12-28
last_updated: 2026-12-28
related:
  - documentation/decisions/ADR-147-one-land-command.md
  - documentation/decisions/ADR-148-one-usage-gate.md
  - documentation/audits/analysis-over-engineering.md
---

# Initiative: over-engineering-reduction

Type: refactor. It builds two accepted decisions: one command that lands a pull request (ADR-147) and one gate that reads plan
usage (ADR-148). The owner approved this map on 2026-12-28.

## Milestones

| # | Milestone | Builds | Needs first | Status |
|---|-----------|--------|-------------|--------|
| M1 | Land command, dry run | ADR-147 steps 1 and 2: every gate as code, run beside today's procedure, both answers logged, nothing merged | Nothing | In progress: plan approved 2026-12-28 |
| M2 | Usage lines always on | ADR-148 steps 1 to 3. The pace gate still runs | Nothing: it shares no file with M1 | Pending |
| M3 | Remove the pace gate | ADR-148 step 4 | M2 merged; #3285 merged or closed, it edits `wave-plan.ts` | Pending |
| M4 | Land engine | ADR-147 step 3: merge call, crash recovery, finish steps, and the readers Gitea and GitLab lack | M1 merged | Pending |
| M5 | Switch to `land` | ADR-147 step 4: `immediate` and the orchestrator-run `gated-batch` loop | M4 merged, and the shadow exit condition below | Pending |
| M6 | Switch the merge train, clean up | ADR-147 steps 5 and 6 | M5 merged; #3239 merged or closed, it edits `merge-train.ts` | Pending |

M1 comes first so that the shadow count starts early; M2 can run beside it. Each milestone lands in this order or later, never before what it needs.

**Shadow exit condition (before M5)**: 30 landings in a row in which `land` never said `merge` where the procedure stopped, with
every other difference explained, and at least one stop compared (ADR-147, implementation order).

## Rules

- One pull request per milestone, except M1, which its plan splits in three. Each is cut from `main` once the milestones it needs are merged. To undo a milestone, revert its pull
  request.
- The owner approves each milestone plan before any code.
- Two milestones that edit the same reference file never run at the same time.
- CI runs the suites.

## Related ruling

R-009 (no automatic hunts on this repository) came from the same audit. It needs no milestone: `kaizen.trigger` was set to `manual`
in the campaign configuration on 2026-12-28.
