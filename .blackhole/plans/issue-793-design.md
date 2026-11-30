---
issue: #793
plan_base_commit: a5a7d6f
track: design
---

# Design Note — Issue #793

**Title**: Merge phase never projects the PR base, so a stacked PR merges into a feature branch indistinguishably.

**Status of underlying risk**: CONFIRMED REAL, not hypothetical. `.blackhole/plans/issue-793-analysis.md`
(investigator `analyze` sub-mode, confidence 80) found a real 3-level stacked PR chain
(`blackhole/issue-323` → `blackhole/issue-327` → `blackhole/issue-320` → `main`, PRs #338/#340/#342,
merged within a 3-minute window on 2026-07-26) plus a 4th PR (#343, ~37 min later) showing the exact
confused-recovery symptom the issue describes. This did not go through blackhole's own fully-autonomous
one-issue-per-PR flow — it ran through an `x-rearchitect`-driven refactor wave using the identical
`blackhole/issue-N` branch convention. Router flags `route.security_review_required: true`.

### What the owner needs to decide (R-003 executive summary)

- **What**: Which combination of (A) a PR-creation-time `--base` assertion, (B) a post-merge
  base-landed verification gate in `phase-loop.md`'s Merge protocol, or (C) both, to adopt for
  preventing/detecting a stacked PR merging into the wrong branch indistinguishably from a
  main-branch merge — plus, independently, whether `queue.json` should record which branch a
  merge actually landed on (`merged_into`).
- **Why**: `scripts/design-aggregate.ts` (ADR-010 D4's deterministic verdict script) returned
  `status: blocked`, `reasons: ["dominance", "disagreement"]` — not a routine margin-only
  shortfall. The primary planner and blind critic A both independently picked **Option B**
  (post-merge verification only) as the top-scoring option; blind critic B independently picked
  **Option C** (both mechanisms) — an actual 2-1 split on which remedy dominates, not three
  scorers agreeing on a winner that merely missed the 30% dominance bar. See § Gate below for the
  full scorer table.
- **Evidence**: `.blackhole/plans/issue-793-analysis.md` (conventions catalog, architecture
  coherence, root-cause reachability finding); `src/references/phase-loop.md` Merge protocol
  steps 0-5 (no post-merge base-branch verification step exists today); `src/references/merge-gate.md`
  §§0-6 (`mergeEligible`'s 3 conditions, CI-wait poller contract shape cited as the retry/timeout
  template); `src/agents/implementer.md:129` (the sole reference to `gh pr create`, with no
  explicit `--base` flag shown anywhere in `src/`).
- **Per-option consequence** (see § Options + Trade-off Matrix for the full matrix; summarized
  here for the gate):
  - **Option A alone** — cheapest, fastest to ship, fully reversible. Cost: does **not**
    structurally prevent the exact scenario that already occurred (the 2026-07-26 incident ran
    through `x-rearchitect`, not the `implementer` call site A would harden), and needs
    replication at every current/future PR-creation call site with no central choke point.
  - **Option B alone** — closes the gap regardless of *how* the PR was created (the strongest
    single argument for it — it is the only option that would have caught the actual historical
    incident), reuses the existing CI-wait poller contract shape and escalation-dispatch routing
    almost verbatim (low implementation cost for the risk closed). Cost: purely detective — the
    wrong-base commit has already landed by the time the gate fires; no remediation path
    (revert/re-target/cherry-pick) is specified.
  - **Option C (A+B)** — highest computed Risk score under all three scorers (creation-time
    prevention *and* a universal post-merge backstop). Cost: roughly doubles the implementation
    and test surface, and both critics independently flagged that A's opt-in field and B's
    "expected base" check must resolve through one shared function or a correctly-opted-in
    stacked PR will spuriously trip B's hard gate — an explicit design obligation, not a detail
    to leave implicit.
  - **Option D** (`merged_into` queue.json field, recording the actual landed branch) is
    orthogonal and cheap regardless of which of A/B/C is chosen — bundled as a companion fix, not
    a fourth trade-off axis (see § Options, "Bundled remedy" note).

## Requirements Framing

Issue #793 body (owner's own words, `gh issue view 793`):

> The merge step selects a PR whose checks are green and merges it. It never reads or reports
> `baseRefName`. Merging a stacked PR — base a sibling feature branch, which is the normal
> pattern once the campaign starts stacking — produces output **identical** to merging into the
> base branch. Nothing distinguishes the two.
>
> Two protocol gaps, not one:
> 1. Nothing asserts the base before merging.
> 2. Nothing treats a post-merge verification miss as terminal. The orchestrator was free to
>    rationalise it.
>
> Suggested handling:
> - **Pre-merge**: read `baseRefName` and require it to equal the campaign base ref. A different
>   base proceeds only on an explicit stacked-merge opt-in that names the branch being landed
>   into. Stacking is legitimate and should stay possible — the defect is silence, not the
>   capability.
> - **Post-merge**: make the base-branch grep a hard gate. A miss means stop and report, never
>   "probably lag". If the protocol wants to tolerate replication delay, bound it with a retry
>   and a timeout rather than leaving it to judgement.
> - **`queue.json` semantics**: `status: merged` currently cannot distinguish "on the base ref"
>   from "merged somewhere". Either record the branch it landed on, or reserve `merged` for the
>   base ref.

No `route` object exists on issue #793 in `queue.json` beyond the router-computed flags supplied
by the orchestrator's spawn context (`security_review_required: true`); framing derives from the
issue body plus the analysis note's architecture-coherence read, per Design Track subsection 1's
route-first/content-fallback rule.

The owner's own text already anticipates a defense-in-depth shape ("Two protocol gaps, not one")
and explicitly separates the queue.json semantics fix as a third, independent item — this framing
is preserved below rather than collapsed into a false three-way exclusive choice.

## Options + Trade-off Matrix

Decision type: `architecture-choice` (design-rubric.md) — new/changed structural precondition
across the `merge-gate.md`/`phase-loop.md` boundary. Fixed columns/weights: Risk 30,
Maintainability 25, Complexity 20, Reversibility 15, Consistency-with-existing-pattern 10.

- **Option A — Pre-merge assertion only (creation-time)**: `implementer`'s `gh pr create` call
  always passes `--base <config.json.target_branch>` unless the issue declares an explicit
  stacked-merge opt-in (a new additive `queue.json` per-issue field naming the intended base,
  following the 4-precedent additive-field pattern: `merge_hold`, `merge_after`, `merged_by`,
  `rulings_checked_at`).
- **Option B — Post-merge verification only**: a new step in `phase-loop.md`'s Merge protocol,
  after step 4's `gh pr merge` (alongside the existing step 4.5 main-clone-freshness precedent —
  step 4.6), that confirms the merged commit actually landed on the expected base
  (`gh pr view <n> --json baseRefName` and/or the incident's own `git log <base> --grep=#<PR>`
  check made mandatory), bounded by a retry/timeout mirroring the CI-wait poller contract's
  interval/cap shape (`merge-gate.md` § CI-wait poller contract), and hard-fails/escalates on a
  genuine miss rather than treating it as fetch lag.
- **Option C — Both A and B (defense in depth)**: A prevents the majority of cases at creation
  time; B independently catches drift regardless of how the PR was created — including a PR from
  a different workflow (the `x-rearchitect` wave that caused the actual incident) or one created
  entirely outside blackhole's own tooling — or if A's opt-in is misconfigured or bypassed.

**Bundled remedy (not a 4th trade-off axis)**: regardless of A/B/C, add an additive `merged_into:
string` field to `queue.json` (set in the same atomic write as `status: merged` / `merged_by`,
step 4), addressing the analysis's confirmed finding that `status: merged` is base-agnostic today.
This is near-zero-cost, avoids overloading the `status` enum (which ~6 existing call sites already
compare against), and is included in the Chosen option below unconditionally.

### Trade-off matrix (primary planner's own scoring, 1-5 scale, `design-rubric.md` anchors)

| Column (weight) | Option A | Option B | Option C |
|---|---|---|---|
| Risk (30) | 2 | 4 | 5 |
| Maintainability (25) | 4 | 4 | 3 |
| Complexity (20) | 5 | 3 | 2 |
| Reversibility (15) | 5 | 4 | 4 |
| Consistency-with-existing-pattern (10) | 4 | 5 | 5 |
| **Weighted total** | **3.75** | **3.90** | **3.75** |

Provisional Chosen (primary, pre-critique): **Option B**, narrowly — the analysis's own
architecture-coherence read independently converges on B as the higher-leverage single
mechanism, because it is the only one of the two that would have caught the actual 2026-07-26
incident (which bypassed the `implementer` call site A would harden). Margin over runner-up
(A/C tied at 3.75): 3.8% — not a landslide; carried into blind critique below.

## Adversarial Evaluation

Two blind critic sub-invocations (`subagent_type: planner`, critique-only mode, Options list
with the primary's provisional Chosen stripped) independently scored all three options against
the identical fixed rubric.

**Critic A** — weighted totals: A 3.50, B **4.05** (winner), C 3.75. Margin B over C: 7.4%.
Key findings:
- *(discriminating, CRITICAL, Option A)* — the confirmed incident ran through an
  `x-rearchitect`-driven wave, not the `implementer` `gh pr create` call site; A does not
  structurally prevent the exact scenario that already occurred, nor any PR created outside
  blackhole's own tooling.
- *(discriminating, NOTABLE, Option A)* — creation-time `--base` enforcement has no central
  choke point; it must be replicated at every current/future PR-creation call site.
- *(discriminating, NOTABLE, Option B)* — detection-only means the wrong-base commit is already
  live before the gate fires; mitigation is escalation/audit-trail correction, not prevention.
- *(discriminating, NOTABLE, Option C)* — A+B roughly doubles the surface needing tests/upkeep;
  both mechanisms must agree on what "expected base" means for a legitimately opted-in stack.
- *(discriminating, MINOR, Option C)* — since B alone already catches every case A would
  prevent, A's marginal risk reduction on top of B is real but smaller than the raw score gap
  implies.
- *(domain-inherent, MINOR)* — both A and C need the opt-in mechanism (shared work); the
  `security_review_required: true` flag obliges a full 6-row STRIDE Threat Model regardless of
  which remedy is picked.
- ADR citation: `{adr: "ADR-005", option: "Option C", amendment_acknowledged: true}` —
  `ADR-005-pr-merge-gate-dependency-ordering.md` was read for a `## Post-acceptance amendments`
  section before citing it as precedent for the additive-field pattern.

**Critic B** — weighted totals: A 3.75, B 3.90, C **4.00** (winner). Margin C over B: 2.5%.
Key findings:
- *(discriminating, CRITICAL, Option A)* — same finding as Critic A: A only patches the call
  site(s) it's added to; the confirmed incident's pathway is explicitly outside that call site.
- *(domain-inherent, NOTABLE, Option B)* — B is purely detective; nothing in the option
  describes remediation (revert/re-target/cherry-pick) of an already-wrong-base merge — this
  gap is inherent to any post-merge-only control.
- *(discriminating, NOTABLE, Option C)* — composition is underspecified: if B's expected-base
  check does not consume A's per-issue opt-in field, a legitimately opted-in stacked merge will
  spuriously trip B's hard gate — the exact silent-failure-mode-as-false-positive risk the
  change exists to prevent. Must be resolved by a single shared expected-base-resolution
  function, not left implicit.
- *(discriminating, MINOR, Option B)* — B's implementation cost is unusually low relative to the
  risk closed: the retry/timeout shape and escalation routing are near-pure composition of
  already-built primitives (CI-wait poller contract, `orchestrator-dispatch.md` § Escalation
  dispatch).
- *(domain-inherent, MINOR)* — the new opt-in field follows the established additive-field
  convention cleanly; all three options share a platform-trust assumption on `gh`/`git`
  reporting base/merge state accurately.

**Both critics independently and unanimously flagged Option A's CRITICAL gap** — it does not
cover the pathway that actually produced the confirmed incident — which is why neither the
primary nor either critic picked A as the winner. The disagreement is entirely between B and C:
primary and Critic A rank B highest; Critic B ranks C highest. This is a genuine 2-1 split
on a substantive trade-off (does B's detection-only, remediation-undefined gap outweigh C's
doubled implementation/test surface and composition-ambiguity risk?), not three scorers
converging on one winner that merely missed a numeric threshold.

## Component Decomposition

Multi-component: the design touches two distinct existing boundaries and adds two candidate
mechanisms, so this subsection applies (not "N/A — single-component design").

```mermaid
flowchart TD
    subgraph create["PR creation (implementer.md)"]
        A1["gh pr create"] -->|Option A| A2["--base target_branch\nunless opt-in declared"]
    end
    subgraph gate["merge-gate.md (preconditions)"]
        G1["mergeEligible(issue)\n3 existing conditions — untouched"]
    end
    subgraph loop["phase-loop.md (merge mechanics)"]
        L1["Step 4: gh pr merge --squash\n+ status: merged, merged_by"] --> L2["Step 4.5: main-clone\nfreshness refresh"]
        L2 -->|Option B: new Step 4.6| L3["Verify landed base\n(baseRefName / git log --grep)\nbounded retry, hard-fail on miss"]
        L1 -.->|Bundled remedy, all options| L4["merged_into field\n(same atomic write as status:merged)"]
    end
    create --> loop
    G1 --> L1
    L3 -->|miss| ESC["orchestrator-dispatch.md\n§ Escalation dispatch"]
```

Responsibilities:
- `implementer.md` — PR creation; owns Option A's `--base` flag and opt-in field consumption.
- `merge-gate.md` — precondition eligibility (`mergeEligible`); untouched by this decision as
  scoped (neither A nor B adds a 4th `mergeEligible` condition — A is creation-time, B is a
  post-merge mechanic per the analysis note's own module-boundary read).
- `phase-loop.md` — merge mechanics; owns Option B's new step 4.6 and the bundled `merged_into`
  write (same atomic write as the existing step 4 `status: merged`/`merged_by` write).
- `queue-dag.md` — schema; owns the two new additive fields (opt-in base name, `merged_into`).

## Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | Each mechanism stays in its owning file per the existing precondition/mechanic split (`merge-gate.md` charter statement) — no new file, no third location competing for the responsibility. |
| DRY | ✓ | Both A's opt-in field and B's retry/timeout bound reuse existing patterns verbatim (additive-field precedent, CI-wait poller contract shape) rather than inventing new mechanisms. |
| KISS | ~ | Option C (the highest-Risk-scoring option under all three scorers) is also the most complex under all three scorers — the trade-off is real, not manufactured; this is exactly why the gate below is blocked rather than a rubber-stamped "the safest option is also free." |
| YAGNI | ✓ | No speculative generalization — the opt-in field and `merged_into` are scoped to exactly the fields this issue's confirmed incident needs, not a generic "merge metadata" object. |
| Pattern (precondition vs. mechanic split) | ✓ | Confirmed by the analysis note's own architecture-coherence read: the two-file split "accommodates a fourth precondition without strain" — no pattern violation introduced by any of A/B/C. |

## Refactoring Impact Analysis

Grep-based consumer scan (direct tool scan, no agent spawn) of every interface this decision
would touch: `gh pr create` call sites, `merge-gate.md`/`phase-loop.md` citations, and
`queue.json` field consumers.

| Consumer | Classification | Note |
|---|---|---|
| `src/agents/implementer.md:129` (sole `gh pr create` reference in `src/`) | DEPRECATION | Any currently-unmarked stacked-PR workflow (e.g. a future `x-rearchitect`-style wave) must migrate to the new opt-in field, or its PR now defaults to `target_branch` instead of the previously-implicit sibling base — an intentional behavior change, not a failure. |
| `src/references/phase-loop.md` (Merge protocol steps 0-5) | TRANSPARENT | New step 4.6 inserted after the existing step 4.5 precedent; steps 0-4 and 5 unchanged in shape. No observable change for any issue whose PR already targets `config.json.target_branch` (the overwhelming majority — 415 of 418 PRs scanned by the analysis). |
| `src/references/queue-dag.md` (Field rules table) | TRANSPARENT | Two new additive optional fields (stacked-base opt-in name, `merged_into`) follow the existing 4-precedent additive-field pattern; no existing field renamed, removed, or given new enum values. |
| `src/references/merge-gate.md` (`mergeEligible` 3 conditions, CI-wait poller contract) | TRANSPARENT | `mergeEligible()`'s existing 3 conditions are untouched under A/B/C as scoped (Option B is a `phase-loop.md` mechanic, not a 4th `mergeEligible` precondition); the CI-wait poller contract is cited, not modified. |
| 14 files citing `merge-gate.md`/`phase-loop.md` broadly (`coordinator.md`, `reviewer.md`, `blackhole-vcodes.md`, `ci-diagnosis.md`, `clarify-gates.md`, `config-template.md`, `forge-sync.md`, `merge-conflict-protocol.md`, `orchestrator-dispatch.md`, `orchestrator-handoff.md`, `orchestrator-runtime.md`, `phase-stop.md`, `phase-review.md`, `review-core.md`) | TRANSPARENT | These cite the files as a whole concept, not the specific numbered steps/conditions this decision touches; no update needed for any of A/B/C. |

**Zero BREAKING consumers** for any of A/B/C — this is a purely additive change (new optional
field, new step) with one DEPRECATION note for a migration path that is itself the intended fix
behavior, not a regression.

## Assumption Audit

| Assumption | Mark | Note |
|---|---|---|
| `gh pr view --json baseRefName` (or `git log <base> --grep=#<PR>`) accurately and promptly reflects the true landed base | ~ | Contestable — the original incident's own dismissal ("probably fetch lag") shows this signal *can* appear to lag; Option B's bounded retry/timeout exists specifically to distinguish real lag from a genuine miss, but the assumption that a bounded window is sufficient is unverified against a worst-case forge replication delay. |
| The 2026-07-26 incident's `x-rearchitect` pathway is representative of "PR created outside the standard `implementer` call site" going forward | ✓ | Validated — the analysis note confirms this occurred once already and used the identical branch-naming convention; both blind critics independently treated this as the load-bearing fact that rules out Option A alone. |
| A per-issue opt-in field is sufficient to express "this issue's PR is an intentional stacked merge" without needing to express *which* sibling branch specifically | ◐ | Blind spot — neither the issue body nor the analysis note specifies whether the opt-in needs to *name* the target sibling branch (to also feed Option B's expected-base check) or can be a bare boolean; Critic B's composition-ambiguity finding depends on this being resolved as a named-branch field, not a boolean, or Option C's two mechanisms cannot share one expected-base resolution. |
| No other repo/tool outside `src/references/*.md` and `src/agents/*.md` independently invokes `gh pr create` or `gh pr merge` for this campaign | ✓ | Validated by grep — the only `gh pr create` reference in `src/` is `implementer.md:129`, and no `baseRefName` reference exists anywhere in `src/` today. |
| Squash-merge (`gh pr merge --squash`, `phase-loop.md` step 4) does not itself alter which base branch a PR merges into | ✓ | Validated — squash-merge changes how commits are combined, not the target ref; the issue's own "Related" note explicitly scopes squash-merge's stacked-child-breaking effect to a separately-filed issue, out of this decision's scope. |

## Gate

`.blackhole/config.json` `autonomy.design_autonomy` is **not set** in this campaign's config
(only `autonomy.mode: "full"` exists — a different, broader autonomy knob that does not satisfy
this gate's specific `design_autonomy` check). Per the Gate's own contract, this alone routes to
the unconditional `status: blocked` branch regardless of the aggregation result — but the
aggregation was still run end-to-end (not skipped) so the owner has the full scorer disagreement
in front of them rather than a bare "no autonomy flag" stub.

`scripts/design-aggregate.ts` invocation result (primary's weighted matrix + both critics' raw
JSON + Refactoring Impact Analysis rows + ADR citations, per §4.8):

```json
{
  "status": "blocked",
  "winner": null,
  "reasons": ["dominance", "disagreement"],
  "scorer_results": [
    { "scorer": "primary", "winner": "Option B", "margin": 3.85 },
    { "scorer": "critic_a", "winner": "Option B", "margin": 7.41 },
    { "scorer": "critic_b", "winner": "Option C", "margin": 2.50 }
  ]
}
```

**status: blocked**

**Classification of this block (per this session's established practice, distinguishing a
routine margin-only block from a genuine-disagreement/rubric-limitation case like issue #805):**

This is the **genuine-disagreement case, not a routine margin-only block** — escalate to the
owner, do not ask the orchestrator to override.

- It is not merely that all three scorers agree on a winner whose margin fell short of 30% (that
  would be the routine, override-eligible shape). Here the **winner itself differs**: primary and
  critic_a pick Option B, critic_b picks Option C — `reasons` includes both `"dominance"` *and*
  `"disagreement"`.
- The disagreement tracks a real, articulable engineering trade-off both critics surfaced
  independently: B is cheaper and closes the exact gap the historical incident exposed, but is
  purely detective with no specified remediation path; C is the most protective under every
  scorer's own Risk column but doubles implementation/test surface and introduces a
  composition-ambiguity risk (B's expected-base check must consume A's opt-in, or a legitimate
  stacked merge spuriously trips the hard gate) that neither option definition resolved.
- Two additional considerations argue for taking this trade-off to the owner rather than treating
  it as noise: (1) `route.security_review_required: true` — Tampering/Repudiation stakes (see
  STRIDE note below); (2) the owner's own issue text already asked for "two protocol gaps, not
  one," i.e. leans toward C, which is informative context the aggregate script correctly does
  not have access to (it scores options blind to the issue author's own framing) and is exactly
  the kind of signal a design gate is supposed to surface to a human, not silently resolve.

**Threat Model note (STRIDE, since `security_review_required: true`)**: this decision's core risk
is **Tampering** (unreviewed/miscontextualized code lands on a branch other than the one the
review process reasoned about) and **Repudiation** (`queue.json`'s `status: merged` cannot today
prove or disprove where a merge landed, per the analysis's confirmed finding #4 — the bundled
`merged_into` remedy directly closes the Repudiation leg regardless of which of A/B/C is chosen).
A full 6-row STRIDE table is deferred to the Standard-track implementation plan once the owner
resolves this Gate (both blind critics flagged this as a plan-structure obligation independent of
which remedy is picked) — producing it here, before the remedy is chosen, would force STRIDE rows
against options that may not ship, which is why this note names only the two STRIDE categories
material to the *decision itself* rather than pre-drafting the full table.

**Recommendation for the owner's decision** (not a self-certified verdict — see per-option
consequence in the executive summary above): given the confirmed non-hypothetical incident, the
`security_review_required: true` flag, and the owner's own issue text explicitly asking for both
gaps to be closed, Option C plus the bundled `merged_into` field is the strongest *substantive*
case despite not clearing the aggregate script's dominance bar — but this plan deliberately does
not resolve that tension unilaterally; it is exactly what the owner needs to decide.

## References

- Analysis note: `.blackhole/plans/issue-793-analysis.md` (investigator `analyze`, confidence 80)
- `src/references/phase-loop.md` § Merge protocol
- `src/references/merge-gate.md` §§0, 1, 3, "CI-wait poller contract"
- `src/references/queue-dag.md` Field rules table
- `src/agents/implementer.md:129`
- `documentation/decisions/ADR-005-pr-merge-gate-dependency-ordering.md` (cited by Critic A;
  `## Post-acceptance amendments` section checked before citation per issue #775)
