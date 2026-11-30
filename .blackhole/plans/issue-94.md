---
issue: #94
plan_base_commit: 1512d4c7966f91345c2dd8486675987278c3207c
track: standard
---

# Plan - Issue #94

## Objective

Extend the `planner` agent with the two ADR-004 Implementation-Order-step-4 tracks — **`skip`**
(deterministic 4-section rationale record) and **`design`** (ADR-lite note, always human-gated)
— alongside the existing Quick/Standard tracks. Both new tracks are triggered by an **explicit
track directive** in the planner's spawn prompt (future `route.plan_mode`/`route.needs_design`,
landing with the `router` agent in #95 and orchestrator dispatch in #93) — this issue does
**not** invent content-based heuristics for when to pick `skip`/`design`; that classification
is out of scope (router agent's job). It only makes `planner` capable of executing those two
tracks correctly once directed, and widens the `track` enum on the public worker-JSON contract
so `implementer`/`reviewer`/tooling downstream can recognize the new shapes.

`skip` writes the rationale record because the orchestrator's tool policy
(`disallowedTools: [Write, Edit, Delete]`, `src/agents/orchestrator.md:5`) makes
orchestrator-side artifact writing impossible — this is the load-bearing, adversarially-reviewed
rationale in ADR-004's Trade-offs table ("Who writes the skip rationale record"). **The rejected
alternative (orchestrator writes it directly) is not reintroduced anywhere in this plan.**

Pareto (from issue): Gain 8 × (11 − Effort 4) = 56 ≥ 30 — gate passes, no re-scoring needed.

Out of scope (explicit, per orchestrator instructions and ADR-004 Implementation Order): the
`router` agent (#95), orchestrator flag-derived dispatch (#93), and any edit to
`src/agents/orchestrator.md` or `src/references/phase-handle.md`. `src/references/
recovery-protocol.md` (#92, landing concurrently in this wave) is read for context only and is
**not** edited — its current content (no rationale-record recognition yet) is treated as this
plan's baseline; this plan does not contradict it.

## Touch-Paths

Issue-declared touch-paths:

- `src/agents/planner.md`
- `src/references/worker-schemas.md`
- `src/references/phase-plan.md`
- `fixtures/worker-json/` (new skip/design fixtures)

**Additional touch-paths — mechanically required, not scope expansion** (Decision Record below):

- `scripts/validate-worker-json.ts`
- `scripts/validate-worker-json.test.ts`

Both are within `config.json`'s `default_touch_paths: ["src/**", "scripts/**", "fixtures/**"]`
— not a boundary violation, just outside the issue body's literal (non-exhaustive) list.

**Decision Record** (Hard Choice Protocol):
- **Context**: `scripts/validate-worker-json.ts` hardcodes `const TRACKS = ['quick', 'standard']
  as const` (line 17) and gates the `track` enum check inside `validatePlanner()`. AC #3
  ("track enum extended `quick|standard|skip|design`") and the issue's own "bun run build &&
  bun run verify green" gate are unsatisfiable without updating this constant: any new
  `planner-*-skip.json`/`planner-*-design.json` fixture would fail `validateWorker('planner',
  ...)`, and `scripts/validate-worker-json.test.ts` (which exercises fixtures against the
  validator) would fail red with no path to green.
- **Alternatives**: (a) leave the validator untouched and skip fixture-driven test coverage for
  the new tracks (satisfies the literal touch-path list); (b) extend `TRACKS` +
  `validatePlanner()` + its test file to cover the new tracks.
- **Choice**: (b).
- **Rationale**: (a) leaves AC #3 documentation-only and unverifiable — the new fixtures would
  sit inert or (worse) be asserted invalid, contradicting their own purpose. (b) is a 2-line
  constant change plus one new conditional branch (blocked+design requires `plan_path`) — far
  below the >3× complexity threshold V-PARETO-01 warns against, and it is the literal mechanism
  the issue's own AC and "fixture pairs for each role" convention (`worker-schemas.md`) point
  at. No design decision is introduced — this is wiring, not architecture.
- **Confidence**: High — the validator is the single, unambiguous SSOT for worker-JSON shape
  enforcement (`scripts/validate-worker-json.ts` docstring, `worker-schemas.md` intro).

Build-output mirrors (`.claude/`, `.cursor/`, `codex-*`, `skills/`, `agents/`, `references/`
outside `src/`, `plugins/`, `.agents/build/`) will change as a **mechanical side-effect** of
`bun run build` after the `src/agents/planner.md` and `src/references/*.md` edits — expected,
not a manual touch-path violation. `scripts/*.ts` and `fixtures/*.json` are **not**
build-mirrored (verified: `scripts/build.ts` contains no `scripts/` or `fixtures/` copy step) —
edit them directly, no rebuild needed for those two specifically (though `bun run build` still
runs once for the `src/` changes).

## Critical Files

- `scripts/validate-worker-json.ts` — SSOT structural gate for every campaign worker handoff
  (planner/implementer/reviewer). A mistake here doesn't just affect this issue's fixtures — it
  can silently accept/reject every future planner spawn across the whole campaign. Touch only
  the `TRACKS` constant and the `blocked` branch of `validatePlanner()`; do not restructure the
  function.
- `src/agents/planner.md` — core agent definition; malformed frontmatter or a broken Return
  format section breaks the plan phase for every future issue, not just skip/design ones.

## Codebase Conventions

- **Edit surface**: `src/` is the sole hand-edit surface for docs/agent prose; `bun run build`
  regenerates every mirror. `scripts/` and `fixtures/` are edited directly (no mirror).
- **Worker-JSON fixture-pair convention** (`worker-schemas.md` "Fixture pairs for each role"):
  every new validator branch gets one valid + at least one invalid fixture under
  `fixtures/worker-json/`, and a matching `expectValid`/`expectInvalid` pair in
  `scripts/validate-worker-json.test.ts` — mirror the existing `planner-ready.json` /
  `planner-ready-invalid-track.json` / `planner-ready-missing-plan-path.json` naming pattern
  exactly (`planner-<status>[-<track>][-<defect>].json`).
- **`requireField`/`pushEnumError` helpers** (`validate-worker-json.ts` lines 56-76): the new
  `blocked`+`design`+`plan_path` check MUST reuse `requireField(errors, data, 'plan_path',
  isString, 'string')` — do not hand-roll a new `if (!data.plan_path) errors.push(...)` (V-DRY,
  V-INT-02: an equivalent helper already exists in this exact file).
- **`status: blocked` note vocabulary** (`clarify-gates.md`, `phase-plan.md`): existing values
  are `awaiting-user-clarification`, `awaiting-po-sign-off`, `awaiting-plan-approval`. This plan
  introduces `awaiting-design-approval` as the natural extension, documented **only** in
  `phase-plan.md` (in touch-paths) — `clarify-gates.md`'s separate note-vocabulary table is
  **not** edited (out of touch-paths, and it is more naturally owned by whichever issue wires
  actual orchestrator dispatch of the design gate, #93). This is a known, accepted, and
  documented gap — not an oversight (see Execution Strategy below).
- **Track-conditional quality gates** (`worker-schemas.md` "Plan quality gate checks"):
  `touch_paths_declared` (V-SCOPE-02) and `schema_baseline` (V-API-01) apply to `quick`/
  `standard` only — this was already implicit (Quick/Standard track template sections) and
  remains unchanged; the new `design_pending_approval` check is a distinct concept (mandatory
  human gate, not a quality-gate failure) and must not be conflated with the existing
  quality-gate list semantics.
- **V-PLAN-01 / `checkPlanArtifacts`** (`scripts/verify.ts` lines 285-320): only checks
  `plans/issue-N.md` existence for issues with `status: in-flight` and `phase ∈ {plan,
  implement, review}`. A `design`-track issue is `status: blocked` (never `in-flight`) while its
  design note exists only at `issue-N-design.md` — **verified no conflict**: `checkPlanArtifacts`
  skips non-`in-flight` issues entirely, so it never expects `plans/issue-N.md` from a
  design-gated issue. Once the design is approved and re-routed to skip/quick/standard (future
  #93 work), that subsequent track produces the conventional `plans/issue-N.md` before the issue
  ever reaches `in-flight` + `phase: plan`. No `verify.ts` changes needed or in scope.

## Database/API Schema Changes

This is a worker-JSON **public contract** change (`track` enum), not a database migration.
Treated as schema per `worker-schemas.md`'s existing convention (issue #91 precedent).

### 1. `scripts/validate-worker-json.ts` — `TRACKS` constant + `validatePlanner()` blocked branch

```ts
// line 17
const TRACKS = ['quick', 'standard', 'skip', 'design'] as const;
```

Extend `validatePlanner()`'s `else if (status === 'blocked')` branch (currently only validates
`failing_checks`/`clarification_markers`) to add an **optional, backward-compatible** `track`
check:

```ts
} else if (status === 'blocked') {
  if (!isStringArray(data.failing_checks)) {
    errors.push('failing_checks: expected string[]');
  }
  requireField(errors, data, 'clarification_markers', isNumber, 'number');
  if ('track' in data && isString(data.track)) {
    pushEnumError(errors, 'track', data.track, TRACKS);
    if (data.track === 'design') {
      requireField(errors, data, 'plan_path', isString, 'string');
    }
  }
}
```

Backward compatible: existing `planner-blocked.json` fixture has no `track` field, still passes
(the `'track' in data` guard skips the new checks entirely when absent — unchanged behavior for
today's Quick/Standard blocked-on-quality-gate-failure case).

### 2. `src/references/worker-schemas.md` — `track` enum + conditional `plan_path` rule

Field table row:

| Field | Values | Required |
|-------|--------|----------|
| `track` | `quick` \| `standard` \| `skip` \| `design` | when `ready`, or when `blocked` and caller knows the track |
| `plan_path` | string | when `ready`, **or** when `blocked` and `track: design` |

Add two new example JSON blocks directly after the existing canonical example (mirror its
style — fenced ` ```json ` block, no prose padding):

```json
{
  "status": "ready",
  "plan_path": ".blackhole/plans/issue-298.md",
  "track": "skip",
  "failing_checks": [],
  "clarification_markers": 0
}
```

```json
{
  "status": "blocked",
  "plan_path": ".blackhole/plans/issue-298-design.md",
  "track": "design",
  "failing_checks": ["design_pending_approval"],
  "clarification_markers": 0
}
```

Add one bullet to "Plan quality gate checks" (clearly distinguished from the existing
quality-gate-failure semantics):

- `design_pending_approval` — design track artifact produced at `plan_path`; blocked pending the
  **mandatory** human gate (ADR-004: "no confidence bypass, human always decides"). Not a
  quality-gate failure — the design track is *always* blocked by design, regardless of how
  complete or unambiguous the design note is.

### 3. `fixtures/worker-json/` — 3 new fixtures

`planner-ready-skip.json` (valid):

```json
{
  "status": "ready",
  "plan_path": ".blackhole/plans/issue-18.md",
  "track": "skip",
  "failing_checks": [],
  "clarification_markers": 0
}
```

`planner-blocked-design.json` (valid):

```json
{
  "status": "blocked",
  "plan_path": ".blackhole/plans/issue-18-design.md",
  "track": "design",
  "failing_checks": ["design_pending_approval"],
  "clarification_markers": 0
}
```

`planner-blocked-design-missing-plan-path.json` (invalid — exercises the new blocked+design
branch's `plan_path` requirement):

```json
{
  "status": "blocked",
  "track": "design",
  "failing_checks": ["design_pending_approval"],
  "clarification_markers": 0
}
```

### 4. `scripts/validate-worker-json.test.ts` — matching test pairs

Add inside `describe('validateWorker planner', ...)`:

```ts
test('valid ready skip', () => expectValid('planner', 'planner-ready-skip.json'));
test('valid blocked design', () => expectValid('planner', 'planner-blocked-design.json'));
test('invalid blocked design missing plan_path', () =>
  expectInvalid('planner', 'planner-blocked-design-missing-plan-path.json'));
```

## API Contract

Per ADR-030 format.

| Surface | Before | After | Breaking? |
|---------|--------|-------|-----------|
| `scripts/validate-worker-json.ts` `TRACKS` | `['quick', 'standard']` | `['quick', 'standard', 'skip', 'design']` | No — additive enum widening; existing `quick`/`standard` payloads unaffected |
| `scripts/validate-worker-json.ts` `validatePlanner()` blocked branch | No `track`/`plan_path` check on `status: blocked` | Optional `track` enum check; `plan_path` required only when `track: design` | No — guarded by `'track' in data`; payloads without `track` (all existing blocked fixtures/callers) are unaffected |
| `worker-schemas.md` planner `track` field | `quick` \| `standard` | `quick` \| `standard` \| `skip` \| `design` | No — additive |
| `worker-schemas.md` planner `plan_path` field | required only when `ready` | required when `ready`, or when `blocked` + `track: design` | No — new requirement applies only to the new `design` track; no existing caller sets `track: design` today |
| `src/agents/planner.md` track set | Quick, Standard | Quick, Standard, Skip, Design | No — new tracks are additive; existing Quick/Standard behavior and template sections unchanged |

## Execution Strategy & Stop Conditions

- Edit only the 6 declared touch-path files (4 issue-declared + 2 mechanically-required per the
  Decision Record above). If implementing this reveals that `src/agents/orchestrator.md`,
  `src/references/phase-handle.md`, `src/references/clarify-gates.md`, or a `router`/
  `investigator` agent would need to change to make skip/design "actually dispatch" — **stop**.
  That wiring is #93 (orchestrator dispatch) and #95 (router agent), not this issue. This issue
  only makes `planner` *capable* of the two tracks when explicitly directed.
- `clarify-gates.md`'s `notes` enum table is **knowingly not updated** with
  `awaiting-design-approval` in this PR (out of touch-paths). Document this explicitly in the PR
  description as a deliberate, scoped deferral — not a silent gap — per the doc-governance
  transparency expectation ("verified — condition documented, not silently skipped" pattern from
  the #91 plan precedent).
- If `bun run build` or `bun run verify` fails on a check unrelated to this diff (pre-existing
  failure), stop and report — do not attempt to fix unrelated failures under this issue's
  touch-paths.
- After editing `src/agents/planner.md` / `src/references/*.md`, run `bun run build` to
  regenerate every mirror before running `bun run verify` — never hand-edit a mirror file.
- Fixtures and their test pairs go in **before** the `scripts/validate-worker-json.ts` logic
  change (V-TEST-01/02: tests first). Run `bun test` immediately after adding the 3 fixtures +
  3 test cases and **confirm red** (new tests fail because `TRACKS` doesn't yet include
  `skip`/`design` and the blocked+design branch doesn't exist) before touching the validator —
  this is the TDD checkpoint, not optional ceremony.
- Do not add speculative fields to the worker-JSON contract beyond what AC #1-#3 require (no
  `route` object embedding, no confidence scores on the planner's own return — those live on
  `queue.json`'s `route` object per #91/ADR-004, already landed; the planner's return contract
  stays exactly as minimal as today plus the one enum widening and one conditional field rule).
  V-YAGNI-01.

## Task Breakdown

- [ ] **TDD Baseline Verification**: On base commit `1512d4c`, run `bun test` and
      `bun run verify` (and `bun run build` once, confirming clean git diff) to confirm all
      green before touching any file.
- [ ] **AC1a/AC3 — Fixtures first (V-TEST-01/02)**: Create the 3 new fixtures under
      `fixtures/worker-json/` (Schema Changes §3) and the 3 matching test cases in
      `scripts/validate-worker-json.test.ts` (Schema Changes §4). Run `bun test` and confirm the
      3 new tests **fail** (validator not yet updated) — do not proceed until this red state is
      observed.
- [ ] **AC3 — Extend the validator**: Apply the `TRACKS` constant widening and the
      `validatePlanner()` blocked-branch extension exactly as specified (Schema Changes §1),
      reusing `requireField`/`pushEnumError` (no new duplicate helpers — V-DRY/V-INT-02). Run
      `bun test` and confirm all planner tests (old + new) pass green.
- [ ] **AC3 — `worker-schemas.md` contract doc**: Apply the field-table row updates, two new
      example JSON blocks, and the `design_pending_approval` quality-gate-checks bullet (Schema
      Changes §2).
- [ ] **AC1 — `planner.md` skip track**: Add the **Skip Track** section to "Plan Complexity
      Tracks & Sections" (deterministic, no analysis, triggered only by an explicit `track:
      skip` spawn directive — never self-selected from issue content); add the Skip file
      template (frontmatter `track: skip` + `route:` metadata block populated from
      spawn-context, else `null`; body sections `Objective` / `Touch-Paths` / `Why-no-plan` /
      `Rollback`) to "Plan Output File Template"; add the skip JSON example to "Return format".
      Update Step 2 ("Assess Complexity Track") to state explicit-directive tracks (skip,
      design) are never self-assessed from issue content, only Quick/Standard are; update Step 3
      to note Skip omits codebase analysis entirely.
- [ ] **AC2 — `planner.md` design track**: Add the **Design Track** section (triggered only by
      an explicit `track: design` spawn directive; produces `plans/issue-N-design.md`; light
      Step-3 analysis only, enough for 2-3 real options — not full Standard-track depth; ALWAYS
      returns `status: blocked`, unconditionally, regardless of how unambiguous the design note
      is — "no confidence bypass" is enforced by the track's return contract itself, not by any
      conditional logic); add the Design file template (frontmatter `track: design`; body
      sections `Context` / `Options` / `Chosen` / `Rejected`, ≤1 page); add the design JSON
      example to "Return format".
- [ ] **AC4 — Standing accretion rule**: Add a short `## Accretion Guard (ADR-004)` note to
      `planner.md` (near the Marker Convention section) stating: any further planner track or
      investigator sub-mode proposal re-triggers the ADR-004 split evaluation (5 skills → 6
      route-flags / 3 phases / 2 execution-modes / 5 campaign-level / 7 not-applicable) rather
      than being added ad hoc — cite ADR-004's Trade-offs table row verbatim ("`planner`/
      `investigator` accretion resumes | Medium | Standing rule: any new sub-mode/track proposal
      re-triggers the split evaluation this ADR performed").
- [ ] **AC1/AC2 — `phase-plan.md` playbook wiring**: (a) add a row to the "Plan approval gate"
      table: `Design track (ADR-004) | ALWAYS AskQuestion — no confidence bypass, regardless of
      AC clarity`; (b) extend the existing "On `status: blocked`, set queue `notes:
      awaiting-user-clarification` or `awaiting-plan-approval` per failing checks" sentence to
      add `, or awaiting-design-approval when track: design (failing_checks includes
      design_pending_approval)`; (c) add one line to the checklist or V-code-scan section noting
      `touch_paths_declared`/`schema_baseline` quality gates apply to `quick`/`standard` tracks
      only, and design-track plan-artifact naming is `issue-N-design.md` (distinct from
      `issue-N.md`).
- [ ] **Verify Integrity — Build**: Run `bun run build && bun run verify`; confirm exit 0, all
      `V-*` checks pass (`V-TOOLS-01`, `V-AGENT-01`, `V-DELEG-01`, `V-PHASE-01`, `V-VCODE-01`,
      `V-SCHEMA-01`, `V-PLAN-01`, `V-SKILL-01`, `V-GROUND-01`, `V-EPIC-01`,
      `V-CHECKPOINT-01`, `V-BUILD-01`, `V-GEMINI-01/02`, `V-CODEX-01..04`), confirm the
      regenerated mirrors are committed alongside the `src/` diff, and confirm no
      `ground-truth.md` counts drifted (no new agent file, no new phase file, no new V-code row
      — this issue reuses existing `V-SCOPE-02`/`V-API-01`/etc., so `ground-truth.md` itself is
      **not** a touch-path and needs no edit).
- [ ] **Verify Integrity — Tests**: Run `bun test` (full suite); confirm all planner-related
      tests pass (old 4 + new 3 = 7 in the `validateWorker planner` describe block) and no
      unrelated suite regresses.
- [ ] **Documentation cross-check**: Confirm `documentation/decisions/ADR-004-adaptive-phase-
      routing.md` needs no edit (source of truth this plan implements from); confirm
      `documentation/decisions/INDEX.md` already lists ADR-004 (from #91 — `status: proposed`,
      unchanged by this step); confirm PR description explicitly documents the two accepted,
      scoped deferrals (validator/test files added beyond the issue's literal touch-path list;
      `clarify-gates.md` note-vocabulary table left unedited) rather than leaving them silent.

## Sprint Contract

Done when:
1. All 6 Touch-Path files (4 issue-declared + `scripts/validate-worker-json.ts` +
   `scripts/validate-worker-json.test.ts`) reflect the Schema Changes exactly as specified.
2. `bun run build && bun run verify` exits 0 with regenerated mirrors committed alongside the
   `src/` diff.
3. `bun test` passes (full suite, no regressions) — including the 3 new fixture-driven planner
   test cases, observed red before the validator change and green after.
4. `planner.md` defines both new tracks with: explicit-directive-only triggering (no
   content-based self-selection), correct file templates, correct return-JSON shapes, and the
   Accretion Guard note.
5. `worker-schemas.md`'s `track` enum is `quick | standard | skip | design` everywhere it
   appears in that file, with the conditional `plan_path` rule for `blocked` + `design`
   documented.
6. `phase-plan.md`'s Plan approval gate table has the unconditional Design-track AskQuestion row
   ("no confidence bypass" — AC2's exact requirement).
7. PR description documents the two scoped deferrals (validator/test touch-path extension
   rationale; `clarify-gates.md` left unedited) with explicit rationale, not silence.
8. No edits anywhere to `src/agents/orchestrator.md`, `src/references/phase-handle.md`,
   `src/references/recovery-protocol.md`, or any router/investigator agent file — diff review
   confirms zero drift into #92/#93/#95 scope.
