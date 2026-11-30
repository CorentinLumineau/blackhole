---
issue: #805
plan_base_commit: 1fce3adb
track: design
---

# Design Note - Issue #805

## Requirements Framing

No `route` object exists on this queue entry (today's queue, router dispatch not yet wired in
for this issue) — requirements are framed from the issue body alone.

Issue #805 reports an incident from a **different repo** (`CorentinLumineau/invest`, blackhole
v0.20.0): the orchestrator wrote a directory-level embargo into a worker's delegation-contract
"Scope boundaries" field ("`hooks/__tests__/` is contended by open PR #2422 — stay out of it")
to avoid a collision with another in-flight PR. That PR touched exactly one file. The worker
complied literally, extracted a 67-line hook with subtle render-time reconciliation logic, and
shipped it **without a direct test** because the only place its test could live was embargoed —
even though a *new* file in that directory carried zero actual conflict risk. The issue names
three candidate remedies verbatim and asks whether/how to close the gap.

This campaign's own read-only analysis note (`.blackhole/plans/issue-805-analysis.md`,
authoritative evidence, not re-derived here) establishes the load-bearing facts this design
treats as given:

- **No instance of this exact failure has occurred in this campaign's own history.** It is
  imported from a different repo. Purely hypothetical for *this* campaign.
- **A structurally identical, coarser-grained precedent did occur here**: F-00135 (issue #518)
  — "exclusion lists hand-written from memory instead of computed from state." Its remedy
  (`locks.py`, deriving exclusions from `queue.json`'s declared `touch_paths` globs) was applied
  once and never institutionalized into `scripts/`; it sits retired in
  `.blackhole/archive/probes-turn8/`.
- `gh pr view --json files` is unused anywhere in this codebase today, despite `gh pr view --json
  <other-fields>` being idiomatic (`forge-sync.md`, `merge-gate.md`, `merge-conflict-protocol.md`,
  `phase-loop.md`, `hunt/retrospective.md` — always `state,mergedAt` / `mergeStateStatus,mergeable`
  / `headRefOid` / `reviews`, never `files`).
- Neither `V-SCOPE-01` nor `V-SCOPE-02` covers this gap. `V-SCOPE-02` audits a diff against the
  **plan's** declared Touch-Paths; it has no visibility into an ephemeral, unpersisted embargo
  sentence an orchestrator writes into a worker's spawn prompt mid-flight.
- A new review-time check for this shape would itself trigger `V-UNFALSIFIABLE-01` (ADR-035) on
  introduction — real design-time cost (red-before-green evidence, named execution environment,
  non-circularity), not a free add.

Confirmed independently in this session (grep, not re-derivation of the analysis note's
conclusions): the canonical SSOT for the 5-Field Delegation Contract's "Scope boundaries" field
is `src/references/orchestrator-delegation.md:7` — "**Scope Boundaries (Touch-Paths)**: List of
files allowed to be modified (`V-SCOPE-02`). Restrict changes strictly to these." This
definition is inherently file/glob-shaped. The ad hoc directory-embargo prose that caused the
incident is an *extension beyond* this canonical shape, independently coined at each call site:
`orchestrator-dispatch.md:143` ("read-only — no code edits"), `phase-implement.md:107`
("Touch-Paths restriction (`V-SCOPE-02`) + parallel branch exclusions"),
`merge-conflict-protocol.md:93` ("git/build/lint/test commands only in the existing worktree").
None of these three sites defines a structured embargo field — the field stays freeform prose,
and nothing checks the result at review time. Two already-solved adjacent mechanisms exist:
`queue-dag.md` Step 3 (whole-issue glob-based conflict filter, always-on, defers the entire
issue) and `config-template.md`'s `wave_scheduling.hot_files_max_one_per_wave` (file-level
hot-file cap, opt-in/config-gated). Issue #805's gap sits between these — narrowing one
already-dispatched worker's contract mid-flight for a *partial* file collision, without
deferring the whole issue and without pre-declared config.

## Options + Trade-off Matrix

Decision type: **`refactor-strategy`** (`design-rubric.md`) — this restructures an existing
protocol convention (the delegation contract's freeform Scope Boundaries field) rather than
introducing a new structural boundary; no new module split or service extraction is on the
table for any option.

| Option | Description |
|---|---|
| **A** | Derive territory dynamically from `gh pr view --json files`. Extend `queue-dag.md` Step 3 (or a `locks.py`-successor script under `scripts/`) to compute the actual changed-file set of every contending open PR and feed the delegation contract's Scope Boundaries field a generated path list — new files in an embargoed directory are implicitly permitted since they're absent from the derived list. |
| **B** | Require explicit directory-exception language. Zero new tooling: amend the wording convention at the 3 delegation-contract call sites (and the canonical field definition) so any directory-level embargo phrase states its exception in the same breath — "do not modify existing files under X; new files there are fine." |
| **C** | A new review-time detectable-shape check (`scripts/checks/*.check.ts` or a new `reviewer.md` numbered section) flagging "a new module with no direct test, where the delegation contract embargoed the directory its test belongs in." Subject to `V-UNFALSIFIABLE-01` (ADR-035) scrutiny at introduction. |
| **D** | Status quo / defer. No protocol action now; the gap is logged (this issue + the analysis note) for future reference. Revisit if this campaign's own history produces a real instance. |

Fixed columns/weights for `refactor-strategy` (`design-rubric.md`, sum = 100): Effort 25,
Complexity 20, Risk 20, Reversibility 20, Consistency-with-existing-pattern 15. 1-5 scale, 5 =
best plausible outcome for that column.

**Primary's weighted matrix:**

| Option | Effort | Complexity | Risk | Reversibility | Consistency | Weighted total |
|---|---|---|---|---|---|---|
| A | 4 | 3 | 4 | 5 | 5 | 4.15 |
| B | 5 | 5 | 3 | 5 | 2 | 4.15 |
| C | 2 | 2 | 2 | 3 | 2 | 2.20 |
| D | 5 | 5 | 3 | 5 | 4 | 4.45 |

Primary's provisional lean (pre-critique): **D**, narrowly ahead of the A/B tie — margin
6.7%, well under the 30% dominance threshold on its own. This provisional lean was stripped
before the two blind critics scored (they saw only the 4 option descriptions and the fixed
rubric, never this matrix or a stated preference).

## Adversarial Evaluation

Two blind, critique-only `planner` sub-invocations (ADR-010 D4) scored independently against
the same fixed rubric, each returning the `worker-schemas.md` § Design Track Critic JSON shape
(per-option scores + tagged findings, never free-text critique). Neither saw the primary's
matrix or Chosen; both independently verified the analysis note's factual claims via their own
grep before scoring.

**Critic A's weighted matrix:** A = 2.70, B = 4.15, C = 2.15, **D = 4.80** (winner, margin 13.5%
over B).

**Critic B's weighted matrix:** A = 2.85, B = 4.50, C = 2.10, **D = 4.65** (winner, margin 3.2%
over B).

**Convergence**: all three scorers (primary, critic A, critic B) independently rank **Option D
first** — this is not primary bias reproduced by construction; it is genuine three-way
agreement from different scoring runs. But **no scorer clears the 30% dominance margin**
(6.7%, 13.5%, 3.2% respectively) — the closeness is itself the substantive finding, not noise.

**Findings synthesis** (cross-correlated across both critics; domain-inherent items apply to
every option and are informational, not discriminating):

- **Option C — CRITICAL, both critics, independently reached**: the review-time check is
  unimplementable as specified. The embargo phrase that would need to be checked against ("was
  this directory embargoed, and does the new untested module sit inside it") is never persisted
  anywhere — not `queue.json`, not the plan, not any git-tracked artifact. It lives only in an
  ephemeral worker spawn prompt. A review-time check has no durable input to compare against
  unless embargo declarations are first persisted — which Option C as specified does not include,
  making it either non-functional or circular (it would only ever see what the orchestrator
  chooses to self-report). Both critics independently converged on this same structural
  objection before either one saw the other's output. This is the single sharpest finding to
  come out of this evaluation: **Option C's design-time cost was already flagged in the analysis
  note as real (`V-UNFALSIFIABLE-01`), but the adversarial pass surfaces a prior, more basic
  problem — there is no data for the check to run against at all.**
- **Option B — CRITICAL, critic B**: B is itself a second layer of freeform, unchecked prose —
  structurally the same shape (ad hoc convention, no schema, nothing verifies compliance) that
  produced the original incident. It raises the bar for a careful orchestrator under the same
  time pressure that produced the original lapse, but nothing in `reviewer.md` would catch a
  violation of B's new wording rule.
- **Option A — NOTABLE, both critics**: genuinely additive (not merely extended) integration
  surface — `gh pr view --json files` is unused today; adds pagination/rate-limit exposure on
  large PRs and a staleness window between territory computation and the embargoed worker's
  actual write (a contending PR's file list can change mid-flight and would not be re-checked).
  Both critics also independently flagged that F-00135's own remedy (`locks.py`) was built for
  this exact class of problem once and abandoned unmaintained — Option A repeats that shape
  without an explicit institutionalization step, and has direct precedent for lapsing.
- **Option D — NOTABLE, both critics**: F-00135 is direct institutional evidence that "defer, no
  action" has not been a stable equilibrium here before — the coarser-grained analog of this
  exact root cause was already found, patched once, and allowed to lapse unmaintained. Critic B
  additionally flagged a rubric-shape concern worth surfacing to the human reader directly: the
  weight distribution (Effort+Complexity+Risk+Reversibility = 85%) structurally favors
  near-zero-effort, non-mechanical options regardless of whether they close the actual mechanical
  gap — "does this option solve the stated problem" is only indirectly touched by the 15%
  Consistency column. This is a legitimate structural critique of the rubric itself, not of
  Option D specifically, and is disclosed here rather than absorbed silently into the score.
- **Domain-inherent (all options, both critics)**: (1) none of the four options patches the
  actual reported incident — it happened in a different repo on an older blackhole version; any
  action here only prevents recurrence within this campaign's own protocol going forward. (2)
  the evidence base for acting *at all* is thin — zero occurrences of the exact #805 shape in
  this campaign's own history, one coarser-grained analog (F-00135) whose own remedy lapsed.

No `adr_citations` reached ground-truth risk: critic A cited `ADR-035` against Option C with
`amendment_acknowledged: false`; `scripts/design-aggregate.ts`'s CLI-layer amendment resolution
did not change the verdict (the `dominance` failure alone already blocks — see Gate below).

## Component Decomposition

N/A — none of the four options introduces or changes a boundary between two or more distinct
responsibilities/files/services. Option A extends an existing scheduling mechanism
(`queue-dag.md` Step 3) with a new data source; Option B is a wording change; Option C would be
a single new check module; Option D is no change. None crosses the "genuinely multi-component"
threshold this subsection requires before a Mermaid diagram earns its place.

## Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | Every option keeps the embargo-avoidance concern in one place (the scheduler for A, the contract-authoring convention for B, a dedicated check for C); none blends it into an unrelated module. |
| YAGNI | ~ | Option A and Option C both add new mechanism against a single imported incident with zero occurrences in this campaign's own history — the Adversarial Evaluation's domain-inherent finding on thin evidence applies directly here. Option D is the YAGNI-safe default; Option B is cheap enough that YAGNI barely applies. |
| DRY | ✓ | Option A explicitly reuses the already-idiomatic `gh pr view --json <fields>` call pattern rather than inventing a new API integration style; none of the options duplicates existing logic. |
| KISS | ~ | Option C fails this axis on inspection — the Adversarial Evaluation surfaced that its detectable shape has no durable input to run against, which is a hidden-complexity/circularity problem, not a simple check. Option D is maximally simple by construction. |
| Pattern check (V-INT-02/03) | ✓ | Option A would not reimplement F-00135's `locks.py` from scratch — it would extend/replace it as the analysis note itself frames the relationship; it does not introduce a third parallel exclusion-computation mechanism alongside `queue-dag.md` Step 3 and the hot-file cap, it would consolidate into the existing Step 3 site. |

## Refactoring Impact Analysis

Grep-based scan of every consumer of the delegation contract's Scope Boundaries convention and
the adjacent conflict-filtering mechanisms an Option A implementation would touch (direct tool
scan, no agent spawn, no BREAKING classification found for any consumer — below the 3-affected-
consumer Standard-track `## Dependency Blast-Radius` promotion threshold in raw count, shown
here in full per this subsection's own unconditional requirement):

| Consumer | Classification | Note |
|---|---|---|
| `src/references/orchestrator-delegation.md:7` | TRANSPARENT | Canonical Scope Boundaries field definition stays file/glob-shaped; Option A would add a generated-list convention note without altering existing prose usages. |
| `src/references/orchestrator-dispatch.md:143` | TRANSPARENT | "read-only — no code edits" contract shape is unrelated to directory embargoes; unaffected by any option. |
| `src/references/phase-implement.md:107` | DEPRECATION | "Touch-Paths restriction (`V-SCOPE-02`) + parallel branch exclusions" is the actual embargo call site Option A would migrate to a generated path list; the old hand-typed phrasing would still work, unforced. |
| `src/references/merge-conflict-protocol.md:93` | TRANSPARENT | Worktree-only scope shape, not a directory embargo; unaffected. |
| `src/references/queue-dag.md:177-196` (Step 3) | DEPRECATION | The whole-issue glob conflict filter is the natural extension point for Option A's file-level derivation; existing whole-issue behavior is unchanged, gains a finer-grained sibling mechanism. |
| `.blackhole/archive/probes-turn8/locks.py` | DEPRECATION | F-00135's abandoned remedy is the institutionalization candidate under Option A; stays retired under B/C/D. |
| `src/references/config-template.md:83-88` | TRANSPARENT | `wave_scheduling.hot_files_max_one_per_wave` is an adjacent opt-in mechanism; no interface this design changes. |

No BREAKING consumer under any option — consistent with `scripts/design-aggregate.ts`'s
`breaking-consumer` check not firing (see Gate).

## Assumption Audit

| Assumption | Mark | Note |
|---|---|---|
| The imported incident (`invest` repo) is representative of a real, recurring risk in *this* campaign | ◐ | Blind spot by construction — the analysis note found zero occurrences here; representativeness cannot be verified from this campaign's own evidence alone. |
| F-00135 (issue #518) is a valid coarser-grained analog that should inform this decision | ✓ | Validated directly against the ledger: same root-cause shape (hand-written exclusion vs. computed-from-state), different granularity, confirmed by the analysis note and independently by both blind critics. |
| `gh pr view --json files` would behave identically (rate limits, pagination, freshness) at this campaign's actual PR/file-count scale as at `invest`'s | ~ | Contestable — neither this design nor the analysis note measured actual PR file-count distributions in this repo; both critics flagged staleness/pagination as a real, unquantified cost of Option A. |
| A prose-only fix (Option B) will actually get followed under the same time pressure that produced the original lapse | ✗ | Critic B's CRITICAL finding directly contradicts this: B reproduces the original failure's structural shape (unchecked freeform convention) rather than closing it. |
| Doing nothing now (Option D) carries acceptable risk given the thin evidence base | ~ | Contestable, not settled: F-00135 is direct institutional evidence against treating "defer" as free — the coarser-grained variant of this exact failure mode was already deferred/lapsed once in this campaign. |

## Gate

status: blocked

`scripts/design-aggregate.ts` computed the verdict from the primary's weighted matrix, both
blind critics' JSON, and the Refactoring Impact rows above (input:
`.blackhole/tmp/issue-805-design-aggregate-input.json`, not staged — a working artifact, not a
durable one):

```json
{
  "status": "blocked",
  "winner": null,
  "reasons": ["dominance"],
  "scorer_results": [
    { "scorer": "primary", "winner": "Option D", "margin": 6.74 },
    { "scorer": "critic_a", "winner": "Option D", "margin": 13.54 },
    { "scorer": "critic_b", "winner": "Option D", "margin": 3.23 }
  ]
}
```

All three scorers independently agree on **Option D** as top-ranked — there is no `disagreement`
reason, no `critical-finding` on the winner, no `breaking-consumer`, and no unresolved
`unverified-adr-citation` risk changes this outcome. The sole blocking reason is `dominance`:
none of the three margins (6.7%, 13.5%, 3.2%) exceeds the 30% threshold
(`autonomy.design_dominance_delta`) ADR-010 D4 requires for an autonomous `ready`. Per
`planner.md` §4.8, the planner does not substitute its own judgment for this verdict — a
narrow, convergent lean is not the same as a dominant one, and the script's own gate is the sole
source of the `ready`/`blocked` distinction. `autonomy.mode: full` covers design approvals
without a human gate in general, but the Design Track's ADR-010 D4 gate is itself the
autonomy-scoped mechanism — a `blocked` verdict from `design-aggregate.ts` is not a confidence
shortfall the orchestrator's general autonomy grant can substitute a judgment call for; it is
the one gate the grant explicitly routes through.

### What the owner needs to decide (R-003 executive summary)

**What**: Whether to act on issue #805's territory-embargo gap now, and if so, which of three
concrete remedies (dynamic derivation from `gh pr view --json files`, a stricter prose
convention, or a new review-time check) — or to log and defer, given the gap has not yet
occurred in this campaign's own history.

**Why**: The Design Track's mandatory adversarial-evaluation gate (`scripts/design-aggregate.ts`,
ADR-010 D4) computed `status: blocked` — not because the options disagree, but because all three
independent scorers (primary + 2 blind critics) converged on the same top option (status
quo/defer) by too narrow a margin (3.2%-13.5%, all below the required 30% dominance threshold)
to certify autonomously. A narrow convergent lean is a genuine signal, not noise, but ADR-010 D4
treats "close call" and "no signal" identically — both require a human decision.

**Evidence**: `.blackhole/plans/issue-805-analysis.md` (zero in-campaign occurrences of the
exact #805 shape; one coarser-grained analog, F-00135/issue #518, whose own remedy
`.blackhole/archive/probes-turn8/locks.py` was applied once and never institutionalized);
`src/references/orchestrator-delegation.md:7` (canonical Scope Boundaries field, file/glob-shaped
by design); `src/references/phase-implement.md:107` (the actual freeform-prose call site that
produced the incident's failure shape); both blind critics' independent CRITICAL findings on
Option C (the review-time check cannot see the data it needs — the embargo text is never
persisted anywhere) and on Option B (a second unchecked prose layer reproduces the original
failure's shape).

**Per-option consequence**:
- **Option A** (dynamic derivation): closes the gap mechanically and reuses an idiomatic,
  already-used-elsewhere `gh` call pattern — but adds a genuinely new integration surface
  (pagination/rate-limit/staleness exposure) and directly repeats F-00135's shape, which lapsed
  unmaintained once already in this campaign without an explicit institutionalization
  commitment.
- **Option B** (stricter prose convention): costs almost nothing to adopt — but both blind
  critics independently identified it as reproducing the exact unchecked-freeform-prose shape
  that caused the original incident; it raises the bar under pressure without a mechanical
  guarantee, and no reviewer-side audit would catch a violation.
- **Option C** (new review-time check): would be the most durable defense in principle, but both
  blind critics independently found it unimplementable as specified — the embargo text it would
  need to check against is never persisted anywhere — on top of the analysis note's own
  `V-UNFALSIFIABLE-01` design-time cost flag. The strongest case for it anyway: if Option A ships
  first (persisting a generated path list), the persistence gap that currently defeats Option C
  would close as a side effect, making C a plausible *follow-on* to A rather than a standalone
  choice today.
- **Option D** (status quo/defer): costs nothing today and is what all three scorers ranked
  first — but F-00135 is direct institutional evidence that "defer" has not been free here
  before; the coarser-grained analog of this exact root cause was already found, patched once,
  and the patch was allowed to lapse. Deferring again on the finer-grained variant continues a
  pattern rather than breaking it.
