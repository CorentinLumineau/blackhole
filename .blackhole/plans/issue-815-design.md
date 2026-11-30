---
plan_base_commit: 0bcaa831172715e467294c2f2dac4e8f2ec9e19ea
track: design
issue: 815
task_type: feature
plan_mode: full
security_review_required: true
docs_impact: true
decision_type: data-model-change
---

# Design Track: Issue #815 — Executed vs. Reasoned Verification Disclosure

## 1. Requirements Framing

Issue #815 (`[Discovery]`, `route.task_type: feature`, `route.plan_mode: full`,
`route.security_review_required: true`, `route.docs_impact: true`, `route.needs_design: true`,
`route.needs_analysis: true`, no `plans/issue-815-analysis.md` note exists yet — Step 4/Codebase
Conventions falls back to independent discovery, unchanged from current behavior) asks for a
structural way for a `reviewer` to disclose that an investigation leg was established by
**reasoning** (static analysis, code-reading) rather than **execution** (a probe or test actually
ran), because the global `with-test-lock` (`resource-frugal-testing.md`) means any reviewer may be
unable to execute at any time, through no fault of its own.

The sharpest form of the gap is the **negative-result case**: "I found no symlink escape" means
something different when probed than when reasoned about, and today a clean investigation leg
produces **no finding object at all** — there is nothing in the JSON to attach a disclosure to.
The issue names this precisely (AC1/AC2) and explicitly leaves the field's naming and shape open:
"naming is a design choice; the distinction is the requirement."

Five acceptance criteria (verbatim, condensed):
1. The reviewer return schema (`worker-schemas.md`) gains a field — per finding, or per
   investigation direction — recording executed vs. reasoned.
2. A reviewer that could not execute a planned check must report the direction as unverified
   rather than omitting it — silence must not read as a pass.
3. The orchestrator's merge decision surfaces unverified legs — visible, not necessarily
   blocking.
4. This must never become grounds to bypass `with-test-lock`.
5. Cross-reference #795 (ADR-032, `V-TEST-11`) and #808 (ADR-035, `V-UNFALSIFIABLE-01`) so the
   three are readable together.

No `active`-status ruling in `documentation/reference/product-principles.md` (rulings_revision: 5,
read this session) conflicts with any option below — `rulings_checked_at: 5`,
`ruling_conflicts: []`.

**Evidence-base honesty check** (explicitly asked for in this task's spawn prompt): the base is
**exactly one** documented instance this session (`review-784` on PR #810), and it was disclosed
*correctly* — the reviewer did the right thing unprompted. This is a materially thinner base than
#808's six confirmed instances of controls silently failing. That thinness is weighed honestly in
§2/§3 below rather than treated as settled by the issue's own framing; it is exactly the kind of
question the Design Track exists to pressure-test before committing to a schema change.

## 2. Options + Trade-off Matrix

**Decision type**: `data-model-change` (JSON-contract shape change with existing consumers,
`design-rubric.md`). Fixed columns/weights: Risk 35, Reversibility 25, Maintainability 20,
Effort 20.

Directly relevant existing repo state (treated as given, not re-derived per option):

- `worker-schemas.md` § Reviewer already carries two optional sibling top-level arrays beside
  `findings[]`: `recheck[]` (`{finding_id, verdict, evidence}`) and `verification[]`
  (`{finding_id, verdict: confirmed|refuted, evidence}` — independent security re-check, ADR-003
  / issue #439). A third sibling array is an established, low-friction shape in this schema.
- The shared `Finding` shape already carries an optional `confidence: number` (0-100) with a
  deterministic band gate in `scripts/review-aggregate.ts` (`applyConfidenceGate`): `<50` dropped,
  `50-80` downgraded to `WARN` with an inline caveat, `>80`/absent passes through. This is a
  **different axis**: `confidence` answers "how sure am I this finding is real"; it says nothing
  about a clean/negative leg, and a reasoned claim can still be reported at high confidence.
- `scripts/lib/worker-json/validators/hunter.ts` already validates a per-finding `verification`
  field (enum `CONFIRMED | STALE`) — a different worker role, a different meaning (was this
  hunt-origin finding re-confirmed before filing, `V-HUNT-01`). This means the bare name
  `verification` is **already claimed twice** in this codebase (reviewer's top-level array,
  hunter's per-finding field); reusing it a third time for a third meaning is a naming collision,
  not reuse (`V-INT-03`).
- `scripts/lib/worker-json/shared-validators.ts`'s `validateFinding` has no
  `additionalProperties: false` guard — an additive optional field is structurally safe.
- `scripts/checks/ledger-schema.check.ts` (`V-LEDGER-01`) validates only `issue_ref`/`pr_ref`/
  legacy-`pr`-key drift today; it does not validate `severity`/`vcode` shape at all.
- `review-core.md` § Security-mode review already has a documented (non-scripted) merge-gate
  validator precedent, `V-SEC-08`: before merge on a security-mode PR, the orchestrator confirms
  every `V-SEC-06`/`V-SEC-07`-tagged finding carries a populated attack-scenario field — "visible
  at the decision point," the exact framing AC3 asks for.
- Every other grepped consumer of the Finding/ledger shape
  (`scripts/lib/promote-review-artifact.ts`, `scripts/lib/campaign-status/{types,queue,dashboard}.ts`,
  `scripts/migrate-ledger-schema.ts`, `scripts/triage-deferred-findings.ts`,
  `scripts/checks/deferred-reconciliation.check.ts`) reads only the specific fields it needs
  (`vcode`/`file`/`line`/`severity`/`summary`) and passes the rest through untouched
  (`migrate-ledger-schema.ts` explicitly spreads `...rest`) — no consumer reconstructs a row from
  a closed allowlist that would silently drop a new field.

### Option A — New schema field + sibling disclosure array

- Add `verification_mode: "executed" | "reasoned"` as an **optional** field on the shared Finding
  shape. Absence = legacy/no claim made — fully backward compatible.
- Add a new **optional top-level array**, sibling to `recheck[]`/`verification[]`:
  `verification_legs: [{ direction: string, mode: "executed" | "reasoned", evidence: string }]`.
  This is the structural home for AC2's actual requirement — a clean leg with zero findings still
  needs somewhere to disclose "I could not execute this," which a per-Finding-only field cannot
  provide (there is no Finding object for a clean leg to attach to).
- Extend `scripts/lib/worker-json/validators/reviewer.ts`/`shared-validators.ts` to accept (not
  require) `verification_mode` with enum validation when present, plus a new validator for
  `verification_legs[]`. Deliberately avoids the name `verification` (already claimed twice,
  different meanings).
- Extend `ledger-schema.check.ts` (`V-LEDGER-01`) to validate `verification_mode` is one of the
  two enum values or absent, on any ledgered row carrying it. `verification_legs[]` itself is
  **not** ledgered as its own row type (investigation metadata, not a defect record) — surfaced to
  the orchestrator/merge-gate directly.
- Extend `review-core.md` § Security-mode review / § LGTM definition with one new documented
  merge-gate step mirroring `V-SEC-08`'s exact shape and scope: when
  `route.security_review_required` resolved true, surface (never block on, per AC3) any
  `verification_legs[]` entry with `mode: "reasoned"` at the merge decision point.

### Option B — Prose convention, no schema change

- No new field, no new array, no validator/ledger change. `reviewer.md` mandates a fixed,
  greppable prose marker (e.g. `[reasoning-only: <leg>]`), mirroring the already-live
  `LOW_CONFIDENCE_CAVEAT_RE` marker pattern in `scripts/review-aggregate.ts`.
- One new regex constant + a small deterministic backstop in `review-aggregate.ts` greps the
  reviewer's text output for the marker and surfaces matches at the merge decision.
- Zero changes to `worker-schemas.md`'s JSON contract, `ledger-schema.check.ts`, or the reviewer
  validator.
- Still needs *some* text output to exist for a clean/negative leg to be greppable — in practice
  `reviewer.md` must mandate a dedicated "Investigation Directions" prose section on every review,
  a real (if JSON-undeclared) structural obligation, narrowing Option B's Effort advantage over A.

### Option C — Status quo / defer

- No schema change, no new convention. Continue relying on reviewer prose discipline exactly as
  demonstrated once, correctly, in `review-784`. Log as an accepted, monitored risk; revisit if
  the pattern recurs a second time.

### Trade-off Matrix (primary planner scores, 1-5, same anchors used by both critics)

| Option | Risk (35) | Reversibility (25) | Maintainability (20) | Effort (20) | Weighted total |
|---|---|---|---|---|---|
| A | 4 | 5 | 4 | 3 | **4.05** |
| B | 3 | 5 | 3 | 5 | 3.90 |
| C | 1 | 5 | 5 | 5 | 3.60 |

Provisional Chosen (primary, pre-critique): **Option A** — margin over runner-up B: 3.7%.

## 3. Adversarial Evaluation (blind critics, ADR-010 D4)

Two independent `planner` sub-invocations (`subagent_type: planner`, model: sonnet) were spawned
in critique-only mode with the Options list from §2 **and the primary's provisional Chosen field
stripped**, plus the fixed `data-model-change` rubric. Both scored every option against the same
rubric independently — no assigned attack/steelman split.

| Scorer | Option A | Option B | Option C | Winner | Margin |
|---|---|---|---|---|---|
| Primary | 4.05 | 3.90 | 3.60 | A | 3.70% |
| Critic A | 3.85 | 3.50 | 3.60 | A | 6.49% |
| Critic B | 3.60 | 3.35 | 3.60 (tie) | A | 0% |

All three scorers independently converged on **Option A** — unanimous winner, no disagreement.

**Cross-correlated findings** (both critics, independently and unprompted):

- **CRITICAL, discriminating, against Option C** (both critics): status quo does not satisfy
  AC1-AC3 at all — no schema field, no disclosure path for a clean/negative leg, nothing for the
  orchestrator to surface at merge. A single correctly-disclosed instance is evidence the
  discipline *can* work, not that the gap is safe to leave open; AC2's explicit "silence must not
  read as pass" requirement is structurally unmet by Option C regardless of the thin evidence
  base.
- **NOTABLE, discriminating, against Option B** (both critics): a greppable prose marker inherits
  exactly the fragility the problem statement itself names as most acute — prose is "the part most
  likely to be truncated in transit." The mechanism is weakest precisely for the negative/clean-leg
  case it exists to cover.
- **NOTABLE, discriminating, against Option A** (both critics): highest implementation surface
  (Finding field + new array + two validator files + ledger-schema check + review-core doc step)
  and the only option adding an authoring obligation to *every* review, not just ones with
  findings. Both critics still rank it above B/C net, because it is the only option with a
  structural JSON home for a clean/negative leg (AC2) that a per-Finding-only or prose-only
  approach cannot provide without inventing an equivalent implicit obligation.
- **MINOR, domain-inherent** (both critics, cross-cutting all three options): none of the three
  options structurally prevents a reviewer from mislabeling a reasoned check as `executed` — all
  remain a self-report trust model, the same ceiling already tracked by #795/ADR-032
  (`V-TEST-11`). This is not a discriminator between options; it is a limit on the whole option
  set, consistent with AC4/AC5's own framing (never a substitute for independent verification,
  cross-referenced to #795/#808).
- **MINOR, domain-inherent** (Critic A): `verification_legs` and the existing `verification[]`
  array differ in purpose but are similarly named — a future schema reader could conflate them
  without care. (This is exactly the naming-collision risk §2 already surfaces and resolves by
  choosing a distinct name.)

No `adr_citations[]` were made by the primary or either critic.

## 4. Component Decomposition

Genuinely multi-component: Option A introduces a new boundary — a reviewer-authored disclosure
signal that a separate consumer (the merge-gate) reads and acts on — spanning three files that
today have no coupling to each other around this concern.

```mermaid
flowchart LR
    subgraph Reviewer pass
        R[reviewer.md prompt] -->|emits| J["Reviewer JSON: findings[].verification_mode,\nverification_legs[]"]
    end
    J -->|validated by| V["scripts/lib/worker-json/validators/reviewer.ts\n+ shared-validators.ts"]
    J -->|ledgered subset| L["findings-ledger.json rows\n(verification_mode on ledgered findings only)"]
    L -->|schema-checked by| LC["scripts/checks/ledger-schema.check.ts\nV-LEDGER-01 (extended)"]
    J -->|read directly, not via ledger| MG["Merge-gate step\nreview-core.md § Security-mode review\n(new step mirroring V-SEC-08)"]
    MG -->|surfaces, never auto-blocks| O[Orchestrator merge decision]
```

Responsibilities:
- **reviewer.md** (prompt/behavior): authors `verification_mode` per finding and `verification_legs[]`
  per investigation direction that produced no finding.
- **worker-json validators**: mechanically accept the new optional shapes (schema gate, not a
  merge gate).
- **findings-ledger.json / ledger-schema.check.ts**: persists `verification_mode` on ledgered
  findings for audit trail; does not persist `verification_legs[]` (investigation metadata, not a
  defect record).
- **review-core.md merge-gate step**: the only place AC3 ("surface at the merge decision") is
  actually enforced — reads `verification_legs[]` from the reviewer's raw return directly, not
  from the ledger.

## 5. Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | Each of the three touched surfaces (schema, ledger check, merge-gate doc) keeps its existing single responsibility; none absorbs another's job. |
| DRY | ✓ | Reuses the established `recheck[]`/`verification[]` sibling-array shape and the `V-SEC-08` documented-merge-gate-validator shape verbatim rather than inventing new mechanism shapes (`V-INT-01`/`V-DRY-01`). |
| KISS | ~ | Two new shapes (a field + an array) is the minimum needed to cover both the per-finding and the no-finding case (§2); a single field alone would under-serve AC2, but two shapes is real added surface, not free. |
| YAGNI | ✓ | No speculative generalization — `verification_mode`/`verification_legs` serve exactly the two disclosure shapes AC1/AC2 require, nothing broader (no attempt to build a general "investigation ledger" subsystem). |
| Consistency-with-existing-pattern | ✓ | Field naming deliberately avoids the twice-claimed `verification` name (§2); mirrors `confidence`'s optional-additive precedent and `V-SEC-08`'s "visible, not blocking" merge-gate framing exactly. |

## 6. Refactoring Impact Analysis

Grep of every consumer of the Finding/ledger shape (interfaces changed: the shared `Finding`
type, the ledger row schema, the reviewer JSON validator):

| Consumer | Classification | Note |
|---|---|---|
| `scripts/lib/worker-json/validators/reviewer.ts` + `shared-validators.ts` | TRANSPARENT | No `additionalProperties:false` guard; additive optional field/array. |
| `scripts/checks/ledger-schema.check.ts` (`V-LEDGER-01`) | TRANSPARENT | Only validates `issue_ref`/`pr_ref`/legacy-`pr`; extending it to accept an optional `verification_mode` enum is additive. |
| `scripts/lib/promote-review-artifact.ts` | TRANSPARENT | Reads only `vcode`/`file`/`line`/`recheck` for dedup and content-gate checks; no closed-allowlist reconstruction. |
| `scripts/lib/campaign-status/{types,queue,dashboard}.ts` | TRANSPARENT | Local `LedgerFinding` read shapes use `severity`/`vcode`/`summary` only; new field is simply not yet rendered, not broken. |
| `scripts/migrate-ledger-schema.ts` | TRANSPARENT | Explicitly spreads `...rest` when reconstructing a row — preserves any new field. |
| `scripts/triage-deferred-findings.ts` + `scripts/checks/deferred-reconciliation.check.ts` | TRANSPARENT | Read only `vcode`/`file`/`line`/`summary`/`status` for text matching. |
| `review-core.md` § LGTM definition / § Security-mode review | TRANSPARENT | Gains one new documented step; existing LGTM conditions 1-4 are unchanged in shape. |

**Zero BREAKING consumers found** — every touchpoint is additive/optional. (Design-aggregate.ts's
`breaking-consumer` reason did not fire — see §8.)

## 7. Assumption Audit

| # | Assumption | Mark | Note |
|---|---|---|---|
| 1 | A reviewer that adopts `verification_mode`/`verification_legs` will do so honestly. | ~ | Contestable — both critics independently flagged this as a ceiling on the whole option set (self-report trust, same limitation as #795/ADR-032). No option in this design closes it; only independent re-verification (out of scope here) would. |
| 2 | The negative/clean-leg case (AC2's sharpest instance) is common enough to justify a dedicated array rather than living entirely in prose. | ~ | Evidence base is exactly one instance this session. Justified here because both critics scored Option C CRITICAL non-conformant against AC1-3 regardless of base size — the schema gap, not the frequency, is the discriminator. |
| 3 | `route.security_review_required: true` is the correct (and sufficient) trigger for the merge-gate surfacing step (§4/§8, mirroring `V-SEC-08`'s own scope). | ✓ | Matches AC3's own scoped framing ("not necessarily a block") and this repo's only existing precedent for surfacing-without-blocking at merge (`V-SEC-08`). A broader unconditional trigger was not proposed and is not needed to satisfy AC3's literal text. |
| 4 | Adding `verification_mode` to `ledger-schema.check.ts`'s enforcement does not create a backfill obligation for the ~hundreds of existing ledger rows lacking the field. | ✓ | Field is optional; `V-LEDGER-01`'s existing "absent key ≠ drift" precedent (see its own doc comment for `pr_ref`) applies identically here — absence is legacy, not violation. |
| 5 | This does not create pressure to bypass `with-test-lock` (AC4). | ✓ | The mechanism only ever *labels* a reasoned leg; it never substitutes for execution or removes the lock. No option proposed here touches `resource-frugal-testing.md`. |

## 8. Gate (ADR-010 D4)

### What the owner needs to decide (R-003 executive summary)

- **What**: Whether to add a `verification_mode` field + `verification_legs[]` array to the
  reviewer JSON contract (Option A), so a review can disclose that a check — including one that
  found nothing — was reasoned rather than executed, and have that disclosure surface (not block)
  at the merge decision on security-mode reviews.
- **Why**: `scripts/design-aggregate.ts` computed `status: "blocked"`, `reasons: ["dominance"]`.
  All three scorers (primary + 2 independent blind critics) unanimously picked Option A with zero
  disagreement and no CRITICAL finding against it, but every scorer's margin over its runner-up
  fell short of `autonomy.design_dominance_delta` (30%): primary 3.70%, critic A 6.49%, critic B
  0% (tied with Option C). This is a genuinely close, unanimous-but-thin result, not a disputed
  one — the same "dominance-only, unanimous winner" shape as this campaign's prior five overrides
  this session (#804/ADR-029, #800/ADR-030, #811/ADR-031, #807/ADR-033, #808/ADR-035).
- **Evidence**: `.blackhole/tmp/issue-815-design-aggregate-input.json` (full scoring input);
  script output above; `worker-schemas.md` §§ Reviewer/Finding shape (lines 419-513);
  `scripts/review-aggregate.ts:14,105-161` (`confidence` precedent);
  `scripts/lib/worker-json/validators/hunter.ts:39-42` (naming-collision evidence);
  `src/references/review-core.md:137-140` (`V-SEC-08` merge-gate precedent).
- **Per-option consequence**:
  - **Adopt Option A now** (would require an autonomy override of the `dominance` block, exactly
    as this campaign did five times already this session): closes AC1-3 with a real JSON home for
    the negative-result case; costs the highest implementation surface of the three options
    (5 touched files/sections) and adds a small ongoing authoring obligation to every review.
  - **Do not override; keep `status: blocked`**: the honest, unconditional planner-level outcome
    this document returns below. Nothing ships from this design pass; the issue stays open for a
    human (or a later autonomy-scoped orchestrator decision) to weigh the margin shortfall against
    the unanimous winner, same as the five prior cases.
  - **Option B (if chosen instead)**: cheapest (Effort 5 on all three scorers), fully reversible,
    but both critics independently flagged it as reinstating the exact prose-fragility failure
    mode the issue names as root cause — weaker on AC2's literal "silence must not read as a pass"
    requirement.
  - **Option C (status quo)**: zero cost, but both critics independently scored it CRITICAL
    non-conformant against AC1-3 — it does not close any part of the issue, only defers it on a
    thin (one-instance) evidence base that both critics judged insufficient reason to defer given
    the schema gap is structural, not frequency-dependent.

### Verdict

`scripts/design-aggregate.ts` returned:

```json
{
  "status": "blocked",
  "winner": null,
  "reasons": ["dominance"],
  "scorer_results": [
    { "scorer": "primary",  "winner": "Option A", "margin": 3.7037037037037015 },
    { "scorer": "critic_a", "winner": "Option A", "margin": 6.493506493506493 },
    { "scorer": "critic_b", "winner": "Option A", "margin": 0 }
  ]
}
```

Per `planner.md` §4.8: **the planner does not substitute its own judgment for this verdict.**
`docs_governance.enabled`/`write_governance` both resolve `true` and `autonomy.design_autonomy`
resolves `true` (default — the campaign's `autonomy` block does not set this sub-field), so the
gate-invocation path itself was correctly on; the script's own computed result is `blocked`, so
this document returns `status: "blocked"` exactly as `planner.md` §4.8 requires — unconditional,
no confidence bypass, no self-certified `ready`.

**Next ADR number reserved, not yet used**: `036` (verified by listing
`documentation/decisions/ADR-*.md` — highest committed is `034`; `035` is staged but not yet
carried, at `.blackhole/staged/808/ADR-035-unfalsifiable-control-checklist-item.md`, for issue
#808). **No ADR was written and no staging occurred for issue #815** — per this task's own
instruction, staging happens only on a `ready` verdict, which this gate did not produce.

If the orchestrator elects to override this `dominance`-only block under
`autonomy.mode: full` (the same override this campaign has exercised five times this session on
an identical unanimous-winner/thin-margin shape), it should author `ADR-036` adopting Option A,
citing this document's §§2-7 verbatim rather than re-deriving them, and only then run the staging
steps in `planner.md` §4.8's `ready` branch (repo-convention-precedence detection, staged ADR body
+ INDEX row + manifest append) — none of which this planner invocation performed.
