---
issue: 485
plan_base_commit: 3b229b6
track: design
task_type: bugfix
ui_gate: null
rulings_checked_at: 4
---

# Design: review-aggregate dedup key silently discards a same-file:line regression

## 1. Requirements Framing

**Routing context** (R-00016): `needs_design: true` at confidence 82 — a genuine computed
true, not a cautious-default flip. The issue itself defers a choice among four named candidate
dedup semantics to the plan; that choice IS the design work. `needs_analysis: true` (55,
cautious default — no separate analysis note exists for this issue; codebase reading below is
done inline). `task_type: bugfix`, `plan_mode: quick` (72, clean local-analyze boost) — meaning
the *code change itself* is small and well-scoped; what's expensive is the semantics decision,
not the diff size.

**The defect, restated in one paragraph**: `scripts/review-aggregate.ts` keys findings on
`(vcode, file, line, issue_ref)`. On a same-key collision it keeps the finding with the
strictly-higher `severityRank`; on a **tie** (equal severity — the common case for a BLOCK
regression introduced while fixing a BLOCK finding), it silently keeps the **first-seen** entry
in merge order (`[...prior, ...stamped]`, so a stale prior/ledger row always wins a tie over a
fresh reviewer finding). This fired for real on PR #470 / issue #447, turn 3: round-1 finding
F-00046 (`V-SEC-02` BLOCK, fixed by commit `94ca81a`) and a genuinely distinct BLOCK regression
introduced by that same fix, at the identical `file:line`, collided and merged — the regression's
description was discarded and the already-fixed round-1 text survived into the aggregate output.
`lgtm: false` / `blockers_count: 1` still held (the merge door stayed shut), but the aggregate's
`findings[]` array — the thing `phase-review.md`'s checklist instructs the orchestrator to
append to the ledger verbatim — no longer named the actual open defect. It was caught only
because the orchestrator hand-diffed the aggregate against the raw reviewer JSON.

**Why this is a design-track issue, not a one-line fix**: there are at least four structurally
different ways to stop this (extend the key, use `recheck[]` state, preserve-on-merge, or
refuse to merge silently), each with a different blast radius across the four surfaces that
must stay in agreement (`review-aggregate.ts`, `review-core.md` § Dedup key, `findings-ledger.md`,
`phase-review.md`'s checklist line), and each with its own new failure mode. Picking one without
laying out the trade-offs would just relocate the "silently wrong" property, not remove it.

**Ruling check** (`documentation/reference/product-principles.md`, `rulings_revision: 4`): no
conflict. R-001 (documentation floor) is satisfied — every option below requires touching the
doc surfaces in lockstep, consistent with the floor. R-002 (`merge_mode` no silent default) is
not implicated — this defect doesn't touch merge-mode selection. R-003 (decision gates carry an
executive summary) is the standard this artifact itself is written to meet at the human approval
gate below.

## 2. Options + Trade-off Matrix

Columns: **Effort** (surfaces touched + new plumbing), **Closes the recheck blind spot**
(does it actually prevent turn-3 specifically), **Residual silent-failure risk** (does the
remedy have its own way of reproducing the original bug), **Consistency with existing pattern**
(does it reuse something the codebase already has, e.g. the `LOW_CONFIDENCE_CAVEAT_RE`
idempotency-marker precedent already in this file).

| # | Option | Effort | Closes recheck blind spot | Residual silent-failure risk | Consistency |
|---|--------|--------|---------------------------|-------------------------------|--------------|
| 1 | Extend key with round discriminator | High (new ledger schema field) | Yes, if wired correctly | Medium — write-time ledger dedup (findings-ledger.md step 3) doesn't know about rounds unless also changed | Low — no existing round-tracking-per-finding precedent |
| 2 | Never merge across a `recheck` verdict | Medium (thread `recheck[]` + ledger `id` into aggregate) | Yes, precisely | Medium — silently degrades to today's bug if `finding_id` linkage breaks | High — reuses data the reviewer already emits |
| 3 | Merge-but-preserve (`superseded_summaries[]`) | Low (no new inputs, additive field) | Partially — data survives, but operational blind spot may not | Medium-High — nothing forces anyone to read the preserved field | Medium — additive field is a common ledger pattern |
| 4 | Fail loudly on non-identical collision | High (new output shape, new LGTM interaction, new checklist branch) | Yes, and generalizes beyond recheck | Low for false negatives, but introduces false-positive noise | Low — no existing similarity-scoring code in this script |
| 5 | Content-addressed key (similarity-in-key) | High (same similarity machinery as #4, plus key-shape change) | Yes, automatically | Inherits both #1's and #4's failure modes at once | Low |

### Option 1 — Extend the dedup key with a round discriminator

**Steelman**: cheapest change to *state* — one more field in the key tuple. It directly
separates "this collided because it's the same review pass re-emitting the same defect" from
"this collided because it's a new pass." Round-scoping is a concept the codebase already tracks
at the *queue* level (`review_iteration` on `queue.json`), so it isn't a foreign idea.

**Why it's more expensive than it looks**: `findings-ledger.md`'s schema has **no
per-finding `review_iteration` field today** — only `phase`. To make this work, a ledger row
must carry the iteration it was raised in, the orchestrator must persist that at append time,
and `--prior-file` must carry it through with fidelity into the next aggregate run. That's a
ledger schema addition, not a one-line key change — bigger than Option 2's reuse of `id`, which
the ledger already has.

**Failure mode**: a finding legitimately re-reported unfixed across rounds (nothing changed,
reviewer just re-flags it because the fix commit didn't touch it) now produces a **new** ledger
row every round instead of collapsing to one — up to 5 duplicate rows for the same open defect
before the iteration ceiling (`review-core.md` § Review iteration budget) forces escalation.
Worse: `findings-ledger.md` step 3's write-time jq dedup check is a **second, independent**
dedup gate that keys strictly on `(vcode, file, line, issue_ref)` — it has no visibility into
`review_iteration` unless it too is changed. If only `review-aggregate.ts` is updated, the
orchestrator's ledger-append step would still silently collapse the "new" round-N row into the
existing row on write, because the append-time check doesn't know rounds exist. This option is
incomplete unless the schema change lands on **both** sides of that boundary — the exact
cross-surface-agreement risk the issue calls out.

### Option 2 — Never merge across a `recheck` verdict (issue's stated preference)

**Steelman**: this is the most semantically precise remedy — it asks "is this the *same*
finding, resolved or not," using the one signal that actually encodes that (`recheck[]`,
`worker-schemas.md` § Reviewer), rather than a proxy like round number or text similarity. It
touches **only** the recheck-mode path: a normal full-review pass with no `recheck[]` array
behaves identically to today, so the change carries zero risk to the common (non-recheck) case.
It composes with a pattern already present in this file — the `LOW_CONFIDENCE_CAVEAT_RE`
idempotency marker is exactly this kind of "recognize a prior pass's artifact and don't
re-collide with it" logic, just for a different signal.

**Mechanics**: when a prior finding's ledger `id` appears in the reviewer's `recheck[]` with
`verdict: fixed`, exclude that prior finding from the collision set entirely before running
`dedupeFindings` — any new finding sharing its key is then unopposed and survives as its own row.

**Failure mode — and it is real, not hypothetical**: this requires (a) the `Finding` type
gaining an optional `id` field, (b) `--prior-file` rows actually carrying the ledger `id` (today
this is an **undocumented convention** — no committed code builds `--prior-file`; the
orchestrator constructs it from its own reading of `review-core.md` § Aggregate invocation,
which currently says nothing about `id`), and (c) the reviewer's `finding_id` correctly naming
that same id. If any one of (a)-(c) is missing or mismatched, the bypass silently never fires
and **the original bug reproduces exactly**, gated behind the one scenario where it hurts most.
An option whose own failure mode is a silent recurrence of the bug it exists to fix needs a
backstop, not blind trust in the linkage — see Recommendation below.

### Option 3 — Merge-but-preserve (`superseded_summaries[]`)

**Steelman**: cheapest and lowest-risk in terms of *new invariants*. No new inputs are needed
(doesn't touch `recheck[]`, doesn't need a ledger `id` threaded through, doesn't need a new
ledger schema field beyond one additive array). On a collision, the losing summary is appended
to a `superseded_summaries[]` field on the surviving row instead of being dropped — nothing is
byte-for-byte lost, ever, regardless of *why* the collision happened. It literally satisfies the
issue's own AC1 language: "attributable to a distinct row **or an explicitly preserved field**."

**Why it may not close the actual problem**: the issue's title and body are about an
*operational* blind spot, not a data-retention one — "had the orchestrator appended the
aggregate output verbatim... the implementer would have been re-dispatched against a finding it
had already fixed, with the real regression invisible." Tucking the regression into
`superseded_summaries[]` on a row whose primary `summary` still reads as the *stale, already-fixed*
text (ties still resolve first-seen-wins under this option, unless paired with a tie-break
change) reproduces exactly that operational failure — the orchestrator can append the row
verbatim, see a `summary` that reads "already fixed," and never surface the array field, exactly
as almost happened in turn 3. The naming is also backwards for this scenario: the *newer* finding
(the actual open regression) is the one being called "superseded," when it's the older, resolved
one that should be. This option is honest and cheap, but on its own it converts a **data-loss**
bug into a **findability** bug — smaller, but not zero, and arguably the kind of bug that is
*harder* to notice because it looks fixed.

### Option 4 — Fail loudly on a non-identical collision

**Steelman**: the most robust option against *future*, not-yet-imagined collision scenarios,
because it doesn't try to model *why* two findings collided (round, recheck-verdict, or anything
else) — it operates purely on the one signal that actually indicates data-loss risk: **the two
colliding summaries say materially different things.** That is a superset of the recheck
scenario named in this issue; it would also catch a same-key collision from a completely
unrelated pipeline change nobody anticipated. Applied to the turn-3 case specifically: the
round-1 summary ("...evaded by four idiomatic spellings of its own headline case...") and the
regression summary ("...boundary character... command-substitution / subshell / backtick
spellings evade both blockPatterns and warnPatterns") describe different evasion vectors in
different terms — a reasonable similarity threshold would flag this pair correctly.

**Cost**: the heaviest-touch option. It changes `AggregateOutput`'s shape (a new "collision
needs disambiguation" state), which means `worker-schemas.md` § Review aggregate needs a new
field, the LGTM definition (`review-core.md`) needs to treat an unresolved collision as
never-`lgtm: true`, and `phase-review.md`'s checklist needs a new branch. It also needs a
similarity function that doesn't exist in this codebase today — a genuinely new piece of logic,
not a reuse of an existing signal. **Failure mode**: too loose a threshold silently reproduces
today's bug on borderline phrasing; too tight a threshold turns routine reworded re-flags into
disambiguation stalls, adding friction to the `review_iteration` budget (which already treats
iteration 4+ as an expensive escalation-to-user event) for cases that were never actually
ambiguous.

### Option 5 — Content-addressed key (similarity folded into the key itself), not named in the issue

**What it is**: instead of gating on round or on `recheck[]`, extend the dedup key with a
normalized-summary fingerprint, so two findings only collide (and go through the
severity-tie-break merge) when they are *also* judged near-identical in content. A same-defect
re-flag across rounds still collapses to one row (desired); a same-key-different-content
collision like turn 3's is never in the same bucket to begin with, no human/orchestrator
disambiguation step required.

**Steelman**: fully automatic — no dependency on `recheck[]` wiring (Option 2's fragile
linkage) and no forced per-round row proliferation for genuine re-flags (Option 1's ledger
bloat). It resolves the ambiguity Option 4 raises rather than surfacing it.

**Why it's not the pick**: it needs the *exact same* similarity-scoring machinery as Option 4
(new code, no existing precedent) while inheriting the failure modes of **both** Option 1 and
Option 4 at once, just at lower frequency: a false negative (different defects judged similar)
silently under-collapses exactly like today's bug; a false positive (same defect judged
different) silently duplicates rows exactly like Option 1's blind spot. And because it resolves
automatically with no diagnostic surfaced anywhere, a misfire is **harder to detect** than
today's bug — engineers will trust "we fixed dedup" and stop hand-diffing the aggregate output,
which is precisely the safety net that caught turn 3 in the first place. This is scope beyond
what a narrow, well-understood trigger (recheck mode) needs — a V-KISS-01/V-YAGNI-01 concern:
inventing fuzzy-matching machinery for a problem that a much smaller, exact signal (`recheck[]`)
already solves for the case that actually occurred.

## 3. Adversarial Evaluation

> **Process note (transparency, not a shortcut)**: planner.md § Design Track subsection 3 calls
> for spawning 2 additional parallel `planner` invocations as blind critics, scored against a
> fixed rubric via `scripts/design-aggregate.ts`. The `Agent` tool is not present in this
> session's toolset, so that multiplicity step could not run. What follows is a single-pass
> self-adversarial critique instead — the same content-shape (failure mode + cost per surviving
> candidate), but without independent blind scoring. The human reviewer at the approval gate
> below should weigh the trade-off matrix and steelman/critique text on their own merits rather
> than treating this as an aggregated multi-scorer verdict — no `design-aggregate.ts` verdict
> artifact exists for this issue (consistent with `autonomy.design_autonomy` being absent from
> `.blackhole/config.json`, which independently forces the unconditional `status: blocked`
> path below regardless).

Per-option failure mode and misfire cost, consolidated from §2 above:

| Option | Failure mode | Cost when it misfires |
|---|---|---|
| 1. Round discriminator | Legit unfixed re-flag across rounds now creates a new row each round; write-time ledger dedup (unchanged) may silently re-collapse the very row this option tries to preserve, if that surface isn't updated too | Up to 5 duplicate ledger rows per genuinely-unresolved finding, OR a false sense the fix landed everywhere when only `review-aggregate.ts` was touched |
| 2. `recheck`-aware bypass | `id`/`finding_id` linkage breaks (missing, mismatched, or `--prior-file` convention not updated) | Silently reproduces the exact original bug, specifically in recheck mode — the one scenario named in the issue as highest-value |
| 3. Preserve-on-merge | Preserved field is never read/surfaced by any consumer | Data survives on disk but the operational failure (stale summary re-dispatched, regression invisible) recurs unchanged |
| 4. Fail loudly | Similarity threshold miscalibrated | Too loose → silent recurrence on borderline phrasing; too tight → spurious disambiguation stalls burn iteration budget on non-ambiguous cases |
| 5. Content-addressed key | Same threshold problem as #4, resolved silently with no diagnostic | Hardest to detect of all five — looks fixed, isn't, and removes the manual-diff safety net that caught turn 3 |

**Cross-cutting adversarial point applicable to every option**: `findings-ledger.md` step 3's
write-time jq dedup check is a **second, independent** enforcement of `(vcode, file, line,
issue_ref)` that runs at ledger-append time, downstream of whatever `review-aggregate.ts` now
does. **Any** option that changes the in-memory collision/merge semantics inside
`review-aggregate.ts` without also updating this second surface has fixed only half the pipeline
— the orchestrator's append-time check would still silently skip appending a finding that
`review-aggregate.ts` just fought to preserve, because that check has no visibility into
recheck verdicts, round numbers, or preserved-field content. This is not specific to any one
option; it is the "same key check at write time" agreement the issue's objective explicitly
flags, and it is the single highest-risk place for the chosen fix to be incomplete.

## 4. Component Decomposition

N/A — single-concern design. This change does not introduce or move a boundary between
distinct responsibilities/services; it changes one contract (how a dedup collision is resolved)
whose description is duplicated across four surfaces (script, two reference docs, one checklist
line). That fan-out is a documentation-sync concern, tracked explicitly in § Blast Radius below,
not a multi-component architecture.

## 5. Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | `dedupeFindings`/`dedupKey` remain a single, focused concern regardless of option chosen; none of the five options split or blur that function's responsibility |
| KISS | Option-dependent: ✓ (2, 3) / ~ (1) / ◐ (4, 5) | Options 2 and 3 reuse existing shapes (`recheck[]`, additive field); Option 1 adds a schema dimension; Options 4/5 introduce new similarity-scoring machinery this script has never needed before |
| YAGNI | Option-dependent: ✓ (2, 3) / ◐ (4) / ✗ (5) | Option 5 in particular builds general-purpose fuzzy-matching for a problem with one concretely observed trigger (recheck mode); Option 4's machinery is narrower in intent (refuse-to-decide, not auto-classify) but still net-new |
| DRY | ✓ (all options) | None of the five duplicate existing dedup/merge logic elsewhere in the codebase — confirmed by grep: `dedupeFindings`/`aggregateReview`/`AggregateOutput`/`ReviewerInput` have exactly one producer (`scripts/review-aggregate.ts`) and one consumer (`scripts/review-aggregate.test.ts` plus the CLI entrypoint in the same file) |
| Pattern check (idempotency) | ✓ (2) | Option 2 extends the *same* pattern already in this file — `LOW_CONFIDENCE_CAVEAT_RE`'s "recognize a prior pass's artifact, don't re-process it" idempotency marker — to a second signal (`recheck` verdicts) rather than inventing a new one |

## 6. Refactoring Impact Analysis

Grep-verified consumers of the symbols any option would touch
(`scripts/review-aggregate.ts` exports: `dedupKey` (unexported/internal), `dedupeFindings`,
`aggregateReview`, `ReviewerInput`, `AggregateOutput`, `Finding`):

| Consumer | file:line | Classification | Note |
|---|---|---|---|
| `aggregateReview` import | `scripts/review-aggregate.test.ts:2` | BREAKING (test additions required) | Existing tests continue to pass under every option except where noted below; AC1's new regression test is additive, not a rewrite of existing assertions |
| `dedupeFindings`/`dedupKey` internal use | `scripts/review-aggregate.ts:124` | TRANSPARENT | Internal call site inside the same file; changes with whichever option is chosen, not a separate consumer |
| CLI entrypoint (`import.meta.main`) | `scripts/review-aggregate.ts:246-281` | TRANSPARENT (Options 1-3) / BREAKING (Options 4-5 if output shape gains a new required-to-handle field) | CLI just serializes `aggregateReview`'s return value; only Options 4/5 change what a caller must additionally branch on |
| `scripts/validate-worker-json.ts` | — (no match) | N/A | Confirmed via grep: does not reference `AggregateOutput`/`blockers_count`/`pareto_candidates` — the aggregate script's output is explicitly "not a worker agent" per `worker-schemas.md`, so this validator has no dependency on any option chosen |
| `scripts/design-aggregate.ts` | `scripts/design-aggregate.ts:65,208` | TRANSPARENT | Distinct script, distinct `AggregateOutput`-named type (`DesignAggregateOutput`) — no shared code path, confirmed by grep; naming collision only, not a dependency |

Total affected consumers below the 3-consumer Dependency Blast-Radius threshold used elsewhere
in this codebase's Standard-track plans — this is expected: `review-aggregate.ts` is a narrow,
single-purpose deterministic script with one real consumer (its own CLI, driven by the
orchestrator via Bash invocation per `review-core.md` § Aggregate invocation, which is a prose
contract, not a code import).

## 7. Assumption Audit

| Option | Assumption | What breaks if it's wrong |
|---|---|---|
| 1 | A ledger row can be reliably stamped with the `review_iteration` it was raised in, and that value survives round-trip through `--prior-file` | No such field exists on ledger rows today (`findings-ledger.md` schema check confirms only `phase`); assumption is currently false and requires a schema migration before the option can even be attempted |
| 2 | The orchestrator's `--prior-file` rows carry the ledger `id`, and the reviewer's `recheck[].finding_id` correctly names that same id | No committed code builds `--prior-file` — it's an orchestrator-agent convention read from prose in `review-core.md` § Aggregate invocation, which today says nothing about `id`. Unverified until that doc is updated as part of this fix |
| 3 | Some downstream consumer actually reads `superseded_summaries[]` | Neither `phase-review.md`'s checklist nor the current `AggregateOutput` consumers (the CLI, the test file) have any read path for a new field unless explicitly added; the field can go permanently unread, exactly as F-00058's regression almost did |
| 4 | A similarity/distance function can be calibrated to distinguish "same defect reworded" from "different defect, same location" without per-repo tuning | Reviewers phrase findings inconsistently across models/passes; a threshold tuned on this one turn-3 example may not generalize — no existing corpus of same-key collisions to calibrate against |
| 5 | Same as #4, plus: that fully-automatic resolution is safe without a human/orchestrator checkpoint | Removes the only thing that caught turn 3 in the first place (a human manually diffing output against raw JSON) with no equivalent replacement checkpoint |

## 8. Gate

`.blackhole/config.json` has no `autonomy` block (confirmed: `merge_mode`, `entry_mode`,
`auto_sync` etc. are present; `autonomy.design_autonomy` is absent). Per planner.md § Design
Track subsection 8, an absent autonomy block means the unconditional `status: "blocked"` path
applies — `scripts/design-aggregate.ts` was not invoked, no verdict artifact exists, and none is
required for this path. This design returns to a human approval gate.

### What the owner needs to decide (R-003 executive summary)

**What**: `review-aggregate.ts`'s tie-break on a same-`(vcode, file, line, issue_ref)` collision
silently keeps the first-seen summary, discarding a genuinely different, still-open finding —
most dangerously when that finding is a regression a fix commit introduced at the same line it
was editing (recheck mode's core use case).

**Why this gate fired**: the issue defers a choice among 4+ structurally different remedies to
design, each with a different blast radius and its own failure mode — no single option is
strictly dominant, so a mechanical Quick-track plan would have had to guess.

**Evidence**: `scripts/review-aggregate.ts:120-132` (`dedupeFindings`, the tie-break); turn-3
reproduction in issue #485 body (F-00046 vs F-00058); `findings-ledger.md:68-76` (the
*independent* second dedup check at write time, which every option must also update).

**Per-option cost, including the strongest case against the recommendation below**:

- **Recommended: Option 2 (never merge across a `recheck` verdict), paired with Option 4's
  fail-loud behavior as a fallback specifically for the case where `finding_id`↔`id` linkage
  cannot be resolved** — cheapest option that precisely targets the named scenario, at the cost
  of needing careful, correctly-documented plumbing (`id` threading through `--prior-file`) that
  doesn't exist today, and a real risk that a plumbing gap reproduces the original bug silently
  unless the fail-loud fallback is built in from the start.
- **Strongest case against the recommendation, for Option 3 (merge-but-preserve) instead**: it
  is the cheapest and lowest-risk option in terms of *new invariants* — no new ledger schema
  field beyond one additive array, no dependency on `recheck[]`/`id` linkage integrity, and it
  literally satisfies the AC's "explicitly preserved field" branch. If the owner's priority is
  minimizing new failure surface over fully closing the operational blind spot in one PR, Option
  3 is the more conservative choice, and could be shipped first with Option 2's precision layered
  on later as a follow-up.

**AskUserQuestion at the approval gate** should offer: (a) proceed with Option 2 + fail-loud
fallback as recommended, (b) proceed with Option 3 alone (cheaper, partial), (c) proceed with
Option 3 now + Option 2 as a tracked follow-up issue, (d) a different combination the owner
specifies.

## Blast Radius (every surface that must move together)

Regardless of which option is chosen, these surfaces currently make the same claim
(`review-core.md § Dedup key: "review-aggregate.ts performs exact-key dedup ... orchestrator
performs the same key check at write time"`) and must be updated in the same PR or they drift:

1. `scripts/review-aggregate.ts` — `dedupKey`/`dedupeFindings` (and, for Options 2/4/5,
   `ReviewerInput`/`Finding`/`AggregateOutput` type shapes and `aggregateReview`'s signature)
2. `scripts/review-aggregate.test.ts` — AC1's regression test (mandatory, all options) plus
   option-specific coverage
3. `src/references/review-core.md` § Dedup key (must describe the new semantics precisely) and
   § Recheck mode (composition note — how the chosen remedy interacts with recheck's existing
   rules 1-7, in particular rule 6's LGTM interaction if Option 4/5 changes what "unresolved"
   means)
4. `src/references/findings-ledger.md` § Write protocol step 3 — the **independent** write-time
   jq dedup check; this is the surface most likely to be forgotten, and forgetting it silently
   defeats any of the five options
5. `src/references/phase-review.md` — the "Aggregate output → ledger append" checklist line
   (issue AC4 requires this explicitly: state what the orchestrator must verify before
   appending)
6. `src/references/worker-schemas.md` § Review aggregate (output schema) — required only if the
   chosen option changes `AggregateOutput`'s shape (Options 3, 4, 5; not Options 1-2, which are
   internal-logic-only changes)
7. `src/references/worker-schemas.md` § Reviewer / `recheck` — required only for Option 2, to
   document that `--prior-file` rows must carry the ledger `id` for the bypass to resolve
8. Orchestrator-side convention for constructing `--prior-file` — currently prose-only inside
   `review-core.md` § Aggregate invocation (no committed script builds this file); Option 2
   requires this prose to explicitly say `id` is included
9. **No change expected**: `src/agents/reviewer.md` (already emits `recheck[]` correctly per
   `worker-schemas.md`), `scripts/validate-worker-json.ts` (confirmed via grep: no dependency on
   `AggregateOutput`), `scripts/design-aggregate.ts` (distinct script, confirmed via grep: no
   shared code path)
