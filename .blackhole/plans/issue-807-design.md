---
issue: #807
plan_base_commit: 6612520
track: design
---

# Design Note - Issue #807

Title: research sub-mode has no route into `documentation/` and its working copy is gitignored —
findings are discarded by construction.

Decision type (`design-rubric.md`): **`data-model-change`** — this is a schema/contract-shape
question (a `route`/`sub_mode` enum extension plus a `target_path` mapping) with existing
consumers (`staging-schema.check.ts`'s route enum, `artifact-contract.md`'s Route table,
`carry-staged-artifacts.ts`'s frontmatter-type mapping), not a new structural boundary between
modules. Fixed columns/weights: Risk 35, Reversibility 25, Maintainability 20, Effort 20.

## Requirements Framing

No `route` object exists on issue #807's frontmatter beyond the router-computed flags already
present in `queue.json` (`needs_design: true`, `task_type: docs`, `plan_mode: full`,
`docs_impact: true`, `security_review_required: false` — no router prose notes beyond that).
Framing therefore comes from the issue body directly (ADR-004 flow: no clarify/re-route
checkpoint fired before `needs_design`, so there is nothing further to reconcile).

The issue states 5 acceptance criteria, verbatim:

1. Decide and RECORD whether research output should be durable (a "no" is legitimate but must be
   written down with reasoning).
2. If durable: add a `research` row to `artifact-contract.md`'s Route → artifact table, target
   `documentation/investigations/{concern-slug}.md` (the folder `investigate` already uses).
3. If durable: update `blackhole-state.md`'s `sub_mode` field row and extend the carry-step so
   the declaration can be satisfied.
4. If NOT durable: state it explicitly in `artifact-contract.md` with reasoning.
5. Triage the 4 existing research notes on disk.

The issue also poses its own strongest argument for durability: the investigate-durable /
research-ephemeral split doesn't hold on its own terms, because an external-lookup research note
can be *harder* to reconstruct later than an internal-code investigate note, yet today only the
internal one survives. This argument is evaluated on its merits below (Options + Adversarial
Evaluation), not adopted by default.

**Binding owner ruling in scope** (Step 3, `docs_governance.companion_files: true` gates this
read): `documentation/reference/product-principles.md`, ruling **R-001
"documentation-integration-floor"** (status: `active`) — "blackhole should at least have the same
level of integration of mercure with `documentation` framework that mercure is also
creating/maintaining." `rulings_checked_at: 5` (ledger `rulings_revision` at read time).
`ruling_conflicts: []` — no candidate option below requires violating R-001; R-001 is instead
load-bearing *evidence* for which option satisfies it (see Options below).

## Options + Trade-off Matrix

**Option A — Durable, reuse `investigate`'s folder.** Target
`documentation/investigations/research-{concern-slug}.md` (same folder `investigate` already
uses; a `research-` filename prefix avoids a same-issue collision with an `investigate`/`analyze`
note sharing the identical `{concern-slug}`, mirroring `concern-slug.ts`'s existing `plan-{slug}.md`
discriminator precedent for the `plan` route). Add a `research` row to `artifact-contract.md`'s
Route table. Extend `entries[].route` in `blackhole-state.md`'s manifest field table with
`research`. Remove/repurpose `staging-schema.check.ts`'s `checkNoResearchStaging` /
`findForbiddenSubModeLiterals` (`V-STAGE-04`) and its test fixtures — that check exists
specifically to forbid the literal this option requires. Add a `research` case to
`carry-staged-artifacts.ts`'s `SUB_MODE_TO_TYPE` map (→ `type: 'research'`, already a valid
`doc-governance.md` lifecycle `type` value) and to `decideCopyMode`'s rewrite condition.

**Option B — Durable, new `documentation/research/` folder**, kept structurally separate from
`investigate`'s `documentation/investigations/`. Same mechanical route/enum/check changes as
Option A, plus a 12th row in `artifact-contract.md`'s Canonical folder taxonomy table.

**Option C — Not durable.** Explicit, reasoned non-decision recorded in `artifact-contract.md`: a
`research`-sub-mode note stays working-copy-only, by design. `staging-schema.check.ts` keeps
rejecting a staged `research` entry, but the rejection message is rewritten to name the decision
and its rationale instead of surfacing as a bare, unexplained enum mismatch.

| Column (weight) | Option A | Option B | Option C |
|---|---|---|---|
| Risk (35) | 4 | 3 | 1 |
| Reversibility (25) | 5 | 3 | 2 |
| Maintainability (20) | 5 | 2 | 2 |
| Effort (20) | 4 | 3 | 5 |
| **Weighted total** | **4.45** | **2.80** | **2.25** |

Primary's provisional Chosen (stripped before critic spawn, per §4.3): **Option A.**

Rationale for the scores: mercure's own `mercure-file-organization.md` (the R-001 floor
reference) folds "Investigations / research" into **one** folder,
`documentation/investigations/`, explicitly scoped to "Evidence-gathering reports, **external
research with citations**, diagnoses" — mercure does not distinguish an internal-code
investigation from an external-research note; both land in the same folder, and mercure has no
separate `research/` folder. This is direct, checkable evidence (not inference) that Option A is
the floor-equivalent choice, Option B invents a taxonomy split the reference model itself does
not make (Maintainability penalty, KISS/YAGNI), and Option C falls *below* the floor for a
content class (external research with citations) mercure explicitly treats as
documentation-worthy (Risk penalty — a live conflict candidate against R-001, resolved in favor
of durability rather than flagged as `ruling_conflicts`, since Option A/B satisfy the ruling and
are the ones being recommended).

No ADR is cited as decisive evidence by the primary for any option — `adr_citations` omitted.

## Adversarial Evaluation

Two blind critique-only `planner` sub-invocations (critique-only mode: no file writes, no
further spawns) scored the same 3 options against the same fixed rubric, with the primary's
Chosen field stripped before spawn. Full JSON retained in the `design-aggregate.ts` input at
`.blackhole/tmp/design-807-input.json` (not committed — working-time scratch).

| Column | Critic A: Option A / B / C | Critic B: Option A / B / C |
|---|---|---|
| Risk | 3 / 2 / 2 | 4 / 3 / 2 |
| Reversibility | 4 / 3 / 5 | 4 / 3 / 5 |
| Maintainability | 5 / 2 / 2 | 5 / 2 / 3 |
| Effort | 3 / 2 / 5 | 3 / 3 / 5 |
| **Weighted total** | **3.65 / 2.25 / 3.35** | **4.00 / 2.80 / 3.55** |

Both critics independently rank **Option A first** and **Option C second, Option B last** —
agreeing with the primary on the winner (all three scorers: Option A), but **not** at the
required 30% dominance margin over the runner-up:

- Primary: A beats runner-up B by **37.1%** (clears the 30% bar)
- Critic A: A beats runner-up C by **8.2%** (does not clear)
- Critic B: A beats runner-up C by **11.3%** (does not clear)

Both critics independently raised a **CRITICAL discriminating finding against Option C** (not the
winner — R-001 conflict / issue #800 knowledge-loss precedent), which is exactly the
`findDiscriminatingCriticalOnWinner` check's intended target; since neither CRITICAL finding
lands on the winner (Option A), this alone would not block. No `adr_citations` were raised by
either critic — `unverified-adr-citation` is not a live reason.

Findings surfaced against Option A (the winner) worth carrying into implementation, none rated
CRITICAL:

- Both critics (MINOR): removing `checkNoResearchStaging`/`findForbiddenSubModeLiterals` requires
  removing/rewriting its test fixtures in the same change, or `bun run verify` fails on a dangling
  assertion of the old (now-reversed) invariant.
- Critic B (MINOR): the `research-` filename prefix is a new naming exception not yet named in
  `doc-governance.md` § Canonical Naming (today's sole stated exemption is ADR files) — that
  section needs a one-line addition alongside the route-table row.
- Critic A (MINOR): verify `concern-slug.ts`'s `plan-{slug}.md` precedent actually generalizes to
  a second prefix rather than hardcoding one-off string concatenation in
  `carry-staged-artifacts.ts`.
- Critic A (domain-inherent, NOTABLE): neither durable option backfills the 4 existing gitignored
  notes on disk — carried into § Assumption Audit and the recommendation below as an explicit
  follow-up, not silently dropped.
- Critic B (domain-inherent, NOTABLE): a middle path (judged, per-note promotion rather than
  blanket auto-promotion) was not evaluated by any of the 3 options — noted as an open point, not
  adopted, since it is not what the issue's ACs ask for and would add a discretion mechanism none
  of `investigate`/`analyze` currently have either (V-INT-03: not introducing a fourth pattern for
  a concern the other two sub-modes already solve one way).

## Component Decomposition

Genuinely multi-component: the change threads one new enum value through four independently
owned files (a producer prompt, a schema doc, a mechanical check, and a carry-step library), plus
one contract doc. Not a single-file change.

```mermaid
flowchart LR
    INV["investigator (research sub-mode)<br/>src/agents/investigator.md"]
    STAGE[".blackhole/staged/&lt;issue&gt;/manifest.json<br/>route: research, sub_mode: research"]
    SCHEMA["blackhole-state.md<br/>entries[].route enum + Notes"]
    CHECK["staging-schema.check.ts<br/>V-STAGE-02 (enum) / V-STAGE-04 (removed)"]
    CARRY["carry-staged-artifacts.ts<br/>SUB_MODE_TO_TYPE + decideCopyMode"]
    TARGET["documentation/investigations/<br/>research-{concern-slug}.md"]
    CONTRACT["artifact-contract.md<br/>Route → artifact table (+1 row)"]

    INV -->|stages| STAGE
    STAGE -.validated against.-> SCHEMA
    STAGE -.checked by.-> CHECK
    STAGE -->|carried by implementer| CARRY
    CARRY -->|writes| TARGET
    CONTRACT -.declares target for.-> TARGET
```

## Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | Investigator still only gathers evidence; carry-step still only copies/rewrites frontmatter; no responsibility crosses an agent boundary. |
| DRY / V-INT-02 | ✓ | Reuses `investigate`'s exact target folder, staging mechanism, carry-step dedup and frontmatter-rewrite machinery — no parallel new mechanism built. |
| KISS / V-KISS-01 | ✓ | No new folder, no new script; one enum value, one check removal, two map entries, one filename-prefix convention already precedented. |
| YAGNI / V-YAGNI-01 | ~ | Unconditional auto-promotion of every research note (same as `investigate`/`analyze` today) could over-collect low-value exploratory lookups — an accepted, pre-existing precedent, not a new violation introduced by this design, but worth reviewer attention if research notes prove noisier than investigate notes in practice. |
| Consistency-with-existing-pattern | ✓ | Mirrors `investigate`/`analyze`'s staging→manifest→carry pattern exactly; reuses `concern-slug.ts`'s `plan-` prefix precedent for the `research-` discriminator rather than inventing a new naming idiom. |

## Refactoring Impact Analysis

Grepped every consumer of `artifact-contract.md`'s Route table and `blackhole-state.md`'s
`entries[].route`/`entries[].sub_mode` enum (direct tool scan — `grep -rn` across `src/`,
`scripts/`, `documentation/`, no agent spawn):

| Consumer | Classification | Note |
|---|---|---|
| `scripts/checks/staging-schema.check.ts` — `checkNoResearchStaging` / `findForbiddenSubModeLiterals` (`V-STAGE-04`) | **BREAKING** | Forbids the exact literal `` `sub_mode: "research"` `` that Option A/B require `planner`/`investigator` to legitimately emit; must be removed or repurposed in the same PR or `bun run verify` false-blocks the new, correct behavior. |
| `scripts/verify.staging-schema.test.ts` — V-STAGE-04 fixture tests | **BREAKING** | Asserts the forbidding behavior directly; a stale assertion once the check is reversed. |
| `src/references/blackhole-state.md:215-216` — `entries[].route`/`entries[].sub_mode` field table Notes prose | DEPRECATION | "research never appears" becomes stale prose once a `research` row exists; V-STAGE-01/02 read enum *membership*, not this prose, so it is not a hard failure, but should be corrected in-PR. |
| `scripts/lib/carry-staged-artifacts.ts:105-110` — `decideCopyMode`, `SUB_MODE_TO_TYPE` | DEPRECATION | An unlisted `sub_mode` today falls back to a generic `new_file` copy with default `'analysis'` typing rather than erroring — soft mis-typing staleness, not a hard failure, until `research` is added to both. |
| `src/agents/investigator.md` § research sub-mode / Note schema (promotion-target prose) | TRANSPARENT | Currently silent on any promotion target; new prose is purely additive. |
| `src/references/artifact-contract.md` Route → artifact table | TRANSPARENT | New row is additive; no existing row's content changes. |
| `src/references/doc-governance.md` § Canonical Naming | TRANSPARENT (new prerequisite, not a break) | Needs a one-line addition naming the `research-` prefix as a second stated exemption alongside ADR files (Critic B finding) — nothing currently asserts the opposite, so this is a gap-fill, not a reversal. |

The presence of 2 **BREAKING** rows is a genuine, structural consequence of Option A/B (not a
overlooked side effect discovered too late) — the check exists for the sole purpose of forbidding
the exact behavior this design legitimizes, and reversing it is inherent to the decision, not
optional cleanup. `scripts/design-aggregate.ts`'s `hasBreakingConsumer` gate is deliberately blunt
about this: it blocks on any BREAKING row regardless of whether the row is anticipated. Reported
honestly below rather than reclassified to force a `ready` verdict.

## Assumption Audit

| Assumption | Mark | Note |
|---|---|---|
| `type: research` is a valid `doc-governance.md` lifecycle frontmatter value | ✓ Validated | Confirmed against the live enum: `brainstorm \| research \| adr \| analysis \| plan \| reference \| implementation \| review \| runbook`. |
| `documentation/investigations/` is the correct floor-equivalent target (not a new folder) | ✓ Validated | Confirmed directly against mercure's own `mercure-file-organization.md` folder table — one row, "Investigations / research", covers both. |
| The `research-` filename prefix cleanly prevents a same-issue collision with an `investigate`/`analyze` note | ✓ Validated | Both sub-modes derive `{concern-slug}` from the same issue title (`concern-slug.ts`'s `deriveConcernSlug`), so an issue that receives both a `research` and an `investigate` note across its lifecycle would otherwise collide on the bare `{concern-slug}.md` path; the prefix mirrors the already-shipped `plan-{slug}.md` discriminator for the identical reason. |
| Removing `V-STAGE-04` entirely orphans no other invariant it incidentally enforces | ◐ Blind spot | Read-only inspection of `checkNoResearchStaging`/`findForbiddenSubModeLiterals` shows a single-purpose function (forbid one literal), but this was not exhaustively verified against every call site of `collectProducerLiterals` (shared with `V-STAGE-02`) — implementer should re-confirm at implement time that `collectProducerLiterals` itself is untouched (only the one downstream check function is removed). |
| The 4 existing gitignored research notes (issues #452, #469, #593, #800) get backfilled once the route exists | ~ Contestable | This design does not itself backfill them (AC5) — that is implement-phase or a small follow-up task; flagged, not silently dropped (Critic A's domain-inherent finding). |
| `docs_governance.enabled`/`docs_governance.write_governance` stay `true` through implement, so the staging/carry mechanism actually fires | ✓ Validated | Confirmed against the live `.blackhole/config.json`: both `true`. |

## Gate

### What the owner needs to decide (R-003 executive summary)

- **What**: whether `research`-sub-mode investigator notes (external, cited evidence-gathering —
  e.g. issue #800's "the plugin cache is version-keyed" finding, which underpinned 3 merged
  security fixes and an ADR) get a durable home in `documentation/investigations/`, or stay
  gitignored working-copy-only and are lost on cleanup/reimage as today.
- **Why this gate fired**: `scripts/design-aggregate.ts` (ADR-010 D4's deterministic verdict
  script — the sole source of the `ready`/`blocked` call, never the planner's own judgment)
  computed `status: "blocked"` for **two independent reasons**, not a low-confidence heuristic:
  (1) `dominance` — all three scorers (primary + 2 blind critics) agree Option A wins, but two of
  the three margins over the runner-up fall short of the required 30% autonomous-approval bar
  (8.2% and 11.3% respectively, vs. the primary's own 37.1%); (2) `breaking-consumer` —
  implementing Option A structurally requires reversing `staging-schema.check.ts`'s `V-STAGE-04`
  check, which exists specifically to forbid the literal this design legitimizes.
- **Evidence**: `.blackhole/tmp/design-807-input.json` (scored inputs) +
  `scripts/design-aggregate.ts` output (embedded below); mercure's `mercure-file-organization.md`
  folder table (R-001 floor reference); issue #800's already-realized knowledge-loss precedent.
- **Per-option consequence**:
  - **Option A (recommended)**: 1 new `documentation/` folder-row (reuses an existing folder),
    ~6 file touches, 2 of them BREAKING-but-anticipated (same-PR check reversal). Satisfies R-001
    at the least implementation cost and least new taxonomy surface.
  - **Option B**: same mechanical cost as A plus a 12th taxonomy folder that mercure's own floor
    model does not have — both critics independently flagged this as unjustified complexity
    (KISS/YAGNI) relative to A, with no compensating benefit identified by any of the 3 scorers.
  - **Option C (status quo, made explicit)**: cheapest by far (no schema/check changes), but both
    critics independently raised it as a CRITICAL finding — it leaves issue #800's already-real
    knowledge-loss precedent unresolved and sits below mercure's own documented floor for
    external-research-with-citations content, the exact class R-001 was written to prevent
    silently under-persisting.

### `design-aggregate.ts` verdict (verbatim)

```json
{
  "status": "blocked",
  "winner": null,
  "reasons": ["dominance", "breaking-consumer"],
  "scorer_results": [
    { "scorer": "primary", "winner": "Option A", "margin": 37.07865168539327 },
    { "scorer": "critic_a", "winner": "Option A", "margin": 8.219178082191776 },
    { "scorer": "critic_b", "winner": "Option A", "margin": 11.250000000000004 }
  ]
}
```

`autonomy.design_autonomy` was not found set in `.blackhole/config.json`'s `autonomy` block
(only `autonomy.mode: "full"` is present) — the config-gated `ready` path in `planner.md` §4.8
requires `autonomy.design_autonomy: true` specifically, which is absent, so this design is
unconditionally blocked on that basis alone even independent of the script's own verdict above.

**status: blocked** — per ADR-010 D4 / `planner.md` §4.8: "no confidence bypass, human always
decides" whenever `design-aggregate.ts` does not itself compute `ready`. The planner does not
self-certify. No ADR body, no INDEX row, and no `ARCHITECTURE.md` Active Constraints bullet are
staged to `.blackhole/staged/807/` — the Gate section's `ready`/`resume_context: design_approved`
staging branches are the only paths that stage anything, and neither fired.

**Recommendation carried forward for the human/orchestrator decision under the campaign's
`autonomy.mode: full` grant**: adopt **Option A**. The directional signal is unanimous (3/3
scorers), the blocking reasons are a known-and-anticipated same-PR check reversal (not a surprise
regression) plus a sub-30%-but-real dominance margin (not disagreement on the winner) — exactly
the profile ADR-029/030/031/032 already resolved by orchestrator override this session, per the
task's own autonomy note. Implementation should also address AC5 (backfill or explicitly triage
the 4 existing gitignored notes at `.blackhole/plans/issue-{452,469,593,800}-research.md`) as a
companion task, and add the `research-` prefix exemption to `doc-governance.md` § Canonical
Naming (Critic B finding) in the same PR.
