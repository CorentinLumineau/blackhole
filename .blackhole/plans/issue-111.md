---
issue: #111
plan_base_commit: 8e41f7e8359828e6e5c72a0167fb6d0b88ada2dc
track: standard
---

# Plan - Issue #111

## Objective

Close the `needs_split` confidence-gate gap flagged by the PR #108 (issue #93) review: the
`### Route-derived dispatch (ADR-004 step 3)` section in `src/agents/orchestrator.md` applies
`route.needs_split: true` **unconditionally** in step 2 ("Split precedence") — it never compares
`route.confidence.split` against `.blackhole/config.json` `router_confidence_thresholds.split`,
unlike step 3 ("Per-flag confidence gate"), which explicitly gates `plan_mode` and `needs_design`
before acting on them. Wire step 2 to perform the same confidence comparison, resolving to a
newly-defined cautious default when `confidence.split` falls below threshold, exactly like the
other three flags already do.

This was **not** a defect when #93 landed (issue's own words: "the router agent (#95) hasn't
landed yet and nothing writes non-default `confidence.split` values today"). It is now
actionable: `router.md` landed via PR #118 (merged) and produces real per-flag confidence
scores, including `confidence.split`, for every issue it routes.

**Independent confirmation this is the documented intent, not a fresh design question**:
`src/references/phase-plan.md` § "Route-derived planner spawn (ADR-004)" (landed in #93, not a
Touch-Path here, read-only verification) already states the precedence as `` `needs_split` >
`needs_design` > `plan_mode`, each gated by `route.confidence.<flag>` against
`router_confidence_thresholds` `` — i.e. the cross-reference doc already promised confidence-gating
for `needs_split`, but `orchestrator.md`'s own implementation never delivered it. This plan
completes an already-stated contract; it does not invent one. No edit to `phase-plan.md` is
needed — this fix makes its existing claim true instead of aspirational.

**The one genuinely new decision this issue introduces**: ADR-004's contract-rules prose (`documentation/decisions/ADR-004-adaptive-phase-routing.md` lines 66-70) names cautious defaults
for three flags (`plan_mode → full`, `security_review_required → true`, `needs_design → true`)
but omits one for `needs_split` — exactly what the issue body calls out. See **Decision Record 1**
below for the resolved default (`true`) and its rationale.

Pareto (from issue body, re-verified against this plan's actual scope): Gain 5 × (11 − Effort 3)
= 40 ≥ 30 — gate passes, no re-scoring needed. This is a same-file, same-subsection, prose-only
change (no `.ts` logic, no schema field additions) — proportionate to the s-size estimate.

**Explicit scope exclusions**:
- No new split *mechanism*. `route.needs_split` (resolved or computed) continues to hand off to
  the existing Phase 1 split mechanism (`issue-splitting.md`, referenced from `phase-handle.md`)
  — this plan only changes whether/when that handoff fires, never how it executes.
- No change to `plan_mode` / `needs_design` confidence-gate behavior (step 3) — already correct,
  untouched.
- No change to `router.md`, `router_confidence_thresholds` config keys, or the `route.confidence`
  JSON shape — `config-template.md` already declares `"split": 70` in
  `router_confidence_thresholds` (verified at base commit); no config schema work needed.
- No change to `phase-handle.md` or `phase-plan.md` — both already reference `orchestrator.md` §
  Route-derived dispatch for the full precedence rules without restating them (V-DRY); this fix
  keeps that cross-reference accurate without needing an edit on either file.

## Touch-Paths

Issue-declared touch-paths (unchanged from issue body — no extension needed):

- `src/agents/orchestrator.md`
- `src/references/queue-dag.md`
- `documentation/decisions/ADR-004-adaptive-phase-routing.md`

Build-output mirrors (`.claude/`, `.cursor/`, `codex-*`, `skills/`, `agents/`, `references/`
outside `src/`, `plugins/`, `.agents/build/`) change as a **mechanical side-effect** of
`bun run build` after the `src/` edit — expected, not a manual touch-path violation.
`documentation/` is not mirrored by the build; it is a direct hand-edit.

## Critical Files

- `src/agents/orchestrator.md` — governs every worker spawn in the campaign; the
  `### Route-derived dispatch (ADR-004 step 3)` subsection runs on every Phase 2 Plan turn for
  every issue, routed or not. Touch only step 1 (one clause, see Decision Record 2) and step 2
  (the confidence-gate rewrite) inside this subsection — do not restructure steps 3-6, the
  Planner-gate paragraph below it, the surrounding "5-Field Delegation Contract" section, or
  anything below "## Review pipeline".
- `src/references/queue-dag.md` — schema SSOT for `route{}`; edits are confined to the
  `needs_split` field-table row, the `confidence` field-table row, and the "Consumer status"
  paragraph (see Decision Record 3) — the JSON example and every other field-table row stay
  byte-identical.

## Codebase Conventions

- **Edit surface**: `src/` is the sole hand-edit surface for agent/prose files;
  `documentation/` is hand-edited directly (not build-mirrored). `bun run build` regenerates
  every `src/`-derived mirror (`.claude/`, `.cursor/`, `codex-*`, etc.) — never hand-edit a
  mirror.
- **`route` schema field names are frozen** (`queue-dag.md` § `route` object, landed #91/#99,
  verified unchanged at base commit): this plan references only existing field names
  (`needs_split`, `route.confidence.split`, `router_confidence_thresholds.split`) — no renames,
  no new fields.
- **Precedence-step numbering in `orchestrator.md`**: the existing 6-step list (void route /
  split / per-flag confidence gate / needs_design / plan_mode skip / plan_mode quick-full) keeps
  its step numbers 1-6. This fix enriches step 2's *content* (adds the confidence comparison
  already present in step 3's pattern) without renumbering steps 3-6 — minimizes diff surface
  and preserves every downstream cross-reference (`phase-plan.md` § Route-derived planner spawn
  already reads generically as "needs_split > needs_design > plan_mode" and does not hardcode a
  step number).
- **Config keys already exist, read-only reference** (`src/references/config-template.md`, base
  commit, not a Touch-Path): `router_confidence_thresholds: { split: 70, design: 70,
  plan_mode: 70, security: 70 }`. This plan's confidence comparison for `needs_split` uses the
  existing `split` key — no new config key introduced.
- **`bun run verify`'s structural checks are substring/regex-based** (`scripts/verify.ts`, not a
  Touch-Path, verified at base commit — no check references `needs_split`, `Split precedence`,
  or `confidence.split` literally): no anchor-phrase risk from this diff, but preserve every
  other existing anchor phrase (`5-Field Delegation Contract`, `queue.json → findings-ledger.json
  → campaign-checkpoint.md`, `orchestrator_turn_id`, `checkpoint-protocol.md`) verbatim —
  additive/localized edits only.
- **ADR status stays `proposed`**: `documentation/decisions/ADR-004-adaptive-phase-routing.md`
  frontmatter `status: proposed` at base commit — this fix amends contract-rules prose within an
  still-open ADR (not yet `Accepted`), so no `documentation/decisions/INDEX.md` row update is
  needed (V-ADA-02 does not fire — no status transition).

## Database/API Schema Changes

No database/runtime schema changes; the `route.confidence` object shape, field names, and 0-100
range are unchanged. This issue changes one **behavioral contract** enforced via agent-instruction
prose: the orchestrator's dispatch algorithm's treatment of `route.needs_split` under low
confidence. Per ADR-030 format (precedent: issues #93, #94, #98):

| Surface | Before | After | Breaking? |
|---------|--------|-------|-----------|
| `orchestrator.md` step 2 ("Split precedence") | `route.needs_split: true` voids every sibling flag unconditionally — `route.confidence.split` never consulted | Compares `route.confidence.split` against `router_confidence_thresholds.split` (default 70) first; below threshold, resolves to `needs_split`'s cautious default (`true`) instead of the computed value; at/above threshold, uses the computed value as-is. Voiding/handoff behavior on a resolved `true` is unchanged | No — additive gate; only reachable once `router` populates non-default `route.confidence.split` (landed #118, not yet exercised against any issue in today's live queue — verified via `jq '.issues[] | select(.route != null)' .blackhole/queue.json`, zero matches at base commit) |
| `orchestrator.md` step 1 ("Void route") | Parenthetical states "the router agent (#95) has not landed" | Updated to reflect `router` has landed (#95, PR #118) but has not yet re-triaged issues already in today's queue — see Decision Record 2. Fallback semantics (no directive, self-assess) are unchanged | No — documentation accuracy only, zero behavior change |
| `queue-dag.md` `needs_split` field-table row | "Hard rule: when true, voids all sibling flags — children re-enter at dedup with their own route" | Same hard rule, prefixed with "Confidence-gated (`confidence.split` vs. `router_confidence_thresholds.split`, default 70); low-confidence cautious default: `true`" | No — documentation accuracy, matches new dispatch behavior |
| `queue-dag.md` `confidence` field-table row cautious-default list | `` `plan_mode → full`, `security_review_required → true`, `needs_design → true` `` | `` `needs_split → true`, `plan_mode → full`, `security_review_required → true`, `needs_design → true` `` | No — documentation accuracy |
| `queue-dag.md` "Consumer status" paragraph | "nothing writes `route` yet (the `router` agent, step 1 — #95, not yet implemented)" | Updated per Decision Record 3 — `router` has landed (#118); today's queue has zero populated `route` objects only because no issue has re-entered Handle since | No — documentation accuracy |
| ADR-004 contract-rules bullet (lines 66-70) | Names cautious defaults for 3 flags, omits `needs_split` | Adds `needs_split → true` to the same parenthetical list | No — documentation accuracy, matches new dispatch behavior |

## Execution Strategy & Stop Conditions

- Edit only the 3 declared Touch-Path files. If implementing this reveals that
  `phase-handle.md`, `phase-plan.md`, `worker-schemas.md`, `config-template.md`, or `router.md`
  would need a change to make the confidence gate work — **stop**. Per the Objective's
  "Independent confirmation" note, `phase-plan.md` already states the intended precedence
  correctly; if it turns out **not** to, that is a separate documentation-drift issue, not part
  of this fix.
- **Do not implement a new split mechanism or touch `issue-splitting.md`.** The confidence gate
  only changes whether `needs_split` resolves to `true`/`false` before the existing handoff —
  never how the handoff itself executes.
- **Do not change the `plan_mode`/`needs_design` confidence-gate logic in step 3.** It is already
  correct (verified at base commit); this fix is scoped to step 2 only.
- **Zero-regression requirement for the "void route" path**: after editing step 1's parenthetical
  (Decision Record 2), re-read it and confirm the fallback behavior itself (no explicit `track`
  directive; planner self-assesses) is unchanged — only the router-landed status note changes.
- If `bun run build` or `bun run verify` fails on a check unrelated to this diff (pre-existing
  failure), stop and report — do not attempt to fix unrelated failures under this issue's
  touch-paths.
- After editing the 3 Touch-Path files, run `bun run build` to regenerate every `src/`-derived
  mirror before running `bun run verify` — never hand-edit a mirror file. `documentation/` is not
  build-mirrored; its edit is final as written.

### Decision Record 1 — cautious default for `needs_split` under low confidence (Hard Choice Protocol)

- **Context**: ADR-004's contract-rules prose names cautious defaults for `plan_mode` (`full`),
  `security_review_required` (`true`), and `needs_design` (`true`) but omits one for
  `needs_split` — the exact gap the issue calls out. A value must be chosen to make step 2's
  confidence gate concrete.
- **Alternatives**:
  (a) `false` — under low confidence, do not force a split; let the issue proceed through
  normal per-flag dispatch (steps 3-6) as if `needs_split` were unset. Rationale for: splitting
  is a generative side effect (creates child issues, forks routing state) — the "do nothing"
  branch is inherently lower-risk to auto-apply on an uncertain classification.
  (b) `true` — under low confidence, still treat the issue as needing a split; dispatch stops at
  step 2 and hands off to the existing Phase 1 split mechanism. Rationale for: matches the
  established pattern across all three already-named cautious defaults — each one resolves to
  the option with **more** process/scrutiny, never less (`full` > `quick`/`skip`; `needs_design:
  true` forces the human design gate; `security_review_required: true` forces the review gate).
  A wrongly-triggered split is not a dead end: `blackhole-protocol.md` § Split already requires
  "User sign-off on split plan when non-obvious" — the existing Phase 1 split mechanism's own
  human checkpoint catches an incorrect split before it does anything irreversible. A wrongly
  *skipped* split, by contrast, sends a possibly-oversized issue through the rest of the chain as
  a single non-reviewable PR with no equivalent downstream safety net.
- **Choice**: (b), `true`.
- **Rationale**: Consistency with the other three cautious defaults is the strongest available
  signal for the intended design (ADR-004 line 68: "low confidence on any flag resolves to that
  flag's cautious default" — stated as one uniform rule, not three special cases plus a fourth
  unstated one). ADR-004 itself frames a wrong `needs_split` as "an annoyance" (line 66) — the
  lowest-stakes flag in the document — which further supports resolving this gap by pattern
  extension rather than treating it as a high-stakes open question requiring a blocking
  clarification. The existing Phase 1 "sign-off when non-obvious" gate is the concrete mechanism
  that keeps a wrongly-triggered split cheap to catch.
- **Confidence**: Medium-High — grounded in the uniform-rule reading of ADR-004 line 68 and the
  existing Phase 1 human checkpoint, but the ADR itself does not spell out this specific value;
  flagged here for visibility rather than silently assumed. If reviewed and the alternative is
  preferred, this is a one-word change in three places (`orchestrator.md` step 2,
  `queue-dag.md` `confidence` row, ADR-004 contract-rules bullet) — no structural rework.

### Decision Record 2 — `orchestrator.md` step 1 "router not landed" staleness (Hard Choice Protocol)

- **Context**: Step 1 ("Void route") currently reads "...nothing writes `route` yet, the `router`
  agent (#95) has not landed — and is byte-for-byte identical to pre-ADR-004 dispatch." This is
  now factually stale: `router.md` landed via PR #118 (merged, verified per this issue's own
  framing task). Leaving it says nothing writes `route`, when the mechanism that writes it now
  exists — a reader could wrongly conclude the router still needs to be built. Verified at base
  commit: zero issues in today's live `queue.json` have a populated `route` object (`jq
  '.issues[] | select(.route != null)'` → no matches) — true only because no issue has re-entered
  Handle since #118 merged, not because the router doesn't exist.
- **Alternatives**: (a) leave the sentence untouched (out of this issue's literal AC, which is
  about the confidence gate, not step 1's prose); (b) correct the "has not landed" claim in the
  same sentence, in the same subsection already being edited for the confidence-gate fix.
- **Choice**: (b), scoped to the one clause.
- **Rationale**: This sentence sits inside the exact subsection (step 1 of `### Route-derived
  dispatch`) already open for edit in this PR. Leaving an actively false "has not landed" claim
  next to a fix whose entire premise is "the router has landed" would be self-contradictory
  within the same file, in the same PR. `blackhole-vcodes.md`'s `V-DOC-02/04` (update public/
  design docs in the same PR) and the doc-governance "update in place" convention both point at
  fixing this now rather than leaving it for a separate PR.
- **Confidence**: High — the staleness is independently verifiable (`git log` shows PR #118
  merged; `jq` confirms zero populated routes in the live queue) and the fix is one clause, no
  structural change.

### Decision Record 3 — `queue-dag.md` "Consumer status" paragraph staleness (Hard Choice Protocol)

- **Context**: Same staleness as Decision Record 2, in the schema SSOT: "nothing writes `route`
  yet (the `router` agent, step 1 — #95, not yet implemented)." `queue-dag.md` is already a
  declared Touch-Path for this issue (the `needs_split` and `confidence` field-table rows need
  edits regardless) — this sentence sits in the same "Consumer status" paragraph as those rows.
- **Alternatives**: (a) leave untouched (separate concern from the confidence-gate field-table
  edits); (b) correct it in the same paragraph edit.
- **Choice**: (b).
- **Rationale**: Identical reasoning to Decision Record 2 — same file, same paragraph, same
  V-DOC-04 obligation, near-zero marginal cost since the paragraph is already being touched.
- **Confidence**: High.

## API Contract

See "## Database/API Schema Changes" above — the full Before/After table lives there per this
plan's chosen section layout (both cover the same one behavioral-contract change plus the two
justified staleness fixes; splitting them into a duplicate second table would violate V-DRY-01).

## Task Breakdown

- [ ] **TDD Baseline Verification**: On base commit `8e41f7e`, run `bun test` and
      `bun run verify` once (confirm both exit 0, confirm clean `git status`) to establish a
      green baseline before touching any file. This is a markdown/prose-driven agent-instruction
      repo (per `blackhole` convention, precedent: issues #93/#94) — "tests" here are `bun test`
      (validator/fixture suite, unaffected by this change since the `route.confidence` JSON
      shape is unchanged) and `bun run verify`'s static structural checks, not unit tests against
      new runtime code — this issue adds no `.ts` logic.
- [ ] **AC1 — `orchestrator.md` step 2 confidence-gate rewrite**: Replace the existing step 2
      ("Split precedence") body with: before consulting `route.needs_split`, compare
      `route.confidence.split` against `.blackhole/config.json`
      `router_confidence_thresholds.split` (default 70). Below threshold, resolve to
      `needs_split`'s cautious default (`true`, Decision Record 1) instead of the computed value.
      At or above threshold, use the computed value as-is. If the resolved value is `true`, it
      voids every other route flag on this parent issue (hard rule, not an ordering, per
      ADR-004) — dispatch stops here, hand off to the existing Phase 1 split mechanism
      (`issue-splitting.md`, referenced from `phase-handle.md`); no new split code path
      introduced; children re-enter at dedup with their own independent `route`. If `false`,
      continue to step 3. Do not renumber steps 3-6 (Codebase Conventions, precedence-step
      numbering).
- [ ] **AC2 — `orchestrator.md` step 1 staleness fix** (Decision Record 2): Update the "router
      agent (#95) has not landed" clause to reflect `router` has landed (#95, PR #118) but has
      not yet re-triaged any issue already in today's queue. Preserve the "byte-for-byte
      identical to pre-ADR-004 dispatch" guarantee language unchanged — only the landed-status
      clause changes.
- [ ] **AC3 — `queue-dag.md` `needs_split` field-table row**: Prefix the existing "Hard rule: when
      true, voids all sibling flags..." text with "Confidence-gated (`confidence.split` vs.
      `router_confidence_thresholds.split`, default 70); low-confidence cautious default: `true`."
- [ ] **AC4 — `queue-dag.md` `confidence` field-table row**: Add `` `needs_split → true` `` to
      the front of the existing cautious-default parenthetical list, matching the order used in
      `phase-plan.md`'s precedence statement (`needs_split` > `needs_design` > `plan_mode`).
- [ ] **AC5 — `queue-dag.md` "Consumer status" paragraph staleness fix** (Decision Record 3):
      Replace "nothing writes `route` yet (the `router` agent, step 1 — #95, not yet
      implemented), so every issue in today's queue falls through the 'void route' fallback and
      dispatches exactly as it did before ADR-004" with an accurate statement: `router` has
      landed (#95, PR #118); every issue in today's live queue still falls through the "void
      route" fallback only because none has re-entered Handle since — verify this claim with
      `jq '.issues[] | select(.route != null)' .blackhole/queue.json` returning no matches at
      implementation time, and note the verification inline or in the PR description.
- [ ] **AC6 — ADR-004 contract-rules bullet**: Add `` `needs_split` → `true` `` to the front of
      the cautious-default parenthetical list at lines 66-70, matching AC4's ordering.
- [ ] **Verify Integrity — Build**: Run `bun run build && bun run verify`; confirm exit 0.
      Specifically re-check that no anchor phrase `scripts/verify.ts` depends on
      (`5-Field Delegation Contract`, `queue.json → findings-ledger.json →
      campaign-checkpoint.md`, `orchestrator_turn_id`, `checkpoint-protocol.md`, phase-name
      substrings in `phase-handle.md`/`phase-plan.md`) was altered. Confirm the regenerated
      `src/`-derived mirrors are committed alongside the `src/` diff (`documentation/` is not
      mirrored — no build effect there).
- [ ] **Verify Integrity — Tests**: Run `bun test` (full suite); confirm no regression — this
      issue adds no `.ts` logic and does not change the `route` schema's field names or types, so
      `validate-worker-json.test.ts` and every other suite file's pass/fail set should be
      identical to the baseline run.
- [ ] **Zero-regression verification (explicit, per AC1)**: Read the completed step 2 side-by-side
      with the pre-edit unconditional-split behavior for the case `route.confidence.split ≥ 70`
      (or `route` absent, handled by step 1) — confirm the resulting dispatch is unchanged in
      that case. Record this comparison explicitly in the PR description, not just asserted.
- [ ] **Documentation cross-check**: Confirm `documentation/decisions/INDEX.md` needs no edit
      (ADR-004 `status: proposed` unchanged by this amendment — no status transition, V-ADA-02
      does not fire). Confirm `src/references/phase-plan.md` needs no edit (its existing
      precedence statement becomes accurate as a result of this fix, verified in Objective —
      re-read it after the `orchestrator.md` edit to confirm no contradiction remains). Confirm
      PR description documents all three Decision Records (cautious-default choice, and the two
      staleness fixes) rather than leaving them silent.

## Sprint Contract

Done when:
1. All 3 Touch-Path files reflect the "Database/API Schema Changes" Before/After table exactly
   as specified (6 rows: step 2 rewrite, step 1 staleness fix, `needs_split` row, `confidence`
   row, Consumer status paragraph, ADR-004 contract-rules bullet).
2. `orchestrator.md` step 2 performs the `route.confidence.split` vs.
   `router_confidence_thresholds.split` comparison before consulting `needs_split`, resolving to
   the cautious default `true` below threshold; steps 3-6 remain byte-identical to base commit.
3. `bun run build && bun run verify` exits 0 with regenerated `src/`-derived mirrors committed
   alongside the `src/` diff; no anchor-phrase check regresses.
4. `bun test` passes (full suite, no regressions vs. baseline).
5. Zero-regression comparison (high-confidence / absent-route dispatch unchanged) is explicitly
   recorded in the PR description, not merely asserted.
6. PR description documents all three Decision Records with explicit rationale, and links
   `Closes #111`.
7. No edits anywhere to `phase-handle.md`, `phase-plan.md`, `worker-schemas.md`,
   `config-template.md`, `router.md`, or `issue-splitting.md` — diff review confirms zero drift
   outside the 3 declared Touch-Paths.
