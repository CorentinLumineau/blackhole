---
issue: 586
plan_base_commit: 4446419
track: design
task_type: docs
rulings_checked_at: 4
---

# Design Note - Issue #586

## Requirements Framing

**Routing context**: `needs_design: true` at confidence **82** (computed, above threshold).
`task_type: docs`, `plan_mode: quick` (implementation is small once decided), `docs_impact: true`.
`security_review_required: false`. Router dispatched design because the fix requires a
split-vs-correct decision with an ADR-021 D5 consistency call — not a one-token severity edit.

**The defect** (verified in codebase this turn):

| Source | What it says | Severity |
|--------|--------------|----------|
| `src/references/blackhole-vcodes.md:42` | Pareto scoring **and gating** in one row | **BLOCK** |
| `src/agents/reviewer.md:138-141` §6 | Log improvement discoveries | **WARN** |
| `findings-ledger.json` (35 uses) | Discovery findings | **NOTE/WARN only** — zero BLOCK ever |
| `scripts/checks/vcode-severity-sync.check.ts:62` | Named exemption pending this issue | masks the mismatch |

Two different propositions share one code:

1. **Gating rule** — do not file an issue below Priority 30; sort ready issues by Priority
   descending (`phase-loop.md:206-207`, `orchestrator-dispatch.md`). Plausibly BLOCK.
2. **Discovery label** — reviewer logs improvement opportunities, orchestrator files later
   (`reviewer.md` §6: "Do not request fixing them in the current PR"). Inherently WARN.

Severity is a property of the V-code, not of an instance (`mercure-enforcement-contract.md`).
`reviewer.md`'s WARN instruction is not a permissible instance-level override — it contradicts
the table.

**ADR-021 D5 prior decision** (`documentation/decisions/ADR-021-durable-artifact-staging.md:139-151`):
measured 40 `V-PARETO-02` sites including 9 hunt-kind `## Scoring — V-PARETO-02 SSOT` headings;
**renumbering rejected** as disproportionate. That decision addressed a **mercure naming collision**,
not this internal overload. **This design upholds D5**: keep the `V-PARETO-02` identifier and SSOT
headings; mint a **fresh unused code** (`V-PARETO-03`) for the gate rule D5 never gave a home.

**Ruling check** (`rulings_revision: 4`): **R-001** (doc floor) — satisfied by staging ADR-022.
**R-002** — not implicated. **R-003** — Gate §8 below. No `ruling_conflicts`.

**Blocks #567**: removing `KNOWN_SEVERITY_EXEMPTIONS` entry for `V-PARETO-02` is an explicit
implementation AC once severities agree.

## Options + Trade-off Matrix

Decision type: `data-model-change` (V-code table contract split).

| Option | Description | Risk (35) | Reversibility (25) | Maintainability (20) | Effort (20) | Weighted total |
|--------|-------------|-----------|---------------------|----------------------|-------------|----------------|
| **split** (Chosen) | Keep `V-PARETO-02` WARN for discoveries + formula SSOT; mint `V-PARETO-03` BLOCK for filing gate with `pareto-filing-gate.check.ts` | 5 | 4 | 5 | 3 | **4.35** |
| warn-only | Demote table to WARN; relocate gate claim without new code | 2 | 5 | 2 | 5 | 2.85 |
| block-reviewer | Make §6 emit BLOCK (rejected by issue evidence) | 1 | 2 | 1 | 4 | 1.55 |

**Chosen: `split`**. Both rules become enforceable; zero ledger churn on 35 existing rows; gate
gets a mechanical audit site; `#567` exemption removable.

## Adversarial Evaluation

Blind critics scored the three options on the `data-model-change` rubric (weights: Risk 35,
Reversibility 25, Maintainability 20, Effort 20). Primary and both critics independently ranked
`split` first.

| Scorer | Winner | Margin vs runner-up |
|--------|--------|---------------------|
| primary | split | 38.5% |
| critic_a | split | 38.5% |
| critic_b | split | 38.5% |

**Critic findings (synthesized)**:

- *discriminating / split*: "warn-only leaves the filing gate without a named BLOCK code — repeats
  the exact defect #438 fixed for other codes" (critic_a, NOTABLE)
- *discriminating / split*: "Renumbering hunt SSOT headings violates ADR-021 D5; split avoids
  that cost entirely" (critic_b, NOTABLE)
- *domain-inherent / block-reviewer*: "Would reclassify 35 ledger rows and contradict §6's
  do-not-fix-in-PR instruction" (both critics, CRITICAL on `block-reviewer` — not on chosen
  option)

`scripts/design-aggregate.ts` verdict: **`ready`**, winner `split`, reasons `[]`.

## Component Decomposition

N/A — single-component design. One table edit, one new check module, prose retargeting across
existing references. No new agent or orchestrator boundary.

## Design Principles Validation

| Principle | Verdict | Note |
|-----------|---------|------|
| SRP | ✓ | One code, one semantic rule after split |
| OCP | ✓ | New gate code extends table without renaming consumers |
| DRY | ✓ | Reuses `parseVcodeTableRows`, `vcode-severity-sync` patterns |
| KISS | ✓ | Smallest fix that makes both severities real |
| YAGNI | ✓ | No ledger migration, no hunt heading renames |
| Pattern | ✓ | Mirrors #495 leg-A renumber precedent inverted — add, don't rename |

## Refactoring Impact Analysis

Grep-verified consumers under `src/` (40 `V-PARETO-02` references; dist trees TRANSPARENT via
build):

| Consumer | Classification | Note |
|----------|----------------|------|
| `src/references/blackhole-vcodes.md:42` | DEPRECATION | Row severity WARN + narrowed description; new `V-PARETO-03` row added |
| `src/agents/reviewer.md:138-141` §6 | TRANSPARENT | Already WARN — table catches up |
| `src/references/phase-loop.md:206` | DEPRECATION | Gate cite `V-PARETO-02` → `V-PARETO-03` |
| `src/references/orchestrator-dispatch.md:271` | DEPRECATION | Gate prose retarget |
| `src/references/blackhole-protocol.md` | DEPRECATION | Kaizen gate cite retarget |
| `src/references/review-core.md:39,329` | TRANSPARENT | Discovery findings stay `V-PARETO-02` |
| `src/references/hunt/*.md` (9 SSOT headings) | TRANSPARENT | Headings stay — formula SSOT unchanged |
| `src/references/hunt/filing.md`, `parity.md` | DEPRECATION | Add `V-PARETO-03` gate cross-ref where gate vs label distinguished |
| `src/agents/hunter.md` | DEPRECATION | Filing gate cite retarget |
| `src/references/worker-schemas.md` | DEPRECATION | Gate cite retarget if present |
| `scripts/checks/vcode-severity-sync.check.ts:62` | DEPRECATION | Remove `KNOWN_SEVERITY_EXEMPTIONS` entry |
| `scripts/lib/build/facts.ts` `VCODE_TABLE_ROW_COUNT` | DEPRECATION | +1 row — bump in same PR |
| `scripts/checks/pareto-filing-gate.check.ts` | new file | Mechanical gate-site audit |
| Generated dist trees | TRANSPARENT | `bun run build` |

## Assumption Audit

| Assumption | Status | Note |
|------------|--------|------|
| `V-PARETO-03` is unused in `blackhole-vcodes.md` today | ✓ Validated | grep returns zero prior rows |
| Hunt SSOT headings may keep `V-PARETO-02` for the formula | ✓ Validated | ADR-021 D5 preserved the heading intentionally |
| A grep-based check can audit gate-site cites without live ledger | ✓ Validated | Same pattern as `vcode-severity-sync.check.ts` |
| 35 ledger rows need no reclassification under split | ✓ Validated | They are discovery-shaped NOTE/WARN — remain `V-PARETO-02` |
| Queue Priority sort is orchestrator prose, not yet mechanically checked | ~ Contestable | ADR-022 records sort as `V-PARETO-03` obligation; mechanical check covers filing gate first; sort audit deferred to orchestrator compliance until a second check is warranted |

## Gate

`autonomy.mode: full` (owner turn-4) includes design approvals. `design_autonomy` default is
`true` per ADR-014. `scripts/design-aggregate.ts` computed **`status: ready`**, winner `split`.

### What the owner needs to decide (R-003 executive summary)

**What**: Whether to split `V-PARETO-02` into a WARN discovery label (unchanged behavior, 35
ledger rows untouched) plus a new BLOCK code `V-PARETO-03` for the Pareto filing gate — or demote
the table to WARN without giving the gate a real home.

**Why**: `needs_design: true` at confidence 82 — the overload is a protocol design question, not a
one-line fix. A BLOCK severity that has never fired across 35 uses is documented fiction; `#567`
currently exempts it by name.

**Evidence**: `blackhole-vcodes.md:42` (BLOCK) vs `reviewer.md:140` (WARN); `vcode-severity-sync.check.ts:62` (exemption); ADR-021 D5:139-151 (renumber rejected, fresh code allowed).

**Per-option consequence**:

- **split (recommended)**: +1 table row, +1 check, prose retarget ~12 `src/` files, ADR-022;
  both rules enforceable; `#567` exemption deleted; ADR-021 D5 upheld.
- **warn-only**: cheapest edit but gate stays unenforced unless manually parked elsewhere — repeats #438's "BLOCK without audit" defect on the gate rule.
- **block-reviewer**: incoherent with §6 and 35 ledger rows — rejected.

**Autonomy disposition**: With `autonomy.mode: full`, this design proceeds **`ready`** without a
separate human gate. Implementation plan: `.blackhole/plans/issue-586.md`.
