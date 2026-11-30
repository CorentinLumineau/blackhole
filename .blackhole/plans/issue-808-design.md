---
issue: #808
plan_base_commit: 6945d0aad4f0bc7854963abff770429b5d1950ae
track: design
---

# Design Note - Issue #808

Six controls this session reported success while structurally unable to detect their own failure
case. The real question is not whether to record this (AC5 already frames the ADR as
non-blocking, near-certain) but whether recording it changes anything for the 7th instance.

## Requirements Framing

**Issue body (verbatim source)**: 6 instances this session of a control reporting success while
structurally incapable of detecting its own failure case: #782 (`V-AUTO-02` diffs against a
manifest never written), #787 (`V-TEST-09` unmeasurable for subprocess-executed hooks), #767
(Decision Record Append wired since #717, invoked zero times), #798 (`./lib` resolves against
cwd, silently running stale library code — MERGED, PR #837), #800 (enforcing guard is the
installed plugin, lacking merged security fixes at the same version string — MERGED as ADR-030),
#806 (check-review-artifact requires a manifest written by the party being checked — MERGED).
Three-way taxonomy: NEVER WIRED (#782/#787/#767), WIRED TO THE WRONG ARTIFACT (#798/#800), WIRED
CORRECTLY BUT STRUCTURALLY BLIND (#806). Proposed principle: a control must be able to
DEMONSTRATE it can fail — show the failing input actually run, name its environment, fail loudly
where its inputs are absent, name the party producing its input (circular if that party is the
one being checked). Independent convergence: issue #795 (this session, MERGED as ADR-032,
`V-TEST-11`) reached the same principle from the test-integrity side. **AC5 (explicit, binding)**:
this ADR must NOT block any of the 6 individual fixes — all already separately tracked, most
already resolved/merged.

**Router classification**: no `route` object exists for issue #808 in `queue.json`
(`jq '[.issues[].number] | contains([808])'` → `false` — the issue was filed but not yet
ingested/routed). Per the documented fallback (`planner.md` Design Track subsection 1), this
design proceeds on independent codebase discovery and the issue body alone. `plans/issue-808-
analysis.md` does not exist either, so Step 4 (Seed Active Constraints from analyze note) is
inert.

**What is actually being decided**: not *whether* to write the ADR — AC5 already frames that as
non-blocking, near-certain documentation. The substantive question is **where this principle gets
recorded and whether it changes future behavior**, or stays a retrospective with no forward
mechanism. Three shapes were weighed: pure record, record + one narrow mechanized check
(mirroring this session's own `ADR-032`/`V-TEST-11` resolution of the closely-analogous issue
#795), or record + a broad retrospective audit of every existing check in the codebase.

## Options + Trade-off Matrix

**Decision type**: `architecture-choice` (`design-rubric.md`) — this is a decision about whether
`reviewer.md`'s own methodology gains a new structural obligation, not a one-off documentation
edit. Fixed columns/weights: **Risk 30, Maintainability 25, Complexity 20, Reversibility 15,
Consistency-with-existing-pattern 10**. "Risk" reads as the compound of (a) residual risk that a
7th unfalsifiable-control instance recurs uncaught under this option, and (b) collateral risk the
option itself introduces (reviewer cost, false-positive friction, scope creep against AC5).
"Maintainability" reads as ongoing sustainability of the approach across future PRs, forever.

**Option A — Standalone ADR, narrative record only.** New ADR at
`documentation/decisions/ADR-034-...md` (classic 5-heading shape) documenting the pattern, the
taxonomy, and the 6 instances, purely as historical record. No `reviewer.md` change, no new
V-code, no new reviewer obligation. Future controls are protected only insofar as an engineer
happens to read this ADR before authoring the next one.

**Option B — ADR + narrow `reviewer.md` checklist addition.** Same ADR as Option A, plus one new
V-code appended to `reviewer.md` as a new small section (§31, append-only after the current last
section, §30) that fires **only when a diff introduces a new check/gate/control mechanism** (not
on every PR): does this control demonstrate it can fail — has the failing input actually been
run, does it name its environment, does it fail loudly when its inputs are absent, and is the
party producing its input independent of the party being checked? This mirrors this session's own
`ADR-032`/`V-TEST-11` resolution of the closely-analogous issue #795 exactly: one narrow,
diff-pattern-detectable check appended beside/after an existing section, not an unconditional
mandate.

**Option C — ADR + broader retrospective audit mandate.** Same ADR as Option A, plus a mandate to
re-review all ~102 existing V-codes/checks/gates already in the codebase
(`reviewer.md`, `scripts/checks/*.check.ts`, hook validators) against this principle, as a
dedicated follow-up audit effort, to find any other instance of the pattern beyond the 6 already
found.

**Primary's provisional trade-off matrix** (1-5 scale, `design-rubric.md` anchors — drafted before
the blind critics were spawned and left unrevised after seeing their scores):

| Option | Risk (30) | Maintainability (25) | Complexity (20) | Reversibility (15) | Consistency (10) | Weighted total |
|---|---|---|---|---|---|---|
| A | 2 | 5 | 5 | 5 | 4 | 3.75 |
| B | 4 | 4 | 4 | 4 | 5 | **4.05** |
| C | 2 | 2 | 1 | 3 | 2 | 1.95 |

Primary's provisional Chosen: **Option B** — it is the only option that turns the retrospective
record into a forward-looking, bounded-cost mechanism, and it reuses this same session's own
`ADR-032` resolution shape for the nearly-identical issue #795 rather than inventing a new
response pattern.

## Adversarial Evaluation

Two blind `planner` sub-invocations (critique-only mode, no file writes, no further spawns)
scored the same three options, stripped of the primary's Chosen field, against the identical
fixed rubric.

**Critic A** — Risk/Maintainability/Complexity/Reversibility/Consistency:
A = 2/2/5/5/3 (3.15); B = 4/4/3/4/5 (**3.90**); C = 1/2/1/2/2 (1.50). Winner: **Option B**, margin
19.2%.
- *Option A, discriminating, CRITICAL*: "A narrative-only ADR is itself an unfalsifiable
  control — nothing demonstrates anyone reads it, no environment is named where its guidance is
  exercised, and it fails silently rather than loudly when the pattern recurs. Adopting Option A
  means the ADR about unfalsifiable controls is itself an instance of the taxonomy it documents."
- *Option C, discriminating, CRITICAL*: "A mandate to re-review 100+ existing V-codes/checks is a
  large, open-ended new work item... substantially expands scope beyond 'record and generalize
  going forward' into a full retrospective audit initiative — risking stall, backlog-priority
  contention, and effectively working around AC5's intent."
- *Option B, discriminating, NOTABLE*: "directly mirrors the same-session ADR-032/V-TEST-11
  precedent... rather than inventing a new response shape — lowest novel-complexity path that
  still closes the loop with a durable, evergreen enforcement mechanism."
- *Option C, discriminating, NOTABLE*: "high-effort with speculative, unmeasured gain... likely to
  fail the very Pareto discipline the campaign enforces on every other issue" (V-PARETO-03).
- *Option B, discriminating, MINOR*: the new check itself needs verification against a real diff
  before it can be trusted, "or it risks becoming a 7th instance (NEVER WIRED) of the same pattern
  it targets" — a first-use verification risk, not a structural flaw.
- *Option B, domain-inherent, NOTABLE*: any option that adds a new control carries the same
  meta-risk — the control-adding process needs its own "can this fail" verification at authoring
  time, or the new control becomes the next unfalsifiable instance.

**Critic B** — Risk/Maintainability/Complexity/Reversibility/Consistency:
A = 2/4/5/5/2 (3.55); B = 4/4/3/4/5 (**3.90**); C = 2/2/2/3/2 (2.15). Winner: **Option B**, margin
9.0%.
- *Option A, discriminating, CRITICAL*: "Narrative-only ADR gives zero mechanical enforcement — if
  a 7th unfalsifiable-control instance appears, no review step, checklist, or V-code changed, so
  the same failure mode that produced 6 instances this session recurs at unchanged probability."
- *Option B, discriminating, NOTABLE*: "the narrow trigger... mirrors the ADR-032/V-TEST-11
  precedent exactly, catching the actual risk surface... while bounding reviewer
  false-positive/fatigue cost — it does not fire on every PR."
- *Option C, discriminating, NOTABLE*: "a one-time retrospective audit... is backward-looking
  only: even if it finds more instances among existing checks, it does nothing to catch a
  brand-new control authored after the audit completes."
- *Option C, discriminating, MINOR*: "an open-ended, unowned, untimeboxed 'audit everything'
  mandate risks becoming a permanent backlog item competing against the Pareto-prioritized queue —
  disproportionate to the evidentiary base (6 confirmed instances, all already separately fixed
  per AC5)."
- *Option B, domain-inherent, NOTABLE*: "even a correctly-wired reviewer check can land in the
  taxonomy's third bucket ('wired correctly but structurally blind', per #806) unless its own
  wording forces a demonstrated failing run" — a residual risk shared by any enforcement-bearing
  option.

**Both critics score B as the clear winner over A and C on this rubric**, converging
independently on the same two decisive points: Option A's narrative-only shape is itself an
instance of the pattern it names (self-referential CRITICAL finding, raised by both critics
independently without prompting), and Option C's breadth conflicts with the evidentiary base and
this campaign's own Pareto discipline. Neither critic disagreed with the primary on the winner —
unlike issue #795's design note, where the primary and both critics disagreed on the winning
option, here **all three scorers independently picked Option B**.

`scripts/design-aggregate.ts` was run against the primary matrix + both raw critic JSONs
(`weights` per above, `design_dominance_delta` default 30):

```json
{
  "status": "blocked",
  "winner": null,
  "reasons": ["dominance"],
  "scorer_results": [
    { "scorer": "primary",  "winner": "Option B", "margin": 2.44 },
    { "scorer": "critic_a", "winner": "Option B", "margin": 19.23 },
    { "scorer": "critic_b", "winner": "Option B", "margin": 8.97 }
  ]
}
```

One block reason, not two: all three scorers agree on the winner (no `disagreement`, unlike
#795), no critic raised a `discriminating`+`CRITICAL` finding against Option B itself (no
`critical-finding`), the refactoring-impact scan below found zero `BREAKING` consumers (no
`breaking-consumer`), and the sole ADR citation (`ADR-032`, cited by primary and both critics for
Option B's Consistency score) was verified — `ADR-032` carries no `## Post-acceptance amendments`
section, confirmed by direct read, so `has_amendment` resolves `false` and the citation is not
`unverified` (no `unverified-adr-citation`). The single remaining reason is `dominance`: every
scorer's own margin over its runner-up falls short of the 30% threshold (primary 2.4%, critic_a
19.2%, critic_b 9.0%) even though the winner is unanimous. This is the closer analog to this
session's `ADR-029`/`ADR-030`/`ADR-031`/`ADR-033` near-misses (unanimous or near-unanimous winner,
blocked on margin alone) than to `ADR-032`'s genuine disagreement case — but per this planner's
explicit spawn instructions, that override decision belongs to the orchestrator, not to this
design note. This note returns `status: blocked` honestly and lets the orchestrator decide
whether to invoke an owner-delegated override under `autonomy.mode: full`.

## Component Decomposition

N/A — single-concern change. Whichever option is approved touches `documentation/decisions/` (new
ADR) plus, for Option B only, one new small section in `reviewer.md` and one new row in
`blackhole-vcodes.md` — the same 1:1 V-code-definition/enforcement-site coupling every other row
in that table already uses, not a new boundary within the system.

## Design Principles Validation

Scored against the primary's provisional Chosen (Option B), since all three scorers converged on
it — this is a genuine convergence, not a contested pick like #795's.

| Axis | Score | Justification |
|---|---|---|
| SRP | `✓` Validated | Option B is one narrow addition (a single new check) placed in its own new section, not bundled with unrelated obligations — unlike #795's rejected Option A, which bundled four distinct sub-checks into one section. |
| DRY | `✓` Validated | Reuses the exact shape (ADR + one narrow diff-pattern-detectable `reviewer.md` check) `ADR-032` already established for the closely-analogous issue #795 — no new response pattern invented. |
| KISS | `✓` Validated | Bounded trigger ("only when a diff introduces a new check/gate/control"), not an unconditional mandate on every PR — both critics independently confirmed this is what distinguishes B from #795's rejected Option A shape. |
| YAGNI | `~` Contestable | The underlying defect is real and evidenced 6 times this session plus once more via #795's independent convergence — not speculative. The contestable part is whether a 7th-instance recurrence is likely enough, at this specific narrow surface (new-control-authoring diffs), to justify a standing check versus waiting for an 8th instance. |
| Pattern check (established narrow-spot-check precedent) | `✓` Validated | Matches `V-TEST-11`'s placement pattern (new section, append-only, narrow trigger) exactly — both critics cited this as Option B's strongest point. |

## Refactoring Impact Analysis

Grepped every existing citation of a `reviewer.md` section number and the ADR INDEX ordering
convention to check whether adding new content would break a consumer:

| Consumer | Classification | Note |
|---|---|---|
| `src/references/blackhole-vcodes.md` (`VCODE_TABLE_ROW_COUNT = 102`, `scripts/lib/build/facts.ts:31`) | TRANSPARENT | Option B adds one new V-code row after the last existing row (102→103); no existing row renumbered. |
| `src/agents/reviewer.md` §§0-30 (last section is §30, `V-TEST-09 Hooks-Claim Audit`, line 762) | TRANSPARENT | Option B appends a new §31 after the current last section; every existing `reviewer.md §N` cross-reference in `blackhole-vcodes.md`, `review-core.md`, `merge-gate.md` stays correct under append-only placement — the same choice `ADR-032`'s design note made and verified for the same reason. |
| `documentation/decisions/INDEX.md` (path-sorted insert per issue #743) | TRANSPARENT | New `ADR-034-...md` row inserts in sorted position; no existing row moves. |

Zero `BREAKING` consumers under any option, conditional on append-only placement for Option B (the
same choice made and verified in #795's design note for the identical reason).

## Assumption Audit

| # | Assumption | Status | Note |
|---|---|---|---|
| 1 | A narrow, diff-triggered `reviewer.md` check meaningfully reduces the probability of a 7th unfalsifiable-control instance, rather than merely adding reviewer overhead | `~` Contestable | The evidenced base is 6 instances plus #795's independent convergence — real, but all drawn from this single session's unusually dense review activity, not a long-run baseline. |
| 2 | "A diff introduces a new check/gate/control mechanism" is a reliably diff-detectable trigger, comparable to `V-TEST-11`'s "test newly added or substantively modified" trigger | `~` Contestable | Plausible by analogy to `V-TEST-11`'s established precedent, but the exact detection surface (a new `scripts/checks/*.check.ts` file, a new `reviewer.md` section, a new hook validator, a new V-code row) is broader and more heterogeneous than "a test file changed" — implementation would need to enumerate the concrete diff shapes this fires on, not left implicit. |
| 3 | A narrative-only ADR (Option A) is itself an instance of the taxonomy it documents | `✓` Validated | Raised independently by both blind critics without prompting — a self-referential finding neither was cued toward, which is the kind of convergent, unprompted agreement this design process exists to surface. |
| 4 | Append-only placement (§31, after the current last `reviewer.md` section) avoids renumbering every existing citation | `✓` Validated | Confirmed by direct read of `reviewer.md`'s full section list (§§0-30) and grep of `blackhole-vcodes.md`'s enforcement-site column — see § Refactoring Impact Analysis. |
| 5 | `.blackhole/config.json`'s `autonomy` block (`mode: full`, no explicit `design_autonomy` key) resolves `design_autonomy: true` by `config-template.md`'s documented default, so the `design-aggregate.ts` gate is mandatory here, not skippable | `✓` Validated | Same fact independently confirmed in this campaign's own `issue-795-design.md` § Gate; re-verified here by reading `config-template.md`'s contract note directly rather than assuming it. |
| 6 | `ADR-032` carries no `## Post-acceptance amendments` section, so citing it as Consistency-score evidence for Option B is not a stale citation (issue #775's V-ADR-06 concern) | `✓` Validated | Confirmed by direct full read of `documentation/decisions/ADR-032-unfalsifiable-test-review-check.md` (128 lines) — no such section present. |

## Gate

`.blackhole/config.json` has an `autonomy` block (`mode: full`) but does not set
`autonomy.design_autonomy` explicitly; per `config-template.md`'s own contract note, an unset
sub-field falls back to its documented default — `design_autonomy: true` (Assumption 5) — so the
`scripts/design-aggregate.ts` invocation is mandatory, not skippable, per `planner.md` §4.8.

The script was invoked with the primary's matrix, both critics' raw JSON, and the refactoring
impact rows above (`design_dominance_delta` default 30). Its verdict, reproduced in full in
§ Adversarial Evaluation: **`status: "blocked"`**, reasons `["dominance"]` — the sole reason,
since all three scorers independently agreed on Option B as winner (no `disagreement`), no critic
raised a discriminating CRITICAL finding against the winner (no `critical-finding`), no consumer
was classified `BREAKING` (no `breaking-consumer`), and the one ADR citation was verified
(no `unverified-adr-citation`). The planner does not substitute its own judgment for this — per
ADR-010 D4, only the script's computed verdict authorizes `ready`, and it did not compute one.
Per this planner's explicit spawn instructions for issue #808, staging is gated strictly on
`status: "ready"` or an explicit `resume_context: design_approved` from the orchestrator — neither
condition holds, so this design note returns to a human/orchestrator approval gate honestly,
without self-invoking an autonomy override.

### What the owner needs to decide (R-003 executive summary)

**What, in substance**: whether the ADR recording this session's "unfalsifiable control" pattern
(6 instances, three-way taxonomy, independent convergence with issue #795/`ADR-032`) should be a
pure historical record (Option A); should also add one narrow, `V-TEST-11`-shaped `reviewer.md`
check that fires only when a diff introduces a new check/gate/control mechanism (Option B); or
should also commit to a full retrospective audit of every existing check in the codebase
(Option C).

**Why this gate fired**: `scripts/design-aggregate.ts` independently computed `status: blocked`
for one reason — all three scorers (primary + 2 blind critics) unanimously picked Option B as the
winner, but no scorer's own margin over its runner-up cleared the required 30% dominance
threshold (primary 2.4%, critic_a 19.2%, critic_b 9.0%). This is a genuine near-miss on a
unanimous pick, not a contested disagreement (contrast with #795's design note, where the primary
and both critics picked *different* winners).

**Evidence**: issue #808 body (verbatim in § Requirements Framing); `ADR-032`
(`documentation/decisions/ADR-032-unfalsifiable-test-review-check.md`, the same-session precedent
for exactly this shape of intervention on the closely-analogous issue #795); `reviewer.md:762`
(§30, the current last section — where Option B's new §31 would append); `scripts/lib/build/
facts.ts:31` (`VCODE_TABLE_ROW_COUNT = 102`, the row-count SSOT a new V-code bumps); both blind
critics' full JSON (§ Adversarial Evaluation); the `design-aggregate.ts` run's own output
(`status: blocked`, `reasons: ["dominance"]`, reproduced above).

**Per-option consequence, including the strongest case for what is not recommended**:

- **Option A (narrative-only)** — cheapest, zero new reviewer obligation, matches AC5's letter
  most conservatively. Strongest case for it: it is the only option with zero risk of scope creep
  against AC5's explicit "must not block the 6 fixes" instruction, and it is trivially reversible
  if wrong. Strongest case against: both blind critics independently and without prompting
  identified that a narrative-only record is *itself* an instance of the very taxonomy it
  documents — a control (the ADR's guidance) that cannot demonstrate anyone will read or act on
  it, and that fails silently rather than loudly when a 7th instance recurs.
- **Option B (ADR + narrow reviewer check)** — the unanimous pick of all three scorers, margin
  short of the autonomous 30% threshold only, never disputed on direction. Strongest case for it:
  directly reuses this session's own established, already-shipped response to the closely
  analogous issue #795 (`ADR-032`/`V-TEST-11`), at the same narrow scope and the same append-only,
  zero-breaking-consumer cost. Strongest case against: the new check only fires on diffs that
  introduce a new check/gate/control — it does nothing for the 6 already-found instances (already
  separately tracked per AC5, so this is by design, not a gap) and, per both critics'
  domain-inherent finding, the check itself could land in the taxonomy's own third bucket
  ("wired correctly but structurally blind") if its wording doesn't force a demonstrated failing
  run at authoring time.
- **Option C (ADR + full retrospective audit)** — recommended by no scorer; every scorer's own
  weighting put it last, driven by the Risk and Complexity columns. Strongest case for it: only
  this option might surface additional undiscovered instances among the ~102 existing checks
  beyond the 6 already found. Strongest case against: both critics independently flagged it as
  disproportionate to the evidentiary base and likely to fail this campaign's own `V-PARETO-03`
  filing gate if scored honestly, backward-looking only (does nothing for a control authored
  *after* the audit completes), and in tension with AC5's explicit intent to keep this
  non-blocking and scoped.

No option is recommended over the others by mechanized authority — the aggregator computed
`blocked`, not a verdict favoring any option. Substantively, though, this is a materially
different gate outcome than #795's: there, the primary and both critics genuinely disagreed on
the winner. Here, all three independently agree on Option B; the block is purely a
sub-threshold-margin technicality on a unanimous pick, which is the shape this campaign has
previously resolved via owner-delegated override under `autonomy.mode: full`
(`ADR-029`/`ADR-030`/`ADR-031`/`ADR-033`) — but that decision belongs to the orchestrator, not to
this design note.

## Blast Radius (every surface that must move together, if approved as-is)

- `documentation/decisions/ADR-034-<slug>.md` — new file, all three options (content varies:
  Option A/B/C differ only in whether a `reviewer.md`/`blackhole-vcodes.md` change accompanies the
  ADR).
- `documentation/decisions/INDEX.md` — new row, path-sorted (issue #743 ordering).
- Option B only: `src/agents/reviewer.md` — new §31, plus all generated dist trees per
  `scripts/lib/build/targets.ts`.
- Option B only: `src/references/blackhole-vcodes.md` — new V-code row;
  `VCODE_TABLE_ROW_COUNT` 102→103 in `scripts/lib/build/facts.ts`.
- Option C only: a new, separately-scoped follow-up issue for the retrospective audit itself (not
  authored by this design note — Option C's own design would need its own scoping pass before
  becoming actionable, per the Pareto concern both critics raised).
- Not touched by any option: `config-template.md` (no new config knob proposed).
