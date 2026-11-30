---
issue: #92
plan_base_commit: 1512d4c7966f91345c2dd8486675987278c3207c
track: quick
---

# Plan - Issue #92

## Objective

Extend `src/references/recovery-protocol.md` with the three ADR-004 "Recovery protocol
(extended)" rules (documentation only — no executable code, no schema changes) so that
recovery/resume behavior is correctness-safe **before** issue #94 introduces the
`plan_mode: skip` track:

1. A `skip`-track rationale record satisfies the existing plan-existence check
   (`V-PLAN-01`) identically to a Quick/Standard plan.
2. On resume, staleness of `route` (body-hash mismatch, or a research/investigation
   artifact postdating `route.revision`) forces a re-route before any dispatch.
3. A new interrupted state — research/investigation in progress with no artifact on disk
   — respawns `investigator` (mirrors the existing "implement with no plan → respawn
   planner" pattern in §6(a)).

This issue is **documentation-only**: `recovery-protocol.md` is a reference doc consulted
by the orchestrator's recovery checklist, not executable code. It documents rules that
later issues (#93 dispatch, #95 router, #96 investigator) implement against. Do not invent
or plan behavior belonging to those issues — only document the rule and the detection
pattern, hedged the same way `queue-dag.md`'s own `route` object section is hedged
("documents future intent... not a behavior claim about the current codebase").

Base facts confirmed by reading `plan_base_commit` (1512d4c, "ADR-004 step 1" / #91,
already merged):
- `queue.json` issue entries may carry an optional `route` object with `body_hash`,
  `revision`, `needs_research`, `needs_investigation`, `needs_design`, `plan_mode`,
  `confidence`, `computed_at_phase` fields (`src/references/queue-dag.md` `### route
  object`). Absent `route` = today's behavior — unchanged.
- `findings-ledger.json` may carry a sibling `routing_decisions[]` array with `trigger`
  values `initial` | `clarify-resolved` | `research-landed` | `investigation-landed`
  (`src/references/findings-ledger.md` "Routing decision records (ADR-004)").
- `worker-schemas.md` `track` enum is still `quick | standard` only — the `skip` track
  ships in issue #94, not yet merged. Do not edit `worker-schemas.md` or claim the `skip`
  track exists in the schema; only document the recovery-protocol rule for when it lands.
- `recovery-protocol.md` at `plan_base_commit` is byte-identical to the copy already read
  during planning (confirmed via `git diff a60493b 1512d4c -- src/references/recovery-protocol.md`
  = empty) — the excerpts and line numbers below are accurate against the base commit.

## Touch-Paths

- `src/references/recovery-protocol.md`

(Editing `src/` is the sole edit surface per `blackhole-protocol.md`; `bun run build`
regenerates the mirrored copies — `.claude/skills/...`, `.cursor/skills/...`,
`codex-skills/...`, `plugins/blackhole/skills/...`, `skills/...`, `references/...`,
`.agents/build/skills/...` — as part of the Sprint Contract below. Do not hand-edit the
mirrors.)

## Codebase Conventions

- **Sub-step lettering, not renumbering**: `checkpoint-protocol.md`'s "Compaction
  recovery" list already uses a lettered sub-step (`4b.` inserted after `4.`) to extend a
  numbered checklist without renumbering existing items. Reuse this exact convention in
  `recovery-protocol.md` §5 (insert `2b.` and `5b.`) instead of renumbering steps 3–8 —
  keeps the diff additive-only and matches established house style.
- **Hedge future-intent language**: `queue-dag.md`'s `route` object subsection ends with
  an explicit "Non-goal for this issue" hedge ("the 'would trigger' language above is
  documentation of future intent... not a behavior claim about the current codebase").
  Every new sentence in this plan that references router/investigator/skip-track
  behavior not yet implemented MUST carry the same hedge, naming the issue number that
  ships it (#93 dispatch, #94 skip track, #95 router, #96 investigator).
- **Examples format**: §6 uses `### (a) <Title>` / `### (b) <Title>` / `### (c) <Title>`
  with a one-line scenario, a **Action:** paragraph, and (where relevant) a fenced shell
  block. Follow the identical shape for the new `### (d)`.
- **Cross-reference style**: the doc's intro line ("See also: ...") and body already use
  inline `` `file.md` `` backtick references and bare `§N` anchors (no markdown links to
  other `.md` files elsewhere in body prose) — keep that style, do not introduce
  markdown-link syntax for the new ADR-004 cross-references.

## Execution Strategy & Stop Conditions

- If `git diff plan_base_commit -- src/references/recovery-protocol.md` is non-empty
  when the implementer starts (i.e. the file already changed since this plan was
  written), stop and re-read the file before editing — do not blindly apply the literal
  old_string snippets below against a moved target.
- If any exact `old_string` snippet quoted in Task Breakdown below is not found verbatim
  in the current file, stop and re-plan that one edit against the actual file content
  rather than approximating — this file is read by the orchestrator's automated recovery
  checklist and imprecise edits are a correctness risk, not just a style nit.
- Do not touch `worker-schemas.md`, `queue-dag.md`, `findings-ledger.md`, or any agent
  file — they are out of scope for this issue (already correctly extended by #91; the
  `skip` track lands in #94; router/investigator ship in #95/#96).
- Do not renumber existing steps 3–8 in §5 — insert `2b.`/`5b.` only (see Codebase
  Conventions above).

## Task Breakdown

- [ ] **TDD Baseline Verification**: N/A for docs-only track — instead, run `bun run
  verify` first to confirm the baseline is green before editing (`V-PLAN-01`,
  `V-GROUND-01`, and friends must already pass on `plan_base_commit`).
- [ ] **Edit 1 — Cross-reference header (context only, not an AC)**: In the doc's opening
  line (currently: `Binding recovery procedure for polluted git worktrees and mixed-issue
  stashes that violate one-PR-per-issue (`V-BRANCH-02`). Complements
  `checkpoint-protocol.md` (queue/checkpoint layer) with a decision tree for dirty
  worktrees holding changes from multiple issues.` followed by `See also:
  `phase-implement.md` (worktree naming), `queue-dag.md` (wave scheduling after
  split).`), extend the "See also" line to add: `` `queue-dag.md` (`route` object
  schema) `` and `` `findings-ledger.md` (`routing_decisions` audit trail) `` and
  `documentation/decisions/ADR-004-adaptive-phase-routing.md` (source ADR for §8 and the
  interrupted state in §6(d)). Keep the existing two references unchanged; only append.

- [ ] **Edit 2 — AC1 (rationale-record recognition)**: In §5 "Orchestrator checklist
  before re-spawning implementer", step 5 currently reads exactly:
  ```
  5. Confirm plan artifact exists at `{repo_root}/.blackhole/plans/issue-N.md` and planner returned `status: ready`.
  ```
  Append a second sentence to this same step (do not split into a new numbered step):
  ```
  5. Confirm plan artifact exists at `{repo_root}/.blackhole/plans/issue-N.md` and planner returned `status: ready`. **Track-agnostic**: a `skip`-track rationale record (4-line Objective / Touch-Paths / Why-no-plan / Rollback, ADR-004 — `skip` track ships in issue #94) at this same path satisfies this check identically to a Quick or Standard plan — the check is existence-only (`V-PLAN-01`), it has never inspected `track`, and must not start now.
  ```
  Also update §6(a) "Plan missing" — currently:
  ```
  Queue shows `#N` with `phase: implement` but `.blackhole/plans/issue-N.md` is absent.
  ```
  Append one clarifying sentence directly after that line (before **Action:**):
  ```
  This is file-*absence*, not track-mismatch — a `skip`, `quick`, or `standard` artifact at that path all count as present (see §5 step 5).
  ```

- [ ] **Edit 3 — AC2 (staleness check, new rule + checklist hook)**: Add a new section
  `## §8 Route staleness check (ADR-004)` at the end of the file (after existing §7
  "Coordinator escalation", so no existing section numbering shifts). Content:
  ```markdown
  ---

  ## §8 Route staleness check (ADR-004)

  Applies only when the `queue.json` issue entry has a `route` object present
  (`src/references/queue-dag.md` `### \`route\` object`). Absent `route` = pre-ADR-004
  behavior — skip this section entirely, no staleness check applies.

  **Rule** (ADR-004 "Recovery protocol (extended)"): on every resume — crash recovery,
  compaction recovery, or a fresh orchestrator turn picking up an issue with an existing
  `route` — before dispatching *any* worker (planner, investigator, or implementer) for
  that issue, verify the route is not stale:

  1. Recompute the current issue body hash (title + body, same hash function the router
     uses at classification time — router ships in issue #95).
  2. Compare to `route.body_hash`.
  3. Check whether a research or investigation artifact for this issue
     (`issue-N-research.md` / `issue-N-investigation.md`, investigator ships in issue #96)
     exists on disk with a revision/timestamp that postdates `route.revision`'s last bump.
  4. **Stale** when either (2) mismatches or (3) is true. Route is **not** stale merely
     because time has passed — only a body change or a newer artifact invalidates it.

  **On stale**: do not dispatch. Force a re-route (router agent, issue #95) before
  resuming the chain — never act on flags computed against evidence that no longer
  matches reality. This is a hard rule, not best-effort, mirroring the ADR's own
  three synchronous re-route checkpoints (`queue-dag.md` "Re-route checkpoints" table)
  but applied defensively on the recovery/resume path specifically, because recovery is
  asynchronous and the queue can sit blocked for days — unlike the synchronous
  checkpoints, staleness here cannot be assumed away by "no checkpoint fired yet".

  **Non-goal for this issue**: no orchestrator/agent logic reads or writes `route` yet,
  and the router/investigator agents that would act on a stale-route signal do not exist
  yet (issues #93, #95, #96). This section documents the recovery-side rule so it is
  ready the moment those land — it is not a behavior claim about the current codebase.
  ```
  Then, in §5 checklist, insert a new lettered sub-step directly after existing step 2
  (`2. Run \`git worktree prune\` + \`git fetch --prune\` (\`V-WORKTREE-01\`).`), using the
  established `2b.` convention (see Codebase Conventions):
  ```
  2b. For every in-flight issue with a `route` object present in `queue.json`, run §8
      Route staleness check before any dispatch decision (planner, investigator, or
      implementer) for that issue. Skip when `route` is absent.
  ```

- [ ] **Edit 4 — AC3 (investigator interrupted state)**: Add a new example `### (d)
  Research/investigation artifact missing` to §6, inserted immediately after existing
  `### (c) Stale worktree after PR merge` and before the closing `---` / §7 heading (i.e.
  append as the last example in §6, do not renumber (a)/(b)/(c)). Content, following the
  exact (a)/(b)/(c) shape (scenario line, **Action:** paragraph):
  ```markdown
  ### (d) Research/investigation artifact missing

  Queue shows `#N` with `route.needs_research` or `route.needs_investigation` true,
  `computed_at_phase`/`phase` indicating the evidence-gathering step is in progress
  (`phase: handle`, `status: in-flight`), but no corresponding artifact
  (`issue-N-research.md` or `issue-N-investigation.md`) exists on disk.

  **Action:** Mirrors (a) Plan missing. Do **not** proceed to plan-mode dispatch.
  Respawn `investigator` (issue #96) for the missing sub-mode (`research` or
  `investigate`) — the interrupted evidence-gathering step must complete before the
  downstream flags it feeds (`needs_design`, `plan_mode`, `security_review_required`,
  per `queue-dag.md` "Re-route checkpoints") can be trusted. If the worktree/stash state
  is also dirty, resolve per §4 first. As with (a), this is a doc-only rule ready for
  when the `investigator` agent lands — no dispatch code acts on it yet.
  ```
  Then, in §5 checklist, insert a new lettered sub-step directly after existing step 5
  (the plan-artifact-exists step edited in Edit 2), using the same `Xb.` convention:
  ```
  5b. Confirm no interrupted research/investigation state exists (§6 Example (d)) — if
      `route.needs_research` or `route.needs_investigation` is true and the evidence
      artifact is absent, respawn `investigator` (#96) before proceeding to plan or
      implement dispatch.
  ```

- [ ] **Edit 5 — generalize the final checklist step's worker name**: Existing step 8
  currently reads:
  ```
  8. Only then spawn `implementer` with `<PLAN_CONTEXT>`.
  ```
  This file's checklist title is "before re-spawning implementer", so step 8 stays
  implementer-focused for the implement phase — **do not** rewrite it to a generic
  "spawn implementer/investigator/planner". Instead leave step 8 exactly as-is; the new
  `2b.`/`5b.` sub-steps already generalize where needed (dispatch decisions for any
  worker) without diluting this checklist's implement-specific final action. (This
  bullet is a deliberate no-op — recorded so the implementer does not "helpfully"
  reword step 8 and drift from the doc's actual scope: a recovery checklist titled for
  implementer respawn.)

- [ ] **Verify Integrity**: Run `bun run build` (regenerates all mirrored copies of
  `recovery-protocol.md`), then `bun run verify` — must be green. Specifically check no
  new failures on `V-PHASE-01` (phase-name consistency — this issue does not introduce
  new phase strings, only reads existing `phase: handle` / `in-flight` values already
  legal per `queue-dag.md`), `V-VCODE-01` (no new V-codes were introduced — this issue
  does not add any `V-*` code, it only reuses `V-PLAN-01`, `V-BRANCH-02`,
  `V-WORKTREE-01`, `V-SCOPE-02` already present in the file), and `V-BUILD-01` (clean
  build output).
- [ ] Re-read the final `src/references/recovery-protocol.md` end to end once to confirm
  §5's numbering is unchanged (1–8 plus `2b`/`5b`), §6 now has (a)(b)(c)(d), and the new
  §8 reads coherently after §7 — this is a docs-only issue so a full manual read-through
  is the primary quality gate, not automated tests.

## Sprint Contract

Definition of done:
- All three acceptance criteria are each satisfied by a concrete, locatable edit in
  `src/references/recovery-protocol.md` (Edit 2 → AC1, Edit 3 → AC2, Edit 4 → AC3).
- No other file under `src/` or elsewhere is modified except the mirrors regenerated by
  `bun run build`.
- `bun run build && bun run verify` exits 0 (matches the issue's explicit AC).
- No new V-code is introduced; no existing V-code definition is altered.
- No behavior belonging to #93 (dispatch), #94 (skip/design tracks), #95 (router agent),
  or #96 (investigator agent) is implemented here — this PR is documentation of rules
  only, consistent with the ADR-004 Implementation Order (step 2 lands before step 3).
- PR description links `Closes #92` (`V-GIT-01`).
