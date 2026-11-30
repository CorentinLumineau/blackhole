---
issue: 439
plan_base_commit: b2e764a
track: design
task_type: architecture
ui_gate: null
rulings_checked_at: 4
type: analysis
status: current
review_trigger: "on ADR acceptance"
created: 2026-08-07
last_updated: 2026-08-07
---

# Design: Review depth — single reviewer vs mercure's 7-agent swarm (#439)

## 1. Requirements Framing

Router computed `needs_design: true` at confidence 92 — a genuine true, not a cautious flip,
because superseding an **accepted** ADR (ADR-003) is architecturally significant by definition,
not because a swarm is obviously the right answer.

Established facts (do not re-derive):

- blackhole spawns **one** `reviewer` per PR, then deterministic `scripts/review-aggregate.ts`.
  No LLM aggregator (`review-core.md`).
- mercure's `x-review` fans out up to 7 parallel agents + a dedicated `x-synthesizer` that
  promotes severity on multi-agent agreement.
- `V-SEC-07` ("adversarial re-verification — each security finding independently re-checked")
  is **self-applied only** today: the single spawn's own prompt instructs it to run a second,
  self-adversarial check on its own findings (`review-core.md` § Security-mode review step 5).
  The promise as literally worded is not structurally satisfied — a reviewer grades its own
  homework.
- `documentation/decisions/ADR-003-synthesizer-removal.md` is **accepted**. Any option that
  reinstates cross-correlation as an LLM hop supersedes it; that supersession is implementation
  work for a follow-up PR, not this design.
- `scripts/review-aggregate.ts` is mid-flight under PR #493 (issue #485): it now threads
  `recheck[]` through both dedup exclusion and `lgtm` computation, adds `Finding.id?`, and
  returns `unresolved_recheck[]` (fail-loud on unmatched `finding_id`). Any option touching this
  file is designed against that shape — verified from the actual diff
  (`b2e764a..3f08ce0`), not assumed.

Issue-stated acceptance criteria (owner's own framing, evaluated — not rubber-stamped — in
§ 2-3 below):

1. Fan-out is more than one lens for at least security-touching **and** Standard/Design-track
   cases.
2. `V-SEC-07`'s promise is structurally satisfied or the code is amended to match reality.
3. Fan-out is proportional (route/track/size-scaled), not a flat 7.
4. Cross-correlation/severity-promotion is defined wherever more than one lens runs.
5. Issue's own constraint: cost matters; a proportional design beats mercure's flat 7.

AC1 bundles two claims of different evidentiary weight — security-touching (where a literal
false promise exists today) and Standard/Design-track (where no gap has been observed). § 2-3
treats them separately rather than accepting the bundle as a single requirement.

## 2. Steelmanning ADR-003 First

ADR-003 removed `bc-synthesizer` (an ADR-002 LLM aggregation hop) for three stated reasons:

1. No demonstrated ledger benefit from LLM cross-correlation or `multi_source` promotion.
2. Pass-through behavior on most reviews — the reviewer already emits structured JSON.
3. Extra subagent latency and cost per PR **with no parallel multi-reviewer swarm in v1**.

The strongest case for that removal, reconstructed from first principles rather than the ADR's
own summary: an LLM aggregation hop exists to reconcile *disagreement* — conflicting findings
from independent sources that a human (or a script) cannot mechanically resolve because the
resolution requires judgment. With exactly one source, there is nothing to reconcile. A
dedicated LLM role whose entire purpose is cross-source judgment, fed a single source, has zero
judgment calls to make — it can only pass the JSON through unchanged (reason 2) at the cost of
an extra spawn (reason 3), which is exactly what ADR-003 observed happened. That is not a
temporary shortcut that happened to be true in v1; it is a structural mismatch between the role
and the topology, and it stays true for as long as the topology stays single-source.

**This reasoning does not fully generalize to "adopt a swarm," and the revisit condition says
so explicitly**: "Re-introduce a dedicated aggregation agent only if blackhole adopts parallel
multi-reviewer swarms (2+ independent reviewers per PR)." The ADR itself anticipated this
exact fork and pre-committed to revisiting — but revisiting the *aggregation-agent* question,
not to reinstating one automatically. The question this design must answer is narrower than
"was ADR-003 wrong": it is "does the specific gap in #439 (V-SEC-07's unmet promise) require
2+ independent reviewers, and if it does, does N-way aggregation still need to be an LLM hop,
or does the mechanical severity-max dedup ADR-003 kept prove sufficient even at N>1?"

§ 6 (Refactoring Impact) shows `dedupeFindings`'s existing severity-max-on-matching-key merge,
already exercised across two chained calls via `priorFindings` (that is exactly how recheck-mode
threads a prior pass's findings through a fresh pass today), composes cleanly across N reviewer
outputs with **zero new aggregation code** — it is called once per lens, threading the growing
finding set through `priorFindings`. That finding directly reinforces ADR-003's core empirical
claim (mechanical dedup suffices, no demonstrated LLM-aggregation benefit) *even in a 2+-reviewer
topology*, which is the one condition ADR-003's own revisit clause named as the trigger to
reconsider. The reasonable reading of the revisit clause, applied honestly, is "reconsider
whether one is needed" — and for the specific gap in front of us, the answer this design reaches
is no, not "reconsider" meaning "assume yes."

**Conclusion: ADR-003 was correct when written and remains correct for the review topology this
design recommends (§ 5). It is not being superseded.** If the campaign later adopts a genuine
open-ended multi-lens swarm (Option D/E below) where reconciling *disagreement* rather than
*severity max* becomes the actual bottleneck, that would be the moment to re-open ADR-003 — not
now, and not on the strength of this issue's evidence.

## 3. Options + Trade-off Matrix

Columns: Complexity, Cost multiplier (campaign-wide, quantified in § 3b), Closes V-SEC-07 gap,
Consistency with ADR-003's still-valid reasoning, Reversibility.

| # | Option | Complexity | Cost multiplier | Closes V-SEC-07 | ADR-003 consistency | Reversibility |
|---|--------|-----------|-----------------|-------------------|----------------------|----------------|
| A | Do nothing — amend `V-SEC-07`'s wording to describe self-check reality | Trivial | 1.0x (0 new spawns) | No — downgrades the promise instead of closing the gap | Fully consistent | Trivial |
| **B** | **Narrow verification-only second spawn, security-mode PRs only (RECOMMENDED)** | **Low** | **~1.08x** | **Yes — genuine independent adversarial re-check** | **Fully consistent (reuses recheck-shaped mechanism)** | **High — single new field, scoped trigger** |
| C | N=2 full-audit reviewers + extended deterministic aggregate, scoped to Standard/Design track | Medium | ~1.46x | Indirectly (broader coverage, not targeted at V-SEC-07) | Consistent (still mechanical dedup) | Medium |
| D | N reviewers + reinstated LLM synthesizer (supersede ADR-003) | High | ~1.5-2x + synthesizer spawn each pass | Indirectly | Directly contradicts § 2's still-valid reasoning | Low — new agent role to remove later |
| E | Full mercure parity — flat 7 agents + synthesizer, every PR | High | ~8x | Yes, incidentally | Directly contradicts § 2 and the issue's own cost constraint | Low |
| F | Repurpose `investigator` as the adversarial verifier instead of a second `reviewer` | Low | ~1.08x (same as B) | Yes | Consistent | Medium — blurs `investigator`'s SRP |

### 3b. Cost quantification (not hand-waved)

Baseline today, read from live campaign state (`.blackhole/queue.json`, 101 issues):
58 merged, 22 ready, 18 blocked, 2 in-flight, 1 closed → 42 issues still to review at least
once. Of 20 issues with a computed `route` object so far, 4 (20%) resolved
`security_review_required: true`; extrapolating that rate across the remaining unrouted issues,
expect roughly **1 review spawn per issue, ~20% of them at `premium` tier** (today's existing
`security_review_required → premium` bump, `model-routing.md`) — that is today's baseline, not
a proposed change.

Of 63 non-hunt plan files on disk, 26 are `track: standard`, 3 are `track: design`, 26 `track:
quick`, 8 `track: skip` → **Standard+Design ≈ 46% of issues**. This is the denominator Option
C's multiplier is computed against.

- **Option B**: marginal spawn only on the ~20% security-mode subset, and that spawn is
  narrower than a full audit — it receives the primary's already-flagged findings plus an
  attempt-to-disprove instruction, not the full diff (§ 5), so its token footprint is a fraction
  of a full review pass, not a full duplicate. Campaign-wide: `1 + 0.20 × (~0.4 relative size)`
  ≈ **1.08x** total review-phase spend.
- **Option C**: a second **full-audit** reviewer on 46% of issues: `1 + 0.46 × 1.0` ≈ **1.46x**.
- **Option D**: same fan-out as C plus one synthesizer spawn on every multi-lens pass (46% of
  issues): roughly **1.5-2x** review-phase spend depending on synthesizer prompt size, plus a
  new agent to maintain.
- **Option E**: mercure's own documented shape is 7 parallel agents + 1 synthesizer = 8 spawns
  per pass vs today's 1, on **every** PR, security or not, Standard/Design or not: **~8x**
  review-phase spend campaign-wide. Against the stated campaign priority (reduce token
  consumption, prefer sonnet-tier workers), this is the option the issue's own "Constraints"
  section already flags as unlikely to be worth it, and the quantification agrees.

### 3c. Finding-yield evidence this campaign has actually produced

The one hard, in-repo data point (`.blackhole/campaign-checkpoint.md` "The recheck that earned
its keep"): PR #470's round-2 fix was verified fixed on all 8 named findings, **and the same
single reviewer's recheck-mode regression scan caught a new BLOCK the fix itself introduced** —
a boundary-character rewrite that closed one evasion vector while opening another
(command-substitution/subshell/backtick wrappers), confirmed by round-3 executing the compiled
regexes (0/12 pre-fix, 12/12 post-fix) rather than reading the diff. This catch happened with
**zero** multi-lens fan-out — it is the existing recheck-mode mechanism doing its job. It is
evidence *for* the current single-reviewer design's structural soundness on the general
catch-rate question, and it is evidence *against* the premise that Standard/Design-track PRs
are currently under-caught for lack of a second lens (no counter-example — a Standard/Design-track
PR that shipped a bug a second lens would plausibly have caught — appears anywhere in the ledger
or checkpoint history reviewed for this design).

The gap this campaign has actually surfaced is narrow and specific: **V-SEC-07's literal wording
promises independence that the code does not structurally provide.** That is a real defect
(false advertising in a binding rule file, functionally). It is not evidence of a general
catch-rate problem across all review lenses.

## 4. Recommended Option: B (narrow verification-only second spawn, security-mode only)

**Mechanism**: when `route.security_review_required` resolves `true` (the existing
confidence-gated trigger in `review-core.md` § Security-mode review, unchanged), after the
primary `reviewer` returns, spawn a **second, independent `reviewer` instance** — same agent
identity, no new role — with a narrower prompt: it receives only the primary's
`V-SEC-*`-tagged findings (not the full diff context) and is instructed to attempt to disprove
each one (reproduce or refute the attack scenario), returning a verdict per finding using a
schema shaped exactly like the existing `recheck[]` array (`{finding_id, verdict:
"confirmed"|"refuted", evidence}` — a sibling field, not a repurposing of `recheck[]` itself,
since `recheck[]` already has a fixed meaning tied to fix-verification).

This reuses three things that already exist rather than building anything new: the `reviewer`
agent identity (no new agent — `V-INT-02`), the recheck-shaped verdict-array pattern PR #493
just proved out for a structurally identical problem (verify a claim about a named prior
finding, fail loud on an unmatched id), and `dedupeFindings`'s severity-max merge via
`priorFindings` chaining for the (rare) case the second spawn's scan also surfaces a new finding
of its own.

**Interaction with post-#493 `review-aggregate.ts`**: the orchestrator calls
`aggregateReview` once as today for the primary pass. The verification spawn's `confirmed`
verdicts require no aggregate-script change — the primary's findings already carry the correct
severity. A `refuted` verdict downgrades that specific finding to `WARN`/`NOTE` before the
existing `applyConfidenceGate`+`dedupeFindings` pipeline runs, mirroring exactly how
`resolveRecheckExclusions` already special-cases a named `finding_id` before the general dedup
path — same shape, new field name, zero change to `dedupeFindings`/`applyConfidenceGate`
themselves. This is a small, additive change to `aggregateReview`'s input handling, not a
rewrite, and it is designed against the file's current (post-#493) shape as read from the
actual diff, not assumed.

**Model tier**: the verification spawn stays at `standard` (sonnet), not the `premium`
(opus) tier the primary security-mode reviewer gets bumped to by `model-routing.md`'s existing
rule. Its task — attempt to disprove a short, already-scoped list of named findings — is
narrower and more mechanical than the primary's open-ended exploitability audit, so
cheapest-capable discipline (the campaign's own standing model-routing principle) argues for
`standard`, not automatic tier-matching to the primary. Flag this choice explicitly for the
approving human: it is a genuine design decision, not a default.

**What this does NOT do**: it does not touch Standard/Design-track PRs without a security
finding, it does not reinstate a synthesizer, and it does not supersede ADR-003 (§ 2). It closes
exactly the falsifiable gap #439 identified — V-SEC-07's independence promise — at the lowest
cost of any option that closes it for real.

**Deviation from the issue's literal AC1 (Standard/Design-track fan-out) — explicit and
flagged for approval**: this design does not add a second lens to non-security Standard/Design-
track PRs. § 3c found no evidence of a gap there, § 3b prices it at +46% of review-phase spend
campaign-wide, and the Pareto gate (`V-PARETO-02`, `blackhole-vcodes.md`) does not clear that
bar without a demonstrated miss. Recommendation: leave AC1's Standard/Design-track clause
**unimplemented for now**, revisit if a Standard/Design-track PR is ever shown to have shipped a
defect a second lens would plausibly have caught (the same evidentiary bar Option C/D/E would
need to clear to be worth their cost). This is the one place this design's recommendation
diverges from the issue's own stated acceptance criteria, and it needs the human's explicit
sign-off, not silent adoption.

## 5. Adversarial Evaluation

Strongest objections to Option B, addressed directly:

- **"A second `reviewer` spawn fed only the primary's findings can't catch what the primary
  missed entirely — it can only re-check what was already flagged."** True, and this is a real
  limitation, not a flaw in reasoning about the option. Option B closes V-SEC-07's specific
  *independence* promise (re-verify a flagged finding independently) — it does not and cannot
  close a general "second pair of eyes on the whole diff" gap, which is what Option C/D/E would
  address instead. § 3c's evidence found no demonstrated instance of that broader gap; if one
  surfaces, Option C is the documented next step (§ 3).
- **"Two `reviewer` spawns against the same PR are not obviously 'independent' if they're the
  same agent definition."** Independence here means *process* independence (two separate context
  windows, one seeing only the narrowed finding list and never the primary's full reasoning
  trace, instructed to actively disprove rather than confirm) — the same meaning V-SEC-07's own
  wording ("independently re-checked") most plausibly intends, and a materially different
  process from today's single-instance self-check. It is not organizational independence (a
  different agent identity), which Option F would provide at identical cost — worth noting as a
  close second choice, rejected only on SRP grounds (§ 3, Option F row).
- **"46% of issues going unreviewed by a second lens (Option C rejected) is exactly the risk
  the issue was filed to close."** The issue's filed risk was specifically framed around
  `V-SEC-07`'s broken promise and the `merge_mode: immediate` compounding factor — both apply
  to security-touching PRs, which Option B does cover. The issue's AC1 additionally names
  Standard/Design-track, but that clause is the issue author's own proposal, not a verified
  finding from the router or from campaign evidence (§ 1's framing distinction). Flagging it
  for explicit human sign-off (§ 4) rather than silently adopting or silently dropping it is the
  correct resolution of that tension, not an evasion of it.

## 6. Component Decomposition

Single new interaction added to an existing pipeline (verification spawn → orchestrator →
`review-aggregate.ts`); no new component/service boundary is introduced (no new agent, no new
script file). N/A for a full decomposition diagram — the shape is a second call of an existing
component, not a new component.

## 7. Refactoring Impact Analysis (`scripts/review-aggregate.ts`, post-#493 shape)

Grep for consumers of `aggregateReview` / `AggregateOutput` / `ReviewerInput` (scoped to
`src/**`, `scripts/**`, per resource-frugal execution — no recursive filesystem walk):

| Consumer | Classification | Note |
|----------|-----------------|------|
| `src/references/review-core.md` § Aggregate invocation (CLI contract: `--reviewer-file`, `--issue-ref`, `--pr-ref`, `--prior-file`) | TRANSPARENT | Option B adds an optional new input (verification verdicts) via a new flag or field on the reviewer-file JSON, not a change to existing flags |
| `src/references/worker-schemas.md` § Review aggregate (output schema) | DEPRECATION-adjacent — additive only | `AggregateOutput` gains no new *required* field under Option B (verification verdicts feed severity adjustment before the existing pipeline runs, not a new top-level output key) — genuinely additive, not breaking |
| `src/agents/reviewer.md` § Output Format (`recheck[]` schema) | TRANSPARENT | Option B introduces a sibling field for the verification spawn's own output, distinct from `recheck[]` — existing `recheck[]` consumers (recheck-mode passes) are untouched |
| `src/references/orchestrator.md` / `phase-review.md` review checklist steps | DEPRECATION | Orchestrator gains one new conditional dispatch step (spawn verification instance when security-mode) — additive to the existing checklist, not a rewrite of it |
| `src/references/blackhole-vcodes.md` V-SEC-07 row | TRANSPARENT (wording only) | Row's description becomes literally true under Option B without changing its severity or code |

Fewer than 3 consumers require behavior changes (the CLI contract and existing `recheck[]`
consumers are untouched) — below the `## Dependency Blast-Radius` promotion threshold used
elsewhere in this campaign's Standard-track plans, consistent with that convention.

## 8. Assumption Audit

| Assumption | Status | Note |
|------------|--------|------|
| The `security_review_required` route flag correctly identifies the PRs where independent re-verification matters most | ✓ Validated | Same flag `review-core.md` § Security-mode review already gates the exploitability-audit block on; no new detection logic introduced |
| A narrower, findings-only prompt for the verification spawn is materially cheaper than a full-diff audit | ~ Contestable | Directionally true (less context to load) but the ~0.4 relative-size figure in § 3b is an estimate, not a measured token count from a real spawn — first live security-mode PR under this design should be spot-checked against actual token usage |
| No Standard/Design-track PR has shipped a defect a second lens would have caught | ◐ Blind spot | This is an absence-of-evidence claim from a review of the checkpoint/ledger, not an exhaustive audit of every merged PR's downstream behavior — a real blind spot if such a defect exists but was never traced back to a review-depth cause |
| `dedupeFindings`'s severity-max-on-key merge is the right model for "verification disagreement" (refute → downgrade) rather than "independent scan agreement" (promote) | ✓ Validated | These are different operations by design in Option B — verification explicitly downgrades a *named* finding pre-dedup (mirroring `resolveRecheckExclusions`'s existing pre-dedup special-case), it does not rely on dedup's own severity-max logic to do that work |
| ADR-003's "no demonstrated benefit from LLM cross-correlation" claim still holds once a second spawn exists in the pipeline | ✓ Validated | § 2 traces this through explicitly: Option B's aggregation need (disagreement on a named finding) is mechanical (matched-id lookup, not judgment), same class of operation ADR-003 already found sufficient without an LLM hop |

## References

- `documentation/decisions/ADR-003-synthesizer-removal.md` — accepted, not superseded by this
  design (§ 2)
- `src/references/review-core.md` § Security-mode review, § Recheck mode, § Aggregate
  invocation
- `src/agents/reviewer.md` §§ 5 (recheck-shaped precedent), 13 (Recheck-Mode Compliance), 16
  (Threat Model Audit — same stamp-audit shape reused conceptually)
- `scripts/review-aggregate.ts` — read at commit `3f08ce0` (PR #493 / issue #485 diff against
  `b2e764a`), the shape this design is built against
- `.blackhole/campaign-checkpoint.md` § "The recheck that earned its keep" — the finding-yield
  evidence cited in § 3c
- `.claude/skills/blackhole/references/model-routing.md` — `security_review_required → premium`
  bump rule, cited unchanged in § 4's model-tier discussion
