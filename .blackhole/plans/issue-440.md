---
issue: #440
plan_base_commit: ca7ad1e
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #440

## Objective

Make `merge_mode` a deliberately-chosen posture, never a silently-inherited one. Remove the
`"immediate"` default from the committed config template and every place that describes it as
"(default)"; make an absent/invalid `merge_mode` a bootstrap-blocking condition in the Campaign
launch configuration gate; record the decision as a durable owner ruling (R-002) in
`documentation/reference/product-principles.md`, including the compensating-controls record AC
item 3 requires now that `immediate` is confirmed as this campaign's retained, explicitly-chosen
posture.

**Documentation Impact section omitted deliberately**: this repo's live `.blackhole/config.json`
has no `docs_governance` block. Per `config-template.md`'s contract note, an absent block is a
no-op identical to `docs_governance.enabled: false` — the Documentation Impact bullet is
config-gated off, so its heading is correctly omitted here rather than populated (`planner.md`
§ Standard Track). This does not affect the `documentation/reference/product-principles.md`
Touch-Path below, which is a direct plan output, not a docs_governance-routed audit artifact.

**Threat Model section omitted**: no `route` object exists on this issue's `queue.json` entry, so
the fallback content-scan applies (`planner.md` § Standard Track Threat Model bullet). None of
the Touch-Paths below touch auth, credentials, sessions, tokens, an injection surface, or a
network boundary — this is a merge-automation *policy* switch (which enum value gates
`gh pr merge --squash`), not a mechanism change to how merges execute or how secrets/requests are
handled. The topic is adjacent to CI/CD supply-chain governance, but the section's trigger
conditions do not fire; the compensating-controls sub-section inside the new R-002 ruling
(Task 7) covers the substance instead.

## Touch-Paths

Two groups: (A) build sources under `src/**`, which compile to every platform target per
`scripts/lib/build/targets.ts` — declare the source path plus the generated-dist-tree phrase,
per `V-INT-02`/`V-DRY-01` (do not hand-enumerate `.cursor/`, `.claude/`, `skills/`, `codex-*`,
`.agents/build/`, `plugins/`); (B) plain repo files outside the build pipeline.

**(A) Build sources — plus all generated dist trees per `scripts/lib/build/targets.ts`:**
- `src/references/config-template.md`
- `src/agents/coordinator.md`
- `src/references/phase-loop.md`
- `src/references/merge-gate.md`

**(B) Not build sources — edit directly, no dist-tree propagation:**
- `scripts/lib/campaign-status/dashboard.ts`
- `scripts/campaign-status.test.ts`
- `documentation/reference/product-principles.md`

**Divergence from `queue.json`'s pre-populated `touch_paths`** (which listed only
`config-template.md`, `product-principles.md`, `coordinator.md`): investigation surfaced two
justified additions the spawn prompt's own reserved-file check does not forbid:

1. `phase-loop.md` and `merge-gate.md` each carry a prose `"immediate" (default)` /
   `(default "immediate"...)` claim that becomes factually stale the moment `config-template.md`
   stops shipping a default — leaving them unedited creates an internal contradiction (`V-DOC-05`)
   between the schema doc and the two files describing its runtime consumption.
2. `scripts/lib/campaign-status/dashboard.ts`'s `renderConfigSummary()` has a **code-level**
   `config.merge_mode ?? 'immediate'` fallback (line 157) — the actual mechanism that would keep
   silently reporting (and, transitively, keep the routine-resume confirmation gate silently
   trusting) `"immediate"` for an absent key even after the template and the coordinator gate are
   fixed. Its test (`scripts/campaign-status.test.ts`) asserts the current fallback text and must
   move in the same PR (TDD: this is the one touch-path that is actually behavior, not prose).

None of `blackhole-vcodes.md`, `worker-schemas.md`, `orchestrator-runtime.md`,
`scripts/lib/build/facts.ts`, `scripts/lib/build/trees.ts`, or `templates/hooks/**` are touched —
no new V-code is minted (see § Codebase Conventions and § Execution Strategy for the
considered-and-rejected note).

## Critical Files

- `src/agents/coordinator.md` — owns the **sole** trigger-condition list deciding when the
  merge-mode choice is (re)confirmed. A defect in the new condition 4 either reopens exactly the
  silent-inheritance hole issue #440 reports (condition too narrow) or forces the full 6-step
  form on every routine resume (condition too broad, breaks the routine-resume UX). Also gates
  `V-CONFGATE-01` (`scripts/checks/config-gate.check.ts`) — four required literal substrings must
  survive the edit untouched.
- `scripts/lib/campaign-status/dashboard.ts` — renders the "ground truth" config view both the
  user (`bun run status`) and the routine-resume confirmation gate (`renderConfigSummary`) rely
  on. A wrong fallback here silently reintroduces the bug this plan fixes, one layer down from
  the prose.

## Codebase Conventions

| Convention | Existing pattern | Applied here |
|---|---|---|
| Per-field "contract note" paragraph | `docs_governance`/`kaizen`/`incident_mode` each get a `**`X` contract note**: ...` paragraph directly under the field table in `config-template.md` | New `**`merge_mode` contract note**` added in the same position/style (Task 3) |
| Bootstrap gate numbered trigger-condition list | 3 existing numbered, bold-headed conditions in `coordinator.md` § Bootstrap preflight | New condition 4 appended in the identical numbering/bold-header shape (Task 4) |
| Owner-ruling ledger entry shape | R-001's `## Ruling: <slug>` heading + `Id`/`Status`/`Date`/`Source`/`Verbatim`/`Interpretation`/`Related` bullets (`product-principles.md`) | R-002 reuses the identical field set and heading shape verbatim (Task 7) |
| Doctor/verify marker-based content assertion | `config-gate.check.ts`'s `findMissingGateMarkers` treats specific `coordinator.md` substrings as required, regression-detectable content | No new marker added; the 4 existing required markers are verified byte-present after edit (Task 4 AC) — do not rely on prose review alone |
| Config summary inline `??` rendering | `renderConfigSummary()` renders every field via a single-line `??` fallback or a shared `onOff`/`enabledLabel` helper — no per-field bespoke function | `merge_mode` line keeps the same inline `??` shape; only the right-hand literal changes (Task 2) — no new helper introduced (`V-KISS-01`) |
| Comment-discipline anchor-once rule | Rationale lives once at its definition site; other sites reference it by pointer plus local delta only | Full rationale for the no-default exception lives in `config-template.md`'s new contract note (Task 3, the canonical site); `dashboard.ts`'s docstring (Task 2) and `coordinator.md`'s condition 4 (Task 4) reference it by pointer, not restate it |

## Database/API Schema Changes

`.blackhole/config.json` is the "API" surface here (`V-API-01`) — the schema baseline:

| Field | Before | After | Breaking? |
|---|---|---|---|
| `merge_mode` | Optional key; absent ⇒ every consumption site (coordinator AskQuestion pre-selection label, `phase-loop.md`/`merge-gate.md` enum-branch prose, `dashboard.ts` render fallback) silently treats it as `"immediate"` | Structurally still an optional JSON key (no schema validator rejects its absence) — but absence now trips a **new** bootstrap-blocking condition (`coordinator.md` condition 4) instead of a silent default, and `dashboard.ts` renders an explicit "unset" sentinel instead of `"immediate"` | Behavioral, not structural. No field renamed/removed; the three valid enum values (`immediate`/`gated-batch`/`leave-open`) and their runtime semantics are byte-for-byte unchanged once the field IS set. A pre-existing campaign `config.json` that lacks `merge_mode` now gets prompted at its next `run`-mode bootstrap instead of silently continuing. **This repo's own `.blackhole/config.json` already has `merge_mode: "immediate"` set explicitly** (owner-set, confirmed by direct read during planning) — it is unaffected by the new blocking path; AC item 1 is satisfied today. |

## Dependency Blast-Radius

Grep-based consumer scan for every file referencing `merge_mode` (the changed interface: "what
happens when this config key is absent") found 4 non-test consumers — at/above the 3-consumer
table threshold:

| Consumer | Classification | Note |
|---|---|---|
| `src/agents/coordinator.md` § Bootstrap preflight (trigger-condition list + step 2 AskQuestion label) | TRANSPARENT | Updated in this same PR (Task 4) — gains condition 4, drops the stale "(default)" label. Would be BREAKING (silently wrong gate behavior) if left unpatched. |
| `src/references/merge-gate.md` § 1 Condition 3 comment | TRANSPARENT | Updated in this same PR (Task 6) — wording-only; the `if config.merge_mode == "gated-batch":` eligibility logic itself is untouched. |
| `src/references/phase-loop.md` § Merge protocol trigger list | TRANSPARENT | Updated in this same PR (Task 5) — wording-only; the three enum branches' mechanics are untouched. |
| `scripts/lib/campaign-status/dashboard.ts` `renderConfigSummary()` | TRANSPARENT | Updated in this same PR (Task 2) — the one **code** consumer; would be BREAKING (misreports `"immediate"` for a genuinely-unset key) if left unpatched. |

`fixtures/config.example.json` was checked and excluded: it already sets `merge_mode:
"gated-batch"` explicitly (not a default-reliant consumer), so it needs no change.

## Execution Strategy & Stop Conditions

- **No new V-code minted.** Considered a dedicated code for "unset `merge_mode` reached runtime
  without the bootstrap gate firing," and rejected it: (1) the spawn prompt flags
  `scripts/lib/build/facts.ts`'s `VCODE_TABLE_ROW_COUNT` as reserved and already a moving target
  across #447/#448 — adding a row here would race two other in-flight edits to the same counter;
  (2) the actual enforcement is behavioral/prompt-level (coordinator's own gate condition), not a
  diff-auditable pattern the way `V-BRANCH`/`V-GIT` codes are — there is no diff shape a reviewer
  agent could grep for that would distinguish "gate correctly fired" from "gate silently
  skipped" without re-deriving the whole bootstrap trace. The behavioral guarantee is instead
  carried by `V-CONFGATE-01`'s existing marker check (Task 4 AC) plus this plan's own Task
  Breakdown ACs.
- **Marker preservation is a hard stop.** If, after editing `coordinator.md`, any of
  `config-gate.check.ts`'s four required substrings (`Routine resume confirmation gate`,
  `renderConfigSummary`, `Proceed with this config`, `` run` mode only ``) is missing or reworded,
  STOP — restore the exact substring before proceeding. Do not let `bun run verify` regress
  `V-CONFGATE-01`.
- **Scope creep on further stale "(default)" claims.** If implementation turns up another
  `"immediate"`/`(default)` claim beyond the 4 files in Touch-Paths group (A), STOP — do not
  silently expand scope (`V-SCOPE-02`). Report the additional file back rather than editing it
  under this plan.
- **Ruling revision drift.** This plan assumes `documentation/reference/product-principles.md`'s
  frontmatter `rulings_revision: 2` (R-001 only) at plan time. If, by implementation time, another
  ruling has been appended concurrently (revision has moved past 2), re-read the file fresh: use
  the actual next free `R-NNN` and bump the actual current revision by exactly 1 — do not
  hardcode `R-002`/`rulings_revision: 3` if the file has moved on.
- **Build propagation.** Because 4 of the 7 Touch-Paths are `src/**` build sources, `bun run
  build` must be run and its output included in the diff — a source-only edit that never
  regenerates the dist trees fails `bun run verify`'s sync-check.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` and `bun run verify` from repo root to confirm
  the current baseline is green before touching any file. — **AC**: both commands exit 0;
  pass/fail counts quoted in the completion evidence.
- [ ] **Write Failing Test**: In `scripts/campaign-status.test.ts`, update the `renderConfigSummary`
  "renders every campaign-shaping field at its template default for an empty config" test:
  change the asserted substring from `'**Merge mode:** immediate'` to the new unset sentinel
  (e.g. `'**Merge mode:** unset (bootstrap-blocking)'` — exact wording must match what Task
  "Implement dashboard.ts fix" below actually emits) and add a one-line comment noting
  `merge_mode` is the deliberate no-default exception (ruling R-002), so a future reader does not
  "fix" it back to a default. — **AC**: `bun test scripts/campaign-status.test.ts` shows this
  specific test failing (red) against the still-unmodified `dashboard.ts`.
- [ ] **Implement dashboard.ts fix**: In `scripts/lib/campaign-status/dashboard.ts`'s
  `renderConfigSummary()`, replace `` `**Merge mode:** ${config.merge_mode ?? 'immediate'}` `` with
  the unset-sentinel fallback used above; update the function's docstring to note `merge_mode` is
  the one field excluded from "defaults mirror config-template.md," pointing at
  `config-template.md`'s new contract note rather than restating its rationale (comment
  discipline). — **AC**: `bun test scripts/campaign-status.test.ts` passes in full (the updated
  empty-config test now green, the pre-existing explicit-value test unchanged and still green).
- [ ] **Update config-template.md**: Remove the `"merge_mode": "immediate",` line from the
  committed JSON template block; rewrite the `merge_mode` field-table row to state there is no
  default and that absence is bootstrap-blocking (see § Database/API Schema Changes for exact
  framing); add the `**`merge_mode` contract note**` paragraph (drafted in this plan's guidance
  above) in the same position as the `docs_governance`/`kaizen`/`incident_mode`/`autonomy` contract
  notes, immediately before the `display_targets` contract note. — **AC**: the fenced ` ```json `
  template block contains no `merge_mode` key; the field table row for `merge_mode` no longer
  contains the substring `(default)`; a new `**`merge_mode` contract note**` paragraph exists.
- [ ] **Update coordinator.md § Bootstrap preflight**: Add condition 4 (missing/invalid
  `merge_mode`) to the trigger-condition list, citing ruling R-002; update "three conditions" →
  "four conditions" in both the intro sentence and the routine-resume carve-out sentence
  (including its "conditions 2 and 3" → "conditions 2, 3, and 4" cross-reference); remove the
  `(default)` annotation from step 2's `"Immediate — merge each PR as it reaches LGTM (default)"`
  option text. — **AC**: `grep -n "four conditions" src/agents/coordinator.md` matches twice
  (intro + carve-out); `grep -n "LGTM (default)" src/agents/coordinator.md` finds no match; all
  four `V-CONFGATE-01` required markers (see § Execution Strategy) are still present verbatim.
- [ ] **Update phase-loop.md**: In § Merge protocol's trigger list, drop the `(default)` label
  from the `"immediate"` bullet only — no other wording in that bullet or its siblings changes.
  — **AC**: `git diff -- src/references/phase-loop.md` touches exactly one line; the line no
  longer contains the substring `(default)`.
- [ ] **Update merge-gate.md**: In § 1 Condition 3, reword the `(default "immediate" skips this
  condition entirely...)` parenthetical to drop the stale "default" framing (e.g. `("immediate"
  skips this condition entirely...)`) — the `if config.merge_mode == "gated-batch":` logic block
  itself is untouched. — **AC**: `git diff -- src/references/merge-gate.md` touches only the
  parenthetical's wording; the pseudocode block is byte-identical to before.
- [ ] **Append ruling R-002**: In `documentation/reference/product-principles.md`, append a new
  `## Ruling: merge-mode-no-default` section after R-001's `## Applied dispositions` table, using
  R-001's exact field shape (`Id`, `Status`, `Date`, `Source`, `Verbatim`, `Interpretation`,
  `Related`), plus two plan-specific sub-bullets: "This campaign's disposition (AC item 1)"
  recording that `.blackhole/config.json` already sets `merge_mode: "immediate"` explicitly, and
  "Compensating controls for the retained `immediate` posture (AC item 3)" documenting the
  CI-green gate (`phase-loop.md` steps 1-2), the **absence of GitHub branch protection on `main`**
  (verified via `gh api repos/.../branches/main/protection` → 404 at plan time — note this as a
  recommended, non-blocking follow-up), the single-reviewer-pass gap (issue #439, open), and the
  absent PreToolUse safety gate (issue #447, implementing) — cross-referencing both by number.
  Bump frontmatter `rulings_revision` from 2 to 3 (or the then-current value + 1, per the Ruling
  revision drift stop condition) and `last_updated`. — **AC**: the file's YAML frontmatter parses
  and `rulings_revision` is exactly one more than it was pre-edit; a `## Ruling:
  merge-mode-no-default` heading exists with `**Id**: R-002`, `**Status**: active`, and a
  `**Verbatim**` line matching the pinned issue-comment quote exactly
  (`` `merge_mode` should have no default — bootstrap must force an explicit choice. ``).
- [ ] **Build propagation**: Run `bun run build` so the 4 `src/**` edits (Tasks "Update
  config-template.md" / "Update coordinator.md" / "Update phase-loop.md" / "Update merge-gate.md")
  propagate to every generated dist tree per `scripts/lib/build/targets.ts`. — **AC**: `bun run
  build` exits 0; `git status` shows the corresponding generated files changed (non-empty diff in
  at least one of `.cursor/`, `.claude/`, `skills/`, `codex-*`, `.agents/build/`, `plugins/`).
- [ ] **Verify Integrity**: Run `bun test`, `bun run verify`, and `bun run doctor` (scoped via
  `with-test-lock` per resource-frugal-testing rules) and confirm all are clean. — **AC**: all
  three commands exit 0; output (or the relevant pass/fail summary) quoted in the completion
  evidence; `V-CONFGATE-01` and `V-SCHEMA-01` specifically confirmed passing.

## Sprint Contract

Definition of done = every Task Breakdown AC above holds simultaneously: baseline was green
before starting; the `dashboard.ts` test went red then green in that order; `config-template.md`
ships no `merge_mode` default and documents why; `coordinator.md` gains condition 4 without
losing any `V-CONFGATE-01` marker; `phase-loop.md`/`merge-gate.md` no longer call `"immediate"` a
default; ruling R-002 exists with the exact verbatim quote and the AC-1/AC-3 sub-bullets; the
build propagated; and the full `bun test` / `bun run verify` / `bun run doctor` triad is green.
No task's completion criterion is "tests pass" alone without the specific greps/markers listed
above — every task has a narrower, file-specific AC per this plan's own quality gate.
