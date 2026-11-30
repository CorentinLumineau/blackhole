---
issue: 677
plan_base_commit: 465b2be2
track: design
task_type: feature
ui_gate: null
rulings_checked_at: 4
---

# Design: Issue #677 — In-campaign ActionMan/workclaude merge-ready gate

## 1. Requirements Framing

**Routing context**: `needs_design: TRUE` at confidence 85, `needs_analysis: TRUE` at 60 (below
the 70 threshold — a cautious-default flip, not a computed judgment; no separate analysis note
exists for #677, so codebase reading is done inline in this document, same convention
`.blackhole/plans/issue-496-design.md` used). `route.task_type: feature` at 80, `docs_impact:
TRUE` at 90, `security_review_required: FALSE` at 82 (genuine — this touches orchestration
process, not auth/authz/user-data), `route.ui: FALSE` at 95 (genuine — no UI surface).

**Ground truth verified this session** (grep, `/home/clumineau@e-xpertsolutions.lan/Documents/Git/perso/blackhole`):
zero existing touchpoints for `ai-review`, `workclaude`, `git-fix-pr`, or `ActionMan` anywhere
in `src/` — they appear only in `documentation/audits/mercure-parity-*.md`. `src/agents/implementer.md`
has no slash-comment-posting logic and no ActionMan awareness today. The `/git-fix-pr` posting
the issue describes is emergent worker behavior with no coded mechanism behind it — this design
is new machinery end to end, not a patch to an existing one.

**A prior verdict this design narrows, not reverses**: `documentation/audits/mercure-parity-matrix.md`
row PM-085 and `documentation/audits/mercure-parity-surface.md` §5e (2026-08-10) classified
"ActionMan bot polling" N/A for blackhole — "the reviewer *is* the review"; mercure's
user-invocable `git-pr fix` command has no equivalent surface in an orchestrator-internal
campaign. That verdict is about the **command surface** and still holds — this design adds no
user-invocable command. It resolves a distinct case that verdict never considered: a *consumer*
repo running ActionMan independently of blackhole's own review, which the campaign must respect
without a human ever typing a slash command. § Gate below stages an update to both audit rows so
a future kaizen `parity` hunt does not re-flag this as an unaddressed gap.

**Ruling check** (`rulings_revision: 4`): **R-001** (documentation floor) is directly reinforced
— this design adds a new ADR, an `ARCHITECTURE.md` Active Constraint, and a new owner ruling
(R-004, staged this session), all strengthening doc-tree integration rather than weakening it.
**R-002** (`merge_mode` no default) is not implicated — nothing here changes `merge_mode`
selection or its bootstrap gate; D5 below changes what runs *within* `leave-open`, not whether
`merge_mode` itself has a default. **R-003** (executive summary at decision gates) is the
standard this document and its §8 Gate section are written to meet. No conflict found —
`ruling_conflicts: []`.

**Pareto gating** (Step 5): Gain 8 (closes a real, owner-reported anti-pattern with an explicit
owner ruling behind it — campaign delegating fixes back to the bot it's supposed to be
resolving PRs in place of) × (11 − Effort 6) = **40** ≥ 30. Proceeds — matches the issue's
`size:m` label.

## 2. Options + Trade-off Matrix

Decision type: `architecture-choice` (`src/references/design-rubric.md`) — Risk 30,
Maintainability 25, Complexity 20, Reversibility 15, Consistency-with-existing-pattern 10.

**Option A — New sequential Merge-protocol step + cached campaign-level detection + reuse
`review_iteration` fix loop.** Detection cached at `queue.json` root
(`pipeline_detection: { actionman_workclaude, checked_at }`), refreshed once per turn in
`forge-sync.md`'s existing sync cadence. Verdict check as a new `merge-gate.md` §6
`pipelineVerdict()`, wired into `phase-loop.md`'s Merge protocol as **Step 0.6** (between the
existing Step 0.5 conflict preflight and Step 1 CI-wait) — mirrors the Step 0.5 precedent
(ADR-023) exactly: a new discrete step, not a 4th `mergeEligible()` condition. `needs_changes`
verdicts route through the *existing* `review_iteration` fix loop (same primitive
`ci-diagnosis.md` already reuses for CI-genuine-failure rounds — a third consumer, not a new
mechanism). New `implementer.md` clause forbids bot-invoking slash comments. `leave-open`'s
bypass note is narrowed (D5) so C2/C3 run there too. Sibling restack extends `merge-gate.md`
§3's existing `leave-open` drift-reconciliation carve-out.

**Option B — Dedicated parallel gate file + new `pr_fix_iteration` counter/escalation table,
fully separate from `review_iteration`.** A new standalone reference doc owns ActionMan
detection and verdict-checking; a new per-issue counter tracks ActionMan-driven fix rounds with
its own escalation table (mirroring but not reusing `review_iteration`'s structure); a dedicated
new restacking mechanism, separate from `merge-gate.md` §3.

**Option C — Fold the ActionMan verdict into `review-core.md`'s `isLgtm(issue)` as a 5th
criterion.** `isLgtm()` currently requires 4 conditions; C1 becomes condition 5 (when pipeline
detected, current HEAD carries `ai-review:LGTM`), making a PR structurally not-LGTM until
ActionMan also approves. Detection and the never-post-`/git-fix-pr` rule are unchanged from A;
only the wiring point differs.

**Rejected strawman D** — port mercure's `git-pr fix` as a new user-invocable command. Already
rejected on evidence (PM-085); not entered into the matrix.

| # | Option | Risk (30) | Maintainability (25) | Complexity (20) | Reversibility (15) | Consistency (10) | Weighted total |
|---|---|---|---|---|---|---|---|
| A | New step + reuse `review_iteration` | 4 | 4 | 4 | 4 | 5 | **4.10** |
| B | Parallel gate file + new counter | 2 | 2 | 2 | 3 | 2 | 2.15 |
| C | Fold into `isLgtm()` | 2 | 3 | 3 | 2 | 2 | 2.45 |

**Chosen: Option A.** Margin over runner-up (C): (4.10 − 2.45) / 4.10 = 40.2% — comfortably
past the 30% dominance threshold on the primary's own matrix; confirmed independently by both
blind critics below.

## 3. Adversarial Evaluation (via multiplicity — 2 blind `planner` critics, ADR-010 D4)

Both critics scored the same 3 options against the identical fixed rubric, blind to the
primary's Chosen field. Both independently converged on **Option A**, with **discriminating
CRITICAL** findings against both alternatives:

| Finding | Option | Severity | Critic(s) |
|---|---|---|---|
| Folding C1 into `isLgtm()` also feeds `merge-gate.md` §1 Condition 3 (`all(isLgtm(sibling))` for gated-batch), silently making every gated-batch sibling's merge depend on ActionMan approval too — an unscoped behavior change the issue never asked for | C | CRITICAL (discriminating) | Both |
| A parallel `pr_fix_iteration` counter/escalation table that "mirrors but does not reuse" `review_iteration` creates two independent state machines tracking the same underlying question, which can desync with no single source of truth | B | CRITICAL (discriminating) | Both |
| Redefining `isLgtm()` to require external-bot approval sits close to the issue's own explicit out-of-scope boundary ("never let campaign-reviewer LGTM substitute for ActionMan LGTM") — the inverse conflation of the same coupling risk | C | NOTABLE (discriminating) | Both |
| A dedicated new restacking mechanism duplicates `merge-gate.md` §3's existing `leave-open` carve-out and `merge-conflict-protocol.md`'s implementer-spawn resolution | B | NOTABLE/MINOR (discriminating) | Both |
| Sharing `review_iteration`'s single ceiling across blackhole-reviewer-BLOCK, CI-genuine-failure, and ActionMan-needs-changes rounds means combined rounds could hit the escalate-at-4/hard-ceiling-5 threshold faster than either source alone | A | MINOR (discriminating) | Critic A |
| Detection staleness (bounded one-turn lag on the cached flag; verdict checks exposed to the bot not having re-run yet on the latest push) is a property of the problem, common to all three options, not a differentiator | A (named there) | MINOR (domain-inherent) | Both |

None of the discriminating-CRITICAL findings landed on the winner (Option A) — both critics'
CRITICAL findings target B and C. The one MINOR discriminating finding against A (shared
`review_iteration` ceiling) is accepted per D3/§7 Assumption 3 below rather than dismissed.

`scripts/design-aggregate.ts` verdict (primary matrix + both critics' raw JSON +
§6 Refactoring Impact rows, `design_dominance_delta: 30`):

```json
{
  "status": "ready",
  "winner": "Option A",
  "reasons": [],
  "scorer_results": [
    { "scorer": "primary", "winner": "Option A", "margin": 40.24 },
    { "scorer": "critic_a", "winner": "Option A", "margin": 43.68 },
    { "scorer": "critic_b", "winner": "Option A", "margin": 32.93 }
  ]
}
```

All three scorers agree on the winner, all three exceed the 30% dominance delta, no
discriminating-CRITICAL finding lands on the winner, no `BREAKING` refactoring-impact row —
all four `aggregateDesign()` block conditions pass clean.

## 4. Component Decomposition

Genuinely multi-component — this design introduces a new detection→verdict→fix-loop boundary
spanning forge sync, the merge protocol, and the implementer.

```mermaid
flowchart LR
    A[forge-sync.md<br/>per-turn cadence] -->|gh label list scan<br/>ai-review: prefix| B[queue.json root<br/>pipeline_detection]
    B --> C[merge-gate.md sec6<br/>pipelineVerdict pr, queue]
    C -->|lgtm or not_detected| D[phase-loop.md<br/>Step 1 CI-wait]
    C -->|needs_changes /<br/>critical_issues| E[review_iteration += 1<br/>reused, ci-diagnosis.md precedent]
    E --> F[implementer spawn<br/>apply findings, never<br/>post /git-fix-pr]
    F -->|re-push| C
    G[merge-gate.md sec3<br/>leave-open drift reconcile] -->|observed human merge| H[restack sibling PRs<br/>reuse merge-conflict-protocol.md<br/>implementer spawn]
```

## 5. Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | Detection (forge-sync), verdict (merge-gate §6), fix-loop trigger (phase-loop Step 0.6), and implementer discipline each own one responsibility; none absorbs another's |
| KISS | ✓ | Reuses 4 existing primitives (root-cache-field convention, Step-0.5 discrete-step shape, `review_iteration`, `merge-conflict-protocol.md`'s implementer spawn) instead of inventing a 5th shape |
| YAGNI | ✓ | D7 — no new config toggle; no opt-out knob with no stated need (an opt-out would recreate the exact anti-pattern this issue reports) |
| DRY / V-INT-02 | ✓ | Zero new state machines; `pipelineVerdict()` is the only genuinely new function, and it has no existing analog to duplicate |
| Consistency with existing pattern | ✓ | Step 0.6 mirrors Step 0.5's precedent exactly; fix-loop reuse mirrors `ci-diagnosis.md`'s already-established `review_iteration` sharing; restack reuses `merge-conflict-protocol.md`'s implementer spawn verbatim |

## 6. Refactoring Impact Analysis

Grep-verified consumers (this session):

| Consumer | Classification | Note |
|---|---|---|
| `src/references/ci-diagnosis.md:151,153` (`review_iteration` shared-primitive statement) | TRANSPARENT | Confirms, does not change — the "not a separate CI-fix budget" framing already anticipates a third consumer |
| `src/agents/orchestrator.md:67,136` (`review_iteration` escalate-at-4+ precedent) | TRANSPARENT | Escalation table unchanged; ActionMan becomes a 3rd trigger source into the same counter |
| `src/references/phase-review.md:20-21` (BLOCK → increment `review_iteration` cycle) | TRANSPARENT | Existing BLOCK trigger unchanged; ActionMan `needs_changes` is an additional trigger routed the same way `ci-diagnosis.md` already routes CI failures (not through `phase-review.md`'s own reviewer spawn — through the identical queue-state transition) |
| `src/references/merge-conflict-protocol.md:12,128` (Step 0.5 trigger convention) | TRANSPARENT | Step 0.6 follows the identical discrete-step precedent; Step 0.5 itself is unchanged. D6's restack reuses this doc's existing `implementer` conflict-resolution spawn verbatim — no new resolution mechanism added here |
| `src/references/orchestrator-runtime.md:146` (`mergeEligible()` 3-condition citation) | TRANSPARENT | `mergeEligible()`'s existing 3 conditions are untouched — the new gate is a separate step, not a 4th condition |
| `src/references/merge-gate.md:10-14` (`leave-open` bypass note, "no Step 0.5" phrasing) | TRANSPARENT (behavior clarification) | D5 narrows this note's scope: `mergeEligible()`'s 3 admin conditions and the terminal `gh pr merge` call stay bypassed for `leave-open`; Step 0.5/0.6/1 (C2/C1/C3) now run there too, as a merge-readiness dry run. No code today asserts the old unconditional phrasing — this is a documentation correction to match the issue's explicit "C2/C3: Always" requirement, not a runtime break |
| `documentation/audits/mercure-parity-matrix.md:137` (PM-085), `documentation/audits/mercure-parity-surface.md` §5e | TRANSPARENT | Narrowed, not reversed (§1) — staged as a small prose amendment in §8 Gate below so a future `parity` kaizen hunt does not re-flag this as unaddressed |

3 or more affected consumers — see § Touch-Paths below for the consolidated Standard-track-style
list an implementer works from (this design routes straight to implement per the autonomy gate,
§8; there is no separate Standard-track plan pass).

## 7. Assumption Audit

| # | Assumption | What breaks if it's wrong |
|---|---|---|
| 1 | A repo-wide `ai-review:` label existing (not necessarily applied to this specific PR) is a reliable proxy for "ActionMan/workclaude is installed" | If ActionMan is installed but has never yet posted on any PR (fresh install, zero history), no `ai-review:*` label exists yet in the repo's label set and detection under-fires — same class of bootstrap gap the issue's own "equivalent pipeline markers documented by the consumer" fallback anticipates. Mitigated by keeping detection re-checked every turn (not a one-time campaign-start check), so the very next turn after ActionMan's first post picks it up |
| 2 | `review_iteration`'s existing 1–3/4+/5 escalation table is an acceptable shared ceiling for a third trigger source | If ActionMan-driven rounds turn out to be frequent and long-running in practice, PRs could hit human escalation from combined-source rounds meaningfully sooner than any single source alone intended — flagged by both critics as MINOR, accepted per the `ci-diagnosis.md` precedent (§3), revisit with real campaign data rather than pre-emptively widening the ceiling now (YAGNI) |
| 3 | A `gh label list` scan (or the `list_labels` MCP tool) is cheap enough to run unconditionally every turn without meaningfully adding to sync cost | Confirmed by precedent — `forge-sync.md` already makes comparable per-turn calls (label/milestone sync onto `queue.json`, `merge-gate.md` §3's drift reconciliation); this is one more call of the same shape, not a new class of forge traffic |
| 4 | Extending `leave-open`'s Step 0.5/0.6/1 dry-run (D5) doesn't change what "delivered-at-LGTM" means for campaign-complete counting — it only adds a truthfulness requirement to the existing annotation | If some downstream consumer of the `"delivered-at-LGTM"` notes string parses it for `merge_mode` alone (not the underlying `status`/`phase`), no change is needed there — confirmed by grep: `phase-loop.md` § Campaign complete only checks `gh pr list --state open` and the notes string's presence, not its exact wording |

## 8. Gate

`.blackhole/config.json` has `autonomy.mode: "full"` and no explicit `autonomy.design_autonomy`
key — per `config-template.md`'s contract note, an absent sub-field takes its own default
(`design_autonomy: true`). The autonomy gate is therefore active. Per `planner.md` §4.8, this
document's own judgment does **not** certify readiness — `scripts/design-aggregate.ts`'s
computed verdict is the sole source (§3 above): `status: "ready"`, winner `Option A`, all three
scorers exceeding the 30% dominance delta, no discriminating-CRITICAL finding on the winner, no
`BREAKING` refactoring-impact row.

`scripts/detect-doc-schema.sh index documentation/decisions/INDEX.md` → `schema=blackhole`.
`scripts/detect-doc-schema.sh frontmatter` against the most recent sibling ADR
(`ADR-024-v-pareto-code-split.md`) → **`schema=ambiguous`** (that file's frontmatter carries a
stray `scope: protocol` key — a mercure-only discriminator — alongside blackhole's own
`last_updated`/`review_trigger` keys, so both discriminator sets are present; `V-INT-01` WARN,
citing `documentation/decisions/ADR-024-v-pareto-code-split.md:4`, pre-existing and unrelated to
this issue). Three other siblings checked (`ADR-021`, `ADR-025`, `ADR-020`, `ADR-019`) all
resolve `schema=blackhole` cleanly, confirming ADR-024 is a one-off drift, not a repo-wide
convention change — `ADR-026` above is rendered in blackhole's own schema (no `scope:` key),
matching the confirmed majority.

**Cross-Cutting Heuristic (Trigger A)** applied to the ADR's Decision section: Breadth — governs
≥2 independent subsystems (forge-sync detection, merge protocol, implementer, review loop) → YES.
Enforcement stakes — violating it re-creates the exact protocol-confusion anti-pattern the issue
reports (campaign and bot both attempting to implement the same PR) → YES (borderline but
affirmative — this is a protocol-invariant class, not a style preference). Foreclosure — rules
out "delegate implementation to an external bot" as a category of future PR-fix strategy → YES.
Score 3/3 ≥ 2/3 → promoted; staged at `.blackhole/staged/677/architecture-active-constraint.md`,
no near-duplicate found in the live `ARCHITECTURE.md` § Active Constraints.

Staged this session (`docs_governance.enabled: true`, `docs_governance.write_governance: true`
both confirmed in `.blackhole/config.json`):

- `documentation/decisions/ADR-026-actionman-workclaude-merge-ready-gate.md` (new file)
- `documentation/decisions/INDEX.md` row (append)
- `ARCHITECTURE.md` § Active Constraints bullet (append, Cross-Cutting Heuristic above)
- `documentation/reference/product-principles.md` new ruling **R-004** (append) — verbatim
  quote, dated interpretation, `active` status, `rulings_revision` 4 → 5 bump required in the
  same commit (flagged explicitly in the manifest — this target's frontmatter-counter-bump
  requirement is not yet a documented `append_row` discriminator shape in `blackhole-state.md`,
  nearest precedent is the `ARCHITECTURE.md` bullet's citation-suffix discriminator)

All 4 entries recorded in `.blackhole/staged/677/manifest.json` per `blackhole-state.md` §
Staging.

### What the owner needs to decide (R-003 executive summary)

**What, in substance**: nothing — this gate resolved `ready` via the autonomy path
(`design-aggregate.ts`), so no `AskQuestion` is posted (`phase-plan.md` § Plan approval gate,
"Design track, autonomy gate ready" row). This block is included per `planner.md` §4.8's
unconditional requirement regardless of `status` outcome, for audit-trail parity with a
`blocked` design note.

**Why this gate fired**: `needs_design` resolved `TRUE` at confidence 85 (a genuine computed
value, not a cautious-default flip) — the issue's own body specifies a multi-file, cross-cutting
protocol contract (3-criteria merge-readiness, detection, behavioral prohibition, `leave-open`
scope correction) that a Quick/Standard-track plan would have had to guess the shape of.

**Evidence**: zero existing `ai-review`/`workclaude`/`git-fix-pr`/`ActionMan` touchpoints in
`src/` (grep, this session); `ci-diagnosis.md:151,153` (`review_iteration` reuse precedent);
`merge-conflict-protocol.md:12,128` (Step 0.5 discrete-step precedent); both blind critics'
independent CRITICAL findings against Options B and C (§3); PM-085 / §5e (prior N/A verdict,
narrowed not reversed).

**Per-option consequence, including the strongest case for what is not recommended**:

- **Option A (chosen)** — reuses existing primitives throughout; the honest cost is a shared
  `review_iteration` ceiling across three trigger sources (§7 Assumption 2), accepted on
  precedent rather than pre-emptively engineered around.
- **Option B** — strongest case: total isolation from blackhole's own review state, so an
  ActionMan-specific bug can never affect blackhole's own BLOCK-fix budget. Not chosen because
  both critics independently scored this **discriminating CRITICAL** — two counters tracking the
  same underlying "how stuck is this PR" question can desync with no single source of truth, and
  the codebase's own `ci-diagnosis.md` precedent already rejected this shape for an analogous
  problem.
- **Option C** — strongest case: a single boolean ("is this PR fully reviewed") is
  conceptually simpler than tracking two verdict sources through separate mechanisms. Not chosen
  because both critics independently scored this **discriminating CRITICAL** — `isLgtm()` feeds
  `merge-gate.md` §1 Condition 3's gated-batch sibling wait, so folding ActionMan in would
  silently gate every sibling's merge on it too, an unscoped change the issue never asked for.

## Touch-Paths

Feeds `<PLAN_CONTEXT>` at implementer dispatch (`orchestrator-delegation.md` § Planner gate,
point 2 reads `queue.json`'s `touch_paths`, currently `["src/references/**", "src/agents/**",
"scripts/**"]` — already broad enough to cover every file below; no `queue.json` edit needed,
planner does not write queue state).

- `src/references/forge-sync.md` — new per-turn ActionMan/workclaude detection step (D1)
- `src/references/queue-dag.md` — Schema: new root-level `pipeline_detection` field + Field
  rules row
- `src/references/merge-gate.md` — new §6 `pipelineVerdict()` (D2); §3 drift-reconciliation
  restack sub-step (D6); narrow the `leave-open` bypass note's scope (D5)
- `src/references/phase-loop.md` — new Step 0.6 in Merge protocol (D2); `leave-open` branch
  gates "delivered-at-LGTM" on `isLgtm() AND mergeReady()` instead of `isLgtm()` alone (D5)
- `src/references/merge-conflict-protocol.md` — extend § Trigger to name the two new call
  sites (leave-open dry run, post-human-merge restack) that now invoke it alongside Step 0.5
- `src/agents/implementer.md` — new binding clause: never post a bot-invoking slash comment;
  apply ActionMan findings via the existing standard workflow (D4)
- `src/references/blackhole-vcodes.md` — new `V-GITFIX-01` (BLOCK) row
- `src/agents/reviewer.md` — small new audit for `V-GITFIX-01` (PR comment-thread scan via
  `get_pr_activity`, gated on `pipeline_detection.actionman_workclaude`)
- `documentation/audits/mercure-parity-matrix.md`, `documentation/audits/mercure-parity-surface.md`
  — narrow (not reverse) the PM-085/§5e N/A verdict per §1/§6 above (small prose amendment)

plus all generated dist trees per `scripts/lib/build/targets.ts` for every `src/**` file above.

## Codebase Conventions

| Touchpoint | Existing convention | This design's usage |
|---|---|---|
| New discrete Merge-protocol step | `phase-loop.md` Step 0.5 (ADR-023) — delegate the algorithm to a dedicated `merge-gate.md`/reference-doc section, invoke as a numbered step between existing steps | Step 0.6 follows identically: algorithm in `merge-gate.md` §6, invocation is a one-line dispatch in `phase-loop.md` |
| Fix-loop routing at merge time | `ci-diagnosis.md` § Fix-loop routing — `phase: implement`, `status: ready`, `review_iteration += 1`, STOP merge steps, spawn `implementer` | Reused verbatim for ActionMan `needs_changes` verdicts — same queue-state transition, same counter |
| Campaign-level cached fact | `queue.json` root-level `refreshed_at`/`campaign_started_at` (`queue-dag.md` Schema) | `pipeline_detection` follows the identical root-level-field shape |
| Scope-matching / sibling scan | `merge-gate.md` §1 Condition 3 — `readScope(config)` + `issueMatchesScope()` (`scripts/forge-scope.ts`), never a second scope-matching implementation | D6's restack reuses the same drift-reconciliation §3 code path already scanning `leave-open` externally-observed merges — no new scope mechanism |
| Conflict resolution mechanics | `merge-conflict-protocol.md` — dedicated `implementer` conflict-resolution mode, mechanical/semantic classification | Reused verbatim by D5's leave-open dry run and D6's restack — no new resolution logic |
| Forge label/comment reads | `mcp__plugin_mercure_mercure-context__list_labels`, `get_pr_activity` MCP tools (already available to orchestrator/implementer/reviewer) | D1 detection and D2 verdict checks use these tools rather than raw `gh` shell-outs where the MCP tool covers the need (`V-INT-02`) |
| New V-code + severity table entry | `blackhole-vcodes.md` — one row per new rule, cites primary enforcement site; BLOCK/WARN two-tier | `V-GITFIX-01` (BLOCK) follows the same row shape as `V-GIT-01`/`V-BRANCH-02` (both procedural "never do X" rules with a reviewer-time audit) |

## Threat Model

**N/A — no genuine trust boundary.** This design touches orchestration/process logic (forge
label reads, queue-state transitions, an implementer behavioral clause) — no auth/authz surface,
no user data, no new externally-reachable endpoint. `route.security_review_required: false` at
confidence 82 (genuine, not a flip) confirms this. The nearest adjacent concern — a bot-invoking
slash comment being posted where it shouldn't — is a **process-discipline** failure (D4,
`V-GITFIX-01`), not a security vulnerability; it has no attacker, no exploit path, and no data
at risk. No `## Threat Model` STRIDE table is warranted.
