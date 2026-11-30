---
issue: #137
plan_base_commit: b25c0c6
track: standard
---

# Plan - Issue #137

## Objective

`implementer.md`'s Bugfix Gate can return `status: blocked`, `escalation_trigger:
"failed_attempts" | "touch_paths_overrun"` (landed via #113/PR #136, enum-validated via
#135/PR #139 — `scripts/validate-worker-json.ts`). `worker-schemas.md` already documents the
field but explicitly flags it as inert: "no orchestrator logic reads `escalation_trigger` to
actually re-route via `investigator.investigate`... yet — this field is documentation of future
intent" (`worker-schemas.md:155-157`). Nothing in `orchestrator.md` or `phase-implement.md`
currently branches on `escalation_trigger`; an implementer that hits either trigger returns
`status: blocked` and the orchestrator has no defined consumer behavior for it.

This issue wires that consumer: when `implementer` returns `status: blocked` with
`escalation_trigger` set, the orchestrator must stop retrying `implementer` blindly and instead
route the issue toward root-cause investigation.

**Design choice (Hard Choice Protocol)** — the AC offers two paths: "sets `needs_investigation:
true`" or "dispatches investigator directly." This plan selects **direct dispatch**, not a
`route.needs_investigation` write, for a concrete architectural reason discovered during
codebase analysis: `investigator.md` states plainly that `route` writes are "`router.md`'s
exclusive privilege" (deciding vs. discovering is a documented SRP boundary, ADR-004
Trade-offs table), and `router.md` names exactly three re-route checkpoints
(`clarify-resolved`, `research-landed`, `investigation-landed`) — there is no fourth
"escalation" checkpoint, and adding one would require editing `router.md`'s re-route table,
which sits outside this issue's declared Touch-Paths. Direct dispatch avoids introducing a
second writer to `route` and requires zero changes to `router.md` or `queue-dag.md`.

Crucially, this doesn't lose the `route` bookkeeping the issue title gestures at: when the
orchestrator spawns `investigator` (sub_mode: `investigate`) and its note lands on disk, that
note-landing is **already** the documented trigger for `router`'s existing `investigation-landed`
checkpoint (`phase-handle.md` § Investigator agent; `router.md` § Re-route checkpoints) —
`router` re-validates `needs_design`/`plan_mode`/`security_review_required` on its own, exactly
as it does today for Handle-phase-originated investigations. The escalation path is a second
*spawn point* for `investigator`, not a new decision-making code path.

**Alternative considered and rejected**: orchestrator directly setting
`route.needs_investigation: true` via jq. Rejected because (a) it requires initializing a full
`route` object with router-computed fields (`confidence.*`, `task_type`, `plan_mode`) the
orchestrator has no principled way to fill without duplicating router's classification logic
(V-INT-02 — do not reimplement router's job), and (b) it competes with router's documented
exclusive-write role on `route`, which is the more consequential long-term maintainability cost
(Hard Choice Protocol: the "set the flag" path is easier today but plants a second writer on
state that already has one canonical owner).

## Touch-Paths

- `src/agents/orchestrator.md` — new dispatch subsection consuming `escalation_trigger`
- `src/references/phase-implement.md` — checklist item for the blocked/escalation path
- `src/references/worker-schemas.md` — narrow doc-sync only: update the now-stale "Non-goal for
  this issue" paragraph under `escalation_trigger` (`worker-schemas.md:155-157`) to a
  "Consumer status" line, mirroring the existing convention in `queue-dag.md:81-89` and the
  precedent commit `c1a5331 docs(queue-dag): update Consumer status for landed #96/#98`. This is
  a same-PR doc-staleness fix (V-DOC-04, BLOCK if deferred), not scope creep — the paragraph
  being edited describes, verbatim, the exact behavior this PR adds. **Do not** touch any other
  section of this file.

Everything else (`router.md`, `queue-dag.md`, `investigator.md`, `implementer.md`) is explicitly
out of scope — see Objective for why the design avoids needing them.

## Critical Files

- `src/agents/orchestrator.md` — orchestrator has `disallowedTools: [Write, Edit, Delete]`; every
  state mutation described in the new section must be phrased as a Bash/`jq` action (per
  `blackhole-state.md` § Write protocol), never as a `Write`/`Edit` action.
- `src/references/phase-implement.md` — this is the Phase 3 checklist that governs the live
  orchestrator loop; an incorrect gate here can cause the orchestrator to either double-spawn
  `implementer` after a blocked return or silently drop the escalation.

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| Worker JSON parsing/validation | `worker-schemas.md` § Orchestrator validation: parse JSON, reject on parse failure, do not advance phase | New escalation branch is an addition to this same validation step, not a parallel mechanism |
| `queue.json` mutation | Bash + `jq` read-modify-write via `.tmp` + `mv`, atomic (`blackhole-state.md` § Write protocol) | `phase`/`status`/`notes` transitions for the escalated issue |
| `notes` field values | Free-form string, existing convention `awaiting-user-clarification`, `awaiting-plan-approval` (status stays `blocked` while notes describes why) | Use `notes: "awaiting-investigation"` — same pattern, no schema change needed (queue-dag.md `notes` field is documented as `string \| null`, not an enum) |
| Investigator spawn contract | `phase-handle.md` § Investigator agent — spawn condition, sub_mode selection (`investigate` here), note-path convention `plans/issue-N-investigation.md` | Reuse verbatim; do not redefine the spawn contract in orchestrator.md |
| Re-route checkpoint consumption | `router.md` § Re-route checkpoints — `investigation-landed` already re-validates `needs_design`/`plan_mode`/`security_review_required` and is triggered purely by note-file landing, independent of which phase spawned `investigator` | Orchestrator's new section states it relies on this existing checkpoint; does not reimplement it |
| Route-derived dispatch precedence | `orchestrator.md` § Route-derived dispatch (existing, lines ~39-86) | After the `investigation-landed` re-route completes, resumption re-enters this existing precedence chain unmodified |
| 5-Field Delegation Contract | `orchestrator.md` § 5-Field Delegation Contract | The direct `investigator` spawn this issue adds must still declare Objective/Output/Scope/Tool/Stop exactly like every other worker spawn |

## Database/API Schema Changes

None. No `queue.json` schema field is added or renamed — `phase`, `status`, and `notes` are all
pre-existing fields used within their documented value spaces (`notes` is untyped `string \|
null`). `worker-schemas.md`'s `escalation_trigger` field itself already exists (landed #113); this
issue only removes the "unread" disclaimer, it does not change the field's shape.

## Execution Strategy & Stop Conditions

1. **Baseline first**: run `bun run verify` and `bun run build` on the untouched tree; both must
   be green before any edit (mirrors the TDD-baseline mandate applied to prose/behavioral
   changes, since this repo has no unit-testable logic in `.md` agent files).
2. **Stop condition — Touch-Paths**: if implementing this turns out to require editing
   `router.md`'s re-route checkpoint table, `investigator.md`, or `queue-dag.md`'s `route`
   schema, STOP and re-open the design choice above with the user — that would mean the
   "direct dispatch" design was wrong, not that scope should silently expand.
3. **Stop condition — mirrors**: after editing `src/agents/orchestrator.md` and
   `src/references/phase-implement.md`, run `bun run build` to regenerate the `.cursor/`,
   `.claude/`, `.agents/build/` mirrors. If `bun run build` or `bun run verify` reports drift
   between `src/` and a mirror, do not hand-edit the mirror — fix `src/` and rebuild.
4. **Stop condition — doc sync**: the `worker-schemas.md` edit must be a like-for-like paragraph
   swap (stale "Non-goal" → accurate "Consumer status", matching `queue-dag.md`'s established
   phrasing pattern). If achieving this requires touching any JSON example block in that file,
   STOP — the JSON examples are schema-frozen and out of scope.
5. **Sprint contract gate**: `bun run verify` and `bun run build` both green is the AC's own
   stated Definition of Done — treat as literal, not illustrative.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` and `bun run build` on the current tree
  (post plan_base_commit `b25c0c6`); confirm both exit 0 before any edit.
- [ ] **Write Failing Tests**: N/A for this issue — no `.ts` script logic is touched (Touch-Paths
  are `.md` prompt/reference files only); the repo's existing test suite (`bun test`,
  `scripts/*.test.ts`) has no assertions over `orchestrator.md`/`phase-implement.md` prose and
  none are being added, since no new machine-checkable schema/script behavior is introduced.
  `bun run verify`'s structural checks (e.g. `V-PLAN-01`) serve as this issue's closest analogue
  to a regression gate and are covered by steps 1 and 4.
- [ ] **Implement — `src/agents/orchestrator.md`**: add a new `## Escalation dispatch
  (implementer → investigator)` subsection, placed between the existing `## Route-derived
  dispatch` section and `## Review pipeline` (i.e. right after the "Worker return schemas:
  ..." line). Content must specify, in order:
  1. Trigger condition: `implementer` returns `status: blocked` with `escalation_trigger`
     present (either enum value) — do not re-spawn `implementer` and do not treat this as a
     generic worker error.
  2. `queue.json` mutation (via Bash/`jq`, atomic write per `blackhole-state.md`): set
     `phase: implement`, `status: blocked`, `notes: "awaiting-investigation"` for the issue.
  3. Direct spawn of `investigator` with `sub_mode: investigate`, using the same spawn contract
     as `phase-handle.md` § Investigator agent (5-field contract: Objective = root-cause
     evidence gathering for the specific `escalation_trigger` value returned; Output = note at
     `plans/issue-N-investigation.md`; Scope = read-only, no code edits; Tool guidance =
     none/inherits investigator's own tool policy; Stop condition = `status: complete` with note
     on disk).
  4. Resume rule: `investigator`'s note landing on disk is already the documented
     `investigation-landed` trigger (`router.md` § Re-route checkpoints) — orchestrator re-spawns
     `router` per that existing, unmodified contract, then resumes dispatch via the existing
     § Route-derived dispatch precedence using the refreshed `route`. Clear
     `notes: "awaiting-investigation"` and transition `status: blocked → ready` once the
     re-route resolves (existing `blocked → ready` transition, `queue-dag.md` § Status
     transitions — "user gate cleared" generalizes to "investigation gate cleared").
  5. One sentence cross-referencing `worker-schemas.md` § `escalation_trigger` so the two docs
     stay linked.
- [ ] **Implement — `src/references/phase-implement.md`**: add one checklist line under the
  existing `## Checklist` block, immediately after "Worker returns new_findings[] —
  orchestrator appends to ledger", e.g.: `- [ ] implementer status: blocked with
  escalation_trigger set → orchestrator.md § Escalation dispatch (do not re-spawn implementer
  directly; spawn investigator instead)`.
- [ ] **Implement — `src/references/worker-schemas.md` (doc-sync only)**: replace the "Non-goal
  for this issue" paragraph at lines 155-157 (`escalation_trigger` subsection) with a "Consumer
  status" sentence stating `escalation_trigger` is now read by orchestrator's escalation dispatch
  (`orchestrator.md` § Escalation dispatch, #137), mirroring `queue-dag.md`'s existing "Consumer
  status" paragraph phrasing. Do not touch the JSON example blocks in this file.
- [ ] **Rebuild mirrors**: run `bun run build` (regenerates `.cursor/`, `.claude/`,
  `.agents/build/` from `src/`); confirm no manual mirror edits are needed.
- [ ] **Verify Integrity**: run `bun run verify` and `bun run build` again post-edit; both must be
  green. Run `bun test` to confirm no unrelated script test regresses (none expected — no `.ts`
  files touched).
- [ ] **Scout Check**: while editing `worker-schemas.md`'s `escalation_trigger` paragraph, check
  neighboring `execution_mode` and `task_type` paragraphs (lines ~131-135, ~143-145) for the same
  "documentation of future intent" staleness — do **not** fix them here if their consumer logic
  still genuinely doesn't exist (Non-goal disclaimers for `execution_mode`/`task_type` remain
  accurate as of this plan's research — orchestrator dispatch for those two fields is still
  future work per `phase-implement.md` lines 53-54, 64-66). Record as "no improvement needed —
  those two disclaimers are still accurate" if confirmed, or file a new discovery issue if found
  stale.

## Sprint Contract

Definition of done (matches issue AC verbatim):

1. `src/agents/orchestrator.md` contains a new `## Escalation dispatch` subsection that
   deterministically routes `implementer`'s `status: blocked` + `escalation_trigger` return to a
   direct `investigator` (sub_mode: investigate) spawn, without re-spawning `implementer`.
2. `src/references/phase-implement.md`'s checklist references the new escalation path.
3. `src/references/worker-schemas.md`'s `escalation_trigger` section no longer claims the field
   is unread.
4. No changes outside the three Touch-Paths files.
5. `bun run build && bun run verify` both green (issue AC's literal second checkbox).
6. `bun test` green (no regression in existing script test suites).
