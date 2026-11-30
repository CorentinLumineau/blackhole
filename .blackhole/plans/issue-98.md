---
issue: #98
plan_base_commit: 1a9905c68ce9e3baa37a6aeb92697837cc4a1adf
track: standard
---

# Plan - Issue #98

## Objective

**Base-commit correction, verified before anything else**: local `git rev-parse HEAD`
returned `da45156` — but `git fetch origin main` showed local `main` is **4 commits behind**
`origin/main` (`1a9905c`), missing exactly the commits this issue depends on: PR #118
(`router` agent — this issue's stated dependency, #95), PR #110 (ADR-004 decision doc
landed to `documentation/decisions/`), PR #117 (`model: sonnet` pinned on all 5 pre-existing
roster agents — `router.md` itself has no `model:` key, see Codebase Conventions), and a
docs fix. `src/agents/router.md` **does not exist** at local `da45156` but **does exist** at
`origin/main`. This plan is stamped against `origin/main` (`1a9905c`) — the actually-current,
dependency-satisfied baseline — not the stale local `HEAD`. Verified via `git show
origin/main:<path>` reads for every file cited below; `git status` shows unrelated
pre-existing local dirt (uncommitted `documentation/decisions/ADR-004-*.md` and
`documentation/audits/analysis-blackhole-*.md`, both already landed on `origin/main` via
#110 — not touched by this plan, not this issue's concern).

**Also verified**: the issue body itself carries a `2026-07-08` correction note ("Body
corrected 2026-07-08... the original spec was a mode-name with no mechanism") — the current
`gh issue view 98` body is ADR-004's Amendment-section text, already reconciled with the ADR.
No further correction is pending; this plan implements the corrected body as-is.

Wire the last unactioned ADR-004 route flag consumer: `route.security_review_required` and
the `plan_mode: skip` compensating control, both at Review phase. `queue-dag.md`'s own
"Consumer status" note (verified, `origin/main`) confirms `security_review_required` is
**computed but unactioned** today — router (#95/PR #118) writes it; nothing reads it.
`orchestrator.md`'s already-landed "Route-derived dispatch" section (Plan-phase spawn logic)
contains a verbatim pointer to this exact gap: *"Note for completeness:
`security_review_required`'s cautious default is `true`; its dispatch is out of scope for
this step (#98)."* This plan closes that gap — entirely inside the Review-phase reference
docs, per the declared touch-paths.

Scope, corrected spec (from ADR-004's 2026-07-08 Amendment, verbatim intent):

1. `security_review_required: true` → reviewer's single spawn is enriched with a
   diff-scoped exploitability audit prompt block (adapted in *spirit* from x-security-audit's
   methodology — blackhole has no vendored dependency on mercure's skill files, so this is a
   self-contained instruction set, not an import).
2. **Exploitability gate (V-SEC-06)** — already exists, BLOCK, in
   `src/references/blackhole-vcodes.md`. Cross-referenced, not restated, per the issue's own
   explicit instruction ("so the two documents can't drift").
3. **Adversarial re-verification (V-SEC-07)** — new WARN row, added to the same table (see
   Decision Record 1 — this requires a justified touch-path extension to
   `src/references/ground-truth.md`, mechanically required for `bun run verify`).
4. **Merge-gate validator (V-SEC-08)** — new BLOCK row, documented as a manual protocol gate
   mirroring `V-GIT-01`'s own (verified: script-free) treatment — not a new script (Decision
   Record 3).
5. Plan-conformance auditing (`V-API-01`, `V-SCOPE-02`) scoped to `route.plan_mode ∈ {quick,
   full}`; `plan_mode: skip` PRs get a compensating "no public API/schema surface" check
   instead (ADR-004 verbatim: skip's 4-line rationale record "has no contract section to diff
   against").

Pareto (from issue body, verified consistent with this scope): Gain 7 × (11 − Effort 4) =
49 ≥ 30 — gate passes, no re-scoring needed. `size:s` label matches: 3 reference-doc files +
1 justified one-line counter extension, no new agent, no new script.

**Explicit scope exclusions** (verified against what has/has not landed at `origin/main`
`1a9905c`, and against this issue's own declared touch-paths):

- `src/agents/orchestrator.md` — Review-phase route-flag dispatch logic lives in
  `phase-review.md`/`review-core.md` instead (Decision Record 4); not a declared touch-path.
- `src/agents/reviewer.md` — the security-mode audit content is injected into reviewer's
  spawn prompt by `phase-review.md`/`review-core.md` at dispatch time (mirrors the existing
  `<PLAN_CONTEXT>` injection pattern, "Convention Preamble"), not baked into the static
  checklist file; not a declared touch-path.
- Any `scripts/*.ts` file — no automated merge-gate validator script; V-SEC-08 is a
  documented manual gate (Decision Record 3); not a declared touch-path.
- A second `reviewer` agent spawn for adversarial re-verification — single-spawn,
  embedded self-check instruction instead (Decision Record 2).
- `src/references/recovery-protocol.md` §8 and `src/references/queue-dag.md`'s "Consumer
  status" paragraph both say "`security_review_required`... not yet implemented... #98" —
  these become stale prose once this PR lands. Neither file is a declared touch-path.
  Mirrors #95's plan's identical handling of the same class of staleness in
  `recovery-protocol.md` — deferred to a follow-up documentation pass, flagged here as a
  Pareto-low-effort discovery for the orchestrator to file post-merge if not already covered.
- The `investigator` agent (#96) and its research/investigation-landed re-route checkpoints —
  unrelated to Review-phase consumption of `security_review_required`.

## Split assessment

**Not split.** Three closely-coupled reference-doc edits (`phase-review.md`,
`review-core.md`, `src/references/blackhole-vcodes.md`) plus one mechanically-required
counter file (`src/references/ground-truth.md`) — none independently landable:
`blackhole-vcodes.md` gaining `V-SEC-07`/`V-SEC-08` with zero consumer reference anywhere in
`src/references/*.md` or `src/agents/*.md` would immediately fail `V-VCODE-01`
(`checkVcodeReferences`, `scripts/verify.ts`, verified); `ground-truth.md`'s row-count bump
with no matching table edit is meaningless in isolation. This is a single coherent "wire the
last unactioned route flag" deliverable — same shape as #94 (2 planner tracks + validator +
fixtures, 1 PR) and #95 (router agent, 6 files, 1 PR). `size: s` per the issue's own label;
one worktree, one PR.

**No CLARIFY gate.** The task instruction flagged this issue for extra ambiguity scrutiny
("security-review trigger logic... when security mode should/shouldn't fire") — verified
this is **not** ambiguous: the trigger is exactly `route.security_review_required` (with the
already-documented confidence-gate cautious-default-`true`, `orchestrator.md` § Route-derived
dispatch, verbatim), computed by `router` (#95, already landed, out of this issue's scope).
The three genuinely judgment-laden design questions this issue raises — (a) one reviewer
spawn vs. two, (b) a new script vs. a documented gate, (c) which file owns route-consumption
logic — were each resolved by direct codebase verification (grep/read), not left to guesswork
or a human product decision. See Decision Records 2–4. None required a
`[NEEDS CLARIFICATION]` marker.

## Touch-Paths

Issue-declared touch-paths, **one corrected** (Decision Record 1) and **one justified
extension** (Decision Record 1, same record):

- `src/references/phase-review.md`
- `src/references/review-core.md`
- ~~`.claude/rules/blackhole-vcodes.md` (cross-reference only)~~ → **`src/references/blackhole-vcodes.md`**
  (true source; `.claude/rules/blackhole-vcodes.md` is one of 12 verified build-output
  mirrors — see Decision Record 1)
- `src/references/ground-truth.md` (justified extension — `vcode_table_rows` counter bump,
  mechanically required for `V-GROUND-01`; Decision Record 1)

Build-output mirrors (`.claude/`, `.cursor/`, `codex-*`, `skills/`, `agents/`,
`references/` outside `src/`, `plugins/`, `.agents/build/` — 12 verified mirror paths for
`blackhole-vcodes.md` alone, via `git ls-tree -r origin/main`) change as a **mechanical
side-effect** of `bun run build` — expected, not a manual touch-path violation (same
convention #95's plan already established).

## Critical Files

- `src/references/blackhole-vcodes.md` — restated verbatim in **every** worker prompt across
  **all 6** agents (binding-rules line, verified in `router.md`/`reviewer.md`/`planner.md`)
  and propagated through **all 5** build targets (12 mirror paths, verified). The single
  highest blast-radius file touched by this plan. The file's own header is explicit: "Do not
  paste longer definitions (token cost, drift)" — new rows must stay one-line, matching the
  existing 27 rows' terse style exactly. Two new rows only (`V-SEC-07`, `V-SEC-08`); do not
  touch or renumber any existing row.
- `src/references/review-core.md` — shared SSOT for `phase-review.md` **and** `reviewer.md`'s
  own binding-rules citation (`review-core.md` is referenced, not duplicated, per
  `phase-review.md`'s own opening line: "Binding: review-core.md, worker-schemas.md"). Changes
  to its LGTM definition or Reviewer prompt requirements affect every future PR review in the
  campaign — get the security-mode/skip-compensating-control gate wording exact.
- `src/references/ground-truth.md` — `scripts/verify.ts`'s `checkGroundTruth` (`V-GROUND-01`)
  hardcodes an **exact** match between this file's `vcode_table_rows` and
  `blackhole-vcodes.md`'s live `^| V-` row count (verified: currently `27` ==
  `grep -c "^| V-" src/references/blackhole-vcodes.md` on `origin/main`). Get the new count
  exactly right (`29`) or `bun run verify` fails immediately — touch only this one field, no
  other `ground-truth.md` counter.

## Codebase Conventions

- **V-code table is terse, one row per code, no elaboration** (`blackhole-vcodes.md`'s own
  header, verified verbatim): "Restate this table in every implementation and review agent
  prompt. Do not paste longer definitions (token cost, drift)." `V-SEC-07`/`V-SEC-08` rows
  follow the exact `| Code | Rule | Severity |` shape of all 27 existing rows — a short
  imperative clause, not a paragraph.
- **`src/` is the sole edit surface; mirrors are `bun run build` output**
  (`documentation/decisions/ADR-004-adaptive-phase-routing.md`'s own closing line, verified;
  PR #83 "generated-file markers" convention). Never hand-edit `.claude/rules/`,
  `.cursor/rules/`, `codex-skills/`, `skills/`, `references/` outside `src/`, or `plugins/`.
- **`V-GIT-01` (mandatory PR-issue linkage) has zero automated script enforcement**
  (verified: `grep -n "V-GIT" scripts/verify.ts` returns nothing at `origin/main`) — it is a
  documented manual gate checked by the orchestrator at `phase-review.md`/`phase-loop.md`'s
  merge protocol. `V-SEC-08`'s "mirroring the existing V-GIT-01... treatment" (issue AC,
  verbatim) means the **same** documented-manual-gate shape, not a new script (Decision
  Record 3).
- **Route-flag confidence-gate precedence is already normative, for Plan-phase dispatch**
  (`orchestrator.md` § Route-derived dispatch, landed #93/#108, verbatim): void route (absent,
  or `adaptive_routing: false`) → unconditional pre-ADR-004 behavior; then per-flag confidence
  gate against `.blackhole/config.json` `router_confidence_thresholds.<flag>` (default `70`),
  below-threshold resolves to that flag's cautious default. `security_review_required`'s
  cautious default is explicitly stated as `true` in this same section (verbatim: "its
  dispatch is out of scope for this step (#98)"). Review-phase consumption of
  `security_review_required`/`plan_mode` in this plan mirrors this **exact** precedence shape
  (void route → confidence gate → flag-specific action) — do not invent a different gating
  order (`V-INT-01/03`, no third way to do the same kind of thing).
- **Reviewer already runs 7 distinct audit concerns in one spawn**
  (`reviewer.md`, verified, sections 1–7: Contract/Plan Compliance, TDD, Quality/Anti-Slop,
  Security, Integration, Improvement Discoveries, Git Hygiene). The security-mode audit and
  skip-PR compensating control are additional **prompt-content** enrichments injected by
  `phase-review.md`/`review-core.md`'s existing "Reviewer prompt requirements" section — not
  a new agent or a second spawn (Decision Records 2, 4).
- **Finding shape is already generic enough — no `worker-schemas.md` edit needed**
  (verified, `worker-schemas.md` § Reviewer / § Finding shape): `{ vcode, severity, file,
  line, summary, gain?, effort? }` already accepts arbitrary `vcode`/`severity` values;
  `gain`/`effort` are required *only* for `V-PARETO-02`. `V-SEC-06`/`V-SEC-07`/`V-SEC-08`
  findings fit this shape unmodified — `worker-schemas.md` is correctly **not** a declared
  touch-path.
- **`route` absence = pre-ADR-004 fallback, everywhere** (`queue-dag.md` "Consumer status"
  paragraph, verbatim): "every issue in today's queue falls through the 'void route' fallback
  and dispatches exactly as it did before ADR-004." Both new Review-phase gates
  (security-mode, skip-compensating-control) must check for `route` presence first and no-op
  to today's unconditional behavior when absent — do not assume `route` always exists.

## Database/API Schema Changes

No database/runtime schema changes — `route.security_review_required` and `route.plan_mode`
were already fully specified in #91/#99 (`queue-dag.md` § `route` object) and are
**read-only consumed**, not modified, by this issue. The behavioral/documentation contracts
this issue changes:

| Surface | Before | After | Breaking? |
|---------|--------|-------|-----------|
| `src/references/blackhole-vcodes.md` | 27 rows; no `V-SEC-07`/`V-SEC-08` | 29 rows; + `V-SEC-07` (WARN, adversarial re-verification) + `V-SEC-08` (BLOCK, merge-gate validator) | No — additive, no renumbering of existing rows |
| `src/references/ground-truth.md` `vcode_table_rows` | `27` | `29` | No — count correction, tracks `blackhole-vcodes.md` exactly |
| `src/references/review-core.md` § LGTM definition | 3 required bullets | + 4th bullet: security findings structural check (`V-SEC-08`) when `security_review_required: true`, else "not applicable" | No — additive; existing 3 bullets unchanged |
| `src/references/review-core.md` | No "Security-mode review" section | New `## Security-mode review (ADR-004 step 8)` section: trigger, confidence gate, single-spawn mechanism, V-SEC-06/07/08 cross-references | No — additive |
| `src/references/review-core.md` | No skip-compensating-control section | New `## Skip-PR compensating control (ADR-004 step 8)` section: `plan_mode` scoping rule + no-API-surface check | No — additive |
| `src/references/review-core.md` § Reviewer prompt requirements | 4 bullets | + 1 bullet: security-mode diff-scoped exploitability instructions injected when the gate resolves `true` | No — additive |
| `src/references/phase-review.md` checklist | 10 items | + 3 items: route read (security), route read (plan_mode), merge-gate confirmation | No — additive; existing 10 items unchanged |

## Execution Strategy & Stop Conditions

- Edit only the 4 files above (3 declared + 1 justified counter extension). If implementing
  this reveals that `src/agents/orchestrator.md`, `src/agents/reviewer.md`,
  `src/references/recovery-protocol.md`, `src/references/queue-dag.md`, or any `scripts/*.ts`
  file needs a *behavioral* (not doc-accuracy) change to make this "fully" wired — **stop**.
  That is out of scope; the explicit scope-exclusion list in Objective already covers why each
  is deferred.
- **Do not spawn `reviewer` twice for security-mode PRs.** See Decision Record 2 — adversarial
  re-verification (`V-SEC-07`) is a single-spawn, embedded self-check instruction.
- **Do not write a new `scripts/*.ts` validator.** See Decision Record 3 — the merge-gate
  validator (`V-SEC-08`) is a documented manual gate, mirroring `V-GIT-01`'s own script-free
  treatment (verified).
- **Do not add Review-phase route-dispatch logic to `orchestrator.md`.** See Decision
  Record 4 — this plan's touch-paths keep it entirely inside `phase-review.md`/
  `review-core.md`, which already own reviewer-spawn prompt construction.
- **`V-SEC-06` is cross-referenced, never restated.** The issue's own AC is explicit: "so the
  two documents can't drift." Any new prose in `phase-review.md`/`review-core.md` must link to
  `blackhole-vcodes.md`'s existing `V-SEC-06` row, not re-describe the exploitability-gate
  rule in different words.
- **`route` presence check before every new gate.** Both the security-mode gate and the
  skip-compensating-control gate must no-op to today's unconditional behavior when `route` is
  absent from the issue's `queue.json` entry (`queue-dag.md`'s "void route" convention,
  verbatim) — never assume `route` exists.
- **Add exactly 2 rows to `blackhole-vcodes.md`, in exactly the same terse one-line style as
  the existing 27** — then bump `ground-truth.md`'s `vcode_table_rows` from `27` to `29` in
  the same PR (never independently — they must land together or `V-GROUND-01` fails on
  whichever change is committed alone).
- If `bun run build` or `bun run verify` fails on a check unrelated to this diff (pre-existing
  failure), stop and report — do not attempt to fix unrelated failures.
- After editing `src/references/blackhole-vcodes.md`, run `bun run build` to regenerate all
  12 verified mirror paths before running `bun run verify` — never hand-edit a mirror file,
  especially not `.claude/rules/blackhole-vcodes.md` (the issue's literal, imprecise
  touch-path wording — see Decision Record 1).

### Decision Record 1 — Touch-path correction: true source is `src/references/blackhole-vcodes.md`; justified extension to `ground-truth.md` (Hard Choice Protocol)

- **Context**: the issue's own Touch-Paths line names `.claude/rules/blackhole-vcodes.md
  (cross-reference only)`. `git ls-tree -r origin/main --name-only | grep -i vcodes` shows
  **13** paths matching this filename: `.agents/build/rules/`, `.agents/build/skills/.../
  references/`, `.claude/rules/`, `.claude/skills/.../references/`, `.cursor/rules/*.mdc`,
  `.cursor/skills/.../references/`, `codex-skills/.../references/`,
  `plugins/blackhole/rules/`, `plugins/blackhole/skills/.../references/`, `references/`
  (repo-root mirror), `rules/*.mdc` (repo-root mirror), `skills/blackhole/references/`, and
  `src/references/blackhole-vcodes.md`. Frontmatter comparison (`git show
  origin/main:src/references/blackhole-vcodes.md` vs. the `.claude/rules/` copy already in
  this session's context) confirms the `.claude/` copy carries build-added frontmatter
  (`description:`, `globs:`, `alwaysApply:`) absent from `src/`'s copy — a generated artifact,
  not hand-authored. Separately, `scripts/verify.ts`'s `checkGroundTruth` (`V-GROUND-01`,
  verified via read) hardcodes `vcode_table_rows` in `ground-truth.md` against a live
  `grep -c "^| V-" src/references/blackhole-vcodes.md` count — currently `27` on both sides,
  verified exactly matching.
- **Alternatives**: (a) edit `.claude/rules/blackhole-vcodes.md` literally, as the issue's
  Touch-Paths line names it; (b) edit `src/references/blackhole-vcodes.md` (true source), let
  `bun run build` regenerate all 12 mirrors including the declared one, and additionally bump
  `src/references/ground-truth.md`'s `vcode_table_rows` counter to keep `V-GROUND-01` passing.
- **Choice**: (b).
- **Rationale**: (a) is a build-output edit — silently reverted by the next `bun run build`
  and instantly diverges from the other 11 untouched mirrors, the exact drift class ADR-004's
  own closing line ("`src/` is the sole edit surface") exists to prevent. (b) is the only edit
  that survives a build and is the identical convention #95's plan already established
  ("Build-output mirrors... change as a mechanical side-effect... expected, not a manual
  touch-path violation"). The `ground-truth.md` extension is not optional once (b) is chosen:
  `V-GROUND-01`'s hardcoded row-count comparison makes the issue's own Sprint Contract line
  ("`bun run build && bun run verify` green") literally unsatisfiable without it — same
  justification class as #95's Decision Records 3–4 (mechanically required, one-line counter
  edits, well within `default_touch_paths`).
- **Confidence**: High — both facts (mirror-vs-source, and the exact hardcoded row-count
  check) were verified by direct file reads and `grep`, not inferred.

### Decision Record 2 — Single reviewer spawn; adversarial re-verification is an embedded self-check, not a second dispatch (Hard Choice Protocol)

- **Context**: the issue AC requires "a second, independent pass attempts to disprove each
  finding before it can block merge." Declared touch-paths exclude `src/agents/
  orchestrator.md` (the only file that could add a second spawn to the dispatch sequence) and
  any `scripts/*.ts` file.
- **Alternatives**: (a) orchestrator spawns `reviewer` twice for security-mode PRs — a first
  pass to find findings, a second independent pass to adversarially re-verify them; (b) a
  single `reviewer` spawn, with the security-mode prompt block instructing a two-step method
  within that one pass — find, then self-adversarially attempt to disprove each finding before
  including it, defaulting to reject when the exploit path isn't demonstrable.
- **Choice**: (b).
- **Rationale**: (a) requires editing `orchestrator.md`'s spawn/dispatch logic — a materially
  larger blast radius than this issue's declared scope, and not covered by any touch-path.
  (b) fully satisfies the AC's behavioral intent (every finding subjected to a disproof
  attempt before inclusion) without any dispatch-count or code change, staying entirely within
  `phase-review.md`/`review-core.md`'s existing authority over reviewer's prompt content —
  mirrors `reviewer.md`'s own already-verified pattern of running 7 distinct audit concerns
  (including its own existing "Improvement Discoveries" self-scoring step) inside one spawn.
- **Confidence**: Medium — this is the most defensible reading of "adapted from
  x-security-audit" given the hard touch-path boundary, but a genuinely independent
  second-agent pass would be procedurally stronger than a self-check inside one prompt.
  Flagging as a Pareto-discoverable follow-up (not blocking this issue) if the campaign later
  wants a dedicated two-pass security review mode.

### Decision Record 3 — Merge-gate validator (`V-SEC-08`) is a documented manual gate, not a new script (Hard Choice Protocol)

- **Context**: the issue AC asks for a validator "mirroring the existing `V-GIT-01`
  (mandatory issue linkage) treatment." `grep -n -i "V-GIT" scripts/verify.ts` on
  `origin/main` returns **zero** matches — `V-GIT-01` has no automated script enforcement
  anywhere in this repo; it is checked manually by the orchestrator per `phase-review.md`'s
  "PR Linkage" checklist item and `phase-loop.md`'s merge protocol prose. Declared touch-paths
  for this issue exclude every `scripts/*.ts` file.
- **Alternatives**: (a) write a new `scripts/validate-security-findings.ts` structural
  validator, wired into `bun run verify` or the merge protocol; (b) document a protocol-level
  manual gate — the orchestrator confirms, before merging a security-mode PR, that every
  `V-SEC-06`/`V-SEC-07` finding in the reviewer's output carries the required attack-scenario
  field — mirroring `V-GIT-01` exactly (same documented-check shape, same enforcement point:
  `phase-review.md`/`phase-loop.md`'s merge protocol).
- **Choice**: (b).
- **Rationale**: (a) is not supported by any declared touch-path and is a materially larger,
  unrequested scope increase (new script + tests + `bun run verify` wiring) for an AC that
  explicitly asks to *mirror* an existing precedent — and that precedent (V-GIT-01, verified)
  is itself script-free. (b) is the literal reading of "mirroring the existing V-GIT-01...
  treatment": V-GIT-01 IS a documented manual gate, so mirroring it means documenting a manual
  gate, not automating a new one.
- **Confidence**: High — grounded in a direct `grep` confirming zero automated V-GIT-01
  enforcement anywhere in `verify.ts`, not an assumption.

### Decision Record 4 — Review-phase route-consumption logic lives in `phase-review.md`/`review-core.md`, not `orchestrator.md` (Hard Choice Protocol)

- **Context**: `orchestrator.md`'s already-landed "Route-derived dispatch" section (verified,
  `origin/main`) is Plan-phase-spawn-specific (its every step ends in "spawn `planner`
  with...") and contains an explicit forward-pointer: *"Note for completeness:
  `security_review_required`'s cautious default is `true`; its dispatch is out of scope for
  this step (#98)."* — i.e., the codebase's own prior author already scoped this logic
  elsewhere, and `orchestrator.md` is not a declared touch-path for this issue.
- **Alternatives**: (a) add a parallel "Route-derived dispatch" step to `orchestrator.md` for
  the Review phase (spawning `reviewer`); (b) document the same precedence-ordered gate shape
  (void route → confidence gate → flag-specific action, mirrored from the Plan-phase section's
  own structure) natively inside `phase-review.md`/`review-core.md`, which already own
  reviewer-spawn prompt construction (verified: `phase-review.md` § "Reviewer prompt must
  include", `review-core.md` § "Reviewer prompt requirements").
- **Choice**: (b).
- **Rationale**: (a) requires editing `orchestrator.md`, not a declared touch-path, and would
  duplicate spawn-construction authority across two files for the same reviewer dispatch
  (`V-INT-03`: no third way to do the same kind of thing — `phase-review.md`/`review-core.md`
  already fully own this). (b) is architecturally correct independent of touch-path
  constraints: exactly mirrors how `phase-plan.md` already documents planner's design-track
  hard gate rather than `orchestrator.md` restating it, and reuses (not reinvents) the
  precedence shape (void route → confidence gate → flag action) already normative for
  Plan-phase dispatch.
- **Confidence**: High — directly grounded in `orchestrator.md`'s own explicit "out of scope
  for this step (#98)" annotation, the clearest possible authorial pointer this codebase
  provides for where this logic belongs.

## Task Breakdown

This is a documentation/protocol-spec-only change (`execution_mode: docs-only` shape, ADR-004
corrected spec, verified: all touched files are `src/references/*.md`, no `scripts/*.ts`, no
new agent). No unit-testable prose logic exists to write failing tests against (`V-YAGNI-01`
— do not invent tests for markdown). Verification is staleness/drift-check + example
verification + full `bun run build && bun run verify && bun test` regression, per the
already-documented `execution_mode: docs-only` corrected spec.

- [ ] **TDD Baseline Verification**: On base commit `1a9905c` (verified `origin/main`, not
      stale local `da45156`), run `bun test`, `bun run verify`, and `bun run build` once
      (confirm clean git diff) to establish a green baseline before touching any file.
- [ ] **Staleness/drift check** (docs-only execution mode): confirm the claims this plan
      makes about current file state (27 vcode rows, `orchestrator.md`'s "out of scope for
      #98" note, `V-GIT-01` script-free status, reviewer's 7-section single-spawn checklist)
      still hold at the moment of implementation — re-verify each with the same
      grep/read commands used in this plan if any time has passed since planning.
- [ ] **AC (blackhole-vcodes.md)**: In `src/references/blackhole-vcodes.md`, insert exactly
      2 new rows immediately after the existing `V-SEC-06` row, matching the table's exact
      one-line style:
      - `| V-SEC-07 | Adversarial re-verification — each security finding independently
        re-checked before it can block merge | WARN |`
      - `| V-SEC-08 | Security findings artifact must structurally validate before merge
        when security_review_required: true | BLOCK |`
      Do not touch any other row. Do not renumber.
- [ ] **AC (ground-truth.md)**: In `src/references/ground-truth.md`, change
      `**vcode_table_rows:** 27` → `**vcode_table_rows:** 29`. Touch no other field in this
      file.
- [ ] **AC (review-core.md) — Security-mode review section**: Add new `## Security-mode
      review (ADR-004 step 8)` section (placed after "Review iteration budget", before
      "Reviewer prompt requirements"):
      1. **Trigger**: read `route.security_review_required` from the issue's `queue.json`
         entry at review-phase spawn time. `route` absent → not applicable, unconditional
         current-checklist-only review (queue-dag.md "void route" convention, cited).
      2. **Confidence gate**: mirror `orchestrator.md` § Route-derived dispatch's exact
         precedence (cited, not re-derived) — before consulting the flag, compare
         `route.confidence.security` against `.blackhole/config.json`
         `router_confidence_thresholds.security` (default 70); below threshold, treat as
         `true` (cautious default, matches `orchestrator.md`'s own stated note verbatim).
      3. **Mechanism**: single `reviewer` spawn (Decision Record 2) — when the gate resolves
         `true`, the Reviewer prompt requirements (below) gain an additional block: a
         diff-scoped exploitability audit, self-contained instructions (not a vendored
         import), scoped to the PR's changed lines only.
      4. **Exploitability gate (`V-SEC-06`)**: cross-reference only (link to
         `blackhole-vcodes.md`'s existing row) — every security finding must carry a
         concrete attack scenario (who/what/result); findings without one are downgraded to
         `NOTE`/INFO-equivalent, never `BLOCK`. Do not restate the rule's definition.
      5. **Adversarial re-verification (`V-SEC-07`)**: the same single spawn's prompt
         instructs a second, self-adversarial check per finding before inclusion — attempt to
         disprove the exploit path; default to reject (omit or downgrade) if not
         demonstrable (Decision Record 2).
      6. **Merge-gate validator (`V-SEC-08`)**: before merge on a security-mode PR, the
         orchestrator confirms every `V-SEC-06`/`V-SEC-07`-tagged finding in the reviewer's
         output carries a populated attack-scenario field — documented manual gate, mirroring
         `V-GIT-01`'s own script-free treatment exactly (Decision Record 3, cited).
- [ ] **AC (review-core.md) — Skip-PR compensating control section**: Add new `##
      Skip-PR compensating control (ADR-004 step 8)` section (placed immediately after
      Security-mode review):
      1. **Trigger**: `route.plan_mode === 'skip'` (from `queue.json`; `route` absent → not
         applicable, unconditional full audit unchanged).
      2. **Rule**: plan-conformance auditing (`V-API-01` API/schema drift, `V-SCOPE-02`
         touch-paths-vs-plan) is scoped to `route.plan_mode ∈ {quick, full}` — cite ADR-004
         verbatim: skip's 4-line rationale record "has no contract section to diff against."
      3. **Compensating check**: for `plan_mode: skip` PRs, reviewer instead independently
         verifies the diff touches no public API/schema surface (no exported function
         signature, DB schema, config key, or route/response-shape change) — cite ADR-004's
         verbatim phrasing.
      4. **Unchanged path**: `plan_mode ∈ {quick, full}` (and absent `route`) → plan-
         conformance audit runs exactly as today, no behavior change.
- [ ] **AC (review-core.md) — LGTM definition**: Add a 4th bullet to the existing
      3-bullet LGTM definition: "4. When the Security-mode review gate resolved `true` for
      this PR, the merge-gate validator (`V-SEC-08`) passes — no unresolved `BLOCK`
      security finding without a populated attack-scenario field. Not applicable when the
      gate resolved `false` or `route` was absent."
- [ ] **AC (review-core.md) — Reviewer prompt requirements**: Add a 5th bullet: "5. When
      Security-mode review's trigger (above) resolves `true`, the diff-scoped exploitability
      audit instructions (§ Security-mode review, step 3)."
- [ ] **AC (phase-review.md) — checklist**: Insert 3 new checklist items, positioned after
      "Spawn reviewer to perform PR audit" and before "Run scripts/review-aggregate.ts":
      - `- [ ] Route check: read route.security_review_required (+ confidence gate) →
        enrich reviewer prompt with security-mode audit (see review-core.md § Security-mode
        review)`
      - `- [ ] Route check: read route.plan_mode → scope plan-conformance audit to
        quick/full; skip → compensating no-API-surface check (see review-core.md §
        Skip-PR compensating control)`
      - `- [ ] Security-mode PR → confirm merge-gate validator (V-SEC-08) before LGTM`
- [ ] **Verify Integrity — Build**: Run `bun run build && bun run verify`; confirm exit 0.
      Specifically re-check `V-VCODE-01` (both new codes referenced in `review-core.md`/
      `phase-review.md`, satisfied by construction), `V-GROUND-01` (`vcode_table_rows: 29`
      matches the live 29-row `blackhole-vcodes.md` count exactly), `V-PLAN-01`/`V-SCHEMA-01`
      (unaffected — no fixture or plan-artifact schema touched). Confirm all 12 regenerated
      `blackhole-vcodes.md` mirrors are committed alongside the `src/` diff.
- [ ] **Verify Integrity — Tests**: Run `bun test` (full suite); confirm no regression (this
      plan touches no test-covered script logic, so no new test cases are expected — a
      changed test count here signals scope creep, stop and report).
- [ ] **Documentation cross-check**: Confirm `documentation/decisions/ADR-004-adaptive-
      phase-routing.md` needs no edit (source of truth this plan implements from, already
      landed #110). Confirm PR description explicitly documents all 4 Decision Records
      (touch-path correction + 3 scope-boundary rationales) and the deferred
      `recovery-protocol.md`/`queue-dag.md` staleness gap, rather than leaving any silent.

## Sprint Contract

Done when:
1. `src/references/blackhole-vcodes.md` has exactly 29 rows (27 existing + `V-SEC-07` +
   `V-SEC-08`, in the table's existing one-line style, no other row changed).
2. `src/references/ground-truth.md`'s `vcode_table_rows` reads `29`.
3. `src/references/review-core.md` contains `## Security-mode review (ADR-004 step 8)` and
   `## Skip-PR compensating control (ADR-004 step 8)` sections, an updated 4-bullet LGTM
   definition, and a 5-bullet Reviewer prompt requirements list — all as specified in Task
   Breakdown.
4. `src/references/phase-review.md`'s checklist gains exactly the 3 new items specified in
   Task Breakdown; no existing checklist item removed or reordered.
5. `bun run build && bun run verify` exits 0 with all 12 regenerated `blackhole-vcodes.md`
   mirrors (plus `review-core.md`/`phase-review.md`/`ground-truth.md` mirrors) committed
   alongside the `src/` diff; `V-VCODE-01`, `V-GROUND-01`, `V-BUILD-01` all pass.
6. `bun test` passes (full suite, zero regressions, zero new test files — this is a
   docs-only change).
7. PR description documents all 4 Decision Records (touch-path correction, single-spawn
   adversarial re-verification, script-free merge-gate validator, route-consumption-logic
   ownership) with explicit rationale, notes the deferred `recovery-protocol.md`/
   `queue-dag.md` staleness gap, and links `Closes #98`.
8. No edits anywhere to `src/agents/orchestrator.md`, `src/agents/reviewer.md`,
   `src/references/recovery-protocol.md`, `src/references/queue-dag.md`, or any
   `scripts/*.ts` file — diff review confirms zero drift into #96's or a future
   security-tooling issue's scope.
