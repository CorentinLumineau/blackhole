---
issue: 483
plan_base_commit: e0da30d
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
---

# Plan - Issue #483 — Decision gates ship a label, not a decision

## Objective

Every user-facing `AskQuestion` gate in the campaign must be preceded by an executive summary
(what the subject is in substance, why the gate fired, the evidence, and the per-option
consequence including the strongest case for the option not recommended) instead of a bare
issue-number-plus-confidence-score label. This implements owner ruling **R-003**
(`documentation/reference/product-principles.md`, `rulings_revision: 4`) by making
`clarify-gates.md` the single-source-of-truth **Gate Content Contract**, propagating it into
every reference/agent file that raises one of the seven named gate classes (clarify, split
sign-off, plan approval, design approval, UI interpretation, merge escalation, review-iteration
escalation), and adding a build-time structural check so the contract cannot silently decay back
into a bare label. Gate **content** only — which conditions fire a gate is unchanged
(issue #483 body, § Note on scope).

**Routing note**: issue #483 has no `route` object in `queue.json` yet (not ingested this wave) —
Step 3's Threat-escalation and UI-Interpretation-Gate content-fallback checks were run directly
against the Touch-Paths below: no auth/authz, no user-data read/write, no new/modified endpoint,
no UI/frontend surface. Both gates are inert; no `## Threat Model` or `## UI Interpretation Gate`
section follows (conditional-omission, matching this track's own discipline for untriggered
sections).

**Pareto gating**: Gain **9** (P0, directly closes an active owner ruling; every unattended gate
in the campaign currently degrades to a rubber stamp without it) × Effort **6** (11 touch-path
files, but each edit is small and additive — one coherent concern, no new subsystem) →
Priority = 9 × (11 − 6) = **45** ≥ 30. Proceeds.

**Split assessment (`issue-splitting.md`)**: recommend **one PR**. 11 files is above the trigger
line's headline count, but `issue-splitting.md`'s actual triggers are about *domain* count and
review-pass variety ("size:m but spans 3+ top-level domains", "review would need domain +
security + math passes on unrelated files") — this plan is one domain throughout (propagating a
single content contract into every file that already names `clarify-gates.md` or raises an
`AskQuestion`), reviewable in one pass with the contract text itself as the check against every
other edit. The one file with different review character is Task 10
(`scripts/checks/playbook.check.ts` + its test) — genuine TypeScript with its own TDD cycle
rather than a prose edit. If review load proves too high in practice, Task 10 is the clean,
independently-valuable split point (it has no forward dependency from Tasks 1-9 needing it to
merge first) — flagged here as the fallback, not taken as the plan.

## Touch-Paths

- `src/references/clarify-gates.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/epic-orchestration.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/issue-splitting.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/confidence-gates.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/phase-plan.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/merge-gate.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/phase-review.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/agents/coordinator.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/agents/planner.md` — plus all generated dist trees per `scripts/lib/build/targets.ts`
- `scripts/checks/playbook.check.ts`
- `scripts/verify.playbook.test.ts`

**Explicitly excluded** (locked this wave by concurrent workers): `src/references/blackhole-vcodes.md`
(#509 owns V-code severity changes) and `scripts/lib/build/facts.ts` (#508 holds an exclusive
lock). See § Deferred: campaign-severity V-code (AC 6b) below for why this plan does not need
either file to satisfy its acceptance criteria.

## Documentation Impact

`docs_governance.enabled: true`. None of this plan's Touch-Paths are under `documentation/` —
they are blackhole's own `src/` agent/reference source and a `scripts/checks/` build-verification
file. No companion doc (`ARCHITECTURE.md`, `DESIGN.md`, `documentation/decisions/INDEX.md`) is
affected — **None — prose/behavior-contract change confined to campaign source, not project
documentation**.

## Critical Files

- `src/references/clarify-gates.md` — becomes the SSOT for gate content; every other Touch-Path
  file cross-references it rather than restating it (`V-DRY-01`). A mistake here propagates to
  every gate class.
- `scripts/checks/playbook.check.ts` — feeds `bun run scripts/verify.ts`, the build's own
  self-consistency gate; a bug in the new check function can false-positive-fail (or silently
  no-op) the whole verify run.

## Codebase Conventions

| Touchpoint | Convention | Citation |
|---|---|---|
| Cross-referencing a shared contract instead of restating it | Files "conform to `clarify-gates.md` § X" via a one-line prose pointer; the full spec lives in exactly one place (`V-DRY-01`) | `src/references/epic-orchestration.md:51` ("Conforms to `clarify-gates.md` § AskQuestion payload contract") |
| Build-verification check shape | Every `scripts/checks/*.check.ts` function returns `{ id: 'V-XXX-01', ok, detail? }`; files export `runChecks(): CheckResult[]`, glob-discovered by `scripts/verify.ts` — no registration step | `scripts/checks/playbook.check.ts:200-206`, `scripts/checks/content-gates.check.ts:113` |
| Build-check namespace is distinct from the campaign severity table | Ids like `V-PHASE-01`, `V-VCODE-01`, `V-SKILL-01`, `V-HARNESS-01` (all in `playbook.check.ts`) are **not** rows in `src/references/blackhole-vcodes.md` — that table is the campaign's runtime reviewer-finding severity list; `scripts/checks/*` ids are a separate build-time self-consistency namespace with their own ids, never crossing into the campaign table | `scripts/checks/playbook.check.ts` (no `V-PHASE-01`/`V-VCODE-01`/etc. row exists in `blackhole-vcodes.md`) |
| New check function in an existing check file vs. a new `.check.ts` file | Adding a function to an existing file's `runChecks()` array needs no `facts.ts` edit; adding a **new file** requires bumping `EXPECTED_CHECK_COUNT` (glob-discovered file count) | `scripts/lib/build/facts.ts:117`, `scripts/verify.ts:34-38` |
| Cross-file structural check pattern (existing precedent for "does file A's declared thing get referenced in file B") | `validateVcodeReferences` reads codes from `blackhole-vcodes.md` and checks each is referenced somewhere in the `src/` corpus | `scripts/checks/playbook.check.ts:60-73` |
| Test pattern for `playbook.check.ts` functions | One `describe` block per exported function, both a passing and a regression/failing fixture, imported directly from the check file | `scripts/verify.playbook.test.ts:1-30` |

## Database/API Schema Changes

N/A — no database, public API, or config-key changes. This plan adds prose content requirements
and one new build-time check id; no runtime schema.

## Dependency Blast-Radius

N/A — no function signature, JSON contract field, or config key changes shape. `AskQuestion` the
tool call is unchanged; only the prose specification of what content precedes it is extended.
Below the 3-affected-consumer trigger for a `## Dependency Blast-Radius` section (`V-SCOPE-03`).

## Execution Strategy & Stop Conditions

One `implementer` worker, one worktree (`wt-483`), sequential tasks — this campaign's roster has
a single code-writing worker (`AGENTS.md` fleet stays at 8: `implementer` is the only agent with
Write/Edit), so there is no per-task fan-out to plan (unlike mercure's multi-agent-per-task
model). Order: Task 1 (SSOT) first — Tasks 2–9 all cross-reference the section Task 1 creates, so
they must land after it exists, though they touch disjoint files and carry no ordering
constraint relative to each other. Task 10 (structural check) last — it asserts the presence of
what Tasks 1–9 wrote, so writing it first would have nothing correct to test against.

**Stop conditions**:

1. If editing `clarify-gates.md`'s new section pushes any section or the whole file over its
   `CONTENT_GATE_BUDGETS` ceiling (`scripts/checks/content-gates.check.ts`, budgets declared in
   `facts.ts` — read-only lookup, no edit needed to check against it), stop and extract the
   overflow into a linked sub-file rather than inlining further — do not silently let
   `V-CONTENTGATE-01` start failing.
2. If Task 10's static keyword/heading detection produces a false positive against a gate-owning
   file that legitimately expresses the same requirement in different words, do not loosen the
   check's match condition ad hoc — either adjust the owning file's wording to the shared
   terminology Task 1 established, or add a one-line justification comment in the check naming
   the specific exemption (`V-KISS-02`: no clever/fragile matching logic).
3. Do not touch `src/references/blackhole-vcodes.md` or `scripts/lib/build/facts.ts` under any
   circumstance this wave — both are exclusively locked by concurrent workers #509 and #508. If a
   task appears to require either file, stop and re-read § Deferred below instead of editing.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `with-test-lock bun test scripts/verify.playbook.test.ts`
  before any edit, to establish the pre-change pass/fail baseline for the file Task 10 extends.
  — **AC**: baseline suite run, pass/fail counts quoted in the completion evidence.

- [ ] **Task 1 — Gate Content Contract SSOT**: In `src/references/clarify-gates.md`, replace/extend
  the existing `## AskQuestion payload contract` section (lines 29-53) with a `## Gate Content
  Contract (R-003)` section containing: (a) an explicit failure-mode sentence naming that an
  issue number, a V-code, and a confidence score are labels for context the owner does not have
  loaded, never a substitute for it (AC 2 of #483); (b) the four required Executive Summary
  elements — **What** (subject in substance, not by identifier), **Why** (what triggered the
  gate), **Evidence** (`file:line` or named mechanism), **Per-option consequence** (including the
  strongest case for the option not recommended, composing with — not duplicating — the existing
  Design Challenge Protocol posture); (c) a confidence-gate addendum stating that a
  confidence-gate-triggered question must disclose the flag was resolved by a **threshold rule**,
  not a considered judgment (AC 3 of #483); (d) an explicit list of the seven gate classes this
  contract binds — clarify, split sign-off, plan approval, design approval, UI interpretation,
  merge escalation, review-iteration escalation — each naming its owning file (AC 5 of #483).
  Keep the existing 3-element table (Decision/Evidence/Options) as the payload-shape mechanics;
  the new section is the content-completeness requirement layered on top of it, not a
  replacement of the mechanics.
  — **AC**: `src/references/clarify-gates.md` contains a `## Gate Content Contract (R-003)`
  heading; grepping the section for the four element names (What/Why/Evidence/`per-option`) and
  the phrase `threshold rule` each returns at least one match; all seven gate-class names appear
  in the section.

- [ ] **Task 2 — epic-orchestration.md §3 PO gate template**: Upgrade the `AskQuestion:` template
  block (lines 54-65) from its current bare Decision/Evidence/Options shape to the full contract:
  add a **Why this gate fired** line, and rewrite the "Request changes" option to carry its
  strongest case rather than a bare label.
  — **AC**: the `AskQuestion:` block in `epic-orchestration.md` §3 contains a why-fired line and
  each option line is followed by a consequence clause (not just a verb phrase).

- [ ] **Task 3 — issue-splitting.md split-confirmation content**: In the "Small issue that grows"
  step 2 (`AskQuestion — user confirms split vs continue single PR`, line 58) and the "Do not
  split" row citing `AskQuestion` (line 22), add a one-line cross-reference to
  `clarify-gates.md § Gate Content Contract (R-003)` and name what Evidence a split-confirmation
  question must carry (the specific trigger row from § Split triggers that fired, plus the
  estimated PR size/domain count).
  — **AC**: both cited lines in `issue-splitting.md` reference the Gate Content Contract by name.

- [ ] **Task 4 — confidence-gates.md threshold-rule disclosure**: In `## Async Two-Band Mapping`
  (lines 57-69), extend the `composite < threshold` bullet to state explicitly that the resulting
  `AskQuestion` (or `[NEEDS CLARIFICATION]` marker) must disclose the composite score, the
  threshold, and that this is a threshold-rule flip rather than a computed judgment — citing
  `clarify-gates.md § Gate Content Contract (R-003)` rather than restating its prose.
  — **AC**: the `composite < threshold` bullet in `confidence-gates.md` contains the phrase
  `threshold rule` and a cross-reference to the Gate Content Contract.

- [ ] **Task 5 — phase-plan.md plan-approval cross-references**: In `## Plan approval gate`
  (lines 39-57), add a cross-reference to `clarify-gates.md § Gate Content Contract (R-003)`
  governing every row that fires an `AskQuestion` (all rows except the "Design track, autonomy
  gate ready" no-ask row).
  — **AC**: `phase-plan.md`'s `## Plan approval gate` section contains a reference to the Gate
  Content Contract.

- [ ] **Task 6 — merge-gate.md merge-escalation content**: In § 2's cycle-detection step 3 (lines
  159-161), name the required Evidence (the cycle's issue numbers and their `merge_after`/
  `depends_on` edges — already partly present in `coordinator.md:218`, cross-reference it) and
  the Why (a merge-order cycle cannot resolve itself; picking an edge to break is the owner's
  call), citing the Gate Content Contract.
  — **AC**: `merge-gate.md` §2 step 3 names the cycle edges as required Evidence and cites the
  Gate Content Contract.

- [ ] **Task 7 — phase-review.md review-iteration-escalation template**: Expand the one-line
  `review_iteration >= 4 → escalate to coordinator (AskQuestion)` (line 20) into a short template
  pointer: What (the PR/issue and its current BLOCK finding), Why (4 failed review iterations),
  Evidence (the finding ids still open, from the ledger), Options (continue iterating / accept
  and defer / manual fix), citing the Gate Content Contract.
  — **AC**: `phase-review.md` line 20's escalation entry expands to name all four contract
  elements or points to a template that does.

- [ ] **Task 8 — coordinator.md blocker-presentation cross-references**: In "Resolving Blockers"
  (lines 216-219), add a cross-reference to the Gate Content Contract for the ambiguous-response
  `AskQuestion` (line 217) and the merge-order-cycle presentation (line 218).
  — **AC**: `coordinator.md` lines 217-219 cite the Gate Content Contract.

- [ ] **Task 9 — planner.md Design Track Gate + UI Interpretation Gate codification**: Make the
  R-003 executive-summary shape a required element rather than an ad hoc author choice. In
  Design Track subsection 8 (`## 8. Gate`, line 273), add: before/alongside the existing
  `status: blocked`/`status: ready` return, the design note MUST include a
  `### What the owner needs to decide (R-003 executive summary)` block satisfying
  `clarify-gates.md § Gate Content Contract`'s four elements — codifying the shape
  `.blackhole/plans/issue-496-design.md` § 8 already used voluntarily. In the two UI
  Interpretation Gate bullets (Quick Track ~line 99, Standard Track ~line 151), add a one-line
  cross-reference to the same contract for the mockup + Owner said/I interpreted/Open
  ambiguities block's Why/Evidence framing.
  — **AC**: `planner.md`'s `## 8. Gate` (or its numbered-heading equivalent) names the required
  `### What the owner needs to decide (R-003 executive summary)` block; both UI Interpretation
  Gate bullets cross-reference the Gate Content Contract.

- [ ] **Write Failing Test — Task 10**: Add `describe('checkGateContentContract (V-GATECONTENT-01
  — #483)')` to `scripts/verify.playbook.test.ts` with (a) a passing fixture — synthetic content
  containing the required `## Gate Content Contract (R-003)` heading plus a gate-owning file that
  references it — and (b) a regression fixture — the same shape with the cross-reference removed
  — asserting the check returns `ok: false` with a `detail` naming the specific file missing the
  reference. Import `checkGateContentContract` from `./checks/playbook.check.ts` (does not exist
  yet — test fails on import/missing-export).
  — **AC**: `bun test scripts/verify.playbook.test.ts` fails for the expected reason (missing
  export) before Task 10's implementation lands.

- [ ] **Task 10 — Implement `checkGateContentContract`**: Add a new exported function
  `checkGateContentContract` to `scripts/checks/playbook.check.ts`, returning
  `{ id: 'V-GATECONTENT-01', ok, detail? }` (build-check namespace — distinct from
  `blackhole-vcodes.md`'s campaign table, per § Codebase Conventions above). Verify: (a)
  `src/references/clarify-gates.md` contains the `## Gate Content Contract (R-003)` heading; (b)
  each of `epic-orchestration.md`, `issue-splitting.md`, `confidence-gates.md`, `phase-plan.md`,
  `merge-gate.md`, `phase-review.md`, `coordinator.md`, `planner.md` contains a reference to
  `Gate Content Contract`. Add `checkGateContentContract()` to `runChecks()`'s returned array
  (line ~200-206).
  — **AC**: the Write-Failing-Test task's tests now pass; `bun test scripts/verify.playbook.test.ts`
  is fully green; `bun run scripts/verify.ts` runs `V-GATECONTENT-01` and reports `ok: true`
  against the post-Task-1-9 tree (the informational `expected N checks, ran N+1` console warning
  from `EXPECTED_CHECK_COUNT` staleness is expected and accepted — see § Deferred below — never a
  failing exit code).

- [ ] **Verify Integrity**: Run `with-test-lock bun test` (full suite) and `with-test-lock bun run
  scripts/verify.ts`. — **AC**: full suite green, `verify.ts` reports 0 failing checks (the
  `EXPECTED_CHECK_COUNT` mismatch warning is the sole accepted non-zero-exit-code output), both
  quoted in the completion evidence.

## Sprint Contract

| # | Task | AC |
|---|---|---|
| 1 | Gate Content Contract SSOT (`clarify-gates.md`) | `## Gate Content Contract (R-003)` heading present; failure-mode, four elements, threshold-rule addendum, seven gate classes all present |
| 2 | `epic-orchestration.md` §3 template | Why-fired line + strongest-case consequence per option |
| 3 | `issue-splitting.md` split content | Both cited lines reference the Gate Content Contract |
| 4 | `confidence-gates.md` threshold disclosure | `composite < threshold` bullet contains "threshold rule" + cross-reference |
| 5 | `phase-plan.md` plan-approval cross-ref | `## Plan approval gate` references the contract |
| 6 | `merge-gate.md` merge-escalation content | §2 step 3 names cycle edges as Evidence + cites contract |
| 7 | `phase-review.md` review-iteration template | Line 20 expands to name all four elements or points to one that does |
| 8 | `coordinator.md` blocker-presentation cross-ref | Lines 217-219 cite the contract |
| 9 | `planner.md` Design/UI gate codification | `## 8. Gate` names the required R-003 block; both UI gate bullets cross-reference the contract |
| 10 | `checkGateContentContract` (build check) | New/regression tests pass; `verify.ts` reports `V-GATECONTENT-01: ok: true` |

All tasks additionally require: full test suite green, `bun run scripts/verify.ts` clean (modulo
the documented `EXPECTED_CHECK_COUNT` informational warning), no file outside Touch-Paths
modified.

## Deferred: campaign-severity V-code (AC 6b)

Issue #483's AC 6 reads: *"A structural check **or** reviewer audit catches a gate presented
without its summary."* Task 10 above satisfies the **structural-check** half — a build-time
check that the contract exists and every gate-owning file's *specification* still points at it,
catching prose decay at the source. It deliberately does **not** attempt the **reviewer-audit**
half (a `reviewer.md` PR-diff audit flagging a live `AskQuestion` gate that was actually posed
without its summary), because that half needs a new campaign-severity V-code (e.g.
`V-GATE-01`) registered as a row in `src/references/blackhole-vcodes.md`, with its
`VCODE_TABLE_ROW_COUNT` bump in `scripts/lib/build/facts.ts` — both files are under an exclusive
lock this wave (#509 and #508 respectively). Both AC options are legitimate per the issue's own
"or"; Task 10 alone discharges AC 6 for this PR. Recommend filing a follow-up issue once #508/#509
land — "Add `V-GATE-01` + `reviewer.md` § Gate Content Contract Audit (depends on #483)" — so the
live-diff enforcement leg is not silently dropped (`blackhole-protocol.md` § Never drop findings).
