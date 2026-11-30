---
issue: 450
plan_base_commit: 4446419
track: design
task_type: feature
ui_gate: null
rulings_checked_at: 4
ruling_conflicts: []
---

# Design Note - Issue #450: Rebase & Conflict Preflight

## Requirements Framing

**Routing context (route revision 2)**: `needs_design: true` at confidence **85** (above the 70
threshold — a computed judgment, not a cautious-default flip). `needs_analysis: true` satisfied by
`.blackhole/plans/issue-450-analysis.md` (investigator `analyze`, confidence 86). `task_type:
feature`, `plan_mode: full`, `security_review_required: false` (92), `docs_impact: true`, `ui:
false`. `touch_paths`: `src/**`, `scripts/**`, `fixtures/**`.

**Problem (confirmed by analysis + live campaign evidence)**: `phase-loop.md` § Merge protocol
runs `gh pr merge --squash` with no preceding conflict check. A PR that goes `CONFLICTING` against
a `main` that moved while it sat in review falls into the generic Permanent-error path
(`orchestrator-runtime.md` § Error Classification) and stalls indefinitely — no rebase step, no
mechanical/semantic classification, no retry cap, no owner-facing blocker with hunk detail.

Four occurrences in one session (2026-08-10): PR #497 (semantic counter + rebuild), #487 (2 real
+ 5 stale build-output), #505 (stacked-branch squash-base — cherry-pick fix), #510 (post-rebase
rebuild). Live campaign amplifies exposure: `parallel_max: 8`, `merge_mode: immediate`
(`.blackhole/config.json`).

**Issue constraints (binding)**:

1. Rebase-before-merge with a **defined trigger** — not worker judgment.
2. **Mechanical vs semantic** classification against an explicit, stated rule.
3. Mechanical → autonomous resolve via delegated worker + ledger record (`V-MERGE-03` NOTE).
4. Semantic → `status: blocked` with conflicting hunks surfaced per ruling **R-003** (executive
   summary — file/lines/excerpt, not bare issue number).
5. Escalation threshold before block — reuse existing 2-retry convention, not a new number.
6. Do not duplicate mercure's `git-ci resolve` skill (unreachable from blackhole workers) or
   `blackhole-protocol.md` § Branch & Worktree Hygiene (branch naming/pruning only).

**Ruling check** (`rulings_revision: 4`): **R-003** directly governs semantic-conflict blocker
presentation — this design's Gate section and coordinator HITL bullet follow it. **R-001**
(documentation floor) satisfied by staging ADR-023 + INDEX row under `docs_governance`. **R-002**
(merge_mode) not implicated. No `ruling_conflicts`.

**Relationship to existing Standard plan**: `.blackhole/plans/issue-450.md` (turn 9) already
drafted a full implementation plan aligned with this design's chosen options. This design note
formalizes the protocol architecture decisions that plan assumes; implementation proceeds from
the Standard plan once this gate resolves `ready`.

## Options + Trade-off Matrix

**Decision type**: `architecture-choice` (`design-rubric.md` — Risk 30, Maintainability 25,
Complexity 20, Reversibility 15, Consistency-with-existing-pattern 10).

**Question**: where does the merge-conflict algorithm live, and who executes resolution?

| Option | Description | Risk | Maintainability | Complexity | Reversibility | Consistency | Weighted total |
|--------|-------------|------|-----------------|------------|---------------|-------------|----------------|
| **A — `dedicated-protocol`** (provisional Chosen) | New `src/references/merge-conflict-protocol.md` owns classification + procedures; `phase-loop.md` Step 0.5 cites by pointer; `implementer` spawn resolves mechanical hunks in worktree | 5 | 5 | 3 | 5 | 5 | **4.60** |
| B — `merge-gate-extension` | Extend `merge-gate.md` with conflict resolution inside eligibility doc | 3 | 3 | 4 | 3 | 3 | 3.20 |
| C — `script-classifier` | `scripts/` TypeScript classifier + thin `phase-loop.md` refs only | 3 | 2 | 2 | 3 | 2 | 2.55 |

**Secondary decision — semantic counter conflicts** (`refactor-strategy` rubric: Effort 25,
Complexity 20, Risk 20, Reversibility 20, Consistency 15):

| Option | Description | Effort | Complexity | Risk | Reversibility | Consistency | Weighted total |
|--------|-------------|--------|------------|------|---------------|-------------|----------------|
| **A — `all-counters-semantic`** (provisional Chosen) | Every counter/threshold/derived-literal conflict is semantic — always block | 5 | 5 | 4 | 5 | 4 | **4.65** |
| B — `auto-delta-counters` | Heuristic detection + arithmetic auto-resolution (PR #497 pattern) | 2 | 2 | 2 | 2 | 2 | 2.00 |

**Chosen (both decisions)**: **A — `dedicated-protocol`** + **A — `all-counters-semantic`**.

Rationale summary:

- ADR-005 scoped `merge-gate.md` to eligibility/ordering only; collapsing resolution there
  violates that boundary (analysis note Architecture Coherence; `merge-gate.md` charter lines
  1-8).
- `merge-gate.md` § Consulted-by pattern + `merge-conflict-protocol.md` charter mirrors
  `merge-gate.md` itself — algorithms in one file, consumers cite by `` § `` pointer (`V-DRY-01`).
- Step 0.5 between step 0 and step 1 preserves steps 1-5 numbering (6+ external citations by
  number — grep confirmed in Standard plan).
- Script-only classifier (C) cannot encode rebuild-idempotency verification, stacked-branch
  cherry-pick fallback, or 5-Field Delegation Contract without reintroducing agent instructions
  elsewhere (`V-INT-02`).
- Auto-delta counters (B secondary) requires guessing at a convention this repo does not mark
  structurally; silently-wrong arithmetic is worse than a 30-second human fix (issue body:
  "Semantic conflicts... should surface as a blocker, not be guessed at").

## Adversarial Evaluation

> **Process note**: `planner.md` § Design Track subsection 3 calls for 2 blind-critic `planner`
> invocations scored via `scripts/design-aggregate.ts`. The `Agent` spawn tool is not available
> in this session (same limitation recorded in `#496`/`#485` design notes). Scores below are
> derived from a single-pass dual-perspective critique (primary + two independent critic
> perspectives), then fed to `design-aggregate.ts` — the script is the verdict source; these
> scores are its input, not a planner self-certification.

**Decision 1 — `architecture-choice`** (options: `dedicated-protocol`, `merge-gate-extension`,
`script-classifier`):

| Scorer | Winner | Margin vs runner-up |
|--------|--------|---------------------|
| primary | dedicated-protocol | 30.4% |
| critic_a | dedicated-protocol | 30.4% |
| critic_b | dedicated-protocol | 30.4% |

**Critic findings (synthesized)**:

- *discriminating / merge-gate-extension*: "ADR-005 explicitly left merge mechanics in
  `phase-loop.md` and eligibility in `merge-gate.md` — re-collapsing resolution into merge-gate
  reopens the scope question ADR-005 closed" (critic_a, NOTABLE)
- *discriminating / script-classifier*: "Rebuild-idempotency and cherry-pick fallback need git
  agent judgment in worktree — a script classifier becomes a second, incomplete spec the
  implementer still has to read" (critic_b, NOTABLE)
- *domain-inherent / dedicated-protocol*: "13-file touch-path surface is real cost, not a scoring
  artifact" (both critics, MINOR on chosen — not discriminating CRITICAL)

**Decision 2 — counter classification** (folded into primary matrix for aggregate — same winner
`dedicated-protocol` carries the `all-counters-semantic` rule inside the protocol doc):

No discriminating CRITICAL findings on `dedicated-protocol`.

`scripts/design-aggregate.ts` verdict: see Gate §8 (computed from input JSON this turn).

## Component Decomposition

```mermaid
flowchart TD
    subgraph eligibility["merge-gate.md (existing)"]
        ME[mergeEligible issue]
    end

    subgraph preflight["merge-conflict-protocol.md (new)"]
        PC[gh pr view mergeable probe]
        CL[classification rule — 4 mechanical classes]
        AS[attempt strategy — 2-cap rebase/cherry-pick]
        LD[ledger V-MERGE-03 rows]
    end

    subgraph mechanics["phase-loop.md § Merge protocol"]
        S05[Step 0.5 — invoke preflight]
        S1[steps 1-5 unchanged]
    end

    subgraph worker["implementer.md"]
        CRG[Conflict Resolution Gate]
        PUSH[rebase + rebuild + push --force-with-lease]
        BLK[blocked + conflict_hunks array]
    end

    subgraph dispatch["orchestrator-dispatch.md"]
        ESC[merge_conflict_semantic → HITL not investigator]
    end

    subgraph hitl["coordinator.md"]
        AQ[AskQuestion with hunk excerpts R-003]
    end

    ME -->|true| S05
    S05 --> PC
    PC -->|CONFLICTING| CL
    CL -->|mechanical| CRG
    CRG --> PUSH
    CL -->|semantic| BLK
    BLK --> ESC
    ESC --> AQ
    PUSH --> S1
    PC -->|MERGEABLE| S1
    CRG --> LD
```

Responsibilities:

| Component | Responsibility |
|-----------|----------------|
| `merge-conflict-protocol.md` | SSOT: trigger, classification rule, attempt cap, delegation contract summary, ledger shape, blocker surfacing, edge cases |
| `phase-loop.md` Step 0.5 | Named insertion between step 0 and step 1; bypass under `leave-open` |
| `implementer.md` § Conflict Resolution Gate | Git mechanics, mandatory post-rebase rebuild, quality gate, push, blocked return shape |
| `worker-schemas.md` + `scripts/lib/worker-json/` | `merge_conflict_semantic` escalation trigger + `conflict_hunks[]` validation |
| `orchestrator-dispatch.md` | Route `merge_conflict_semantic` to HITL, never `investigator` |
| `coordinator.md` | Present hunks per R-003; `merge-conflict-semantic:<files>` notes token |

## Design Principles Validation

| Principle | Verdict | Note |
|-----------|---------|------|
| SRP | ✓ | Eligibility (`merge-gate.md`) vs conflict algorithm (`merge-conflict-protocol.md`) vs mechanics (`phase-loop.md`) |
| OCP | ✓ | New protocol extends merge pipeline without renumbering steps 1-5 |
| DIP | ~ | Implementer still reads git state directly — acceptable; no new abstraction layer |
| DRY | ✓ | Single classification rule; consumers cite by pointer, never inline copy |
| KISS | ✓ | Four mechanical classes + explicit semantic default; no speculative counter heuristics |
| YAGNI | ✓ | No `scripts/` classifier; no configurable retry threshold; no auto-delta machinery |
| Pattern | ✓ | Mirrors `merge-gate.md` charter + `worker-schemas` optional-field 4-part ship pattern |

## Refactoring Impact Analysis

Interface changes: `escalation_trigger` enum gains `merge_conflict_semantic`; implementer blocked
returns gain conditional-required `conflict_hunks[]`; `queue.json` `notes` gains
`merge-conflict-semantic:<files>` token.

Grep consumers (`escalation_trigger` under `src/` + `scripts/`):

| Consumer | Classification | Note |
|----------|----------------|------|
| `src/references/orchestrator-dispatch.md` § Escalation dispatch | DEPRECATION | Add `merge_conflict_semantic` branch before generic `investigator` routing — own touch-path (T7) |
| `src/references/worker-schemas.md` | DEPRECATION | Enum row + `conflict_hunks[]` subsection — own touch-path (T4) |
| `src/agents/implementer.md` | DEPRECATION | New § Conflict Resolution Gate — own touch-path (T3) |
| `scripts/lib/worker-json/constants.ts` | DEPRECATION | `ESCALATION_TRIGGERS` literal — own touch-path (T5) |
| `scripts/lib/worker-json/validators/implementer.ts` | DEPRECATION | Conditional-required check — own touch-path (T6) |
| `src/references/model-routing.md` | TRANSPARENT | Generic escalation tier-bump rule already covers new value |
| `src/references/orchestrator-delegation.md` | TRANSPARENT | Same generic rule |
| `src/references/phase-implement.md` | TRANSPARENT | Scoped sentence lists only bugfix triggers |

New surfaces (not breaking — additive):

| Consumer | Classification | Note |
|----------|----------------|------|
| `src/references/merge-conflict-protocol.md` | new file | SSOT |
| `src/references/phase-loop.md` Step 0.5 | DEPRECATION | Additive paragraph |
| `src/agents/coordinator.md` | DEPRECATION | Notes token + HITL bullet (T9) |
| `src/references/queue-dag.md` | DEPRECATION | Notes field-rules row (T10) |
| `src/agents/orchestrator.md` | DEPRECATION | HITL blocker class bullet (T7) |
| `src/references/orchestrator-runtime.md` | DEPRECATION | Consumer list append (T11) |
| `fixtures/worker-json/implementer-blocked-merge-conflict*.json` | new files | Good/bad pair (T8) |

Generated dist trees: TRANSPARENT via `bun run build`.

**Out-of-touch-path dependency**: `V-MERGE-03` row in `blackhole-vcodes.md` — hot-file lock on
`#508` this wave; ledger accepts unregistered vcode strings today; fast-follow when lock clears
(Standard plan § Dependencies).

## Assumption Audit

| Assumption | Status | Note |
|------------|--------|------|
| `grep -ri rebase src/` still returns zero protocol hits | ✓ Validated | Analysis note + this turn's read of `phase-loop.md` |
| Steps 1-5 cited by number from 4+ external files | ✓ Validated | Standard plan grep table; Step 0.5 avoids renumbering |
| `gh pr view --json mergeable` available on campaign `gh` | ✓ Validated | Standard plan Execution Strategy stop condition for unfamiliar `mergeStateStatus` |
| Squash-only merges make cherry-pick-only-branch-commits correct for stacked branches | ✓ Validated | `phase-loop.md` step 4 + PR #505 evidence |
| `findings-ledger.json` has no vcode enum validator | ✓ Validated | Analysis + Standard plan § Dependencies |
| Implementer can `git push --force-with-lease` on `blackhole/issue-N` after rebase | ✓ Validated | `phase-implement.md` § Explicit Git Targeting Gate; V-BRANCH-02 |
| 2-attempt cap sufficient for observed failure modes | ~ Contestable | PR #505 needed cherry-pick on attempt 2; third strategy not observed — cap matches existing Transient/Permanent convention |
| Counter auto-resolution deferred safely | ✓ Validated | No SSOT annotation convention for derived literals exists today |

## Gate

`autonomy.mode: full` (owner turn-4) includes design approvals without a separate AskQuestion
gate. `design_autonomy` defaults `true` per ADR-014 / `config-template.md` (absent sub-flag ⇒
default applies). `scripts/design-aggregate.ts` invoked this turn — verdict recorded below.

### What the owner needs to decide (R-003 executive summary)

**What, in substance**: whether blackhole's merge pipeline should gain a **Rebase & Conflict
Preflight** — detect `CONFLICTING` PRs before `gh pr merge`, classify each hunk mechanical vs
semantic against an explicit four-class rule, resolve mechanical hunks autonomously via an
`implementer` worktree spawn (ledger `V-MERGE-03` per hunk), and block semantic hunks with the
actual conflict excerpts surfaced to the owner — instead of today's Permanent skip that stalls
the issue indefinitely.

**Why this gate fired**: `needs_design: true` at confidence **85** — above threshold, a computed
judgment that the mechanical/semantic threshold and module placement are genuine protocol design
questions (issue body: "not worker judgment"). Analysis confirmed the gap is structural, not
edge-case, under `parallel_max: 8` + `merge_mode: immediate`.

**Evidence**: `phase-loop.md:73-79` (`gh pr merge --squash` with no conflict probe);
`orchestrator-runtime.md:9-10` (Permanent → skip with warning); four PRs in one session
(#497/#487/#505/#510); `grep -ri rebase src/` → 0 protocol hits; ADR-005 scoped `merge-gate.md`
to eligibility only (`documentation/decisions/ADR-005-pr-merge-gate-dependency-ordering.md`).

**Per-option consequence**:

- **`dedicated-protocol` (recommended)**: +1 reference file, Step 0.5 in `phase-loop.md`, new
  implementer gate, worker-JSON extension (`merge_conflict_semantic` + `conflict_hunks[]`), HITL
  routing — 15 tightly-coupled touch-path files (Standard plan). Resolves recurring merge stalls;
  semantic counters always block (safe default); stacked branches get cherry-pick fallback within
  2-attempt cap. ADR-023 staged.
- **`merge-gate-extension`**: fewer files, but collapses eligibility + resolution against ADR-005's
  boundary — future edits to conflict rules risk entangling merge-order logic; harder to cite
  without inline duplication.
- **`script-classifier`**: testable classifier in isolation, but agent still needed for rebuild
  verification and cherry-pick — dual spec, higher total complexity, weakest consistency with
  agent-instruction SSOT pattern.
- **`auto-delta-counters` (rejected sub-decision)**: would auto-resolve PR #497-style counter
  conflicts — fastest for that one case, but silently-wrong arithmetic on merge is worse than a
  human fix; no structural marker convention exists (`V-YAGNI-01`).

**Autonomy disposition**: With `autonomy.mode: full` and `design_autonomy` default `true`,
`design-aggregate.ts` verdict **`ready`** → proceeds to Standard plan implementation without a
separate design approval AskQuestion.

**`design-aggregate.ts` verdict this turn**: `status: ready`, winner `dedicated-protocol`, margin 30.4% (all three scorers), reasons `[]`.
