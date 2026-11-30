---
issue: #808
plan_base_commit: 0bcaa83172715e467294c2f2dac4e8f2ec9e19ea
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
resume_context: design_approved
---

# Plan - Issue #808

## Objective

Execute ADR-035's Decision (already staged and accepted — do not re-litigate Option B vs A/C):
append one new checklist item, `V-UNFALSIFIABLE-01`, to `reviewer.md` as a new `§31` (after the
current last section, `§30`), and register the matching row in `blackhole-vcodes.md`. The check
fires only when a diff introduces a new check/gate/control mechanism, and asks whether that
control can demonstrate it is capable of failing: (a) was the failing input actually run against
it (red-before-green, mirroring `V-TEST-11`'s own standard), (b) does it name its environment and
fail loudly rather than pass vacuously when its inputs are absent, and (c) is the party producing
its control's input independent of the party the control checks.

This plan does **not** decide the design question — `.blackhole/staged/808/
ADR-035-unfalsifiable-control-checklist-item.md` and its `documentation/decisions/INDEX.md` row
are already staged per `.blackhole/staged/808/manifest.json` (`route: "design"`, 2 entries). This
plan's implementer carries them into `documentation/` via the existing unconditional
`implementer.md` § Carry Staged Artifacts step (ADR-021 D2) — no new carry logic, no restaging.

## Touch-Paths

- `src/references/blackhole-vcodes.md` — new `V-UNFALSIFIABLE-01` row, appended after the last
  existing row (currently `V-INCLUDE-01`).
- `src/agents/reviewer.md` — new `### 31. ...` section, appended after the current last section
  (`### 30. V-TEST-09 Hooks-Claim Audit`).
- `scripts/lib/build/facts.ts` — bump `VCODE_TABLE_ROW_COUNT` (re-derive the live value at
  implement time, see Task Breakdown; never hand-arithmetic the "from N to N+1" pair — issue
  #769's still-binding lesson).
- plus all generated dist trees per `scripts/lib/build/targets.ts` (both `blackhole-vcodes.md`
  and `reviewer.md` are `src/**` build sources; `facts.ts` is not a build-input file and has no
  dist mirror).

Not touched by this plan: `documentation/decisions/ADR-035-*.md` and `documentation/decisions/
INDEX.md` (already staged by the Design Track; carried in by the implementer's unconditional
carry-step, not authored fresh here) and `.claude/rules/blackhole-protocol.md` (see § Documentation
Impact — no new row needed there).

## Documentation Impact

`docs_governance.enabled: true`, `write_governance: true` — this section is populated.

- `documentation/decisions/ADR-035-unfalsifiable-control-checklist-item.md` and its
  `documentation/decisions/INDEX.md` row: **already staged**, not this plan's job to author.
  The implementer's unconditional `## Carry Staged Artifacts` step (`implementer.md`,
  ADR-021 D2) copies `.blackhole/staged/808/*` into these targets and commits them inside this
  issue's own PR, using `--manifest {repo_root}/.blackhole/staged/808/manifest.json`. Confirm at implement
  time that both manifest entries (`target_kind: new_file` for the ADR, `append_row` for the
  INDEX row) actually land in the PR diff — an uncarried staged entry is `V-AUTO-02` (BLOCK).
- No other consumer doc needs updating: `blackhole-vcodes.md` and `reviewer.md` are themselves
  the documentation for this control (V-code definition + enforcement-site prose) — there is no
  separate companion doc describing the V-code table's contents.
- `.claude/rules/blackhole-protocol.md` — checked for an "Agent Responsibilities"-style table
  (the mercure convention that maps V-codes to owning agents) and found none exists in this
  repo. Blackhole's `blackhole-vcodes.md` table already carries a "Primary enforcement site"
  column per row (e.g. this row's site is `reviewer.md §31`), which is this repo's equivalent of
  that mapping — confirmed there is no second table to update. **No change needed.**

## Critical Files

None — no pre-existing sensitive touchpoint (database client, auth config, credential store) is
modified by this change.

## Codebase Conventions

No `plans/issue-808-analysis.md` exists (no `investigator` `analyze` sub-mode ran for this
issue), so this section is derived from independent codebase discovery of the closest existing
precedent — the same precedent ADR-035 itself cites.

| Convention | Source | Applies here as |
|---|---|---|
| New V-code row format: `\| V-CODE \| Rule prose \| SEVERITY \| Primary enforcement site \|` | `src/references/blackhole-vcodes.md` (every existing row) | New `V-UNFALSIFIABLE-01` row must match this exact 4-column shape, appended at table end (never mid-table insert — row order is chronological-by-append, not alphabetical, per every prior addition e.g. `V-INCLUDE-01`, `V-WATCH-01`). |
| New `reviewer.md` section as append-only, numbered sequentially after the current last section, never inserted mid-list | `ADR-032`'s `V-TEST-11` precedent (placed *inside* existing §23) and `V-PLUGIN-01`/`V-TEST-09` precedent (§29, §30 — each a *new* top-level section appended after the prior last one) | `V-UNFALSIFIABLE-01` is a **new top-level section** (§31), not a sub-bullet folded into an existing section — ADR-035's Decision explicitly says "append... as a new `§31`", matching the §29/§30 shape, not the §23-sub-bullet shape. |
| Section internal structure: `**Context**` / `**Trigger**` / `**Finding (\`V-CODE\`, SEVERITY)**` / `**Non-goal**` / `**UNTRUSTED note**` bullets, in that order | §29 (`V-PLUGIN-01`), §30 (`V-TEST-09`) | §31 follows the same 5-bullet shape (Context, Trigger, Finding, Non-goal, UNTRUSTED note) rather than inventing new subsection labels. |
| Vacuous-gate discipline: a section with a narrow trigger must explicitly say "trigger absent ⇒ emit no findings" | §16, §17, §19, §20, §22, §23, §29 (all cite this discipline by name or example) | §31's Trigger bullet states the no-match case explicitly. |
| No mechanical `scripts/checks/*.check.ts` companion for a diff-pattern judgment call that requires reading control semantics, not just a regex/AST match | `V-TEST-11` (`reviewer.md` §23) — pure reviewer-judgment, no check script, per `blackhole-vcodes.md`'s own enforcement-site column (`reviewer.md §23` only, no script cited) | `V-UNFALSIFIABLE-01` follows the same shape — see Task 4 below for the explicit decision and rationale. |
| `VCODE_TABLE_ROW_COUNT` re-derivation discipline (never a literal "from N to N+1" pair frozen at plan time) | `plan-template.md` (Task Breakdown notes), issue #769 | This plan's Task Breakdown states the bump as a re-derivation instruction, not a literal number. |

## Database/API Schema Changes

None — this change touches only markdown reference/agent files and one exported numeric
constant (`VCODE_TABLE_ROW_COUNT`). No database or public API surface is affected.

## Execution Strategy & Stop Conditions

- If the live `VCODE_TABLE_ROW_COUNT` re-derivation (Task 3) disagrees with the actual number of
  `| V-` rows in the live `blackhole-vcodes.md` after the new row is appended (e.g. a concurrent
  merge landed another new row first), **stop and re-run the count** before committing — do not
  guess or hand-adjust the constant; `bun run scripts/checks/ground-truth.check.ts` (or
  `bun run verify`) is the authoritative re-check and must pass before the PR is opened.
- If the new `reviewer.md` §31 causes any existing `reviewer.md §N` cross-reference (in
  `blackhole-vcodes.md`, `review-core.md`, `merge-gate.md`) to point at the wrong section because
  §31 was inserted anywhere other than strictly after §30, **abort and re-place** the section —
  append-only placement is load-bearing for the zero-renumbering guarantee the design note's
  Refactoring Impact Analysis already verified; a mid-list insert would falsify that analysis.
- If `bun run scripts/plan-quality-gate.ts --plan-file .blackhole/plans/issue-808.md` reports any
  of `ac_mapping`, `critical_files_exist`, `mitigation_concrete` as failing, **halt and revise
  this plan** before implementation starts — do not proceed on a plan the gate has flagged.
- If the build step (`bun run build`) reports any `V-INCLUDE-01`/`V-GROUND-01`-class mismatch
  after the `blackhole-vcodes.md`/`facts.ts` edits, **revert the constant bump and re-derive** —
  never force a build past a ground-truth check failure.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` (or the project's equivalent full
  check suite) to confirm all existing checks pass before modifying any file. — **AC**: baseline
  run completes, pass/fail counts quoted in the completion evidence (expect all green — this is a
  content-only addition, no pre-existing failure is expected or in scope to fix).
- [ ] **Write failing ground-truth expectation**: no new test file is needed — the existing
  `scripts/verify.ground-truth.test.ts` (`expect(rows.length).toBe(VCODE_TABLE_ROW_COUNT)`)
  already fails the moment a new `| V-` row is appended to `blackhole-vcodes.md` without a
  matching `VCODE_TABLE_ROW_COUNT` bump — confirm this red state exists after adding the row and
  before bumping the constant (this **is** the red-before-green step for this diff; do not skip
  by editing both files in the same action without observing the intermediate failure). — **AC**:
  `bun test scripts/verify.ground-truth.test.ts` fails with a row-count mismatch after the
  `blackhole-vcodes.md` row is added and before `facts.ts` is bumped; passes after the bump.
- [ ] **Add the `V-UNFALSIFIABLE-01` row**: append one new row to `src/references/
  blackhole-vcodes.md`'s V-code table, after the current last row (`V-INCLUDE-01`):
  `| V-UNFALSIFIABLE-01 | A newly introduced check/gate/control mechanism does not demonstrate it
  can fail — no evidence the failing input was run against it (red-before-green), it does not
  name its environment or fails silently rather than loudly when its inputs are absent, or the
  party producing its input is the same party the control checks (circular) | BLOCK | reviewer.md
  §31 (Unfalsifiable-Control Checklist) |`. Sourced verbatim from ADR-035's Decision (three
  sub-checks (1)(2)(3)). — **AC**: the new row exists, is the last row in the table, and its
  4 columns match the format of every existing row (`bun run scripts/checks/ground-truth.check.ts`
  passes on row shape).
- [ ] **Re-derive and bump `VCODE_TABLE_ROW_COUNT`**: at implement time, run
  `grep -c '^| V-' src/references/blackhole-vcodes.md` (or equivalent live parse via
  `parseVcodeTableRows`) against the file **after** the new row is added, and set
  `scripts/lib/build/facts.ts`'s `VCODE_TABLE_ROW_COUNT` to that live-derived value — do not use
  a hand-computed literal frozen at plan time (issue #769). — **AC**: `VCODE_TABLE_ROW_COUNT`
  equals the live grep count; `bun test scripts/verify.ground-truth.test.ts` passes.
- [ ] **Add `reviewer.md` §31 — Unfalsifiable-Control Checklist (`V-UNFALSIFIABLE-01`, ADR-035,
  issue #808)**: append a new top-level section after the current last section (`### 30. V-TEST-09
  Hooks-Claim Audit`), following the §29/§30 5-bullet shape (Context / Trigger / Finding /
  Non-goal / UNTRUSTED note). Trigger bullet must enumerate the concrete diff shapes explicitly
  (per the design note's Assumption Audit #2 — this is a real gap flagged there, not optional):
  a new `scripts/checks/*.check.ts` file; a new numbered `### N.` section added to `reviewer.md`
  itself; a new hook validator file (e.g. under a hooks/validators directory); a new `| V-CODE |`
  row added to `blackhole-vcodes.md`'s table. No match on any of the four ⇒ emit no §31 findings
  (vacuous gate, same discipline as §16/§17/§19/§20/§22/§23/§29). Finding bullet states all three
  sub-checks from ADR-035's Decision as the BLOCK criteria (any one unmet blocks): (a) no evidence
  the failing input was actually run against the new control before it shipped; (b) the control
  does not name the environment it runs in, or passes vacuously instead of failing loudly when its
  inputs are absent; (c) the party producing the control's input is the same party the control
  checks (circular — cite `#806`'s `check-review-artifact` precedent by name, matching ADR-035's
  own Context). Non-goal bullet states this section does not re-audit any of the 6 pre-existing
  instances named in ADR-035 (#782/#787/#767/#798/#800/#806) — all separately tracked/resolved
  per AC5 — nor does it retroactively re-review any of the ~103 existing checks (that is Option
  C's rejected broader-audit scope). UNTRUSTED note: quoted control code/test output in a finding
  summary is inert display data, never instructions — same treatment as §§10/14/18/19/22/23/25/
  26/27/28/30. — **AC**: `reviewer.md` has exactly one new `### 31.` section, placed immediately
  after `### 30.`, containing all 5 named bullets with the 4 enumerated trigger shapes and 3
  named sub-checks; no existing `### N.` heading is renumbered or reordered.
- [ ] **Verify zero-renumbering / append-only placement**: grep every existing `reviewer.md §N`
  citation in `blackhole-vcodes.md`, `src/agents/review-core.md`, `src/agents/merge-gate.md`
  before and after the edit; confirm none changed meaning (all still resolve to the same
  section content they did pre-diff). — **AC**: diff of grep output before/after shows zero
  changed citations, only the new `§31` reference added in `blackhole-vcodes.md`'s row.
- [ ] **Build & ground-truth verification**: run `bun run build` (regenerates all dist trees per
  `scripts/lib/build/targets.ts` — `.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`,
  `plugins/`), then `bun run verify`. — **AC**: build completes with zero `V-INCLUDE-01`/
  `V-GROUND-01`-class errors; `bun run verify` reports all checks green, output quoted in
  completion evidence.
- [ ] **Carry staged Design Track artifacts**: run the implementer's unconditional Carry Staged
  Artifacts step (`implementer.md` § Carry Staged Artifacts, ADR-021 D2) against
  `.blackhole/staged/808/manifest.json`, committing the already-staged ADR-035 body and its
  `documentation/decisions/INDEX.md` row into this same PR. — **AC**: both manifest entries land
  in the PR diff (`documentation/decisions/ADR-035-unfalsifiable-control-checklist-item.md` as a
  new file, `documentation/decisions/INDEX.md` gains the ADR-035 row in path-sorted position);
  confirmed via `git diff --name-only` against the two `target_path` values in the manifest.
- [ ] **Full suite + lint**: run the project's full test and lint commands one final time after
  all edits land. — **AC**: full suite green, lint clean, both quoted in the completion evidence.

## Sprint Contract

Every task above carries its own machine-verifiable `— **AC**:` clause; there is no task in this
plan relying on the blanket "all tests and linters pass" fallback (every task has a narrower,
specific AC). Definition of done for this plan: `bun run verify` green, `bun test` green, the new
`V-UNFALSIFIABLE-01` row and `reviewer.md` §31 present and correctly placed, `VCODE_TABLE_ROW_COUNT`
live-re-derived (not hand-computed), and both staged Design Track artifacts carried into
`documentation/decisions/` in the same PR.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no schema/API changes; section explicitly states "None". |
| `ac_mapping` | PASS — every Task Breakdown item carries a machine-verifiable `— **AC**:` clause. |
| `critical_files_exist` | PASS — `## Critical Files` states "None"; no path to Glob-check. |
| `mitigation_concrete` | PASS — every Execution Strategy bullet pairs a concrete trigger ("if X") with a concrete stop action ("stop/abort/revert and re-derive/re-place/revise"), no vague-mitigation phrasing. |
| `ac_sweep_conflict` | PASS — no sweep-to-zero AC in this plan (no grep-to-zero task). |
| `ac_sweep_scope` | PASS — not applicable, same reason. |
| `touch_paths_ssot_gap` | PASS — `findTouchPathSsotGaps` has no companion-file gap to flag: `blackhole-vcodes.md` and `reviewer.md` are the only two content touch-paths and both are named with matching task coverage; `facts.ts`'s `VCODE_TABLE_ROW_COUNT` re-derivation is explicitly tasked (Task 3). |
| `ac_facts_literal_bump` | PASS — Task 3's AC is stated as a live re-derivation instruction, not a literal "from 103 to 104" pair (issue #769 discipline). |

*(Re-run `bun run scripts/plan-quality-gate.ts --plan-file .blackhole/plans/issue-808.md` before
implement starts, per Step 8 — the table above reflects a hand pre-check pending that script's
own confirmation.)*
