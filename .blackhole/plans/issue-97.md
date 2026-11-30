---
issue: #97
plan_base_commit: 9236f96cce7f9f935f02dc9bd8ff8bb24065a972
track: standard
---

# Plan - Issue #97

## Objective

Wire the `execution_mode` field (`standard` | `refactor-strict` | `docs-only`) into the
**implementer worker-JSON contract** and give the unconditional TDD mandate prose per-mode
branches, so the flag ADR-004 defines actually reaches Implement (ADR-004 step 7; "implementer
contract (extended)" under Components). `execution_mode` is derived from `route.task_type`
(`feature`/`bugfix` → `standard`, `refactor` → `refactor-strict`, `docs` → `docs-only`) — that
derivation and the orchestrator dispatch that reads `route.plan_mode`/`route.task_type` are **out
of scope** (`router` agent = #95, orchestrator dispatch = #93, currently blocked pending this
issue). This issue only lands the field + prose plumbing: worker-schemas.md's implementer
contract, implementer.md's TDD-mandate prose, orchestrator.md's 5-field-contract Tool Guidance
bullet (narrowly, not the dispatch logic #93 will touch), and phase-implement.md's worker-prompt
template.

**Base-state correction**: this plan's `plan_base_commit` was verified against `origin/main`
after fast-forwarding a stale local `main` — #91 (route contract, PR #99) and #94 (planner
skip/design tracks, PR #101) are confirmed merged at this base commit. `queue-dag.md`'s `route`
object already documents `task_type` with an explicit **"Non-goal for this issue"** callout:
*"no orchestrator/agent logic reads or writes `route` yet — the 'would trigger' language above is
documentation of future intent... not a behavior claim about the current codebase."* This plan
follows that exact precedent: `execution_mode` is added as an **optional** field, backward
compatible with every existing implementer worker-JSON payload, with the same style of
non-goal disclaimer.

## Touch-Paths

Issue-declared:
- `src/references/worker-schemas.md`
- `src/agents/implementer.md`
- `src/agents/orchestrator.md`
- `src/references/phase-implement.md`

**Justified minimal extension** (Hard Choice Protocol; same pattern as #94's plan, which extended
its Touch-Paths beyond the issue body to include the validator + fixtures once schema/enum work
was in scope — confirmed by the merged #94 diff touching `scripts/validate-worker-json.ts`,
`scripts/validate-worker-json.test.ts`, and `fixtures/worker-json/`):
- `scripts/validate-worker-json.ts` — `validateImplementer()` must recognize the new
  `execution_mode` enum, mirroring how it already validates `track` for planner. Leaving it
  unmodified would let a mistyped `execution_mode` value silently pass structural validation at
  subagent handoff — a real correctness gap, not scope creep.
- `scripts/validate-worker-json.test.ts` — new test cases for the extension (TDD: red before the
  validator change).
- `fixtures/worker-json/implementer-complete-execution-mode.json` (new, valid) and
  `fixtures/worker-json/implementer-complete-bad-execution-mode.json` (new, invalid enum) —
  fixture pair for the new cases, exact pattern used by #94's
  `planner-ready-skip.json` / `planner-blocked-design-missing-plan-path.json` pair.

No other files are in scope. `bun run build` regenerates the mirrored copies
(`.claude/`, `.cursor/`, `codex-*`, `skills/`, `agents/`) from `src/` — those mirror paths are
never hand-edited (`V-SCOPE-02`).

## Critical Files

- `src/references/worker-schemas.md` — the contract the orchestrator validates every worker
  payload against (`SubagentStop` hook + CLI fallback both read this file's shape). A malformed
  edit here breaks structural validation for every future implementer spawn.
- `scripts/validate-worker-json.ts` — enforced at subagent handoff (`failClosed: true` in the
  Cursor hook). A bug here either false-blocks valid implementer completions or false-passes
  invalid ones.

## Codebase Conventions

| Concern | Existing pattern | Touchpoint |
|---|---|---|
| Adding an enum value to a worker-JSON field | Extend the `const X_VALUES = [...] as const` array in `validate-worker-json.ts`, add the field to the relevant `validateX()` function guarded by `'field' in data` (optional) or unconditional `requireField` (required), add JSON example(s) + field-table row(s) to `worker-schemas.md`, add a fixture pair (valid + invalid) under `fixtures/worker-json/`, add matching `test()` cases to `validate-worker-json.test.ts` | `scripts/validate-worker-json.ts` (see `TRACKS` for planner's `track` — precedent for `EXECUTION_MODES`) |
| Documenting a schema field whose *producer* hasn't landed yet | State the field as optional, document "absent == today's behavior", and add an explicit **non-goal** callout naming the future issue that will start emitting it | `src/references/queue-dag.md` `route` object section (added by #91) |
| 5-Field Delegation Contract prose location | Numbered list under `## 5-Field Delegation Contract` in `orchestrator.md`; item 4 = Tool Guidance, item 5 = Stop Condition | `src/agents/orchestrator.md` lines ~21-29 |
| Worker-prompt template location | Numbered list under `## Worker prompt must include (5-Field Delegation Contract)` in `phase-implement.md`; item 4 = Tool guidance | `src/references/phase-implement.md` lines ~32-39 |
| Return-format JSON block | Fenced ` ```json ` block under `## Return format` at the bottom of the agent `.md`, matching `worker-schemas.md` field-for-field | `src/agents/implementer.md` lines 61-75 |

## Database/API Schema Changes

Not applicable (no database). See **API Contract** below for the worker-JSON schema change.

## API Contract

| Component | Field | Before | After | Breaking |
|---|---|---|---|---|
| Implementer worker JSON (`worker-schemas.md` § Implementer) | `execution_mode` | absent from the contract; implicit single TDD mandate ("failing tests first") applied unconditionally | new **optional** field, enum `standard` \| `refactor-strict` \| `docs-only`, may be present when `status: complete`; absent == `standard` (today's exact behavior, no change) | No — additive optional field |
| `scripts/validate-worker-json.ts` `validateImplementer()` | enum check | no handling for `execution_mode` | validates `execution_mode` against the enum **only when the field is present**; does not add it to `requireField` | No — a payload omitting `execution_mode` still validates exactly as it does today |
| `src/agents/implementer.md` TDD-mandate prose | mode branches | single unconditional "write failing tests first" mandate (step 3) | mode-conditional: `standard` (unchanged) / `refactor-strict` (pre-existing suite passes unmodified, no new/deleted test files) / `docs-only` (failing-test-first suppressed, touch-paths restricted to doc paths) | No — prose-only; the branch is dormant until a spawn prompt actually carries an `execution_mode` directive, which no orchestrator code does yet (#93) |
| `src/agents/orchestrator.md` § 5-Field Delegation Contract, item 4 (Tool Guidance) | mandate wording | unconditional TDD-baseline mandate | adds execution_mode-aware phrasing for the three modes (documentation only — **no** dispatch logic added; orchestrator still never reads `route.task_type` in code) | No |
| `src/references/phase-implement.md` § Worker prompt must include, item 4 (Tool guidance) | mandate wording | unconditional | adds the matching execution_mode branch documentation, consistent with `worker-schemas.md` and `implementer.md` | No |

## Execution Strategy & Stop Conditions

1. **Scope discipline on `orchestrator.md`** (this file is a shared touch-path with #93, currently
   blocked/deferred specifically to avoid conflicting with this issue): edit **only** the Tool
   Guidance bullet (item 4) inside `## 5-Field Delegation Contract`. Do **not** touch
   `disallowedTools`, the Planner gate, Worker spawn model, Wave scheduling, Checkpoint protocol,
   HITL/Blocker Gating, or Continuous Discovery sections — those are #93's likely diff surface
   (flag-derived chain dispatch, `plan_mode` routing). If a diff to `orchestrator.md` touches any
   line outside the item-4 bullet, **abort and re-scope** before opening the PR.
2. **Residual note on item 5 (Stop Condition)**: `orchestrator.md`'s Stop Condition bullet also
   carries unconditional TDD-mandate language ("any new logic/bug fix must have failing tests
   written first"). This plan deliberately leaves it untouched per the issue's explicit "Tool
   guidance bullet only" scope instruction — a full reconciliation of Stop Condition wording with
   the execution_mode branches is dispatch-adjacent and belongs with #93, not here. Do not expand
   scope to "fix" this consistently; document it as accepted for this PR.
3. **Backward compatibility gate**: `execution_mode` MUST be optional everywhere (schema table,
   validator, fixtures). If any task drafts it as `requireField`-mandatory on `status: complete`,
   stop — that would break the existing `implementer-complete.json` fixture and every
   already-passing implementer spawn, which is unjustified scope for a field whose producer (#93)
   hasn't landed.
4. **TDD-first on the validator extension**: write `fixtures/worker-json/implementer-complete-execution-mode.json`
   and `implementer-complete-bad-execution-mode.json` plus their `validate-worker-json.test.ts`
   cases **before** touching `validate-worker-json.ts`. Run `bun test scripts/validate-worker-json.test.ts`
   and confirm both new cases fail red (the valid fixture fails because `execution_mode` isn't
   recognized yet only if validator rejects unknown fields — verify actual red-state behavior
   first, since the validator currently ignores unrecognized keys; if the "valid" case passes
   before the change because extra keys are tolerated, the genuinely red case is the *invalid*
   enum fixture, which must fail closed once the enum check lands). Confirm actual red state by
   running the suite before editing `validate-worker-json.ts`, not by assumption.
5. **No forward-reference to unmerged work**: do not cite `router` agent behavior, `route.plan_mode`
   dispatch, or `security_review_required` mode selection as if implemented — ADR-004 steps 3, 5,
   6, 8 are not part of this issue.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` and `bun run verify` at `plan_base_commit`
  to confirm the suite and verify script are green before any edit (baseline for regression
  comparison).
- [ ] **Write failing tests for the validator extension** (`V-TEST-01/02`): add
  `fixtures/worker-json/implementer-complete-execution-mode.json` (valid, `execution_mode:
  "refactor-strict"`) and `fixtures/worker-json/implementer-complete-bad-execution-mode.json`
  (invalid enum value, e.g. `"strict-mode-typo"`), plus two `test()` cases in
  `scripts/validate-worker-json.test.ts` (`valid complete with execution_mode` /
  `invalid execution_mode enum`) that reference them. Run `bun test scripts/validate-worker-json.test.ts`
  and confirm the invalid-enum case fails red (validator currently has no `execution_mode`
  handling, so the mistyped value is not rejected — this is the observable red state per
  Execution Strategy step 4).
- [ ] **AC1 — `worker-schemas.md` implementer contract gains `execution_mode`**: in the
  `## Implementer (implementer)` section, add `execution_mode` to the primary JSON example, add
  a field-table row (`execution_mode` | `standard` \| `refactor-strict` \| `docs-only` | when
  `complete`, optional — absent defaults to `standard`), and add a short subsection listing the
  three modes with a one-line description each, plus a **"Non-goal for this issue"** callout
  mirroring `queue-dag.md`'s `route` object precedent: no orchestrator/agent code computes or
  passes `execution_mode` yet (#93/#95 land that).
- [ ] **AC2 — `standard` mode, unchanged mandate**: in `implementer.md`, confirm/state explicitly
  in the new Execution Mode section that `standard` (default, and the mode used when
  `execution_mode` is absent) preserves the existing step-3 TDD workflow verbatim — no behavior
  change for the common case.
- [ ] **AC3 — `refactor-strict` branch**: in `implementer.md`'s new Execution Mode section, write
  the zero-regression branch: the pre-existing test suite must pass **unmodified** — no new or
  deleted test files during the session; failing-tests-first is suppressed in favor of "capture
  baseline test file list + pass/fail state before and after; diff must show zero added/removed
  test files."
- [ ] **AC4 — `docs-only` branch**: in `implementer.md`'s new Execution Mode section, write the
  docs branch: failing-test-first mandate suppressed; touch-paths restricted to documentation
  paths (e.g. `**/*.md`, `documentation/**`) — any non-doc file touch is a Touch-Paths violation
  (`V-SCOPE-02`), not merely a style note.
- [ ] **AC5a — `orchestrator.md` Tool Guidance bullet**: extend item 4 under `## 5-Field
  Delegation Contract` with execution_mode-aware phrasing for the three modes, per Execution
  Strategy step 1 (narrow scope — this bullet only).
- [ ] **AC5b — `phase-implement.md` worker-prompt template**: extend item 4 under `## Worker
  prompt must include (5-Field Delegation Contract)` with the matching execution_mode phrasing,
  and add a short subsection (table or list) documenting the three modes consistent with
  `worker-schemas.md`.
- [ ] **Implementer return-format symmetry**: update `implementer.md`'s `## Return format` JSON
  example to include `execution_mode` (mirrors `worker-schemas.md`'s updated example), so the
  agent's own return-format documentation stays in sync with the contract it must satisfy.
- [ ] **Implement minimal validator logic** (green): in `scripts/validate-worker-json.ts`, add
  `const EXECUTION_MODES = ['standard', 'refactor-strict', 'docs-only'] as const;` near `TRACKS`,
  and inside `validateImplementer()`'s `status === 'complete'` branch, add an **optional** check —
  `if ('execution_mode' in data) { ... isString ... pushEnumError(..., EXECUTION_MODES) }` — do
  NOT add it to the unconditional `requireField` calls (Execution Strategy step 3). Re-run `bun
  test scripts/validate-worker-json.test.ts` and confirm all cases (including the two new ones and
  every pre-existing implementer case) pass green.
- [ ] **AC6 — Full verification**: run `bun run build && bun run verify` from repo root; confirm
  both exit 0 and that `bun run build` produced no unexpected diff outside the mirrored targets
  (`git status --short` shows only the intended `src/**` + `scripts/**` + `fixtures/**` edits and
  their regenerated mirrors).
- [ ] **Scout Check**: after the diff is complete, re-read the four touched `src/` files plus
  `validate-worker-json.ts` once for 1 in-diff improvement opportunity (naming, stale comment,
  dead cross-reference) within the touched hunks only; produce the Improvement Record (or "code
  already clean") per the Scout Protocol. Do not touch code outside this diff's hunks.

## Sprint Contract

Done when:
- `execution_mode` is documented as an optional enum field on the implementer contract in
  `worker-schemas.md`, with the three modes' TDD-mandate semantics fully specified and a
  non-goal callout naming #93/#95 as the future producers.
- `implementer.md` and `phase-implement.md` carry the matching per-mode branches; `orchestrator.md`
  carries the matching Tool Guidance phrasing (item 4 only — no dispatch logic added).
- `scripts/validate-worker-json.ts` validates the `execution_mode` enum when present, without
  making it required, backed by a fixture pair and passing `bun test` cases (TDD: fixtures/tests
  landed before the validator change, confirmed red, then green).
- `bun run build && bun run verify` both exit 0 with no unintended diff.
- No file outside the declared Touch-Paths (issue-declared + justified extension) is modified
  (`V-SCOPE-02`).
- No dispatch logic, `router` agent behavior, or `route.plan_mode` reading code is added anywhere
  (out of scope per ADR-004 steps 3/5/6/8, owned by #93/#95).
