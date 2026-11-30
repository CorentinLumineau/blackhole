---
issue: #726
plan_base_commit: 7b483dd5bf287aac03e611d5dbbaf4e441cf3007
track: standard
task_type: refactor
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #726

## Objective

Relocate `src/references/worker-schemas.md`'s two orchestrator-side sections — `## Flush
request` (69 LOC) and `## Orchestrator validation` (+ `### Barrier triage`, `### Blocked-
iteration escalation`, 42 LOC) — verbatim into a new dedicated reference file,
`src/references/orchestrator-handoff.md`. This is a pure content relocation: no behavior change,
no schema change, no protocol change — only where the prose lives. Per
`.blackhole/plans/issue-726-investigation.md` (authoritative, do not re-litigate):

- The destination is a **new file**, not `orchestrator-runtime.md` — that file has only 20 LOC
  of `CONTENT_GATE_BUDGETS` headroom (223/243), which even the smaller of the two sections alone
  (42 LOC) overflows by 22 LOC.
- This is not superseded by #802/#844's ADR-007 amendment — that amendment settled a *different*
  extraction (the Implementer role-contract section) and an unrelated whole-file LOC trip;
  neither addressed this content. The `ADR_WATCH_ITEMS` `file_loc: 700` trip on
  `worker-schemas.md` (currently 794 LOC, re-measured live at this plan's base commit) is
  independently active right now.
- The two sections cross-reference `orchestrator-runtime.md` § Triage / § Error Classification /
  § Background worker barrier repeatedly — they describe what the *orchestrator* does with a
  worker's output, not a worker return schema. This is the substantive SRP/content-ownership
  reason for the move, independent of any LOC number.

**Naming decision (resolves the investigation's open sub-decision):** one new file, named
`src/references/orchestrator-handoff.md` — not the issue's literal parenthetical fallback
`flush-request.md`. Rationale: 112 combined LOC does not warrant a further split (matches the
`#473`/`#802` precedent's own scale — both of those extractions landed in one file each). But
`flush-request.md` would be an inaccurate name for a file whose second half (`Orchestrator
validation`) is not about flush requests at all. `orchestrator-handoff.md` names the actual
shared concern both sections have — the orchestrator↔worker handoff boundary (the ask *before* a
worker stops, and the validation *after* a worker returns) — and it slots into the existing
`orchestrator-*.md` file family already established at `src/references/`
(`orchestrator-dispatch.md`, `orchestrator-runtime.md`, `orchestrator-delegation.md`), unlike
`-schemas.md`-suffixed names (`hook-schemas.md`, `implementer-schemas.md`) which are reserved for
files whose content actually *is* a worker-authored JSON schema — `Orchestrator validation` is
procedural prose, not a schema, so a `-schemas.md` name would misdescribe it.

## Touch-Paths
- `src/references/worker-schemas.md` (plus all generated dist trees per `scripts/lib/build/targets.ts`)
- `src/references/orchestrator-handoff.md` (new file; plus all generated dist trees per `scripts/lib/build/targets.ts`)
- `src/references/phase-stop.md` (plus all generated dist trees per `scripts/lib/build/targets.ts`)
- `src/references/orchestrator-runtime.md` (plus all generated dist trees per `scripts/lib/build/targets.ts`)
- `scripts/lib/build/facts.ts`
- `scripts/checks/stop-mode.check.ts`
- `scripts/verify.stop-mode.test.ts`
- `scripts/verify.content-gates.test.ts`
- `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md`

## [If docs_governance.enabled] Documentation Impact

`docs_governance.enabled` is `true` in `.blackhole/config.json`. Companion/consumer docs
affected:

- `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` — append a
  `## Post-acceptance amendments` entry recording this relocation as the disposition of R-19's
  original scope (the entry landed by #802/#844 covered R-19 "item 1" (accept-with-expiry) and
  "item 2" (the *Implementer* split) — neither was R-19's own named target). Mirrors the existing
  entry format for #802.
- `documentation/plans/plan-retrospective-v0.21.0-remediation.md` § R-19 — no edit needed; its
  AC ("sections moved verbatim..., ADR-007 watch item (R-07) reads green or its row updated with
  the revisit outcome") is satisfied by this plan's Task Breakdown and the ADR-007 amendment
  above. Left as historical record, not touched (V-DOC-GOV-04 does not apply — nothing here is
  being *replaced*, only fulfilled).
- No other consumer-facing `documentation/` content is affected — this is an internal build-source
  relocation between two `src/references/*.md` files with no public-API or user-facing surface.

## Critical Files
- `scripts/lib/build/facts.ts` — shared SSOT for content-gate budgets, ADR watch items, and
  multiple other declared-fact tables consumed by the whole `scripts/verify.ts` check suite. An
  incorrect edit here can silently green-light or red-flag unrelated files.

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| Extracting non-contract content out of `worker-schemas.md` | Move section(s) verbatim to a new `src/references/*.md` file; add a one-line "split out of `worker-schemas.md` (issue #N)" provenance sentence to the new file's intro | `hook-schemas.md` (#473), `implementer-schemas.md` (#802) — both followed verbatim |
| `CONTENT_GATE_BUDGETS` after a split | Add a new row for the extracted file; re-measure (never hand-freeze) both the new file's and the source file's `maxSectionLoc`/`maxFileLoc` as `ceil(live_measured_LOC × 1.2)` | `scripts/lib/build/facts.ts` (`#473`, `#802` precedent) |
| Stale cross-reference citations after a move | Grep the whole `src/` tree for `` `worker-schemas.md` § <old-section-name> `` and replace with the new file's name at every hit — never leave a citation pointing at the old location | `#802`'s 4-citation fix in `implementer.md`, mirrored here for `phase-stop.md` (×5) and `orchestrator-runtime.md` (×1) |
| Hardcoded content-presence checks | A `scripts/checks/*.check.ts` module that does `read('src/references/worker-schemas.md').includes('<Section Title>')` must be repointed at the new file when that section moves — grep `scripts/checks/` and `scripts/*.test.ts` for the moved section's exact heading text before considering the move complete | `scripts/checks/stop-mode.check.ts` (this plan); no equivalent existed for the Implementer section at #802 time |
| `inline-schema-drift.check.ts` `EXCLUDED_REFERENCE_FILES` | Only add a new reference file to this set when its content actually needs the exclusion (a role-named `##`/`###` heading immediately preceding a fenced ```json``` block containing a `"status"` literal). Verified not applicable here — see Task 5. | `scripts/checks/inline-schema-drift.check.ts` |

## Execution Strategy & Stop Conditions

- If, after moving both sections out, `bun run scripts/checks/adr-watch.check.ts`'s `V-WATCH-01`
  `worker-schemas.md` `file_loc` row does **not** report green (i.e. live LOC is still ≥ 700),
  halt and re-verify the section boundaries were captured correctly — do not proceed to the
  `facts.ts` budget edits on a still-red watch item.
- If `bun test scripts/verify.content-gates.test.ts` fails after the `facts.ts` edit, revert the
  `facts.ts` edit and re-derive the LOC numbers live via `wc -l` before reapplying — never hand-
  tune a budget number to force the test green.
- If `bun test scripts/verify.stop-mode.test.ts` fails after the `stop-mode.check.ts` edit, halt
  and diff the failing assertion's expected string against the live file content before touching
  any other file — this test is the only mechanized guard on the Flush-request citation move.
- If any diff-content-equality check (Task 2) finds the moved content differs from the source
  byte-for-byte (beyond the added intro/provenance line and heading-adjacent whitespace), abort
  the move and re-extract — this plan promises a verbatim relocation, not a rewrite.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run scripts/verify.ts` (or the project's equivalent full check suite) before touching any file, to establish a clean baseline. — **AC**: baseline run recorded, pass/fail counts quoted in the completion evidence; if the baseline is not clean, halt and report before proceeding (do not attribute pre-existing failures to this change).
- [ ] **Task 1 — Extract the two sections into the new file**: Using `grep -n '^## '
  src/references/worker-schemas.md` to re-derive the live line boundaries (do not trust this
  plan's boundary numbers, which are current-at-plan-time only — issue #769 drift risk), copy
  `## Flush request` through the line immediately before `## Partial result`, and `##
  Orchestrator validation` through EOF, verbatim into a new `src/references/orchestrator-
  handoff.md`. Prepend a `# Orchestrator Handoff` title and a one-sentence provenance intro
  (mirroring `hook-schemas.md`'s and `implementer-schemas.md`'s intro pattern): "Split out of
  [`worker-schemas.md`](worker-schemas.md) (issue #726), mirroring `hook-schemas.md`'s (#473) and
  `implementer-schemas.md`'s (#802) extractions — these sections describe what the orchestrator
  does before and after a worker's turn, not the worker JSON return contract that file
  documents." Then delete both sections from `worker-schemas.md` (leaving `## Partial result`,
  which stays, contiguous with whatever now follows it). — **AC**: `diff <(sed -n
  '<old-start>,<old-end>p' <pre-edit-copy-of-worker-schemas.md>) <(tail -n +3
  src/references/orchestrator-handoff.md)` (excluding the new title/intro lines) reports zero
  content differences; `grep -c '^## Flush request\|^## Orchestrator validation'
  src/references/worker-schemas.md` returns `0`.
- [ ] **Task 2 — Update stale cross-reference citations**: In `src/references/phase-stop.md`
  (5 occurrences: the `worker-schemas.md § Flush request` citations) and
  `src/references/orchestrator-runtime.md` (1 occurrence: `worker-schemas.md § Orchestrator
  validation and § Barrier triage`), replace every `worker-schemas.md` citation naming the moved
  sections with `orchestrator-handoff.md`. — **AC**: `grep -rn "worker-schemas\.md.*Flush
  request\|worker-schemas\.md.*Orchestrator validation\|worker-schemas\.md.*Barrier triage" src/`
  returns zero matches; `grep -c "orchestrator-handoff\.md" src/references/phase-stop.md`
  returns `5` and the same grep against `orchestrator-runtime.md` returns at least `1`.
- [ ] **Task 3 — Re-derive and update `CONTENT_GATE_BUDGETS` (facts.ts)**: Measure live LOC of
  `src/references/worker-schemas.md` (post-Task-1) and `src/references/orchestrator-
  handoff.md` via `wc -l`. Set `worker-schemas.md`'s `maxFileLoc` to `ceil(measured × 1.2)`
  (`maxSectionLoc` stays `210` unless the live largest `##` section measured this run exceeds
  `175` LOC — re-derive, do not assume unchanged). Add a new
  `'src/references/orchestrator-handoff.md': { maxSectionLoc: ceil(<measured largest section> ×
  1.2), maxFileLoc: ceil(<measured total> × 1.2) }` row. Do not hand-freeze these as the numbers
  quoted in this plan's Objective — re-derive live at implement time (issue #769). — **AC**:
  `bun test scripts/verify.content-gates.test.ts` passes with the new row present.
- [ ] **Task 4 — Update the `verify.content-gates.test.ts` declared-key assertion**: Change
  `'covers exactly the 12 declared keys'` to `'covers exactly the 13 declared keys'` and add
  `'src/references/orchestrator-handoff.md'` to the expected array. — **AC**: `bun test
  scripts/verify.content-gates.test.ts` passes.
- [ ] **Task 5 — Verify `inline-schema-drift.check.ts` needs no edit**: Run `bun run
  scripts/verify.ts` (or `bun -e "import { runChecks } from
  './scripts/checks/inline-schema-drift.check.ts'; console.log(JSON.stringify(runChecks()))"`)
  after Task 1 lands. Confirm `V-BRIEF-02` still reports `ok: true` with no findings citing
  `orchestrator-handoff.md` — expected, since neither `## Flush request` nor `## Orchestrator
  validation` (nor their `###` subsections) is a role-named heading, and the Flush-request JSON
  block has no `"status"` field. If a finding does appear, add `'orchestrator-handoff.md'` to
  `EXCLUDED_REFERENCE_FILES` and document why (do not silently absorb — re-open this task's
  assumption). — **AC**: `V-BRIEF-02` result is `{ ok: true }` with no `orchestrator-handoff.md`
  entries in `detail`.
- [ ] **Task 6 — Repoint `stop-mode.check.ts`'s hardcoded Flush-request check**: In
  `scripts/checks/stop-mode.check.ts`'s `checkStopModeWiring()`, replace the `workerSchemas =
  read('src/references/worker-schemas.md')` read (and its two consumers at the `phaseStop.includes('worker-schemas.md')`
  and `workerSchemas.includes('Flush request')` checks) with a read of
  `src/references/orchestrator-handoff.md` and an assertion that `phaseStop.includes('orchestrator-handoff.md')`
  / the new file `.includes('Flush request')`. Update `scripts/verify.stop-mode.test.ts`'s two
  assertions (lines ~69-78) and their surrounding prose comment to match. — **AC**: `bun test
  scripts/verify.stop-mode.test.ts` passes; `bun -e "import { runChecks } from
  './scripts/checks/stop-mode.check.ts'; console.log(JSON.stringify(runChecks()))"` reports
  `V-STOP-02` `ok: true` with empty `detail`.
- [ ] **Task 7 — Confirm the `ADR_WATCH_ITEMS` `worker-schemas.md` `file_loc` trip clears**: Run
  `bun -e "import { runChecks } from './scripts/checks/adr-watch.check.ts'; console.log(JSON.stringify(runChecks()))"`.
  The `worker-schemas.md` `file_loc: 700` row is unconditional on the whole file's live LOC (not
  tied to which section lives where), so no re-point is needed — only confirm it now reports
  green with the post-Task-1 LOC. — **AC**: the `V-WATCH-01` result's detail for
  `worker-schemas.md` no longer states "exceeds ... threshold" (or the check's `ok` semantics
  otherwise confirm clearance — `V-WATCH-01` is advisory-only per its own contract, so this is a
  confirmation step, not a blocking one).
- [ ] **Task 8 — Record the ADR-007 Post-acceptance amendment**: Append a dated entry to
  `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` § Post-acceptance
  amendments, mirroring the existing #802 entries' format: names issue #726, the new file created,
  the sections moved (with re-derived LOC, not this plan's frozen numbers), and the files updated
  (`facts.ts`, `stop-mode.check.ts`, `verify.stop-mode.test.ts`, `verify.content-gates.test.ts`,
  `phase-stop.md`, `orchestrator-runtime.md`). Add the matching
  `documentation/decisions/INDEX.md` row update only if the ADR's `last_updated`/summary
  convention requires it (check the existing row for ADR-007 — likely no row content change
  needed, only the ADR body). — **AC**: `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md`
  contains a dated bullet under `## Post-acceptance amendments` citing "#726".
- [ ] **Verify Integrity**: Run the full check suite (`bun run scripts/verify.ts`) and the full
  test suite (`bun test`), scoped per `resource-frugal-testing.md`'s pre-flight gate. — **AC**:
  full suite green, lint/check clean, both quoted in the completion evidence; zero regressions
  against the Task 0 baseline.

## Sprint Contract

Definition of done = all 8 numbered tasks' `— **AC**:` conditions pass, plus the TDD Baseline and
Verify Integrity bookends both green with quoted evidence. No task in this plan has a narrower
AC than stated above — "all tests and linters pass" is not used as a substitute for any task's
own AC.

## [Standard Only] Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no schema baseline changes; this is a content relocation |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
