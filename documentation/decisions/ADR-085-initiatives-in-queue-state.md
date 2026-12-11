---
type: adr
decision_kind: architecture
summary: "queue.json gains an optional root-level initiatives section (topic, status, milestones with issues, touch_paths, depends_on, pr, status) and entries gain initiative and milestone_id; state-write-guard refuses an incoherent initiative; a queue without them is unchanged; this reverses ADR-004's 'x-initiative not applicable' row for the construct, not for the Workflow loop"
status: accepted
review_trigger: "on a change to the initiatives schema or its guard rule, on a second state file for initiatives being proposed, or on the pilot comparison of issue-unit and milestone-unit waves"
created: 2026-12-11
last_updated: 2026-12-11
related:
  - documentation/decisions/ADR-004-adaptive-phase-routing.md
---

# ADR-085: Initiatives live in queue.json state

## Status

accepted — 2026-12-11, owner direction recorded for issue #2172.

## Context

ADR-004's Appendix maps mercure's `x-initiative` and `x-archive` to "not-applicable": multi-session
tracking above campaign scope. The campaign now plans a milestone, a bundle of issues delivered as
one reviewable unit, as one wave unit, and needs a durable record of which issues belong to which
milestone, which milestones depend on which, and which PR delivers each. Today the only
groupings are `group_*` (issues sharing one PR, written from a wave receipt), the forge
`milestone` title (a label synced every turn) and `milestone_plan_id` (an epic milestone plan).
None names an initiative above the per-issue route.

## Decision

1. `queue.json` accepts an optional root-level `initiatives` object keyed by initiative id:
   `{topic, status: proposed | active | done, milestones[]}`. A milestone is
   `{id, issues, touch_paths?, depends_on?, pr?, status: pending | in-flight | merged | closed}`.
2. A queue entry accepts `initiative` and `milestone_id`, both or neither.
3. `state-write-guard.ts` validates the section and the entry fields on every `issues` write and
   refuses an incoherent initiative, judged on the written queue whether or not it changed. The
   rule is the same shape as the `group_*` rule.
4. A queue with neither the section nor the fields behaves exactly as before.
5. The name `milestone` is not reused: `milestone` stays the forge title, `milestone_plan_id` stays
   the epic milestone plan, and `milestone_id` is the initiative milestone. These field names are
   frozen here.
6. The orchestrator stays the sole writer of `queue.json`; initiative bookkeeping stays out of PR
   branches.

This slice is the data model only. Wave planning, status output, topic clustering and claim timing
consume it in later slices.

## Alternatives Considered

- **Reuse `group_*`.** Rejected: a group is issues sharing one PR, written from a receipt, and
  requires two or more members present in the queue. A milestone may list issues not yet in the
  queue and carries dependencies and a PR of its own.
- **Reuse the forge `milestone` field.** Rejected: it is a title the forge sync rewrites every
  turn, so a campaign-owned value would be overwritten.
- **A separate `initiatives.json`.** Rejected: a second state file needs its own write-guard entity
  key and archive retention, and the cross-reference to `issues` can be judged atomically only
  when both live in one file.
- **The mercure `Workflow` loop for initiatives.** Stays rejected (PM-110): it depends on a
  Claude-Code-only surface.

## Consequences

- Later milestones read the model; renaming a field after merge costs a rebase of every stacked
  branch.
- Every queue writer already spreads the parsed root, so a section survives a rewrite; the guard
  now runs one more pure check on every `issues` write, a no-op without the section.
- ADR-004's Appendix row for `x-initiative` and `x-archive` is amended for the construct (see its
  Post-acceptance amendments); the parity rows PM-109 and PM-110 follow.
