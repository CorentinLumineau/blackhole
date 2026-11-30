---
issue: #445
plan_base_commit: b47077ad
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #445

## Objective

Deliver ADR-021 D3 and owner ruling **R-001**: unconditionally promote **plan** and **review**
artifacts into the consumer repo's `documentation/` tree on every merged issue (Quick and
Standard tracks; Skip track promotes its rationale record too). Plan artifacts are staged at
Phase 2 by `planner` and carried by `implementer` per #443. Review artifacts are **generated
from `findings-ledger.json` at merge-readiness** by the write-capable path (`implementer`) —
never authored by `reviewer` (ADR-021 A2). Kill switch: inert when
`docs_governance.enabled` or `write_governance` is `false`.

## Touch-Paths

- `src/references/artifact-contract.md`
- `src/references/blackhole-state.md`
- `src/references/doc-governance.md`
- `src/references/phase-loop.md`
- `src/references/phase-implement.md`
- `src/references/phase-review.md`
- `src/references/merge-gate.md`
- `src/references/orchestrator-delegation.md`
- `src/references/hunt/parity.md`
- `src/agents/planner.md`
- `src/agents/implementer.md`
- `src/agents/reviewer.md`
- `scripts/promote-review-artifact.ts`
- `scripts/promote-review-artifact.test.ts`
- `scripts/lib/concern-slug.ts`
- `scripts/lib/concern-slug.test.ts`
- `scripts/lib/promote-review-artifact.ts`
- `scripts/checks/staging-schema.check.ts`
- `scripts/verify.staging-schema.test.ts`
- `fixtures/staging/**`
- `fixtures/promote-review-artifact/**`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `documentation/INDEX.md` — new rows for promoted plan/review artifacts (carry-step upsert
  obligation already owned by implementer per #442; this issue wires the producers that feed
  those rows).
- `documentation/plans/` and `documentation/reviews/` — receive promoted artifacts on every
  governed merge; volume growth is expected and handled by #442 doc-health machinery, not
  suppressed at write time (R-001).
- No new `documentation/` prose file authored in this PR beyond what the fixture/integration
  tests require under `fixtures/`; search-before-write checked — no existing doc covers D3
  delivery mechanics.

## Critical Files

- `src/references/artifact-contract.md`
- `src/references/blackhole-state.md`
- `src/agents/planner.md`
- `src/agents/implementer.md`
- `src/agents/reviewer.md`
- `scripts/checks/staging-schema.check.ts`
- `scripts/detect-doc-schema.sh`
- `documentation/INDEX.md`

## Codebase Conventions

- **Build SSOT**: edit `src/**` only; run `bun run build` — never hand-edit generated trees
  (`.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`, `plugins/`).
- **Staging writes**: Bash heredoc + atomic `mv`; manifest append via `.tmp` + state guard
  pattern from `blackhole-state.md` § Staging write protocol.
- **Repo-convention precedence**: run `scripts/detect-doc-schema.sh index documentation/INDEX.md`
  before emitting INDEX row fragments; fall back to blackhole 5-column schema on absent/ambiguous
  (`doc-governance.md` § Repo Convention Precedence).
- **Durable doc frontmatter**: `type: plan` / `type: review`, `status: current`, `review_trigger`,
  `created`, `last_updated` per `doc-governance.md` § Lifecycle Frontmatter; canonical
  `{concern-slug}.md` filenames (no date stamps).
- **Existing human-authored exemplars**: `documentation/plans/plan-campaign-config-confirmation-gate.md`,
  `documentation/reviews/review-campaign-config-confirmation-gate.md` — match their structure
  (verdict header, findings table, quality-gates section) when rendering ledger-derived reviews.
- **Carry-step idempotency**: reuse existing `append_row` discriminator rules
  (`implementer.md` § Carry Staged Artifacts) — pipe-table targets dedup on `path` column.
- **V-STAGE-01/02**: any new manifest enum literal in agent prompts must appear in
  `blackhole-state.md` § Staging field table **and** pass `staging-schema.check.ts`.

## Database/API Schema Changes

### Staging manifest schema (`blackhole-state.md` § Staging)

| Field | Baseline | Change |
|---|---|---|
| `entries[].route` | `analyze` \| `investigate` \| `design` \| `brainstorm` | Add `plan` \| `review` |
| `entries[].produced_by` | `planner` \| `investigator` | Add `implementer` (review artifact only — generated at merge-readiness) |

### Artifact contract route table (`artifact-contract.md`)

| Route | Artifact (new rows) |
|---|---|
| `plan` | `documentation/plans/{slug}.md` + root `documentation/INDEX.md` row — **unconditional** on every issue that reaches Phase 2 plan (Quick, Standard, Skip rationale records included) |
| `review` | `documentation/reviews/review-{slug}.md` + root `documentation/INDEX.md` row — **unconditional** at merge-readiness; body synthesized from ledger rows for `issue_ref`, not reviewer prose |

### Slug derivation SSOT (`scripts/lib/concern-slug.ts`)

```ts
deriveConcernSlug(title: string, issueNumber: number): string
// lowercase kebab-case from GitHub issue title; strip leading size/priority labels;
// collapse repeated hyphens; max 80 chars; never date-stamped.
// plan target: documentation/plans/plan-{slug}.md when title lacks "plan" prefix,
// else documentation/plans/{slug}.md — mirror existing tree conventions.
// review target: documentation/reviews/review-{slug}.md (always review- prefix).
```

### Review renderer input (`scripts/lib/promote-review-artifact.ts`)

Reads `.blackhole/findings-ledger.json` filtered to:
- `issue_ref === N`
- `phase === "review"` OR ledger rows appended during review aggregate for PR P
- Final severities after `recheck[]` resolution (resolved `fixed-in-pr` → omit from BLOCK/WARN table;
  `not_fixed` retained)

Output: markdown file + INDEX row fragment + manifest entry (`route: "review"`,
`produced_by: "implementer"`, `target_kind: "new_file"` + companion `append_row`).

## Dependency Blast-Radius

| Consumer file:line | Classification | Note |
|---|---|---|
| `src/references/blackhole-state.md:177` | **BREAKING** | Route enum must add `plan` \| `review` |
| `src/references/blackhole-state.md:179` | **BREAKING** | `produced_by` enum must add `implementer` |
| `scripts/checks/staging-schema.check.ts:135-138` | **BREAKING** | Producer literal regex must scan `implementer.md` too |
| `scripts/verify.staging-schema.test.ts` | **BREAKING** | Fixture rows for new enum members |
| `src/agents/planner.md` Step 7 | **BREAKING** | New unconditional staging obligation after plan write |
| `src/agents/implementer.md:353` | **BREAKING** | New `new_file` branch for `route: plan` (verbatim copy like design ADR) |
| `src/references/phase-loop.md` § Merge protocol | **BREAKING** | New pre-merge review-promotion step |
| `src/references/hunt/parity.md:95` | TRANSPARENT | Already cites artifact-contract table — gains two rows automatically after contract update |
| `src/agents/reviewer.md:548` §25 | DEPRECATION | Clarify `review` route entries are post-LGTM — §25 audits `plan` (and other thinking-time routes) on the review pass; `review` route enforced by merge-gate script instead |
| `src/references/merge-gate.md` | **BREAKING** | New mechanical validator: review artifact present in PR before merge when governance on |

## Execution Strategy & Stop Conditions

- **Plan-before-review ordering**: if implementer carry-step runs before planner staged a plan
  manifest entry while governance is on, halt implement with `status: blocked` — do not open PR
  without plan artifact declaration.
- **Reviewer read-only invariant**: if any diff touches `reviewer.md` to add Write/Edit/Bash-heredoc
  artifact authoring, abort the PR — ADR-021 A2 is non-negotiable.
- **Post-LGTM review artifact**: if merge step 2.5 (review promotion) fails to commit
  `documentation/reviews/review-{slug}.md` into the PR branch, abort before `gh pr merge` — do
  not merge without the review artifact.
- **Kill switch**: if either governance flag is `false`, verify zero new staging manifest entries
  for `plan`/`review` routes and zero review-promotion spawn — behavior must match pre-D3.
- **Doc-health threshold**: if `bun run scripts/doc-health-signal.ts` reports a crossed threshold
  after integration test merges, verify an issue would be filed (mock in test) — never silently
  degrade; crossing files a tiering/restructure issue per #442, not a write-time suppression.
- **Schema drift**: if `bun run verify` reports `V-STAGE-01` or `V-STAGE-02` failure after enum
  extension, revert enum/agent prompt changes and fix table alignment before proceeding.
- **Build gate**: if `bun run build` fails after `src/` edits, stop — do not hand-patch dist trees.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test`, `bun run verify`, `bun run build` on
  `plan_base_commit` baseline. — **AC**: all three commands quoted with pass counts in completion
  evidence; `EXPECTED_CHECK_COUNT` baseline recorded.

- [ ] **Contract + schema SSOT**: Update `artifact-contract.md` route table with unconditional
  `plan` and `review` rows; extend `blackhole-state.md` § Staging field table + JSON example with
  `plan`/`review` route entries and `implementer` producer; add slug + INDEX obligations to
  `doc-governance.md` cross-reference only if a gap exists (prefer cite, not duplicate). — **AC**:
  `rg 'plan.*documentation/plans' src/references/artifact-contract.md` returns the new row;
  `rg 'implementer' src/references/blackhole-state.md` shows `produced_by` enum includes
  `implementer`; `rg 'review.*documentation/reviews' src/references/artifact-contract.md`
  returns the new row.

- [ ] **Slug + review renderer (TDD)**: Add `scripts/lib/concern-slug.ts` with tests; add
  `scripts/lib/promote-review-artifact.ts` + `scripts/promote-review-artifact.ts` CLI with
  fixture ledger inputs under `fixtures/promote-review-artifact/` proving final-iteration
  selection (recheck-resolved rows omitted, `not_fixed` retained). — **AC**: new tests fail
  before renderer exists, pass after; rendered output includes `type: review` frontmatter and a
  findings table; CLI exits 0 on fixture input.

- [ ] **Planner durable-plan staging**: Extend `planner.md` Step 7 (all tracks including Skip):
  after writing `.blackhole/plans/issue-N.md`, when governance flags are both `true`, run
  `detect-doc-schema.sh`, render durable plan body (strip campaign-only frontmatter keys:
  `plan_base_commit`, `track`, `task_type`, `threat_screen_passed`, `ui_gate`), stage
  `plan-{slug}.md` + INDEX row fragment + manifest entries (`route: "plan"`, `produced_by:
  "planner"`, `target_kind: "new_file"` + `append_row`). — **AC**: `rg 'route: "plan"' src/agents/planner.md`
  matches staging instructions; `rg 'detect-doc-schema' src/agents/planner.md` matches; no
  instruction writes directly to `documentation/plans/`.

- [ ] **Implementer carry + review promotion**: Extend `implementer.md` § Carry Staged Artifacts
  with `route: plan` verbatim-copy branch; add new § **Promote Review Artifact (ADR-021 D3)**
  invoked at merge-readiness (not at initial PR open): run review renderer CLI, append manifest
  `review` entry, carry to `documentation/reviews/`, upsert INDEX row, commit+push on PR branch.
  Update `phase-loop.md` merge protocol with explicit step between CI-green and `gh pr merge`;
  wire spawn contract in `orchestrator-delegation.md`. Update `merge-gate.md` with mechanical
  validator. — **AC**: `rg 'Promote Review Artifact' src/agents/implementer.md` matches;
  `rg 'promote-review-artifact' src/references/phase-loop.md` matches; `reviewer.md`
  `disallowedTools` line unchanged from baseline (`[Write, Edit, Delete]`).

- [ ] **Staging-schema + parity checks**: Extend `staging-schema.check.ts` to scan
  `implementer.md` producer literals; update `verify.staging-schema.test.ts` and
  `fixtures/staging/**`; update `hunt/parity.md` artifact-set row examples if they enumerate
  routes explicitly. — **AC**: `bun run verify` passes `V-STAGE-01` and `V-STAGE-02`; new enum
  literals in prompts are covered by tests.

- [ ] **Integration fixtures**: Add end-to-end fixture under `fixtures/staging/` (or dedicated
  fixture test) simulating Quick-track and Standard-track plan promotion paths plus
  merge-readiness review promotion from a multi-iteration ledger fixture. — **AC**: fixture test
  asserts `documentation/plans/` and `documentation/reviews/` target paths are produced;
  governance-off fixture asserts zero promotion.

- [ ] **Build, verify, integrity**: Run `bun run build`, full `bun test`, `bun run verify`;
  bump `EXPECTED_CHECK_COUNT` from live verify output only. — **AC**: all green with quoted counts;
  no file outside Touch-Paths modified; dist trees regenerated via build.

## Sprint Contract

Every task above must satisfy its **AC** line. Definition of done: full test suite green, lint
clean, `bun run verify` green with updated `EXPECTED_CHECK_COUNT`, `reviewer.md` tool policy
unchanged, and both artifact classes (plan + review) promoted unconditionally when governance is
on — inert when off.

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
| `touch_paths_ssot_gap` | PASS |
