---
issue: #93
plan_base_commit: 80df52ea7ff6b6741b3828442e121a7ecc5bcf21
track: standard
---

# Plan - Issue #93

## Objective

Wire the orchestrator's Phase 2 Plan dispatch to **derive the planner-spawn directive from
`queue.json`'s per-issue `route{}` object** (schema landed in #91/#99; consumers documented as
future work there). This is ADR-004 Implementation Order step 3 — "flag-derived execution chain
derivation" — restricted to exactly what step 3 covers: reading `route.plan_mode` /
`route.needs_split` / `route.needs_design` and deriving a planner-spawn `track` directive (or no
directive at all, preserving today's behavior). In the **same PR**, fix the Planner-gate
prose's unconditional "MUST NOT skip" language so it no longer contradicts the newly-wired
`plan_mode: skip` dispatch path — the ADR is explicit that landing dispatch logic without this
prose fix leaves a self-contradictory intermediate state (`documentation/decisions/
ADR-004-adaptive-phase-routing.md` Implementation Order step 3).

**Non-negotiable constraint** (verified against `src/agents/orchestrator.md:5`,
`disallowedTools: [Write, Edit, Delete]`): the orchestrator **never** writes artifacts itself.
`plan_mode: skip` issues are dispatched to a `planner` spawn carrying an explicit `track: skip`
directive — the skip track itself already exists (landed in #94/#101; verified present in
`src/agents/planner.md` at base commit). This plan does not reintroduce ADR-004's explicitly
rejected alternative ("Orchestrator writes it directly" — Trade-offs table row "Who writes the
skip rationale record").

Pareto (from issue body, verified consistent with this scope): Gain 9 × (11 − Effort 5) = 54 ≥
30 — gate passes, no re-scoring needed.

**Explicit scope exclusions** (per orchestrator instructions, ADR-004 Implementation Order, and
verified against what has/has not landed at base commit `80df52e`):
- The `router` agent that *computes* `route{}` (#95, not yet landed). This plan only makes the
  orchestrator a *consumer* of an already-populated `route`; when `route` is absent (true for
  every issue today — nothing writes it yet) or the `adaptive_routing` kill switch is `false`,
  dispatch is byte-for-byte identical to pre-ADR-004 behavior.
- `needs_research` / `needs_investigation` dispatch to the `investigator` agent (#96, not yet
  landed) — documented as existing-but-unactioned flags only; no investigator-spawn logic is
  invented.
- `security_review_required` dispatch to reviewer security mode (#98, not yet landed) —
  documented as an existing-but-unactioned flag and its cautious default only.
- `route.task_type` → `execution_mode` derivation. `execution_mode` plumbing landed in #104
  (verified: `orchestrator.md` line 28 already branches on "the plan's `execution_mode`"), but
  **nothing computes or passes `execution_mode` from `route.task_type` yet** — verified via
  `worker-schemas.md`'s own "Non-goal for this issue" note, which still lists this derivation as
  future work at base commit. This issue's AC does not request it; not touched here
  (`worker-schemas.md` is not a Touch-Path for #93).
- Forcing an explicit `track: quick` (or `track: standard`) directive for `plan_mode: quick` /
  `plan_mode: full`. See Decision Record 2 below — `planner.md`'s own Step 2 contract
  (`src/agents/planner.md`, base commit) states only Skip/Design require an explicit directive;
  Quick/Standard remain planner-self-assessed. Inventing new forced-directive behavior for
  quick/full is speculative beyond AC (`V-YAGNI-01`).

## Touch-Paths

Issue-declared touch-paths:

- `src/agents/orchestrator.md`
- `src/references/phase-handle.md`
- `src/references/phase-plan.md`

**Additional touch-path — justified minimal extension** (Decision Record 1 below):

- `src/references/queue-dag.md` — **one paragraph only** (the `route` object's "Non-goal for
  this issue" disclaimer, immediately below the `route` field table). No other content in this
  file changes; the `route` JSON example and field table are untouched.

Build-output mirrors (`.claude/`, `.cursor/`, `codex-*`, `skills/`, `agents/`, `references/`
outside `src/`, `plugins/`, `.agents/build/`) change as a **mechanical side-effect** of
`bun run build` after the `src/` edits — expected, not a manual touch-path violation.

## Critical Files

- `src/agents/orchestrator.md` — governs every worker spawn in the campaign; the dispatch logic
  added here runs on **every** Phase 2 Plan turn for **every** issue, routed or not. A mistake
  in the "void route" fallback branch regresses dispatch for every non-routed issue campaign-wide
  (today's default, since nothing writes `route` yet). Touch only the new dispatch subsection and
  the Planner-gate paragraph — do not restructure the surrounding "5-Field Delegation Contract"
  section, "Worker spawn model" scoping paragraph, or anything below "## Review pipeline".
- `src/references/queue-dag.md` — schema SSOT for `route{}`; the paragraph edit must remain
  factually precise per-flag (see Decision Record 1) — do not soften it into vague prose that a
  future reader can't act on.

## Codebase Conventions

- **Edit surface**: `src/` is the sole hand-edit surface for docs/agent prose; `bun run build`
  regenerates every mirror (`.claude/`, `.cursor/`, `codex-*`, etc.). Never hand-edit a mirror.
- **`route` schema is read-only input here** (`queue-dag.md` § `route` object, landed #91/#99):
  field names and semantics (`needs_split`, `needs_clarification`, `needs_research`,
  `needs_investigation`, `needs_design`, `task_type`, `plan_mode`, `security_review_required`,
  `confidence.{split,design,plan_mode,security}`, `body_hash`, `computed_at_phase`, `revision`)
  are already finalized — this plan must reference these exact names, not invent new ones or
  rename existing ones.
- **`planner` track directives are explicit-only for Skip/Design** (`src/agents/planner.md` Step
  2, base commit, verbatim): "Skip and Design are never self-assessed from issue content — only
  Quick/Standard are inferred by this step. Skip/Design are entered only when the spawn prompt
  carries an explicit `track: skip` or `track: design` directive... If no explicit directive is
  present, proceed with Quick/Standard assessment as above." This plan's dispatch logic must
  match this contract exactly: send an explicit directive only for `skip` and `design`
  destinations; send no directive (preserve self-assessment) for `quick`/`full`/absent.
- **Config keys already exist** (`src/references/config-template.md`, base commit, not a
  Touch-Path — read-only reference): `adaptive_routing` (boolean kill switch, default `true`,
  path `.blackhole/config.json`) and `router_confidence_thresholds: { split, design, plan_mode,
  security }` (each default `70`). Dispatch logic references these exact keys — do not invent
  new config keys.
- **Worker-JSON planner contract** (`src/references/worker-schemas.md`, base commit, not a
  Touch-Path — read-only reference): skip track always returns `status: ready`; design track
  always returns `status: blocked` with `failing_checks: ["design_pending_approval"]`. Dispatch
  logic must not assume any other return shape from a directed spawn.
- **`bun run verify`'s `checkCheckpointAlignment`/`checkPhaseNames` are substring/regex-based**
  (`scripts/verify.ts`, not a Touch-Path): they assert specific anchor phrases still exist
  verbatim in `orchestrator.md` (e.g. the literal `queue.json → findings-ledger.json →
  campaign-checkpoint.md` ordering, `orchestrator_turn_id`, `checkpoint-protocol.md`) and that
  `phase-handle.md`/`phase-plan.md` still contain phase-name substrings (`handle`, `plan`,
  `implement`, `review`, `done`). **Additive edits only** — do not delete or reorder any existing
  line in `orchestrator.md` outside the Planner-gate paragraph rename itself.

## Database/API Schema Changes

No database/runtime schema changes. This issue changes two **behavioral contracts** enforced via
agent-instruction prose (this repo's "API" — verified precedent: issue #94's plan treated the
`worker-schemas.md` `track` enum the same way): (1) the orchestrator's dispatch algorithm for
selecting a `planner` spawn directive, and (2) the Planner-gate's verification semantics. See
`## API Contract` below for the Before/After table (per ADR-030 format, matching #94's plan
precedent).

## Execution Strategy & Stop Conditions

- Edit only the 4 declared touch-path files (3 issue-declared + 1 justified minimal extension,
  Decision Record 1). If implementing this reveals that `src/references/worker-schemas.md`,
  `src/agents/planner.md`, `src/references/phase-implement.md`, or a `router`/`investigator`
  agent file would need to change to make dispatch "fully" flag-driven — **stop**. That is out of
  scope for #93 (see Explicit scope exclusions above): `execution_mode`/`task_type` derivation,
  `router`/`investigator` agent implementation, and security-mode dispatch are separate issues.
- **Do not force an explicit `track` directive for `plan_mode: quick` or `plan_mode: full`.**
  See Decision Record 2. If a reviewer or later issue decides quick/full should also carry an
  explicit directive, that is a `planner.md` Step 2 contract change belonging to a future issue,
  not a silent addition here.
- **Do not implement new split logic.** `route.needs_split: true` documentation must point to the
  *existing* Phase 1 split mechanism (`issue-splitting.md`, referenced from `phase-handle.md`) —
  do not add a new split code path inside the dispatch section.
- **Zero regression is a hard verification requirement, not a description.** After writing the
  "void route" branch (route absent, or `adaptive_routing: false`), re-read it side-by-side with
  the pre-edit Planner-gate paragraph and confirm the two produce **identical** orchestrator
  behavior for every issue in today's queue (none of which has a `route` object, since nothing
  writes it yet — verified: `router` agent, #95, not landed). Record this comparison explicitly
  in the PR description, not just asserted.
- Preserve every existing anchor phrase `scripts/verify.ts` checks for verbatim in
  `orchestrator.md` (`queue.json → findings-ledger.json → campaign-checkpoint.md`,
  `orchestrator_turn_id`, `checkpoint-protocol.md`, `5-Field Delegation Contract`) and in
  `phase-handle.md`/`phase-plan.md` (phase-name substrings `handle`/`plan`/`implement`/
  `review`/`done`). Additive edits only in those files; the **only** deletion/rename allowed
  anywhere in this diff is the Planner-gate heading text itself (see Task Breakdown).
- If `bun run build` or `bun run verify` fails on a check unrelated to this diff (pre-existing
  failure), stop and report — do not attempt to fix unrelated failures under this issue's
  touch-paths.
- After editing the 4 Touch-Path files, run `bun run build` to regenerate every mirror before
  running `bun run verify` — never hand-edit a mirror file.

### Decision Record 1 — `queue-dag.md` justified minimal extension (Hard Choice Protocol)

- **Context**: `queue-dag.md`'s `route` object section (landed #91/#99) currently ends with:
  *"Non-goal for this issue: no orchestrator/agent logic reads or writes `route` yet — the
  'would trigger' language above is documentation of future intent (steps 2-8), not a behavior
  claim about the current codebase."* This sentence becomes **factually false** the moment #93
  lands — the orchestrator *will* read `route.plan_mode`/`route.needs_split`/`route.needs_design`
  for dispatch. `blackhole-vcodes.md`'s `V-DOC-02/04` (BLOCK: "Public-API and design docs updates
  in the same PR") applies directly: this is the schema-defining doc for the very field this PR
  makes load-bearing.
- **Alternatives**: (a) leave `queue-dag.md` untouched (satisfies the issue body's literal
  3-file touch-path list); (b) replace the single stale sentence with an accurate per-flag status
  line, touching nothing else in the file.
- **Choice**: (b), scoped to exactly one paragraph.
- **Rationale**: (a) ships a doc that actively misleads the next reader (including the future
  `router`-agent implementer, #95) about which flags are already consumed. (b) is a single
  paragraph edit, far below any complexity threshold, and is the literal mechanism
  `mercure-doc-governance`'s "search-before-write" / "update in place" convention and this repo's
  own `V-DOC-04` point at. Not touching the JSON example or field table avoids any risk of
  schema drift — only the narrative status sentence changes.
- **Confidence**: High — `queue-dag.md` is the unambiguous SSOT for the `route` schema and its
  consumer status; leaving a self-contradicting "non-goal" note in the same PR that ends it is
  the exact failure mode `V-DOC-04` exists to block.

### Decision Record 2 — no forced directive for `plan_mode: quick`/`full` (Hard Choice Protocol)

- **Context**: The ADR-004 mermaid diagram shows `Dispatch{"plan_mode"}` branching to three named
  tracks (`SkipTrack`/`QuickTrack`/`FullTrack`), which could be read as "always send an explicit
  directive for all three." But `planner.md`'s Step 2 contract (already landed, #101) explicitly
  scopes explicit-directive-only behavior to Skip/Design: *"only Quick/Standard are inferred by
  this step... If no explicit directive is present, proceed with Quick/Standard assessment."*
  The issue's own AC only requires `plan_mode: skip` dispatch and per-flag confidence gating —
  it does not request a `track: quick` directive.
- **Alternatives**: (a) send `track: quick` explicitly when `route.plan_mode: quick`, forcing
  planner to skip its own Quick/Standard self-assessment; (b) send no directive for `quick`/
  `full` — planner performs its existing self-assessment unchanged, exactly as it does today for
  every issue (routed or not).
- **Choice**: (b).
- **Rationale**: (a) would require either (i) changing `planner.md`'s Step 2 contract (out of
  Touch-Paths for #93) to accept `track: quick` as a third explicit-directive case, or (ii)
  silently sending a directive the current planner prose doesn't define handling for — both are
  scope creep beyond this issue's declared AC and violate `V-YAGNI-01` (no speculative dispatch
  behavior). (b) is the literal "today's exact behavior" the AC's "absent/void route →
  `plan_mode: full`" language anchors to, generalized consistently to `plan_mode: quick` as well
  — zero new planner-side contract surface, zero speculative feature.
- **Confidence**: High — grounded directly in `planner.md`'s own already-landed Step 2 text, not
  an inference from the mermaid diagram's shorthand labels.

## API Contract

Per ADR-030 format (precedent: issue #94's plan).

| Surface | Before | After | Breaking? |
|---------|--------|-------|-----------|
| `orchestrator.md` Planner-gate heading | `**Planner gate (MUST NOT skip):**` | `**Planner gate (always enforced — never bypassed, including \`plan_mode: skip\`):**` + new "Explicit skip exception (ADR-004)" paragraph clarifying the skip track satisfies gate conditions 1–2 like any other track | No — clarifies existing unconditional gate semantics; does not weaken or remove either of the two existing gate conditions |
| `orchestrator.md` dispatch behavior (absent/void `route`) | No `route` concept exists; planner always self-assesses Quick/Standard | Reading `route`: absent, or `adaptive_routing: false`, or below-threshold `plan_mode` confidence → identical fallback (no directive, self-assessment) | No — explicitly verified byte-for-byte behavior preservation for every non-routed issue (today's entire queue) |
| `orchestrator.md` dispatch behavior (`route.plan_mode: skip`, confidence ≥ threshold) | N/A — `route` unread | Orchestrator sends `track: skip` explicit directive when spawning `planner` | No — additive; only reachable once #95 (router) populates `route`, not yet landed |
| `orchestrator.md` dispatch behavior (`route.needs_design: true`, confidence ≥ threshold) | N/A — `route` unread | Orchestrator sends `track: design` explicit directive when spawning `planner` (track already exists, #94/#101) | No — additive; documents an already-existing planner capability, does not change `planner.md` |
| `orchestrator.md` dispatch behavior (`route.needs_split: true`) | N/A — `route` unread | Documented precedence: voids all other route flags for this parent issue; hands off to existing Phase 1 split mechanism (`issue-splitting.md`) — no new split code path | No — reuses existing, already-implemented split mechanism |
| `phase-handle.md` | No mention of `route` | New "Route awareness (ADR-004)" cross-reference section; Handle's own outputs (`touch_paths`, `depends_on`, clarify/split outcomes) unchanged | No — additive cross-reference only |
| `phase-plan.md` | No mention of `route`; checklist step 2 says "Spawn planner to create Plan artifact" | New "Route-derived planner spawn (ADR-004)" cross-reference section; checklist step 2 annotated to note the directive is `route`-derived when present | No — additive cross-reference only |
| `queue-dag.md` `route` object "Non-goal" paragraph | "no orchestrator/agent logic reads or writes `route` yet" (blanket) | Per-flag status: `plan_mode`/`needs_split`/`needs_design` now read by orchestrator dispatch (#93); `needs_research`/`needs_investigation`/`security_review_required` remain unactioned (#96/#98); nothing writes `route` yet (#95) | No — pure documentation accuracy fix, no schema/field change |

## Task Breakdown

- [ ] **TDD Baseline Verification**: On base commit `80df52e`, run `bun test`, `bun run verify`,
      and `bun run build` once (confirm clean git diff) to establish a green baseline before
      touching any file. This is a markdown/prose-driven agent-instruction repo (per `blackhole`
      convention, see #94 plan precedent) — "tests" here are `bun test` (validator/fixture
      suite) and `bun run verify`'s static structural checks (`V-DELEG-01`, `V-PHASE-01`,
      `V-VCODE-01`, `V-CHECKPOINT-01`, `V-PLAN-01`, build-mirror checks), not unit tests against
      new runtime code — this issue adds no `.ts` logic.
- [ ] **AC1/AC3/AC4 — `orchestrator.md` new "Route-derived dispatch (ADR-004 step 3)"
      subsection**: Add as a new `###` subsection inside "## 5-Field Delegation Contract"
      (sibling to the existing "### Worker spawn model"), positioned immediately before the
      Planner-gate paragraph it feeds. Content, in this precedence order:
      1. **Void route** (absent `route`, OR `.blackhole/config.json` `adaptive_routing: false`)
         → no explicit `track` directive; planner self-assesses Quick/Standard exactly as today
         (`plan_mode: full` semantics, zero behavior change — AC1).
      2. **Split precedence** (AC3) — `route.needs_split: true` voids every other flag on this
         parent issue (hard rule, not an ordering, per ADR-004); dispatch stops here and hands
         off to the existing Phase 1 split mechanism (`issue-splitting.md`, referenced from
         `phase-handle.md`); no other route field is consulted for this parent. Children
         re-enter at dedup with their own independent `route`.
      3. **Per-flag confidence gate** (AC4) — before consulting `plan_mode` or `needs_design`,
         compare `route.confidence.<flag>` against `.blackhole/config.json`
         `router_confidence_thresholds.<flag>` (default 70 per flag). Below threshold, resolve to
         that flag's cautious default instead of the computed value: `plan_mode` low confidence →
         treat as `full` (no directive); `needs_design` low confidence → treat as `true`
         (dispatch to design track — never skip the human design gate on an uncertain
         classification). Note `security_review_required`'s cautious default (`true`) here for
         completeness; its dispatch is out of scope (#98).
      4. **`needs_design: true`** (post-confidence-gate) → spawn `planner` with explicit
         `track: design` directive (track already exists, #94/#101). Cross-reference
         `phase-plan.md`'s existing "Design track (ADR-004) | ALWAYS AskQuestion" row — the
         unconditional human sign-off gate is already documented there; no new gate logic here.
      5. **`plan_mode: skip`** (post-confidence-gate, only when `needs_design` did not already
         claim the dispatch) → spawn `planner` with explicit `track: skip` directive (AC2; track
         already exists, #94/#101). Explicitly state: the Planner gate below still applies
         unmodified — the skip track's `planner` spawn still produces a plan artifact on disk and
         returns `status: ready` per `worker-schemas.md`, so gate conditions 1–2 are satisfied
         exactly like any other track. Explicitly restate the tool-policy constraint: the
         orchestrator never writes this artifact itself (`disallowedTools: [Write, Edit,
         Delete]`, line 5) — `planner`'s `skip` track is the write-capable agent in this handoff
         (ADR-004 Trade-offs table, "Who writes the skip rationale record").
      6. **`plan_mode: quick` or `plan_mode: full`** (post-confidence-gate) → no explicit `track`
         directive; planner performs its existing Quick/Standard self-assessment unchanged
         (Decision Record 2 — explicitly state this is a deliberate, documented scope boundary,
         not an oversight).
- [ ] **AC2 — Planner-gate prose fix (same PR, per ADR-004 Implementation Order step 3)**: Rename
      the heading from `**Planner gate (MUST NOT skip):**` to `**Planner gate (always enforced —
      never bypassed, including \`plan_mode: skip\`):**`. Immediately after the existing two
      numbered conditions, add an "**Explicit skip exception (ADR-004):**" paragraph stating: (i)
      when `route.plan_mode: skip` selected the `planner` `skip` track, this gate is satisfied by
      the skip track's own deliverable (a 4-section rationale record at the same
      `plans/issue-N.md` path, `status: ready` in the worker JSON); (ii) the skip track does not
      bypass this gate — it is a `planner`-produced artifact like any other track; (iii) the
      gate's "never skip verification" guarantee is unconditional across `quick`/`standard`/
      `skip`; only `design` is exempt from *this specific implement-readiness gate* because it
      never returns `status: ready` (unconditional `status: blocked`, already documented in
      `phase-plan.md`'s Plan approval gate table — cross-reference it, do not restate it).
- [ ] **AC5a — `phase-handle.md` route-awareness cross-reference**: Add a new `## Route awareness
      (ADR-004)` section stating: when a `route` object is present (populated by the future
      `router` agent, #95), Handle's own outputs are unchanged — still `touch_paths`,
      `depends_on`, clarify/split outcomes exactly as today; `route.needs_split` reuses the
      existing Split mechanism (no new split logic introduced by route-derived dispatch);
      downstream track selection (`plan_mode`, `needs_design`) is entirely a Phase 2 Plan
      concern — cross-reference `orchestrator.md` § Route-derived dispatch and `phase-plan.md` §
      Route-derived planner spawn (do not duplicate the dispatch precedence rules here — V-DRY).
- [ ] **AC5b — `phase-plan.md` route-derived planner spawn cross-reference**: Add a new
      `## Route-derived planner spawn (ADR-004)` section (placed after "## Planner return
      format", before "## Plan approval gate") stating: when the issue has a `route` object, the
      orchestrator derives the `planner` spawn directive from it before running the checklist —
      cross-reference `orchestrator.md` § Route-derived dispatch for the full precedence rules
      (`needs_split` > `needs_design` > `plan_mode`, each gated by `route.confidence.<flag>`
      against `router_confidence_thresholds`); restate the zero-regression guarantee (absent/void
      `route`, or `adaptive_routing: false`, preserves today's exact behavior). Also annotate
      checklist item 2 ("Spawn planner to create Plan artifact...") with a short parenthetical:
      "(directive derived from `route` when present, see § Route-derived planner spawn)".
- [ ] **Decision Record 1 — `queue-dag.md` paragraph fix**: Replace the "Non-goal for this issue"
      paragraph in the `route` object section with the accurate per-flag status text specified in
      the `## API Contract` table row above. Touch nothing else in the file (verify: JSON example
      and field table byte-identical before/after).
- [ ] **Verify Integrity — Build**: Run `bun run build && bun run verify`; confirm exit 0, and
      specifically re-check `V-DELEG-01` (orchestrator still contains "5-Field Delegation
      Contract" literal heading), `V-PHASE-01` (phase-name substrings intact in
      `phase-handle.md`/`phase-plan.md`), `V-CHECKPOINT-01` (checkpoint anchor phrases intact in
      `orchestrator.md`), `V-VCODE-01` (no net-new V-code introduced — this issue references only
      already-defined codes: `V-SCOPE-02`, `V-BRANCH-*`, `V-WORKTREE-01`, `V-DOC-02/04`), and
      `V-PLAN-01`. Confirm the regenerated mirrors are committed alongside the `src/` diff.
- [ ] **Verify Integrity — Tests**: Run `bun test` (full suite); confirm no regression (this
      issue adds no `.ts` logic, so the suite's pass/fail set should be identical to the baseline
      run, modulo any pre-existing flakiness noted at baseline).
- [ ] **Zero-regression verification (explicit, per AC1)**: Read the completed "void route"
      branch side-by-side with the pre-edit orchestrator behavior (no `route` concept existed) —
      confirm every non-routed issue in a live campaign (today's entire queue, since #95/router
      hasn't landed) dispatches through the exact same "no directive, planner self-assesses"
      path as before this PR. Record this explicit comparison in the PR description.
- [ ] **Documentation cross-check**: Confirm `documentation/decisions/ADR-004-adaptive-phase-
      routing.md` needs no edit (source of truth this plan implements from); confirm
      `documentation/decisions/INDEX.md` already lists ADR-004 (from #91, `status: proposed`,
      unchanged by this step); confirm PR description explicitly documents the one accepted,
      justified touch-path extension (`queue-dag.md`, Decision Record 1) and the one accepted
      scope boundary (no forced `track: quick`/`full` directive, Decision Record 2) rather than
      leaving them silent.

## Sprint Contract

Done when:
1. All 4 Touch-Path files (3 issue-declared + `queue-dag.md` justified extension) reflect the
   API Contract table exactly as specified.
2. `orchestrator.md` contains the new "Route-derived dispatch (ADR-004 step 3)" subsection with
   all 6 precedence steps (void route / split / confidence-gate / design / skip / quick-full),
   and the Planner-gate heading + explicit skip-exception paragraph are present.
3. `bun run build && bun run verify` exits 0 with regenerated mirrors committed alongside the
   `src/` diff; `V-DELEG-01`, `V-PHASE-01`, `V-CHECKPOINT-01`, `V-VCODE-01`, `V-PLAN-01` all pass.
4. `bun test` passes (full suite, no regressions vs. baseline).
5. `phase-handle.md` and `phase-plan.md` each contain a route-driven-dispatch cross-reference
   section (AC5), with no duplication of the precedence rules living in `orchestrator.md`.
6. Zero-regression comparison (absent/void `route` → identical dispatch to pre-#93 behavior) is
   explicitly recorded in the PR description, not merely asserted.
7. PR description documents both scoped decisions (Decision Records 1 and 2) with explicit
   rationale, not silence, and links `Closes #93`.
8. No edits anywhere to `src/references/worker-schemas.md`, `src/agents/planner.md`,
   `src/references/phase-implement.md`, `src/references/config-template.md`, or any router/
   investigator agent file — diff review confirms zero drift into #95/#96/#98 scope.
