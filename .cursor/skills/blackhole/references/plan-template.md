# Plan Output File Template

Write to `plans/<issue-N>.md` in this format:

```markdown
---
issue: #<Issue Number>
plan_base_commit: <SHA of origin/<target_branch>>
track: quick | standard
task_type: bugfix | null
threat_screen_passed: true | null
ui_gate: pending | approved | null
supersedes_adr: [ADR-NNN, ...] | null  # set when this plan knowingly reverses an accepted ADR decision — triggers V-ADR-06 leg 1
package_root: <repo-relative dir> | null  # monorepo sub-package the Touch-Paths below are relative to (e.g. apps/web); null when they are repo-relative
related: [<documentation path>, ...]  # optional — docs opened via the planner's advisory related-documentation lookup
adopted_pr: <P> | null  # optional — set under an `adoption: {pr, head_ref}` spawn directive (ADR-084)
---

# Plan - Issue #<Number>

## Objective
...

## Touch-Paths
- `file/path/A.ts`
- `file/path/B.tsx`

Name a file the plan leaves alone only after `Not touched:`, in a paragraph or list item of its own
(e.g. ``Not touched: `file/path/C.ts` (read only)``). It excludes the rest of that paragraph or item,
or the list right below it when nothing follows the colon, so never declare a path there. The same
holds for `Out of scope`, `No change(s) to` and `Do not edit` or `touch`, wherever they start a
paragraph, item or sentence; without a colon they exclude up to the end of the sentence or a
semicolon. Every other backticked path in this section counts as touched, including one in prose.

When `package_root` is set, each Touch-Path and Scope Amendment path is joined to it unless it
already starts with it; write a repo-root file outside the package (a workflow, a doc) with a
leading `/`, e.g. `` `/.github/workflows/ci.yml` ``. `package_root` scopes Touch-Paths and Scope
Amendments only: `## Critical Files` paths stay repo-relative, since `critical_files_exist`
resolves them against the repo root. An absolute root, a `..` segment, or a value with `<`, `|` or
whitespace is ignored.

## Scope Amendments
Appended by the orchestrator, not authored by the planner during Step 7 — the orchestrator
appends one line here, before spawning, whenever it authorizes a Touch-Paths change in a
worker's spawn prompt that diverges from this plan's declared `## Touch-Paths` (procedure:
`orchestrator-dispatch.md` § Spawn-Time Touch-Paths Amendment). Omit the heading entirely until
the first amendment. Format, one line per amendment, newest last:

```
- <date> — widen|narrow — `<path>` — <one-sentence reason>
```

`widen` = a path added beyond the plan's original Touch-Paths list; `narrow` = a path removed
from it. Worked example (PR #602 / issue #573):

```
- 2026-08-05 — widen — `scripts/checks/ground-truth.check.ts` — stale decision-record comment
  needed a same-PR fix alongside the touched check it documents.
```

## [If docs_governance.enabled] Documentation Impact
List companion/consumer docs the Touch-Paths affect — e.g. `ARCHITECTURE.md`, `DESIGN.md`,
`documentation/decisions/INDEX.md`, or a specific consumer doc/README — or write
`None — <justification>`. Omit the heading entirely when `docs_governance.enabled`
resolves to `false`. When naming a new
`documentation/` file, apply `doc-governance.md`'s search-before-write and canonical-naming
obligations, gated by `docs_governance.enabled`.

## [Standard Only] Critical Files
List only pre-existing sensitive touchpoint files (e.g. database client, auth config). A file
this plan is about to create belongs under Touch-Paths, never here — `critical_files_exist`
(Step 8) Globs every path listed in this section and blocks on a miss.

## [Standard Only] Codebase Conventions
...

## [Standard Only] Database/API Schema Changes
...

## [Standard + security-sensitive Only] Threat Model
...

## [If route.ui and non-trivial size] UI Interpretation Gate

### Owner said
...

### I interpreted
...

### Open ambiguities
...

## [Standard + perf-sensitive Only] Performance Budget
...

## [Group plans only] Issues
### #<member issue>
- #<member issue>.1: <criterion the reviewer must return a verdict for> - test: `<file>[::<test name>]`

## [Group plans only] Group Size
- loc: <hand-written estimate>
- files: <hand-written estimate>
- domains: <hand-written estimate>

A group plan (one PR closing several issues, `group_members` in `queue.json`) lists every member
as one `### #N` block, numbers each criterion `#N.k`, and names the test proving it; the test cell
must name a test file by the rule of `scripts/lib/test-path.ts` (`parse_test.go`, `test_empty.py` and
`guard.bats` count like `a.test.ts`) or an `e2e/` path, so `tbd` fails. `scripts/group-check.ts` checks the plan
(members present, criteria mapped, size inside `wave_scheduling.pr_sizing`); `issues` and
`criteria` are counted from the blocks, never written. Each member's work goes in commits of its own that name it
(`#N` in the subject), so that one member can be split out later (`ci-diagnosis.md` § Splitting a member out of a group). Plans written before this heading still
carry `## Member Criteria` with `AC<k>:` bullets, which the readers accept.

## [Standard Only] Execution Strategy & Stop Conditions
...

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run the project's tests first, within the Check scope of `phase-implement.md` § Quality gate (pre-PR), before modifying any codebase files. — **AC**: baseline suite run, pass/fail counts quoted in the completion evidence.
- [ ] **Write Failing Tests**: Author new unit/integration tests covering the feature/bug fix (`V-TEST-01/02`). Leave this task out for a `refactor` issue, and for a `docs` issue whose Touch-Paths list no code: their execution mode replaces it (`implementer.md` § Execution Mode). — **AC**: new tests exist and fail for the expected reason before implementation lands.
- [ ] **Implement Minimal Logic**: Implement code changes restricted strictly to the Touch-Paths. — **AC**: previously-failing tests now pass, or, where that task is left out, the baseline tests still pass; no file outside Touch-Paths modified.
- [ ] **Verify Integrity**: Verify all tests and lints are clean (use the project's test and lint commands). — **AC**: tests in Check scope green, lint clean, both quoted in the completion evidence.
- [ ] Task steps (with any [NEEDS CLARIFICATION: ...] markers if needed) — **AC**: <machine-verifiable condition for this task; Standard track only, BLOCKING per Step 8's `ac_mapping` check>.

Never bump a `scripts/lib/build/facts.ts` or `content-gate-facts.ts` `§ facts` value
(`VCODE_TABLE_ROW_COUNT`, `EXPECTED_CHECK_COUNT`-style successor counters, `CONTENT_GATE_BUDGETS`
entries, the bundled doc contract's `thresholds`, or any future addition to either block) as a literal number pair
frozen at plan time (e.g. "bump `VCODE_TABLE_ROW_COUNT` from `89` to `90`") — the live count keeps
moving between plan time and implement time (issue #769). State the AC as a re-derivation
instruction to run at implement time instead: read the live value via its parser (e.g.
`parseVcodeTableRows` against the live `blackhole-vcodes.md`), then declare the new value as
`count + 1` (or the equivalent live-computed delta) rather than a fixed integer.

## Sprint Contract
...

## [Standard Only] Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS \| FAIL |
| `schema_baseline` | PASS \| FAIL |
| `ac_mapping` | PASS \| FAIL |
| `critical_files_exist` | PASS \| FAIL |
| `mitigation_concrete` | PASS \| FAIL |
| `member_ac_mapping` | PASS \| FAIL (only with `## Issues`) |
| `ac_sweep_conflict` | PASS \| ADVISORY |
| `ac_sweep_scope` | PASS \| ADVISORY |
| `touch_paths_ssot_gap` | PASS \| ADVISORY |
| `plan_over_budget` | PASS \| ADVISORY |
| `ac_facts_literal_bump` | PASS \| ADVISORY |
```

### Skip Track file template

Write to `plans/<issue-N>.md` in this format:

```markdown
---
issue: #<Issue Number>
plan_base_commit: <SHA of origin/<target_branch>>
track: skip
route: <spawn-context route metadata, or null if not provided>
---

# Plan - Issue #<Number>

## Objective
...

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
...

## Rollback
N/A
```

### Design Track file template

Write to `plans/<issue-N>-design.md` in this format — one section per subsection in the Design
Track prose above, same order:

```markdown
---
issue: #<Issue Number>
plan_base_commit: <SHA of origin/<target_branch>>
track: design
related: [<documentation path>, ...]  # optional — same advisory lookup
---

# Design Note - Issue #<Number>

## Requirements Framing
...

## Options + Trade-off Matrix
...

## Adversarial Evaluation
...

## Component Decomposition
...

## Design Principles Validation
...

## Refactoring Impact Analysis
...

## Assumption Audit
...

## Gate
status: blocked | ready  <!-- ready only when scripts/design-aggregate.ts computes it, ADR-010 D4 -->
```

<!-- GENERATED by scripts/build.ts from src/references/plan-template.md — do not hand-edit -->
