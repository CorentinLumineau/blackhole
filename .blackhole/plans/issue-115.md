---
issue: #115
plan_base_commit: 8e41f7e
track: standard
---

# Plan - Issue #115

## Objective

Restore x-design's actual analytical substance to `planner.md`'s **Design Track** (`track:
design`). The track currently produces an "ADR-lite, light analysis only" note (merged in
#94/#101) that dropped — rather than adapted — the mechanisms x-design's live gates existed to
produce: alternatives + trade-off matrix, adversarial evaluation, component decomposition,
design-principles validation, refactoring-impact analysis, and an assumption audit. This is
ADR-004's Amendment (Skill-Portage Fidelity Audit, 2026-07-08) finding for `needs_design`, the
first gap found and the one that triggered the full 7-agent audit.

**Adjusted shape (per issue, agreed)**: this is *not* a re-introduction of x-design's 3 live
human gates — wrong shape for a background daemon that runs unattended for days. It is the full
analytical *substance* those gates existed to produce, generated **autonomously** by the
`planner` agent and front-loaded into **one** consolidated artifact
(`plans/issue-N-design.md`), sitting behind the single existing async gate. That gate —
`status: blocked`, unconditional, human always decides — is explicitly **unchanged** by this
issue.

**Constraint carried over from ADR-004 verbatim** (Trade-offs table, "planner/investigator
accretion resumes"): any new sub-mode/track proposal re-triggers the split evaluation ADR-004
performed. This issue does **not** propose a new track or a new agent — it enriches the existing
`design` track's content and reuses the existing `planner` agent via **multiplicity** (spawning
additional same-identity invocations) for adversarial evaluation, explicitly to avoid an 8th
agent. This plan's Task Breakdown preserves that mechanism exactly as specified in the issue; see
Decision Record 1 below for why deviating from it was rejected.

## Touch-Paths

- `src/agents/planner.md` — Design Track section (#4), its Step-3 depth caveat, its file
  template, and the return-format prose.
- `src/references/worker-schemas.md` — `design_pending_approval` quality-gate bullet only (a
  one-line cross-reference; the JSON envelope for `track: design` is **not** changing — see
  Database/API Schema Changes below).
- `src/references/phase-plan.md` — "Design track (ADR-004)" row context and the V-code scan
  section's design-track scoping note (cross-reference only).

**Generated, not hand-edited** (commit alongside, produced by `bun run build`): the derived
per-target copies of `planner.md` under `.cursor/`, `.claude/`, `.claude-plugin/`,
`.gemini-plugin/`, `codex-agents/`, etc. (`scripts/build.ts` `AGENT_MD_FILES`/`AGENT_YAML_FILES`,
`scripts/verify.ts` `BUILD_OUTPUT_PATTERNS`). `V-BUILD-01` fails the build if these are left
dirty after `bun run build` — they must be committed in this PR, but they are not an
independent scope decision; do not hand-edit them.

**Explicitly out of scope** (do not touch): `scripts/verify.ts`, `src/references/ground-truth.md`,
`fixtures/worker-json/*`, `scripts/validate-worker-json.ts`. See Decision Record 2.

## Critical Files

- `src/agents/planner.md` — drives every `plans/issue-N-design.md` artifact the orchestrator's
  live `needs_design` dispatch (`orchestrator.md` § Route-derived dispatch, step 4, already
  merged) produces. A malformed template edit breaks the async human-gate flow for every future
  design-routed issue, not just this one. Edit the Design Track section and its file template as
  a matched pair — the prose in #4 and the fenced template block must describe the same set of
  required sections, or the artifact and its own spec drift apart (exactly the failure mode this
  issue is correcting).

## Codebase Conventions

| Concern | Established pattern | Where |
|---|---|---|
| Assumption-marker vocabulary | `✓` Validated / `~` Contestable / `◐` Blind spot / `✗` Incorrect | ADR-004 `documentation/decisions/ADR-004-adaptive-phase-routing.md` § Key Assumptions table (used live, not hypothetical) |
| Worker output envelope | Fixed 5-field JSON (`status`, `plan_path`, `track`, `failing_checks`, `clarification_markers`); consumers validate structurally via `scripts/validate-worker-json.ts` | `worker-schemas.md` § Planner |
| Agent-reuse-over-new-agent | Standing rule: any new sub-mode/track re-triggers ADR-004's split evaluation; multiplicity (same agent, multiple invocations) is the sanctioned way to add parallel perspective without adding an agent | `planner.md` § Accretion Guard (ADR-004); ADR-004 § Components, `investigator` agent rationale (SRP boundary was deciding vs. discovering — this issue adds neither, it stays inside "deciding") |
| Grep-based consumer discovery | Direct tool scan, no agent spawn, scoped to the issue's declared interfaces | ADR-004 Amendment § "local-analyze" confidence boost (same technique, different purpose — reused here for refactoring-impact classification, not confidence scoring) |
| Structural verify checks | New markdown sections are enforced (if at all) via small dedicated check functions in `scripts/verify.ts` following the `checkDelegationContracts`/`checkPhaseNames` pattern, each bumping `ground-truth.md`'s `verify_check_count` | `scripts/verify.ts` (read, not touched this issue — see Decision Record 2) |

**Convention this issue must reuse verbatim, not reinvent** (`V-INT-01`): the `✓ / ~ / ◐ / ✗`
marker vocabulary for the Assumption Audit section. ADR-004 already established and used these
four symbols in production; inventing a second vocabulary (e.g. numeric scores, traffic-light
colors) for the same concept in the same repo would be a `V-INT-03` new-variant violation.

## Database/API Schema Changes

**None.** The `planner` worker's JSON return envelope for `track: design` is unchanged:
`status: blocked` (always, no confidence bypass — unmodified), `plan_path:
plans/issue-N-design.md`, `failing_checks: ["design_pending_approval"]`,
`clarification_markers`. Verified against `scripts/validate-worker-json.ts` (`TRACKS` enum,
design-track-specific rules at lines ~144–161) and its fixture pairs
(`fixtures/worker-json/planner-blocked-design*.json`) — none of these require edits because this
issue changes what the design-track *artifact's content* must contain, not the *envelope
reporting on it*. `V-API-01` (schema baseline) is satisfied by this explicit no-change
declaration.

## Execution Strategy & Stop Conditions

- If `bun run verify` fails on a check outside the three declared `src/` files (e.g.
  `ground-truth.md`'s `verify_check_count`, or any `scripts/*.ts` diff) — **STOP**. That signals
  scope crept past a content-only fix; do not patch infra files to make the count line up. Escalate.
- If `bun run build` regenerates files unrelated to `planner`'s derived per-target copies —
  **STOP** and investigate; do not commit unrelated regenerated output (likely pre-existing
  drift from another in-flight campaign issue, not this PR's concern).
- If, while writing the Adversarial Evaluation mechanism, the temptation appears to give the two
  sub-invocations their own JSON worker contract, their own file-write permission, or any
  identity distinct from `planner` — **STOP**. That re-triggers the ADR-004 accretion-guard
  split evaluation (a new sub-mode in effect, even without a new agent name) and is out of this
  issue's scope. The issue is explicit: multiplicity, not a new mechanism.
- If the Design Track prose grows past roughly 3x the size of the current Quick/Standard track
  sections combined without corresponding AC coverage — apply `V-PARETO-01`, trim narrative,
  keep the checklist/table structure (tables compress better than prose for this content).

### Decision Records (Hard Choice Protocol)

**Decision Record 1 — Adversarial evaluation return channel**
- Context: the issue specifies spawning 2 additional parallel `planner` design-track
  invocations for adversarial evaluation but does not specify how their output reaches the
  primary planner or whether they write files.
- Alternatives: (a) each sub-invocation writes its own `plans/issue-N-design-critique-{1,2}.md`
  file, primary planner reads and merges; (b) each sub-invocation returns critique as plain text
  in its final response only, no file write, primary planner synthesizes inline.
- Choice: (b).
- Rationale: the issue's AC is explicit — "**Single** `issue-N-design.md` artifact containing
  **all** of the above." Two extra files per design-routed issue contradicts "single artifact"
  and adds cleanup/lifecycle surface (do they get committed? deleted? reviewed separately?) with
  no offsetting value — the critique's only consumer is the primary planner's own synthesis
  step, seconds later, same session. (a) is the easy-looking path that actually adds more
  surface than it removes.
- Confidence: High.

**Decision Record 2 — No new `scripts/verify.ts` structural check in this PR**
- Context: the root cause of the original gap (#94/#101) was that the design track's substance
  was silently dropped with no automated guard catching it — a structural check
  (`checkDesignTrackTemplate`, mirroring `checkDelegationContracts`) enforcing the 7 required
  section headings would prevent recurrence.
- Alternatives: (a) add the check now, in this PR, touching `scripts/verify.ts` +
  `ground-truth.md`'s `verify_check_count`; (b) leave it for a follow-up issue, stay inside the
  issue's declared 3-file Touch-Paths.
- Choice: (b) — file a follow-up issue after this PR merges, do not fold it in here.
- Rationale: the issue explicitly declares Touch-Paths as 3 files; widening it here reintroduces
  exactly the kind of undeclared scope growth the campaign's `V-SCOPE-02` gate exists to catch,
  for a fix whose Pareto math (Gain 9 × (11−5) = 54) was computed against the smaller scope.
  (a) is the harder-looking path that is actually the wrong one here — regression-proofing this
  content belongs in its own reviewable, Pareto-scored issue, not bundled invisibly into a
  content-restoration PR. Filed as a Task Breakdown step below, not deferred silently.
- Confidence: Medium (the alternative isn't unreasonable — flagging for reviewer visibility
  rather than treating as closed).

## Task Breakdown

- [ ] **TDD Baseline Verification**: `bun test && bun run verify` on `8e41f7e` (this plan's
      base commit) — confirm both fully green before any edit. Record the pass counts as the
      regression baseline.
- [ ] **Write Failing Tests** *(adapted — no new application logic exists to unit-test; see
      Decision Record 2)*: no new automated test is added in this PR. The verification gate for
      this issue is (1) the AC-mapping table below, self-audited against the edited prose, and
      (2) the unchanged `bun test` suite + `bun run verify` passing after the edit, proving the
      JSON-envelope/structural contracts this content sits inside were not disturbed.
- [ ] **`planner.md` Step 3 depth correction**: remove "Light Step-3 analysis only — enough to
      surface 2-3 real options, not full Standard-track depth" for the design track. Replace
      with: design-track codebase analysis depth matches the Standard track — required to ground
      alternatives, the trade-off matrix, component decomposition, refactoring-impact consumer
      discovery, and the assumption audit in the actual code, not assertion. (`V-INT-04` — this
      is the row this plan's Codebase Conventions table exists to keep from silently drifting.)
- [ ] **`planner.md` Design Track section (#4) rewrite** — replace the current 4-bullet section
      with 8 ordered subsections (Requirements Framing, Options + Trade-off Matrix, Adversarial
      Evaluation, Component Decomposition, Design Principles Validation, Refactoring Impact
      Analysis, Assumption Audit, Gate — unchanged):
  1. **Requirements Framing**: pulled from the issue body + the router's classification
     rationale when `queue.json`'s issue entry carries a `route` object (`route.task_type`,
     any router notes). No live gate here — `needs_clarification` already resolved ambiguity
     upstream before `needs_design` could fire (ADR-004 flow: Clarify → RE-ROUTE → Design).
     When no `route` object exists (today's queue — router agent #95 not yet built), frame
     requirements from the issue body alone, unchanged from current behavior.
  2. **Options + Trade-off Matrix**: 2-3 real alternatives (drop "light... not full
     Standard-track depth" — full depth now applies). Each option gets one row in a trade-off
     matrix; columns chosen per-decision from {Complexity, Maintainability, Risk, Effort,
     Reversibility, Consistency-with-existing-pattern} — pick 3-5 relevant ones, don't force all
     six every time (`V-KISS-02` — a forced 6-column matrix for a 2-line decision is its own
     over-engineering).
  3. **Adversarial Evaluation (via multiplicity, no 8th agent)**: after drafting Options +
     Trade-off Matrix + a provisional Chosen, spawn **2 additional parallel `Agent` tool calls**
     with `subagent_type: planner`, each carrying the current issue context + the provisional
     Options/Chosen from step 2, plus a distinct adversarial directive:
     - Invocation A — "attack the primary recommendation: identify its strongest failure mode,
       hidden assumption, or a concrete scenario where a rejected alternative would outperform
       it."
     - Invocation B — "steelman one rejected alternative: construct its strongest possible case
       from a fresh angle, independent of the primary planner's stated rejection reasons."
     Both invocations run in **critique-only mode**: they MUST NOT write any file (no
     `plans/issue-N-design*.md` of their own — see Decision Record 1) and MUST NOT spawn further
     `planner` invocations (recursion guard — multiplicity is capped at 2, not open-ended). They
     return their critique as plain text in their final response. The primary planner reads both
     and synthesizes them into this section, attributing each critique's angle, and revises
     Chosen/Rejected in step 2 if either critique changes the recommendation.
  4. **Component Decomposition**: responsibilities list + a Mermaid diagram, but **only when the
     design is genuinely multi-component** — i.e. it introduces or changes a boundary between
     two or more distinct responsibilities/files/services. Skip this subsection entirely
     (state "N/A — single-component design" and move on) for trivial designs, e.g. a
     single-file, single-responsibility change with no new boundary.
  5. **Design Principles Validation**: self-scored checklist, one row per applicable axis (SRP,
     OCP/DIP where relevant, DRY, KISS, YAGNI, an applicable Pattern check), each scored with the
     same `✓ / ~ / ◐ / ✗` vocabulary as the Assumption Audit below (reuse, don't reinvent —
     `V-INT-01`), one-sentence justification per row.
  6. **Refactoring Impact Analysis**: for every interface the design changes (function
     signature, JSON contract field, config key, file-path convention), grep the codebase for
     all call-sites/consumers (direct tool scan, no agent spawn — same technique as ADR-004
     Amendment's "local-analyze" confidence boost, reused for a different purpose here).
     Classify each consumer: **BREAKING** (call site fails or behaves incorrectly unless
     updated), **DEPRECATION** (still works, should migrate), or **TRANSPARENT** (no observable
     change). Table: consumer file:line, classification, one-line note. Called out in the issue
     as "the highest-value addition given blackhole merges unsupervised" — do not compress this
     one to save space elsewhere.
  7. **Assumption Audit**: key assumptions underpinning the Chosen option, each marked `✓`
     Validated / `~` Contestable / `◐` Blind spot / `✗` Incorrect (verbatim ADR-004 vocabulary),
     with a one-line note per assumption.
  8. **Gate**: status: blocked — **unchanged**, unconditional, no confidence bypass. Restate the
     existing "no code path in this track returns status: ready" guarantee verbatim; do not
     let the added substance above create a temptation to add a bypass for "obviously correct"
     designs.
- [ ] **`planner.md` Design Track file template rewrite**: update the fenced
      `plans/<issue-N>-design.md` template block (currently `Context` / `Options` / `Chosen` /
      `Rejected`) to match the 8 subsections above 1:1 — prose section and template block must
      describe the same shape (this is the exact drift this issue exists to fix; do not let them
      diverge again).
- [ ] **`planner.md` return-format prose**: confirm the `status: blocked` / `track: design` JSON
      example is unchanged (Database/API Schema Changes above); no edit needed here beyond
      verifying it still matches after the section renumbering.
- [ ] **`worker-schemas.md` `design_pending_approval` bullet**: append a one-line
      cross-reference — the design-track artifact at `plan_path` now carries the full analytical
      substance (Options+matrix, adversarial evaluation via multiplicity, component
      decomposition, principles validation, refactoring impact, assumption audit) per
      `planner.md`'s Design Track template — no JSON field changes, cross-reference only (avoid
      duplicating the content spec in two files — `V-DRY`).
- [ ] **`phase-plan.md` cross-reference note**: near the "Design track (ADR-004)" row in the
      Plan approval gate table and the V-code scan section's design-track scoping sentence, add
      a short cross-reference confirming the gate itself and the `touch_paths_declared`/
      `schema_baseline` quick/standard-only scoping are unaffected — this issue changes artifact
      content depth, not gate mechanics.
- [ ] **AC-mapping self-audit**: for each of the issue's 8 AC checkboxes, record the exact
      `planner.md` section/line satisfying it (table in the PR description) — required for the
      `ac_mapping` quality gate.
- [ ] **`bun run build`**: regenerate all derived per-target agent copies from the 3 edited
      `src/` files; commit the generated diff alongside the source edit.
- [ ] **Verify Integrity**: `bun run verify` green — in particular `V-BUILD-01` (no drift after
      build), `V-DELEG-01` (worker-schemas cross-reference present), `V-AGENT-01`, `V-VCODE-01`,
      `V-PHASE-01`. `bun test` green — confirm `scripts/validate-worker-json.test.ts`'s existing
      design-track fixtures still pass unmodified (envelope untouched, per Database/API Schema
      Changes above).
- [ ] **File follow-up issue** (do not implement in this PR): a `scripts/verify.ts` structural
      check enforcing the Design Track template's 7 required section headings, mirroring
      `checkDelegationContracts` — regression-proofs against this exact class of silent content
      drop recurring. Reference Decision Record 2 in the filed issue body.
- [ ] **PR**: branch `blackhole/issue-115`; body includes `Closes #115` (`V-GIT-01`); confirm
      diff is restricted to the 3 declared `src/` files + their generated build-output copies
      (`V-SCOPE-02`).

## Sprint Contract

Done when:
- `bun run build && bun run verify` both exit 0, with no drift left uncommitted (`V-BUILD-01`).
- `bun test` exits 0, including the existing (unmodified) `scripts/validate-worker-json.test.ts`
  design-track fixture cases.
- All 8 issue AC checkboxes map to a specific `planner.md` section via the PR description's
  AC-mapping table.
- `planner.md`'s Design Track prose section (#4) and its fenced file template describe the
  identical 8-part shape (Requirements Framing / Options+Matrix / Adversarial Evaluation /
  Component Decomposition / Principles Validation / Refactoring Impact / Assumption Audit /
  Gate).
- The `status: blocked` gate for `track: design` is unconditional and unmodified — verified by
  inspection (no new code path returns `ready`) and by the unchanged fixture set.
- No file outside `src/agents/planner.md`, `src/references/worker-schemas.md`,
  `src/references/phase-plan.md`, and their `bun run build` output is touched.
- A follow-up issue for the `scripts/verify.ts` structural regression-guard (Decision Record 2)
  is filed before this PR is marked done.
- PR description contains `Closes #115`.
