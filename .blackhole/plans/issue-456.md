---
issue: #456
plan_base_commit: 4446419493e5e7a11edf5f111d1d19d18220383e
track: standard
task_type: bugfix
---

# Plan - Issue #456

## Objective

Wire the confidence gate's documented async veto surface: when a planner returns `status: ready` on the proceed path (`track: quick` or `track: standard`), the worker JSON must carry a structured reformulation object and the orchestrator must post it as a GitHub issue comment before advancing to implement. Add deterministic validation and a verify check so the gap cannot silently regress.

## Touch-Paths

- `src/references/worker-schemas.md`
- `src/references/confidence-gates.md`
- `src/references/phase-plan.md`
- `src/references/orchestrator-delegation.md`
- `src/agents/planner.md`
- `scripts/lib/worker-json/validators/planner.ts`
- `scripts/lib/reformulation-surface.ts` (new — shared comment template + field-name constants)
- `scripts/lib/reformulation-surface.test.ts` (new)
- `scripts/checks/reformulation-surface.check.ts` (new)
- `scripts/validate-worker-json.test.ts`
- `scripts/lib/build/facts.ts` (`EXPECTED_CHECK_COUNT` only)
- `fixtures/worker-json/planner-ready.json`
- `fixtures/worker-json/planner-ready-skip.json` (unchanged — skip exempt)
- `fixtures/worker-json/planner-ready-missing-reformulation.json` (new invalid fixture)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `src/references/confidence-gates.md` — align prose with implemented behavior (field name, posting trigger, comment shape); no doc downgrade that removes the veto-surface guarantee.
- `documentation/audits/mercure-parity-surface.md` — no edit required (issue link already present; parity row closes when behavior lands).

## Critical Files

- `src/references/worker-schemas.md` — planner return JSON SSOT; inline-schema-drift check excludes this file but every agent consumes it.
- `scripts/lib/worker-json/validators/planner.ts` — runtime gate before orchestrator triage mutates queue.
- `src/references/phase-plan.md` — orchestrator Phase 2 checklist owns the posting step (keeps `orchestrator.md` under its 185-LOC file budget — currently 173 LOC).

## Codebase Conventions

- Worker JSON fields are declared once in `src/references/worker-schemas.md`, enforced by `scripts/validate-worker-json.ts` validators, and grounded by fixture JSON under `fixtures/worker-json/`.
- New verify checks live as pure `runChecks(): CheckResult[]` modules under `scripts/checks/*.check.ts`; bump `EXPECTED_CHECK_COUNT` in `scripts/lib/build/facts.ts` from a live `bun run verify` run, never hand-arithmetic.
- Protocol prose edits go to `src/**`; run `bun run build` so all dist trees compile.
- Issue comments use `gh issue comment <N> --body "$(cat <<'EOF' ... EOF)"` (same pattern as `src/references/epic-orchestration.md`).
- R-003 gate content contract (`clarify-gates.md`) governs AskQuestion gates; this issue implements the **proceed-path complement** cited in R-003 (`product-principles.md` — reformulation as async veto surface, not gate-content duplication).

## Database/API Schema Changes

### Planner worker JSON (`status: ready`)

Add optional top-level object `reformulation` — **required** (validator-enforced) when `status: ready` **and** `track` is `quick` or `standard`:

| Field | Type | Required | Semantics |
|-------|------|----------|-----------|
| `reformulation.understood` | non-empty string | yes | What the agent understood the issue requires |
| `reformulation.assumed` | non-empty string | yes | Assumptions taken to proceed without live confirmation |
| `reformulation.if_wrong` | non-empty string | yes | What would change in the plan/implementation if an assumption is wrong — enough for an owner veto to be actionable |

**Exemptions** (field must be absent or ignored by validator — do not require `reformulation`):

| Track | Reason |
|-------|--------|
| `skip` | Rationale record is the plan artifact itself (`Why-no-plan` section) |
| `design` | Never returns `status: ready` except rare `design_autonomy` path — out of scope for this issue |
| `brainstorm` | Terminal handling posts brainstorm artifact, not implement proceed path |

**Blocked returns** (`status: blocked`): `reformulation` absent — posting does not run.

### Orchestrator posting contract

After planner JSON validates and `status: ready` with `track ∈ {quick, standard}`:

1. Format comment via `scripts/lib/reformulation-surface.ts` `formatReformulationComment(reformulation)` producing markdown with three `###` headings: `What we understood`, `What we assumed`, `If an assumption is wrong`.
2. Post: `gh issue comment <issue_number> --body "$(cat <<'EOF' ... EOF)"`.
3. Proceed to implement spawn (existing Planner gate unchanged).

**Skip conditions for posting** (orchestrator must not post):

- `status: blocked`
- `track: skip | design | brainstorm`
- `reformulation` missing or failing validator (treat as validation failure — do not advance phase)

No new `queue.json` field — posting is a forge side-effect only.

## Execution Strategy & Stop Conditions

- If `src/agents/orchestrator.md` would exceed its 185-LOC `CONTENT_GATE_BUDGETS` file ceiling after edits, halt orchestrator edits and place all posting prose in `phase-plan.md` + `orchestrator-delegation.md` with a one-line cross-reference in `orchestrator.md` — revert any orchestrator.md addition that crosses the ceiling.
- If `worker-schemas.md` planner section exceeds its 179-LOC section budget, extract the `reformulation` field table into a new `### Reformulation (async veto surface)` subsection rather than inflating the main field table — if extraction still fails the budget, stop and file a content-gate follow-up before merging.
- If `bun run verify` reports `EXPECTED_CHECK_COUNT` mismatch after adding the check module, set the count from verify output and re-run until green — do not merge with a hand-guessed count.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` and quote pass/fail counts in completion evidence. — **AC**: baseline verify run captured before any file edits.
- [ ] **Write Failing Tests**: Add unit tests for `validateReformulation` (accept valid object; reject missing keys, empty strings, present on blocked payload) and `formatReformulationComment` (all three headings present). Add `fixtures/worker-json/planner-ready-missing-reformulation.json` and extend `scripts/validate-worker-json.test.ts` to expect rejection. Add `scripts/reformulation-surface.check.test.ts` (or colocated test) asserting SSOT docs reference `reformulation` and posting step. — **AC**: new tests fail before implementation (`bun test` shows expected failures).
- [ ] **Schema + validator**: Document `reformulation` in `worker-schemas.md` planner table + example JSON; implement `validateReformulation` in `planner.ts`; update `fixtures/worker-json/planner-ready.json` with a valid sample object. — **AC**: `bun run scripts/validate-worker-json.ts planner fixtures/worker-json/planner-ready.json` exits 0; missing-reformulation fixture exits non-zero.
- [ ] **Planner agent contract**: Add Return format instructions in `src/agents/planner.md` — on `status: ready` for quick/standard tracks, populate all three `reformulation.*` strings before returning JSON. — **AC**: `src/agents/planner.md` contains `reformulation.understood`, `reformulation.assumed`, and `reformulation.if_wrong` in the ready-return examples.
- [ ] **Orchestrator posting wiring**: Add Phase 2 checklist step in `phase-plan.md` and Planner gate addendum in `orchestrator-delegation.md` to post the formatted comment via `gh issue comment` when planner returns ready quick/standard with valid `reformulation`; cross-reference `confidence-gates.md` async two-band mapping. Implement `scripts/lib/reformulation-surface.ts` formatter reused by the check. — **AC**: `rg 'gh issue comment' src/references/phase-plan.md src/references/orchestrator-delegation.md` matches at least one posting instruction citing `reformulation`.
- [ ] **Verify check**: Add `scripts/checks/reformulation-surface.check.ts` (`V-REFORM-01`) asserting: (1) `worker-schemas.md` documents the three subfields, (2) `planner.ts` validator references `reformulation`, (3) `phase-plan.md` documents posting on proceed path, (4) `planner-ready.json` fixture includes populated `reformulation`. Bump `EXPECTED_CHECK_COUNT` from live verify. — **AC**: `bun run verify` green with check count incremented by 1.
- [ ] **Docs alignment**: Update `confidence-gates.md` Async Two-Band Mapping bullet to name the `reformulation` object fields and reference `phase-plan.md` posting step (implementation matches doc, not doc retraction). — **AC**: `confidence-gates.md` mentions `reformulation.understood` / `assumed` / `if_wrong` and issue comment posting on the ≥ threshold proceed path.
- [ ] **Build + Verify Integrity**: `bun run build && bun run verify && bun test`. — **AC**: all three commands exit 0; completion evidence quotes final verify check count.

## Sprint Contract

| Task | Acceptance |
|------|------------|
| TDD Baseline Verification | Baseline verify run captured before edits |
| Write Failing Tests | New tests fail pre-implementation |
| Schema + validator | Valid fixture passes; missing-reformulation fixture rejected |
| Planner agent contract | `planner.md` documents all three subfields on ready return |
| Orchestrator posting wiring | Posting step documented with `gh issue comment` + `reformulation` |
| Verify check | `V-REFORM-01` green; `EXPECTED_CHECK_COUNT` matches live verify |
| Docs alignment | `confidence-gates.md` matches wired behavior |
| Build + Verify Integrity | build, verify, test all green |

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
