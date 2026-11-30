---
issue: #450
plan_base_commit: e0da30d
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
ruling_conflicts: []
---

# Plan - Issue #450

## Objective

`grep -ril rebase src/` returns zero hits. `phase-loop.md` § Merge protocol runs `gh pr merge
--squash` with no preceding conflict check, so a PR that goes `CONFLICTING` against a `main` that
moved while it sat in review falls straight into the generic Permanent-error path
(`orchestrator-runtime.md` § Error Classification) and stalls the issue indefinitely — there is no
rebase step, no mechanical/semantic conflict classification, and no retry cap.

This is confirmed by direct campaign evidence from today (2026-08-10), four occurrences in one
session:

- **PR #497** — `CONFLICTING`, needed a manual rebase + a semantic resolution of a derived
  counter + a rebuild.
- **PR #487** — 7 conflicts; 2 were real source conflicts (a V-code renumber landed on `main`
  meanwhile), 5 were stale build-output copies a rebuild resolved for free.
- **PR #505** — stacked on `blackhole/issue-467`; after that base squash-merged, a plain rebase
  tried to re-apply already-landed commits and conflicted. A cherry-pick of the branch's own
  commit(s) was the fix.
- **PR #510** — no conflict, but still needed a post-rebase rebuild to keep committed build
  output in sync with source.

Add a **Rebase & Conflict Preflight** step to the merge pipeline (`phase-loop.md` § Merge
protocol) that: (1) detects a conflicting PR before the merge attempt, (2) classifies each
conflict hunk **mechanical** or **semantic** against an explicit, stated rule (not worker
judgment), (3) resolves mechanical conflicts autonomously via a delegated `implementer` spawn and
records every resolution in the findings ledger, (4) blocks the issue with the conflicting hunks
surfaced to the owner (per ruling R-003's executive-summary obligation) when any hunk is
semantic, and (5) caps resolution attempts at 2 before forcing that block — reusing the
already-established "2 attempts, then reclassify/escalate" convention
(`orchestrator-runtime.md` § Error Classification, `merge-gate.md` § CI-wait poller contract)
rather than inventing a new retry number.

**Ownership check** (per the campaign brief's instruction to avoid a third way of doing a solved
thing): `blackhole-protocol.md` § Branch & Worktree Hygiene already owns worktree/branch
*hygiene* (pruning, naming) — it has no merge-conflict resolution logic and this plan does not
duplicate any. mercure's `git-ci resolve` skill is a **slash-command skill** invoked
interactively inside a human-driven Claude Code session; blackhole's workers are `Agent`-tool
subagent spawns with no access to mercure's skill runtime (`Skill()` tool), and none of
blackhole's `src/` files invoke it (confirmed by repo-wide grep — zero `Skill(`/`git-ci`
call-sites in `src/`). Blackhole is a standalone, self-hosted protocol; it cannot delegate to a
sibling plugin's skill at runtime, so a native protocol is required, not a duplicate of an
unreachable one.

**Pareto gate**: Gain 9 (a recurring blocker that has stalled issues 4× in a single session,
confirmed live), Effort 6 (13 touch-path files, all additive/narrow edits, no runtime-behavior
changes to unrelated paths). Priority = 9 × (11 − 6) = **45 ≥ 30** — proceed.

## Touch-Paths

- `src/references/merge-conflict-protocol.md` (**new**)
- `src/references/phase-loop.md`
- `src/references/orchestrator-runtime.md`
- `src/references/orchestrator-dispatch.md`
- `src/references/queue-dag.md`
- `src/references/worker-schemas.md`
- `src/agents/implementer.md`
- `src/agents/orchestrator.md`
- `src/agents/coordinator.md`
- `scripts/lib/worker-json/constants.ts`
- `scripts/lib/worker-json/shared-validators.ts`
- `scripts/lib/worker-json/validators/implementer.ts`
- `scripts/validate-worker-json.test.ts`
- `fixtures/worker-json/implementer-blocked-merge-conflict.json` (**new**)
- `fixtures/worker-json/implementer-blocked-merge-conflict-missing-hunks.json` (**new**)

plus all generated dist trees per `scripts/lib/build/targets.ts`.

**Explicitly excluded** (per campaign brief — worker #508 holds an exclusive lock this wave):
`src/references/blackhole-vcodes.md`, `scripts/lib/build/facts.ts`. See § Dependencies below for
the new V-code that needs a row in the excluded file.

## Documentation Impact

None — every edit is under `src/` (agent-instruction source) or `scripts/`/`fixtures/`
(validator + test code). No file under `documentation/` is created or updated by this plan.

## Critical Files

- `scripts/lib/worker-json/validators/implementer.ts` — the structural gate on every
  `implementer` return; a malformed conditional-required check here silently accepts an
  under-specified blocked report (AC #4's "conflicting hunks in the blocker message" would go
  unenforced).
- `scripts/lib/worker-json/constants.ts` — shared enum SSOT (`ESCALATION_TRIGGERS`); consumed by
  the validator and cited by `worker-schemas.md`. A typo here silently desyncs docs from
  enforcement.
- `src/references/phase-loop.md` § Merge protocol — the highest-traffic file in the campaign
  (every merge, every turn); the new step must not renumber existing steps 1-5 (6+ external
  citations by number — see § Codebase Conventions).

## Codebase Conventions

| Convention | Where established | How this plan follows it |
|---|---|---|
| Algorithms live in one file, consumers cite by pointer (never inline a copy) | `merge-gate.md` charter line 1-8; `merge-gate.md` § Consulted by | The full classification rule + resolution procedures live only in the new `merge-conflict-protocol.md`; `phase-loop.md`, `implementer.md`, `orchestrator.md` cite it by `` § heading `` pointer |
| Numbered steps in `phase-loop.md` § Merge protocol are cited by number from 4+ other files (`merge-gate.md` ×4, `orchestrator-runtime.md` ×2, `queue-dag.md` ×1, `planner.md` ×1) | grep confirmed 6 external citations to "step 2/4/5" | New preflight is inserted as a **named, non-renumbering** step ("Step 0.5") between existing step 0 and step 1 — steps 1-5 keep their exact numbers and every existing citation stays correct |
| 5-Field Delegation Contract for every worker spawn | `mercure-agent-delegation.md` (global rule); every existing dispatch section in `orchestrator-dispatch.md` | The Rebase & Conflict Preflight's `implementer` spawn is specified as a 5-field contract in `merge-conflict-protocol.md` |
| Optional worker-JSON fields ship as: field-shape doc subsection in `worker-schemas.md` + constant/validator in `scripts/lib/worker-json/` + good/bad fixture pair + wired test case | `visual_evidence[]`, `decision_records[]`, `ac_results[]` (all in `worker-schemas.md` + `shared-validators.ts` + `fixtures/worker-json/`) | New `conflict_hunks[]` field and `merge_conflict_semantic` escalation-trigger value follow this exact 4-part pattern |
| `queue.json.notes` is a short free-text token, richer content goes elsewhere (issue comment, ledger) | `queue-dag.md` line 39 (`awaiting-user-clarification`, `merge-order cycle with #N`, `awaiting-ruling-recheck`) | New token `merge-conflict-semantic:<file1>,<file2>,...` follows the same short-token shape; the actual hunk content travels in the worker's `conflict_hunks[]` return, not in `notes` |
| Owner-facing blocker gates require an executive summary (what/why/evidence/per-option consequence), not a bare identifier | Ruling **R-003** (`documentation/reference/product-principles.md`, active) | `coordinator.md`'s new conflict-block handling presents file/lines/excerpt per hunk (the evidence) and states why autonomous resolution was not attempted (semantic, not mechanical) — not just "issue #N is blocked" |
| Squash-only merges (`gh pr merge --squash`) | `phase-loop.md` § Merge protocol step 4 | The stacked-branch fallback assumes every merged predecessor is a squash commit (patch-id matching never auto-skips already-landed changes) — this is *why* cherry-pick-only-branch-commits is the correct recovery, not an edge case |
| 2-attempt cap before reclassify/escalate | `orchestrator-runtime.md` § Error Classification ("Retry ≤2 with backoff, then reclassify Permanent"); `merge-gate.md` § CI-wait poller contract ("2-retry cap") | Reused verbatim for the rebase-attempt cap (plain rebase, then cherry-pick fallback = attempt 2) rather than a new configurable threshold — no new `config.json` field added |
| `escalation_trigger` blocked returns bump the next same-role respawn one model tier | `model-routing.md`, `orchestrator-delegation.md` | Confirmed TRANSPARENT for the new value — no edit needed (see § Dependency Blast-Radius) |

## Dependency Blast-Radius

Interface changed: `escalation_trigger` enum (`worker-schemas.md`, `constants.ts`) gains a third
value, `merge_conflict_semantic`. Grep-based consumer scan (`grep -rl escalation_trigger src/
scripts/`) found 8 files:

| Consumer | Classification | Note |
|---|---|---|
| `src/references/orchestrator-dispatch.md` § Escalation dispatch | **BREAKING** unless updated | Currently routes *every* `status: blocked` + `escalation_trigger` return to `investigator sub_mode: investigate`. Must special-case `merge_conflict_semantic` to route to the HITL blocker gate instead (Task 7, in this plan's Touch-Paths) |
| `src/references/worker-schemas.md` | **BREAKING** unless updated | Own Touch-Path — enum doc + new field doc added (Task 4) |
| `src/agents/implementer.md` | **BREAKING** unless updated | Own Touch-Path — new Conflict Resolution Gate section documents when/how this value is returned (Task 3) |
| `scripts/lib/worker-json/constants.ts` | **BREAKING** unless updated | Own Touch-Path — enum literal (Task 5) |
| `scripts/lib/worker-json/validators/implementer.ts` | **BREAKING** unless updated | Own Touch-Path — conditional-required `conflict_hunks` check (Task 6) |
| `src/references/model-routing.md` | TRANSPARENT | Generic rule ("any `escalation_trigger` blocked return bumps one tier") already covers the new value correctly; no edit |
| `src/references/orchestrator-delegation.md` | TRANSPARENT | Same generic rule, same file family as above; no edit |
| `src/references/phase-implement.md` | TRANSPARENT | Only enumerates the Bugfix Gate's own 2 triggers (`failed_attempts`/`touch_paths_overrun`) in a scoped sentence — does not claim to be the full enum; no edit |

5 of 8 are already this plan's own Touch-Paths; the 3 TRANSPARENT consumers were verified by
direct read, not assumed.

## Execution Strategy & Stop Conditions

- If, during implementation, the `implementer` finds `gh pr view --json mergeStateStatus` returns
  a value other than `CLEAN`/`DIRTY`/`UNSTABLE`/`BEHIND`/`BLOCKED` on the target harness's `gh`
  version, stop and downgrade the preflight's gate condition to `mergeable == "CONFLICTING"`
  only (the `mergeable` field is the older, more universally available signal) — do not guess at
  an unfamiliar `mergeStateStatus` value.
- If wiring the new `implementer.ts` validator branch breaks any of the 19 existing
  `implementer-*.json` fixtures in `bun test scripts/validate-worker-json.test.ts`, stop and fix
  the regression before adding new fixtures — zero tolerance for breaking the existing 100%-green
  fixture suite (`V-TEST-09`, coverage/behavior must not regress).
- Do not attempt the "computed-delta" semantic-conflict auto-resolution pattern described in the
  campaign brief's evidence (PR #497's `EXPECTED_CHECK_COUNT` case) — this plan deliberately
  classifies **all** counter/derived-literal conflicts as semantic (see § Decision Record below).
  If asked to extend to auto-resolve those, treat it as new scope requiring its own plan.

## Dependencies

**Out-of-Touch-Paths V-code addition required** (blocked on worker #508's lock on
`blackhole-vcodes.md` this wave): add one row to that file once the lock clears —

```
| V-MERGE-03 | Mechanical merge conflict resolved autonomously during rebase-before-merge preflight; recorded for audit, never blocking | NOTE |
```

This is documentation-currency only, not a functional blocker: `findings-ledger.json` has no
schema validator that rejects an unregistered `vcode` string (confirmed —
`scripts/lib/worker-json/` has no V-code enum check; `blackhole-vcodes.md` is a citation
convention for humans/agents, not a runtime registry). The implementation can ship and start
appending `V-MERGE-03` rows immediately; file a 1-line fast-follow issue for the table row if
`blackhole-vcodes.md` is still locked when this PR is ready to merge.

## Decision Record

- **Context**: how far to automate semantic-conflict resolution, given the evidence includes a
  case (PR #497) where a human derived a correct counter value (`main_value + branch_delta`)
  from git history.
- **Alternatives**: (a) **Easy/narrow** — classify all counter/derived-literal conflicts as
  semantic, always block; (b) **Hard/broad** — build heuristic detection for "this literal is a
  derived/SSOT counter" (comment markers, naming convention) and auto-compute the delta.
- **Choice**: (a).
- **Rationale**: (b) requires guessing at a convention this repo does not yet mark
  structurally (no `// SSOT` or similar annotation convention exists for counters today), and a
  silently-wrong arithmetic auto-resolution is strictly worse than a 30-second human fix — it
  produces a passing merge with wrong data. The issue's own design constraint is explicit:
  "Semantic conflicts... should surface as a blocker, not be guessed at." (a) is also smaller
  (`V-KISS-01`/`V-YAGNI-01` — no speculative detection machinery for a single observed pattern).
  A future issue can revisit (b) once a real annotation convention exists (natural companion to
  worker #508's `blackhole-vcodes.md`/`facts.ts` work this wave).
- **Confidence**: High.

## Task Breakdown

- [ ] **T0 — TDD Baseline Verification**: Run `bun test` at repo root before touching any file.
  — **AC**: full suite passes; pass/fail counts quoted verbatim in the completion evidence.

- [ ] **T1 — Write new reference file `src/references/merge-conflict-protocol.md`** with these
  sections (full content below this table — copy verbatim, adjust only cross-reference line
  numbers if drifted):
  - Charter line (mirrors `merge-gate.md`'s own scope-boundary convention)
  - **Trigger**: runs as **Step 0.5** in `phase-loop.md` § Merge protocol, after step 0
    (`mergeEligible`) passes and before step 1 (`headRefOid` check); bypassed entirely under
    `merge_mode: leave-open` (same bypass as steps 0-5, per `merge-gate.md`'s existing bypass
    note)
  - **Preflight check**: `gh pr view <n> --json mergeStateStatus,mergeable`; proceed to step 1
    unchanged when `mergeable == "MERGEABLE"`; run the protocol below when
    `mergeable == "CONFLICTING"`
  - **Classification rule** (explicit, stated once): a conflict hunk is **mechanical** iff it
    matches (1) generated build-output path self-verified by rebuild-idempotency, (2) a
    recognized lockfile, (3) a pure two-sided insertion (union-mergeable), or (4) an import-block
    reordering with no changed import targets. Everything else — **including every counter,
    threshold, or derived-literal conflict** — is **semantic**
  - **Mechanical resolution procedures** for each of the 4 classes (content specified in full
    below)
  - **Stacked-branch / squash-base fallback**: cherry-pick-only-branch-commits recovery, trigger
    condition (`merge_after`/`depends_on` predecessor merged after worktree branch point)
  - **Attempt cap**: 2 attempts (attempt 1 = plain rebase or, when the stacked signal is already
    known, direct cherry-pick; attempt 2 = the other strategy), then classify remaining
    conflicts and stop — citing `orchestrator-runtime.md` § Error Classification's existing
    2-retry convention, not restating new numbers
  - **Worker delegation**: 5-Field Delegation Contract summary for the `implementer` spawn,
    pointing to `implementer.md` § Conflict Resolution Gate for full detail
  - **Ledger recording**: `V-MERGE-03` (NOTE) one row per resolved hunk, `status: resolved`
    immediately (audit-only, not a defect)
  - **Blocker surfacing**: on any remaining semantic hunk, `git rebase --abort` (or
    `cherry-pick --abort`), set `queue.json` `status: blocked`,
    `notes: "merge-conflict-semantic:<file1>,<file2>,..."`, return the captured
    `conflict_hunks[]` for the orchestrator to hand to `coordinator.md`'s new HITL bullet
  - **Edge cases table** (mirrors `merge-gate.md`'s own Edge Cases table style)
  - **Consulted by**: `phase-loop.md` § Merge protocol (Step 0.5), `implementer.md` § Conflict
    Resolution Gate, `orchestrator.md` § HITL Blocker Gating, `orchestrator-dispatch.md` §
    Escalation dispatch
  — **AC**: file exists at `src/references/merge-conflict-protocol.md`; contains all 10 headings
  listed above (`grep -c '^## ' src/references/merge-conflict-protocol.md` returns 10 or more);
  no algorithm text is duplicated verbatim in any citing file (spot-check: `phase-loop.md`'s new
  Step 0.5 paragraph is ≤15 lines and ends with a `` § `` pointer, not a restated procedure).

- [ ] **T2 — Insert Step 0.5 into `src/references/phase-loop.md` § Merge protocol**, as a named
  subsection between the existing step 0 and step 1 paragraphs — do **not** renumber steps 1-5.
  Add one clause to the "immediate"/"gated-batch"/"leave-open" trigger paragraph noting Step 0.5
  runs between step 0 and step 1 for the first two modes and is bypassed for `leave-open`.
  — **AC**: `grep -n '^[0-5]\.' src/references/phase-loop.md` (or equivalent list-marker check)
  shows steps 1-5 still present with their original text unchanged; `grep -c "step 2\|step 4\|step 5"
  src/references/merge-gate.md src/references/orchestrator-runtime.md src/references/queue-dag.md
  src/agents/planner.md` returns the same count before and after this edit (no stale
  cross-reference introduced or broken).

- [ ] **T3 — Add `## Conflict Resolution Gate` section to `src/agents/implementer.md`**,
  parallel in structure to the existing `## Bugfix Gate`/`## Scout Check`/`## Reuse Check Gate`
  sections: what triggers this spawn mode (orchestrator's Step 0.5 dispatch), the git mechanics
  (fetch, attempt rebase or cherry-pick per the cited classification rule), the mandatory
  post-resolution rebuild (project's own build command, matching the existing generic phrasing
  in `phase-loop.md` step 3 — "the project's build command... if applicable" — never hardcode a
  language/toolchain-specific command), then the existing Quality gate (lint+test) before push,
  then `git push --force-with-lease` to the existing `blackhole/issue-N` branch. On any semantic
  hunk: abort, return `status: blocked`, `escalation_trigger: merge_conflict_semantic`,
  `conflict_hunks[]` populated. Cites `merge-conflict-protocol.md` for the classification rule
  and resolution procedures — does not restate them.
  — **AC**: `grep -n '^## Conflict Resolution Gate' src/agents/implementer.md` returns exactly
  one match; section references `merge-conflict-protocol.md` at least once (no algorithm
  duplication).

- [ ] **T4 — Extend `src/references/worker-schemas.md` implementer contract**: (a) add
  `merge_conflict_semantic` to the `escalation_trigger` row's value list and its prose
  subsection; (b) add a new `### conflict_hunks[] (optional — issue #450)` subsection, row shape
  `{ file: string, lines: string, excerpt: string }`, required non-empty when
  `escalation_trigger === "merge_conflict_semantic"`; (c) note the consumer
  (`orchestrator-dispatch.md` § Escalation dispatch's new branch, `coordinator.md`'s new HITL
  bullet).
  — **AC**: `grep -n "merge_conflict_semantic" src/references/worker-schemas.md` returns ≥2
  matches (enum row + prose subsection); `grep -n "conflict_hunks" src/references/worker-schemas.md`
  returns ≥1 match with a field-shape table.

- [ ] **T5 — Add `merge_conflict_semantic` to `ESCALATION_TRIGGERS` in
  `scripts/lib/worker-json/constants.ts`**.
  — **AC**: `bun run scripts/lib/worker-json/constants.ts` type-checks (via `bun test` picking up
  any importer) and `grep -n "merge_conflict_semantic" scripts/lib/worker-json/constants.ts`
  matches exactly one line inside the `ESCALATION_TRIGGERS` array literal.

- [ ] **T6 — Add `conflict_hunks[]` validation**: (a) in
  `scripts/lib/worker-json/shared-validators.ts`, add `validateConflictHunkEntry` (fields `file`,
  `lines`, `excerpt` — all `isNonEmptyString`) and `validateConflictHunksArray` (via the existing
  `validateArrayOf` helper — reuse, do not reimplement array iteration, `V-INT-02`); (b) in
  `scripts/lib/worker-json/validators/implementer.ts` § `validateImplementerBlockedFields`, wire
  `conflict_hunks` validation and add the conditional-required check: when
  `data.escalation_trigger === 'merge_conflict_semantic'`, `conflict_hunks` must be a non-empty
  array (mirrors the existing `sprint_contract_status !== 'N/A'` → `ac_results` required pattern
  in the same file).
  — **AC**: `bun test scripts/validate-worker-json.test.ts` passes with the new fixtures wired in
  T8.

- [ ] **T7 — Add a `merge_conflict_semantic` branch to `orchestrator-dispatch.md` § Escalation
  dispatch**: before the existing generic `investigator sub_mode: investigate` routing, check
  `escalation_trigger === 'merge_conflict_semantic'` — route instead to the HITL Blocker Gate
  (`orchestrator.md` § HITL): `queue.json` mutation sets `status: blocked`,
  `notes: "merge-conflict-semantic:<files>"` (derived from the returned `conflict_hunks[]`
  `file` values, comma-joined), never spawn `investigator` for this trigger value. Add one bullet
  to `orchestrator.md` § Human-in-the-Loop (HITL) & Blocker Gating documenting this as a new
  blocker class, parallel to the existing "Blocker Gates"/"Ruling Re-Check Gate" bullets, citing
  ruling **R-003**'s executive-summary obligation for how the coordinator must present it
  (file/lines/excerpt per hunk, not a bare issue number).
  — **AC**: `grep -n "merge_conflict_semantic" src/references/orchestrator-dispatch.md
  src/agents/orchestrator.md` returns ≥1 match in each file; the escalation dispatch's existing
  `investigator` routing text is unchanged for the two pre-existing trigger values (diff shows
  only an added branch, no modified line for `failed_attempts`/`touch_paths_overrun` handling).

- [ ] **T8 — Add fixtures + wire test cases**: `fixtures/worker-json/implementer-blocked-merge-conflict.json`
  (valid: `status: blocked`, `escalation_trigger: merge_conflict_semantic`, non-empty
  `conflict_hunks[]`) and `fixtures/worker-json/implementer-blocked-merge-conflict-missing-hunks.json`
  (invalid: same `escalation_trigger`, `conflict_hunks` absent) — mirroring the existing
  `implementer-blocked-escalation-trigger.json` / `implementer-blocked-bad-escalation-trigger.json`
  good/bad pair. Add two `test(...)` cases to `scripts/validate-worker-json.test.ts` immediately
  after the existing `escalation_trigger` test block (line ~250-256), following the exact
  `expectValid`/`expectInvalid` pattern already used there.
  — **AC**: `bun test scripts/validate-worker-json.test.ts` — both new tests pass; full file's
  existing 19+ implementer fixture tests still pass unmodified (zero regressions, `V-TEST-09`).

- [ ] **T9 — Add `merge-conflict-semantic:<files>` handling to `src/agents/coordinator.md` §
  Chat Feedback Intake Protocol step 2 ("Resolving Blockers")**: extend the existing notes-token
  list (currently `awaiting-user-clarification`, `awaiting-plan-approval`,
  `awaiting-design-approval`, `awaiting-ruling-recheck`, `merge-order cycle with #N`) with the
  new token; add a bullet mirroring the existing `awaiting-ruling-recheck` bullet's shape:
  present each conflicting hunk's `file`, `lines`, `excerpt` (the executive summary — per ruling
  R-003, state *why* it's blocked: "semantic conflict, not mechanically resolvable" — not just
  the issue number), ask via `AskQuestion` how the user wants to resolve or whether to defer to
  manual push, then hand the resolution back to the orchestrator to clear `status`/`notes`
  (coordinator never writes `queue.json` directly — unchanged single-writer invariant).
  — **AC**: `grep -n "merge-conflict-semantic" src/agents/coordinator.md` returns ≥2 matches
  (notes-token list + new bullet).

- [ ] **T10 — Add new `notes` token example to `src/references/queue-dag.md` Field rules**
  (the `notes` row, currently listing `awaiting-user-clarification`, `awaiting-plan-approval`,
  `awaiting-design-approval`, `awaiting-ruling-recheck`) — append
  `merge-conflict-semantic:<file1>,<file2>`.
  — **AC**: `grep -n "merge-conflict-semantic" src/references/queue-dag.md` returns exactly 1
  match on the `notes` field-rules row.

- [ ] **T11 — Add `merge-conflict-protocol.md` to the consumer list in
  `src/references/orchestrator-runtime.md` § Error Classification's opening sentence** ("this
  section is the single source... `recovery-protocol.md` and `worker-schemas.md`
  cross-reference it") — append `merge-conflict-protocol.md`.
  — **AC**: `grep -n "merge-conflict-protocol.md" src/references/orchestrator-runtime.md` returns
  exactly 1 match.

- [ ] **T12 — Build + verify**: run `bun run build` (regenerate all dist trees per
  `scripts/lib/build/targets.ts`) then `bun run verify`.
  — **AC**: both commands exit 0; `git status --porcelain` shows only the expected dist-tree
  diffs plus the 15 source files above (no unexpected file touched outside Touch-Paths,
  `V-SCOPE-02`).

- [ ] **T13 — Full regression run**: `bun test`.
  — **AC**: full suite green; pass count quoted verbatim in completion evidence; no reduction in
  passing test count vs T0's baseline (`V-TEST-09`).

## Sprint Contract

| Task | AC (verbatim from above) |
|---|---|
| T0 | Baseline suite run, pass/fail counts quoted |
| T1 | New file exists with all 10 required headings, no duplicated algorithm text |
| T2 | Steps 1-5 unchanged, all 6 external step-number citations still valid |
| T3 | Exactly one `## Conflict Resolution Gate` heading, cites the protocol doc |
| T4 | `escalation_trigger` + `conflict_hunks` both documented with field-shape tables |
| T5 | `merge_conflict_semantic` present exactly once in `ESCALATION_TRIGGERS` |
| T6 | Conditional-required validation wired, verified by T8's tests |
| T7 | New dispatch branch added, existing two triggers' handling byte-unchanged |
| T8 | 2 new tests pass, 19+ existing implementer fixture tests unmodified/passing |
| T9 | Coordinator notes-token list + new AskQuestion bullet present |
| T10 | `queue-dag.md` notes row updated, exactly once |
| T11 | `orchestrator-runtime.md` consumer list updated, exactly once |
| T12 | Clean build + verify, no out-of-scope file touched |
| T13 | Full suite green, no regression vs baseline |

Definition of done for any task without a narrower AC above: all tests and linters pass.

## Is this one reviewable PR?

**Yes.** All 15 touch-path files are tightly coupled around a single coherent feature (the
rebase-before-merge protocol); splitting would leave dangling references (e.g. `phase-loop.md`
pointing at a not-yet-existing `merge-conflict-protocol.md`, or a validator accepting a field no
schema doc describes). This is comparable in shape and size to other single-PR structural
additions already shipped in this repo (e.g. ADR-021 durable artifact staging touched a similar
file count). No split required.

---

## Appendix — Full content for `src/references/merge-conflict-protocol.md` (Task T1)

```markdown
# Rebase & Conflict Preflight — Classification, Resolution, Escalation

Owns the entire merge-conflict handling algorithm (issue #450): whether a PR's conflict against
`main` can be resolved autonomously, and if so, how. No merge-eligibility logic lives here —
`merge-gate.md` owns `mergeEligible()`; this doc runs strictly *after* that gate passes and
*before* `phase-loop.md` § Merge protocol step 1. `phase-loop.md`, `implementer.md`, and
`orchestrator.md` consult this doc by pointer; none of them restates the classification rule or
the resolution procedures inline.

## Trigger — Step 0.5

Runs once `merge-gate.md` § 1 `mergeEligible(issue)` returns `true` (`phase-loop.md` § Merge
protocol step 0) and before step 1's `headRefOid` check, for `merge_mode: immediate` and
`gated-batch` (within § 4's per-issue sequential loop). **Bypassed entirely** under
`merge_mode: leave-open` — same bypass `merge-gate.md`'s existing leave-open note already applies
to steps 0-5; a human merges these manually and can rebase manually too.

`gh pr view <n> --json mergeStateStatus,mergeable`. `mergeable == "MERGEABLE"` (or an unfamiliar
`mergeStateStatus` — see the plan's Execution Strategy note on `gh` version drift) → proceed to
step 1 unchanged, zero extra cost. `mergeable == "CONFLICTING"` → run the protocol below.

## Classification rule (explicit — the threshold is stated, not left to worker judgment)

A conflict hunk is **mechanical** iff it matches one of:

1. **Generated build-output tree.** The conflicting path is one the project's own committed
   build/codegen step regenerates deterministically from source (this repo:
   `scripts/lib/build/targets.ts`'s SSOT list — `.cursor/`, `.claude/`, `skills/`, `codex-*`,
   `.agents/build/`, `plugins/`). Resolution is **self-verifying**: discard both sides' conflict
   markers, run the project's build command, and require it to exit `0` and be idempotent
   (running it a second time produces a byte-identical tree) before trusting the regenerated
   file — never trust the path alone.
2. **Recognized lockfile** (`bun.lockb`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, or
   the project's equivalent). Resolution: discard both sides, regenerate via the project's
   install command.
3. **Pure two-sided insertion.** Both `<<<<<<<`/`>>>>>>>` sides *add* content at the same anchor
   point and neither side deletes or modifies a line the other side also touches (e.g.
   changelog/list appends). Resolution: keep both insertions, ours-then-theirs order, remove
   conflict markers.
4. **Import-block reordering** with no changed import targets — only ordering/whitespace differs
   within an import/require block. Resolution: keep the union of imports, run the project's
   format/lint autofix command to normalize order.

Every other hunk is **semantic** — including, explicitly, any conflict where both sides changed
the *same* numeric/derived literal (counter, threshold, version pin) to different values. This
repo deliberately does **not** attempt automatic delta computation for that pattern (see the
plan's Decision Record) — always block.

A file can carry a mix: resolve every mechanical hunk in it first (`git add` once the file has no
remaining conflict markers); if any hunk in the file is semantic, the file — and therefore the
whole rebase attempt — cannot be `git add`ed clean. Capture the semantic hunks' content (`file`,
line range, verbatim conflict-marker excerpt) before aborting.

## Attempt strategy — cap 2 (reuses `orchestrator-runtime.md` § Error Classification's existing
2-retry-then-reclassify convention; no new configurable threshold)

- **Attempt 1**: if `queue.json`'s `merge_after`/`depends_on` shows an issue that (a) this issue
  depends on and (b) merged *after* this issue's worktree branch point — the stacked-branch
  signal is already known — go straight to the cherry-pick strategy below. Otherwise, attempt a
  plain `git fetch origin main && git rebase origin/main`.
- If Attempt 1 conflicts: classify every hunk per the rule above; resolve every mechanical hunk.
  If all hunks in every file resolve mechanically, `git rebase --continue` and finish (this
  attempt succeeded — do not consume Attempt 2).
- If any hunk is semantic **and** the stacked-branch signal was not already known at Attempt 1
  (i.e. this looks like it might be the squash-base symptom rather than a genuine semantic
  conflict — git shows the same file/lines conflicting that a squashed predecessor also touched):
  `git rebase --abort`, then **Attempt 2**: identify this branch's own unique commits
  (`git log <original-branch-tip>...<pre-rebase-merge-base>` or the equivalent walk back to the
  worktree's original branch point) and `git cherry-pick` only those onto a fresh checkout of
  `origin/main`. Re-classify any resulting conflicts the same way.
- If Attempt 2 also leaves a semantic hunk, or Attempt 1's semantic hunk was not
  stacked-branch-shaped (a genuine content conflict): stop. Do not attempt a third strategy.

## Post-resolution discipline (mandatory even when no conflict occurred)

Per PR #510's evidence: after **any** successful rebase or cherry-pick — conflict-free or
resolved — always run the project's build command once and commit the result if it changed,
before the Quality gate (lint+test) and push. Stale committed build output relative to freshly
rebased source is a latent conflict for the *next* PR, not a fixed one.

## Worker delegation (5-Field Delegation Contract)

1. **Objective**: rebase/cherry-pick issue #N's branch onto current `origin/main`, resolving
   mechanical conflicts per the rule above; escalate on any semantic hunk.
2. **Output format**: `worker-schemas.md` implementer contract — `status: complete` (rebase
   succeeded, pushed) or `status: blocked, escalation_trigger: merge_conflict_semantic,
   conflict_hunks: [...]`.
3. **Scope boundaries**: git/build/lint/test commands only in the existing `wt-<issue>` worktree
   (recreate via the same `git worktree add ... origin/main` command as `phase-implement.md`'s
   checklist if it was pruned) — no edits outside conflict resolution and the mandatory rebuild.
4. **Tool guidance**: `git fetch`, `git rebase`/`git cherry-pick`, the project's build/lint/test
   commands, `git push --force-with-lease`.
5. **Stop condition**: branch pushed and green (complete), or a captured, non-empty
   `conflict_hunks[]` returned (blocked) — never a silent partial state.

Full gate spec: `implementer.md` § Conflict Resolution Gate.

## Ledger recording

One `V-MERGE-03` (NOTE) row per mechanically-resolved hunk, appended `status: resolved`
immediately (audit trail, not a defect — mirrors how `V-MERGE-01`/`V-MERGE-02` record drift for
audit, not remediation). `file`/`line` identify the hunk; `summary` names which of the 4
mechanical classes matched.

## Blocker surfacing (semantic conflicts)

`git rebase --abort` (or `cherry-pick --abort`) — leave the worktree/branch exactly as it was
before this preflight ran. `queue.json`: `status: blocked`,
`notes: "merge-conflict-semantic:<file1>,<file2>,..."`. The captured `conflict_hunks[]` (file,
lines, excerpt) travels in the worker's return to the orchestrator, which hands it to
`coordinator.md`'s HITL handling — per ruling **R-003**, the owner sees the actual conflicting
content, not just an issue number.

## Edge cases

| Scenario | Resolution |
|---|---|
| `mergeable` is an unfamiliar value on an older/newer `gh` | Treat only `CONFLICTING` as the trigger; anything else proceeds to step 1 unchanged (conservative default) |
| Every hunk in a conflicting PR is mechanical | Resolved in Attempt 1, `V-MERGE-03` rows logged, merge protocol proceeds at step 1 with the new HEAD |
| Mixed mechanical + semantic hunks in one file | Mechanical hunks resolved and staged; the file still can't be `git add`ed clean because of the semantic hunk, so the whole attempt aborts (no partial merge state left behind) |
| Stacked branch (`merge_after` predecessor merged after this branch's point), plain rebase would conflict | Attempt 1 goes straight to cherry-pick (signal already known) — never wastes an attempt on a rebase known to fail this way |
| Non-stacked branch, but rebase conflicts turn out to be squash-base shaped anyway | Attempt 1 (plain rebase) fails, Attempt 2 (cherry-pick) recovers |
| Both attempts exhausted, semantic hunk remains | `status: blocked`, hunks surfaced, no third attempt |
| `merge_mode: leave-open` | Preflight never runs — human merges and rebases manually |

## Consulted by

- `phase-loop.md` § Merge protocol, Step 0.5 (between step 0 and step 1).
- `implementer.md` § Conflict Resolution Gate — the worker-side procedure.
- `orchestrator.md` § Human-in-the-Loop (HITL) & Blocker Gating — the semantic-conflict blocker
  class.
- `orchestrator-dispatch.md` § Escalation dispatch — the `merge_conflict_semantic` branch (routes
  to HITL, never to `investigator`).

None of these four files duplicate the algorithm above inline — they cite this doc by pointer.
```
