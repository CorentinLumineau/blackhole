---
issue: 802
plan_base_commit: 8ec97a23
track: design
task_type: docs
ui_gate: null
rulings_checked_at: 5
ruling_conflicts: []
---

# Design: Issue #802 — Act on the three ADR watch thresholds V-WATCH-01 fires on

## 1. Requirements Framing

**Routing context**: `route.needs_design: true` (confidence 85), `route.needs_analysis: true`
(confidence 55, the weakest of the routed flags — analysis has already been done, see
`.blackhole/plans/issue-802-analysis.md`, read as authoritative evidence per this spawn's
instruction and not re-derived here), `task_type: docs`, `plan_mode: full`,
`security_review_required: false` (confidence 92 — genuine, no auth/data/endpoint surface).
`docs_impact: true`. This issue is R-19's only home: the queue note is explicit that "an
unrecorded non-decision is what produced ADR-007's 227-commit undisclosed reversal" — the whole
point of this design is to make each of the three decisions below **written down**, not to
silently let the watch item fire forever.

**Ruling check** (`rulings_revision: 5`): none of the three active rulings
(R-001 documentation floor, R-002 merge-mode-no-default, R-003 executive-summary-at-gates) are
in tension with any option considered below. R-003 is honored directly — see §8's executive
summary. `ruling_conflicts: []`.

**The three items, restated** (full re-measurement in the analysis note — not re-derived here):

| Item | File / section | Metric | Current | Watch threshold | Ratio | Also a hard-gate ceiling? |
|---|---|---|---:|---:|---:|---|
| 1 | `worker-schemas.md` (whole file) | `file_loc` | 958 | 700 (ADR-007) | 1.37x | 98.8% of `maxFileLoc=970` |
| 2 | `worker-schemas.md` § Implementer | `section_loc` | 179 | 80 (ADR-007) | 2.24x | **100%** of `maxSectionLoc=179` |
| 3 | `phase-implement.md` (max `##` section) | `section_loc` | 49 | 15 (ADR-021 A3) | 3.3x | none |

**Prior, non-optional fix — item 3's target-identity gap**: regardless of which of (a)/(b)/(c)
is chosen for item 3's numeric response, `facts.ts:83-88`'s `note` field for this
`ADR_WATCH_ITEMS` entry must be corrected. It currently names `"## Worker prompt must include
(5-Field Delegation Contract)"` (36 LOC) as the section the 15-LOC threshold was calibrated
against, but `measureAdrWatchItem` takes `Math.max` over **every** `##` section in the file, and
the section actually driving today's trip is a different, newer one —
`"## Git operations must not depend on inherited cwd (issue #516)"` (49 LOC, added by #528, an
unrelated git-safety concern). Leaving the note as-is after any of (a)/(b)/(c) reproduces exactly
the kind of drifted, undisclosed watch-item state this issue exists to close. This is a factual
correction (rewrite the note to describe the actual max-over-all-sections semantics, not a named
section), not a trade-off — it is bundled into every option below rather than scored separately.

**Decision-type framing**: all three items are fundamentally "should we change a machine-checked
threshold/structural ceiling" decisions — closest fit in `design-rubric.md`'s taxonomy is
`data-model-change` (Risk 35 / Reversibility 25 / Maintainability 20 / Effort 20). Using the same
type for all three keeps the three per-item aggregate runs comparable and avoids inventing a
5th ad-hoc decision type for a threshold-calibration question the existing taxonomy already
covers reasonably (`refactor-strategy` was considered and rejected — its Effort-heavy weighting
under-counts the Risk axis that actually distinguishes these options, since two of the three
items sit at or near a **hard**, build-blocking gate, not merely an advisory one).

## 2. Options + Trade-off Matrix

Three independent matrices — the items are evaluated independently per this spawn's instruction,
though item 1 and item 2 concern the same physical file and their outcomes interact (see
Assumption Audit #1). Each item considers the same three response shapes the issue itself names:
**Accept** (log a decision record, no file change, revisit later), **Raise** (raise the
`ADR_WATCH_ITEMS` advisory number, justified as expected/healthy growth), **Split** (extract the
offending file/section, following the `hook-schemas.md` #473 precedent).

### Item 1 — `worker-schemas.md` file_loc (958/700, 98.8% of hard ceiling)

| Option | Risk | Reversibility | Maintainability | Effort | Weighted total |
|---|---:|---:|---:|---:|---:|
| **Accept** (chosen) | 3 | 5 | 3 | 5 | **3.90** |
| Raise (700→~850) | 2 | 4 | 3 | 4 | 3.10 |
| Split (independent, e.g. extract aggregate-schema sections) | 4 | 3 | 4 | 2 | 3.35 |

Accept scores highest primarily because item 2's split (below) removes ~179 lines from this same
file regardless of what item 1 does on its own — post-split file_loc ≈ 779, dropping this file
from 98.8% to ~80.3% of the hard `maxFileLoc=970` ceiling as a side effect. An independent
additional split for item 1 alone (extracting, e.g., the Design Track Critic / Review aggregate /
Design aggregate sections into a new `aggregate-schemas.md`) would relieve the same pressure a
second, redundant way — over-fragmenting a file that item 2's split already substantially
de-risks (V-KISS-01/V-YAGNI-01: don't split twice to solve one proximity problem). Raise scores
lowest: `facts.ts:73`'s own comment states this watch item deliberately "reports the ADR-007
threshold independently of `CONTENT_GATE_BUDGETS`' own ratcheted ceiling" — casually raising the
original ADR-007 baseline number undermines the one thing this watch item is for (a stable
historical marker), and doing so *without* the split still leaves the file at 958 lines, i.e.
still near-maxed on the hard gate the raise does nothing about.

### Item 2 — `worker-schemas.md` § Implementer section_loc (179/80, 100% of hard ceiling)

| Option | Risk | Reversibility | Maintainability | Effort | Weighted total |
|---|---:|---:|---:|---:|---:|
| Accept | 1 | 5 | 1 | 5 | 2.80 |
| Raise (80→higher) | 1 | 4 | 1 | 4 | 2.35 |
| **Split** (extract Implementer section, mirror #473) | 5 | 3 | 4 | 4 | **4.10** |

This is the clean case the analysis note flags explicitly: Accept and Raise both leave the
section at **exactly 100%** of `CONTENT_GATE_BUDGETS.maxSectionLoc = 179` — a hard,
build-blocking gate that Raise cannot touch (it only edits the separate `ADR_WATCH_ITEMS` advisory
number). Under either Accept or Raise, the very next legitimate line added to the Implementer
schema fails CI outright, with zero warning runway. Split is the only option that creates real
headroom under the load-bearing constraint, via a mechanically identical, already-proven
precedent (#473's `hook-schemas.md` extraction from this same file).

### Item 3 — `phase-implement.md` max section_loc (49/15, target-identity corrected first)

| Option | Risk | Reversibility | Maintainability | Effort | Weighted total |
|---|---:|---:|---:|---:|---:|
| Accept | 3 | 5 | 2 | 5 | 3.70 |
| **Raise** (15→~40) (chosen) | 4 | 4 | 4 | 4 | **4.00** |
| Split (extract git-ops section) | 3 | 3 | 3 | 2 | 2.80 |

No hard gate applies to this file (unlike items 1-2), lowering the stakes of any choice here.
Split scores worst: this is a short, 190-line playbook file whose sections already range 12-36
LOC even *before* counting the 49-LOC outlier — a 15-LOC ceiling sits below nearly every section
that already exists, so splitting off today's single worst offender does not stop the next
section (36 LOC, "Worker prompt must include") from tripping the same miscalibrated threshold
immediately after — a whack-a-mole outcome the analysis note itself calls "not sustainable."
Raise, calibrated to the file's real observed distribution rather than the specific narrow
section (`"## Worker prompt must include"`) the original 15-LOC number was set against, is the
option best supported by the file's own evidence: the growth here is not bloat, it is that this
file's sections were never really ~15 LOC to begin with.

## 3. Adversarial Evaluation (via multiplicity, blind critics)

Two blind critic `planner` sub-invocations were spawned in parallel (critique-only mode, no file
writes, no further spawns), each given the three items' facts and option definitions with the
primary's Chosen field stripped, and each returning `per_option_scores`/`findings`/
`adr_citations` per item against the fixed `data-model-change` rubric above. Both converged
strongly on items 2 and 3, and disagreed with each other (and partially with the primary) on
item 1 — a genuine, not manufactured, split of opinion.

**Item 1 — no consensus.** Critic A ranked **Split** highest (3.55 vs. Accept/Raise tied at
3.35 — a 5.6% margin); Critic B ranked **Accept** highest (3.70 vs. Split 3.30 — a 10.8% margin),
agreeing with the primary's own Accept pick but by an even thinner margin. Both critics
independently flagged that Raise "leaves the file's proximity to the hard build-blocking ceiling
completely unaddressed" (Critic B) / "does not touch the separate hard maxFileLoc=970 ceiling"
(Critic A) — full agreement that Raise is the weakest of the three, but disagreement on whether
Accept (ride on item 2's side-effect relief) or an independent Split is the better path. This
disagreement is honest, not a modeling artifact: it reflects a real judgment call about whether
relying on item 2's split for indirect relief is prudent risk management or wishful coupling.

**Item 2 — full agreement, Split wins.** All three scorers (primary, Critic A, Critic B) ranked
Split highest. Both critics independently raised the same CRITICAL finding the primary's own
Refactoring Impact Analysis (§6) also surfaces: "the section already sits at exactly 100% of the
hard `maxSectionLoc=179` ceiling... the next required line addition fails CI outright" (Critic A),
and "raising the advisory 80-line watch threshold does not raise the separate hard
`maxSectionLoc=179` gate... creates an illusion of resolution" (Critic B) — both critics
explicitly named Raise as the option that "most misleadingly appears to resolve the item"
(Critic B's wording) without doing so. No disagreement on direction; margins (31.7%, 25.3%,
13.7%) are individually inconsistent in size but consistent in ranking.

**Item 3 — full agreement, Raise wins.** All three scorers ranked Raise highest. Both critics
independently identified the same root cause as the primary: "the threshold's own justification
note was calibrated against a different, smaller section than the one actually tripping it today"
(Critic A) and "the section actually tripping the check today is not the one the threshold's own
justification note names, so calibration is stale regardless of option chosen" (Critic B) — this
last point from Critic B is stronger than the primary's own framing and is folded into §1's
"prior, non-optional fix" language above. Both critics also independently pushed back on Split
using nearly identical reasoning to the primary's own (no hard gate here; splitting one section
doesn't fix a file-wide miscalibration) — this is the strongest domain-inherent convergence of
the whole exercise.

**ADR citations.** The primary and both critics cited ADR-007's original 700/80 thresholds as
decisive evidence for Item 1's Raise option. Per the issue #775 citation-discipline check, ADR-007's
`## Post-acceptance amendments` section was read before any citation was drafted: it carries one
entry (2026-09-02, R3′ file-split reversal, `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md:170-181`)
that is unrelated to the 700/80 numbers this design cites — `amendment_acknowledged: true` on
every citation is accurate, not a rubber-stamp. No item-3 citation names an ADR (ADR-021 A3 is the
watch item's origin but was not cited as *decisive evidence for an option* — it is only the
target of the amendment §8 would draft on a `ready` verdict).

## 4. Component Decomposition

```mermaid
flowchart TB
    subgraph "Item 2 (chosen: Split)"
        A["worker-schemas.md<br/>§ Implementer (179 LOC)"] -->|extract| B["implementer-schemas.md<br/>(new file, mirrors hook-schemas.md)"]
        B -.->|new row| C["facts.ts<br/>CONTENT_GATE_BUDGETS"]
        A -.->|re-measure, shrink| C
        B -.->|add to exclusion set| D["inline-schema-drift.check.ts<br/>EXCLUDED_REFERENCE_FILES"]
        B -.->|update 11→12 keys| E["verify.content-gates.test.ts"]
    end
    subgraph "Item 1 (chosen: Accept)"
        A -.->|side-effect relief:<br/>958→~779 LOC| F["facts.ts<br/>ADR_WATCH_ITEMS item 1<br/>(no change — logged only)"]
    end
    subgraph "Item 3 (chosen: Raise)"
        G["phase-implement.md<br/>max section (49 LOC)"] -.->|threshold 15→~40,<br/>note corrected| H["facts.ts<br/>ADR_WATCH_ITEMS item 3"]
    end
```

Item 2 introduces one genuine new boundary — a new file extracted from an existing one, the same
shape as #473 — with four dependent surfaces that must move in lockstep (§6). Item 1 introduces
no new component: it is a decision-record entry plus reliance on item 2's already-planned
mechanical side effect. Item 3 introduces no new component: it is a config-constant edit plus a
doc-accuracy correction to an existing note. Only Item 2's subgraph is genuinely multi-component;
Items 1 and 3 are `N/A — single-concern edits`.

## 5. Design Principles Validation

| Axis | Item 1 (Accept) | Item 2 (Split) | Item 3 (Raise) | Justification |
|---|---|---|---|---|
| SRP | ✓ | ✓ | ✓ | Item 2's new file has one clear responsibility (Implementer role-contract schema), distinct from the rest of `worker-schemas.md`, mirroring `hook-schemas.md`'s own separation of concerns (harness-install schemas vs. worker-JSON contracts) |
| KISS | ✓ | ✓ | ✓ | No new machinery anywhere. Item 2 reuses the #473 pattern verbatim rather than inventing a new split shape; Item 1 deliberately avoids a second, redundant split (V-KISS-01) |
| YAGNI | ✓ | ✓ | ✓ | Item 3's Raise is calibrated to the file's *already-observed* section-size distribution (12-49 LOC), not a speculative future ceiling; no premature generality introduced anywhere |
| DRY / V-INT-02 | ✓ | ✓ | ✓ | Item 2 reuses `parseSectionLineCounts` and the `hook-schemas.md` extraction pattern exactly — no new splitting mechanism invented. Item 3's threshold correction restates the existing `Math.max`-over-sections behavior in the note rather than adding a second, named-section measurement path |
| Consistency with existing pattern | ✓ | ✓ | ~ | Items 1-2 both follow #473's direct precedent. Item 3's Raise is the one place this design introduces a genuinely new judgment (recalibrating a threshold to an observed distribution rather than to a named section) — flagged, not hidden, since ADR-021 A3 did not anticipate this recalibration mode |

## 6. Refactoring Impact Analysis

Only Item 2 (Split) changes an interface with consumers; Items 1 (Accept) and 3 (Raise/note-fix)
touch no code interface beyond the single constant/note edit already described in §2-3, so they
contribute no rows here.

| Consumer | Classification | Note |
|---|---|---|
| `scripts/verify.content-gates.test.ts:303-315` (`'covers exactly the 11 declared keys'`) | **BREAKING** | Hardcodes an exact 11-key array for `CONTENT_GATE_BUDGETS`; adding a 12th key for the new `implementer-schemas.md` file without updating this test fails it outright |
| `scripts/checks/inline-schema-drift.check.ts:27` (`EXCLUDED_REFERENCE_FILES`) | **BREAKING** | Exclusion set is keyed by bare filename (`'worker-schemas.md'`); the extracted section carries the literal `"status": "<value>"` JSON skeletons this check scans for — moving them to a new, un-excluded file risks a new false-positive `V-BRIEF-02` finding on the new file |
| `scripts/lib/build/facts.ts:70-81` (`ADR_WATCH_ITEMS` item 2) | DEPRECATION | After the split, the max section in `worker-schemas.md` is no longer Implementer; this item's target must be re-pointed (to the new file) or retired, or it silently drifts exactly like item 3's own documented failure mode — must be fixed in the same change, not left as a follow-up |
| `scripts/lib/build/facts.ts:181` (`CONTENT_GATE_BUDGETS['src/references/worker-schemas.md']`) | DEPRECATION | `maxSectionLoc: 179` stays technically passing (permissive) after the split but no longer reflects the real remaining max section — must be re-measured and tightened, plus a new row added for the extracted file (mirrors `hook-schemas.md`'s own row exactly) |
| `src/agents/implementer.md:535,645,686,689` (prose citations `"worker-schemas.md § Implementer"`) | DEPRECATION | Stale prose pointer once the section moves; non-functional but should be corrected for accuracy in the same PR |
| `scripts/checks/plan-quality-gate.check.ts:155` (reads `worker-schemas.md` content) | TRANSPARENT | The markers it checks for live in the Planner section, not Implementer — confirmed unaffected by the split |

3 BREAKING/DEPRECATION-classified consumers directly (excluding the TRANSPARENT row) cross this
codebase's own 3-consumer Dependency Blast-Radius threshold — see the consolidated Blast Radius
list at the end of this document.

## 7. Assumption Audit

| # | Assumption | What breaks if it's wrong |
|---|---|---|
| 1 | Item 2's split (extracting ~179 lines) lands in the **same PR/change** as item 1's Accept decision | If item 2's split is deferred or dropped, item 1's Accept rationale ("post-split ≈779 lines, ~80% of hard ceiling") no longer holds — the file stays at 958/970 (98.8%) with a *logged but unaddressed* near-hard-ceiling risk. This is why item 1 is Accept-with-expiry, not silent Accept: the expiry condition (§8 draft amendment) explicitly names re-review if the coupled relief doesn't materialize |
| 2 | `Math.max` over all `##` sections (current `measureAdrWatchItem` behavior) is the *intended* long-term semantics for `ADR_WATCH_ITEMS`, not a bug to be "fixed" by pinning to a named section | If a future reviewer decides the check should instead pin to specific named sections (contra this design's Item 3 recalibration), the corrected note text proposed here would itself need revision — this design explicitly keeps current whole-file-max behavior and only corrects the *documentation* of it, per the analysis note's own framing ("that decision is prior to picking (a)/(b)/(c)") |
| 3 | The two blind critics' convergence on items 2 and 3 (full agreement on direction) reflects genuine signal, not both critics independently latching onto the same salient fact in the prompt (the hard-gate proximity for item 2, the section-distribution evidence for item 3) | If this were prompt-artifact convergence rather than genuine signal, the `design-aggregate.ts` dominance-margin gate (§8) would be the wrong safeguard to rely on for confidence — but the gate's job here is exactly to require a wide *margin*, not just directional agreement, and none of the three items clears that bar (see §8), so this assumption's failure mode is already covered by the gate returning `blocked` regardless |
| 4 | No other `ADR_WATCH_ITEMS` or `CONTENT_GATE_BUDGETS` entry references `worker-schemas.md`'s Implementer section by name in a way this design missed | Re-confirmed by grepping every consumer of `worker-schemas.md` repo-wide (§6's source list); if a hidden reference exists outside `src/`, `scripts/`, and `documentation/`, the Refactoring Impact table above is incomplete and an implementer would discover it only at CI time |

## 8. Gate

`scripts/design-aggregate.ts` was invoked **once per item** (three independent decision units,
per §1's framing — not a single combined decision) rather than once for the whole design, since
the issue explicitly requires each item evaluated independently and the script computes one
winner per invocation. The design's overall status is `ready` only if **all three** per-item
runs return `ready`; any single `blocked` result blocks the whole design note pending human/
orchestrator review — the planner does not self-certify partial readiness across items.

| Item | Script status | Reasons | Scorer agreement |
|---|---|---|---|
| 1 (Accept) | `blocked` | `dominance`, `disagreement` | Primary→Accept (14.1%), Critic A→**Split** (5.6%), Critic B→Accept (10.8%) — no consensus winner |
| 2 (Split) | `blocked` | `dominance`, `breaking-consumer` | All three→Split (31.7%, 25.3%, 13.7%) — full agreement, margins insufficient, **and** §6 declares 2 BREAKING consumers that must move in lockstep |
| 3 (Raise) | `blocked` | `dominance` | All three→Raise (7.5%, 22.9%, 6.9%) — full agreement, margins insufficient |

**Overall: `status: blocked`.** `.blackhole/config.json` has `autonomy.mode: "full"` and
`autonomy.design_autonomy` is not itself set as a separate sub-flag in the current config (the
`autonomy` block's `scope` prose covers "design approvals" generally, but `design-aggregate.ts`
was run regardless per the mandatory-invocation rule — `V-AUTO-01` — and its own computed verdict,
not the planner's reading of the autonomy prose, is what decides `ready`/`blocked` per ADR-010
D4). All three per-item verdicts came back `blocked`, so no ADR is staged, no
`documentation/decisions/INDEX.md` row is drafted, and no `ARCHITECTURE.md` Active Constraints
bullet is appended — per planner.md §4.8's unconditional-block branch, the full analytical
substance above does not itself create a `ready` exception. This is a full, honest run of the
gate that happened to land on all-`blocked` (item 2's own margins were the closest, and the
`breaking-consumer` reason there is not an artifact of weak scoring — it is a correct, intended
trip: those two consumers genuinely must be updated in lockstep with any Implementer-section
split, autonomous or not).

### What the owner needs to decide (R-003 executive summary)

**What, in substance**: three independent `ADR_WATCH_ITEMS` trips, all confirmed real and
unchanged since filing (zero growth). Recommended dispositions: **Item 1 — accept-with-expiry**
(the file's near-hard-ceiling proximity is substantially relieved by Item 2's split landing in
the same change; log the decision, don't raise or independently split). **Item 2 — split now**
(extract the Implementer role-contract section to its own file, mirroring the `hook-schemas.md`
#473 precedent exactly; this is the one item sitting at zero headroom under a hard,
build-blocking gate). **Item 3 — raise the threshold** (15→~40, recalibrated to the file's
actual observed section-size range) **and** correct the watch item's justification note, which
currently names a section that is no longer the one driving the trip.

**Why this gate fired**: Design Track was routed at confidence 85 (a genuine computed value, not
a cautious-default flip) because the issue explicitly asks for three separate accept/raise/split
judgment calls with stated reasoning, exactly the kind of decision ADR-010 reserves for the
Design Track rather than Quick/Standard planning.

**Why it returned `blocked` despite three fully-reasoned recommendations**: `design-aggregate.ts`
requires every scorer (primary + 2 blind critics) to agree on the winning option **and** exceed
a 30% dominance margin over the runner-up, per item. Item 1 has genuine scorer disagreement (one
critic favored an independent Split over Accept). Items 2 and 3 have full scorer agreement on
direction but margins too thin to clear the 30% bar (13.7%-31.7% for item 2; 6.9%-22.9% for item
3). Item 2 additionally trips a hard `breaking-consumer` reason: two consumers
(`verify.content-gates.test.ts`'s hardcoded 11-key list, `inline-schema-drift.check.ts`'s
exclusion set) are honestly declared BREAKING in the Refactoring Impact Analysis (§6) — this is
not a scoring artifact, it is the gate correctly refusing to autonomously wave through a split
that needs coordinated multi-file follow-through.

**Evidence**: `.blackhole/plans/issue-802-analysis.md` (all measurements, zero-growth
confirmation, target-identity-drift finding); `scripts/lib/build/facts.ts:67-89`
(`ADR_WATCH_ITEMS`), `:176-188` (`CONTENT_GATE_BUDGETS`); `scripts/checks/adr-watch.check.ts:18-28`
(`measureAdrWatchItem`, confirms whole-file-max semantics for item 3); the two blind critic
transcripts summarized in §3; the three `scripts/design-aggregate.ts` runs summarized in the
table above.

**Per-item consequence, including the strongest case for what is not recommended**:

- **Item 1** — recommend **Accept-with-expiry**. Strongest case for Split anyway (Critic A's
  position): an independent split gives item 1 its own headroom without depending on item 2's
  split actually landing, which is a coupling risk (Assumption Audit #1). Not chosen because it
  would fragment `worker-schemas.md` a second time to solve a proximity problem item 2's split
  already substantially relieves as a side effect — over-engineering relative to the marginal
  gain (V-KISS-01/V-PARETO-01).
- **Item 2** — recommend **Split**. Strongest case for Accept/Raise anyway: both are trivially
  cheap (a decision-record entry vs. a config edit) compared to a multi-file coordinated split.
  Not chosen because neither touches the actual load-bearing constraint — this section is at
  exactly 100% of a hard, build-blocking ceiling, and both alternatives leave the very next
  legitimate addition to fail CI with zero warning.
- **Item 3** — recommend **Raise + note correction**. Strongest case for Split anyway: it would
  remove today's specific worst offender immediately. Not chosen because the file's own evidence
  (12-49 LOC across all sections, no hard gate) shows the *threshold*, not the section, is
  miscalibrated — splitting one section leaves the next-largest (36 LOC) positioned to trip the
  same stale 15-LOC ceiling immediately after, a whack-a-mole outcome the analysis note itself
  flags as unsustainable for this file.

**If a future re-route (`resume_context: design_approved`) or a subsequent design pass approves
these recommendations**, the next available ADR number (checked this session: highest committed
`ADR-035`, highest staged-but-uncommitted `ADR-036` for issue #815) would be **ADR-037**, and the
draft amendment/threshold text below is what that pass would stage — **not staged now**, since
all three per-item verdicts are `blocked`:

- **Item 1 draft — ADR-007 `## Post-acceptance amendments` entry**: "**2026-09-04 — R-19 item 1
  accepted with expiry (#802, recording #710).** `worker-schemas.md`'s whole-file LOC (958, 1.37x
  the 700-LOC `ADR_WATCH_ITEMS` revisit trigger) is accepted as-is rather than raised or split
  independently. Zero growth confirmed since filing; the file's near-hard-ceiling proximity
  (98.8% of `CONTENT_GATE_BUDGETS.maxFileLoc=970`) is substantially relieved by item 2's
  Implementer-section extraction landing in the same change (post-split ≈779 lines, ~80% of the
  hard ceiling). Expiry: revisit when `worker-schemas.md` next approaches 850 lines, or at the
  next `ADR_WATCH_ITEMS` audit, whichever comes first. See `scripts/checks/adr-watch.check.ts`
  (`V-WATCH-01`)."
- **Item 2 draft — mechanical changes** (no ADR-007 threshold amendment; the 700/80 numbers are
  untouched, only content moves): extract `worker-schemas.md` § Implementer to
  `src/references/implementer-schemas.md` (mirrors `hook-schemas.md`); add a
  `CONTENT_GATE_BUDGETS` row for the new file and re-measure/tighten `worker-schemas.md`'s own
  row; re-point or retire `ADR_WATCH_ITEMS` item 2; add the new filename to
  `inline-schema-drift.check.ts`'s `EXCLUDED_REFERENCE_FILES`; update the 11→12 key list in
  `verify.content-gates.test.ts`; update the four prose citations in `implementer.md`. Because
  this is itself a disclosed, written-down decision (per this design's own §8), it separately
  merits an ADR-007 amendment recording the split, even though #473's own precedent split was not
  itself recorded this way — closing the same class of gap this issue exists to prevent.
- **Item 3 draft — `ADR_WATCH_ITEMS` edit + `## Post-acceptance amendments` entry on ADR-021**:
  raise `src/references/phase-implement.md`'s watch threshold from 15 to 40; rewrite the item's
  `note` field to describe current whole-file-max-section semantics rather than naming
  `"## Worker prompt must include"` specifically. Record via a dated bullet in ADR-021's
  `## Post-acceptance amendments` section, in ADR-007's bullet format (per the analysis note's
  #712 stylistic precedent) — this coexists with, rather than replaces, ADR-021's existing
  `### A1`-`### A4` critique-tagged entries in the same section, since the two shapes record
  different provenances (pre-Gate-2 adversarial critique vs. a retroactive threshold
  recalibration) and nothing in `doc-governance.md` restricts a `## Post-acceptance amendments`
  section to one entry shape.

## Blast Radius (every surface that must move together, if approved as-is)

- `src/references/worker-schemas.md` — Implementer section (§ Implementer) removed; file
  shrinks from 958 to ~779 lines, plus all generated dist trees per `scripts/lib/build/targets.ts`
- `src/references/implementer-schemas.md` (new file) — extracted Implementer role-contract
  schema, plus all generated dist trees per `scripts/lib/build/targets.ts`
- `scripts/lib/build/facts.ts` — `CONTENT_GATE_BUDGETS` gains a row for the new file, tightens
  `worker-schemas.md`'s own `maxSectionLoc`; `ADR_WATCH_ITEMS` item 2 re-pointed/retired; item 3's
  threshold 15→40 and `note` corrected to whole-file-max semantics
- `scripts/checks/inline-schema-drift.check.ts` — `EXCLUDED_REFERENCE_FILES` gains the new
  filename
- `scripts/verify.content-gates.test.ts` — the "exactly the 11 declared keys" assertion becomes 12
- `src/agents/implementer.md` — four prose citations (`535,645,686,689`) updated to the new file
- `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` — new
  `## Post-acceptance amendments` bullet for item 1 (accept-with-expiry) and item 2 (the split,
  disclosed even though #473's own precedent wasn't recorded this way)
- `documentation/decisions/ADR-021-durable-artifact-staging.md` — new
  `## Post-acceptance amendments` bullet for item 3 (threshold recalibration + note correction)
- Not touched by this design (recommendations only, not executed — the gate returned `blocked`
  for all three items): no ADR file created, no `documentation/decisions/INDEX.md` row, no
  `ARCHITECTURE.md` Active Constraints entry — all deferred to a future approved re-route
