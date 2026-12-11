---
type: reference
summary: "Bidirectional V-code parity triage for Mercure-only rules and shared-ID divergences"
status: current
review_trigger: "on release"
created: 2026-12-11
last_updated: 2026-12-11
related:
  - documentation/audits/mercure-parity-matrix.md
  - documentation/audits/mercure-sync.md
  - documentation/decisions/ADR-024-v-pareto-code-split.md
  - .claude/skills/prj-mercure-sync/SKILL.md
---

# Mercure V-Code Parity Triage

Companion triage ledger to `documentation/audits/mercure-vcode-snapshot.json` and
`scripts/checks/vcode-parity.check.ts` (`V-MPARITY-01` blocking local contract, `V-MPARITY-02`
advisory staleness). Tracks all 13 documented shared-ID divergences and explicit triage
dispositions (`adopt`, `adapt`, `equivalent-alias`, or `N/A`) for Mercure-only V-codes.

The snapshot is regenerated from a Mercure clone checked out at a fetched `v*` release tag that is an
ancestor of `origin/main`; any other git checkout is refused, and a non-git root records
`mercure_commit: null`.

## Shared-ID Divergences (13)

Entrenched IDs are documented rather than renumbered per ADR-021 D5 / ADR-024 D4.

| Code | Kind | Severity (Mercure -> Blackhole) | Alias | Rationale / ADR |
|------|------|---------------------------------|-------|-----------------|
| `V-ADA-05` | collision | HIGH -> WARN | — | Mercure checks `AGENTS.md->CLAUDE.md` symlink; Blackhole checks root `AGENTS.md` presence (ADR-021 / ADR-024) |
| `V-DOC-GOV-01` | severity | HIGH -> WARN | — | Deliberate WARN reviewer-judgment audit in Blackhole (ADR-013) |
| `V-UX-04` | severity | HIGH -> WARN | — | Blackhole adopts static landmark/heading/accessible-name subset only (ADR-013) |
| `V-UX-05` | severity | HIGH -> WARN | — | Static diff review lacks BLOCK confidence for data-driven axis configs (ADR-013) |
| `V-SEC-08` | collision | HIGH -> BLOCK | `V-SEC-14` | Mercure destructive non-idempotent op lives in Blackhole as `V-SEC-14`; Blackhole `V-SEC-08` is findings artifact validation (ADR-021 / ADR-024) |
| `V-BRANCH-03` | collision | MEDIUM -> WARN | — | Mercure `feature-branch.N` vs Blackhole `${lane}/issue-N` (ADR-021 / ADR-024) |
| `V-PARETO-02` | collision | MEDIUM -> WARN | — | Mercure gold-plating vs Blackhole improvement discovery label + Priority SSOT (ADR-021 / ADR-024) |
| `V-DRY-03` | semantic | MEDIUM -> WARN | — | Mercure copy-paste with renamed identifiers vs Blackhole repeated magic values (ADR-021 / ADR-024) |
| `V-KISS-02` | collision | MEDIUM -> WARN | — | Mercure over-engineered abstraction vs Blackhole deep nesting >4 levels (ADR-021 / ADR-024) |
| `V-YAGNI-02` | collision | MEDIUM -> WARN | — | Mercure premature abstraction (<3 consumers) vs Blackhole premature optimization (ADR-021 / ADR-024) |
| `V-TEST-05` | collision | MEDIUM -> WARN | `V-TEST-06` | Mercure missing edge-case tests vs Blackhole meaningful assertions (Mercure `V-TEST-06`) (ADR-021 / ADR-024) |
| `V-INT-04` | semantic | MEDIUM -> WARN | — | Mercure missing Codebase Conventions pattern vs Blackhole no third variant (ADR-021 / ADR-024) |
| `V-PARETO-03` | collision | HIGH -> BLOCK | — | Mercure scope creep vs Blackhole Pareto filing gate Priority >= 30 (ADR-024) |

## Applicable Mercure-Only V-Codes Triage (14)

| Code | Mercure Severity | Status | Disposition & Rationale |
|------|------------------|--------|-------------------------|
| `V-SEC-05` | MEDIUM | `adopt` | Security misconfiguration (missing headers, unsafe eval, insecure defaults); directly applicable to reviewer Security Checks |
| `V-API-02` | HIGH | `adopt` | Undocumented breaking API change; pairs with existing `V-API-01` in reviewer Plan Compliance |
| `V-ARCH-01` | HIGH | `adopt` | Approach violation against rejected ADR approach; pairs with ADR checks (PM-013) |
| `V-ARCH-02` | MEDIUM | `adopt` | Isolated element from a rejected ADR approach; pairs with `V-ARCH-01` (PM-013) |
| `V-ASSET-01` | HIGH | `adapt` | Agent-asset path/symbol drift; adapt to Blackhole's multi-harness compiled tree + `verify.ts` checks (PM-032) |
| `V-ASSET-02` | MEDIUM | `adopt` | Accepted ADR referencing non-existent file path; mechanizable via `verify.ts` links check |
| `V-ASSET-03` | MEDIUM | `adapt` | Plan missing Agent-Asset Ripple section when touching public concepts; adapt to Standard-track planner (PM-049) |
| `V-TEST-03` | HIGH | `adapt` | Test coverage below project threshold on changed files; complements `V-TEST-09` baseline regression gate |
| `V-TEST-04` | HIGH | `equivalent-alias` | Disabled/skipped tests without justification; covered by Blackhole `V-TEST-10` (Test Integrity Audit) |
| `V-TEST-06` | MEDIUM | `equivalent-alias` | Weak/truthy test assertions; covered by Blackhole `V-TEST-05` (documented collision) |
| `V-TEST-07` | HIGH | `adapt` | Completion claimed without running tests; adapt into reviewer Verification Evidence audit alongside `V-PROOF-01` |
| `V-TEST-08` | MEDIUM | `adopt` | E2E-dominated suite (>50% of new tests are E2E); applicable to reviewer TDD & Testing Baselines |
| `V-TEST-12` | HIGH | `equivalent-alias` | Observed-artifact proof missing; covered by Blackhole `V-PROOF-01` (`## Proof` PR body audit) |
| `V-ADA-09` | HIGH | `equivalent-alias` | Owner ruling absent or violated in `product-principles.md`; covered by Blackhole `V-RULE-01` |

## Remaining Mercure-Only V-Codes (22)

| Codes | Status | Rationale |
|-------|--------|-----------|
| `V-DOC-02` | `equivalent-alias` | API docs don't match code signatures; covered by Blackhole `V-DOCSYNC-01` |
| `V-UX-01a`, `V-UX-01b`, `V-UX-01c`, `V-UX-01d`, `V-UX-01e` | `equivalent-alias` | Sub-classifications of `V-UX-01`, all folded into Blackhole `V-UX-01` |
| `V-UX-02`, `V-UX-03` | `equivalent-alias` | Live browser visual evidence & overflow; covered by Blackhole `V-VIS-01` / `V-VIS-02` |
| `V-UX-04a`, `V-UX-06` | `N/A` | Colour-only screenshot judgment and light/dark theme browser check; Blackhole UX checks are static-diff scoped |
| `V-BRANCH-04`, `V-GIT-02`, `V-WORKTREE-02`, `V-WORKTREE-03`, `V-STACK-01` | `N/A` | Interactive git/worktree session lifecycle; Blackhole manages worktrees and stacks autonomously via `V-WORKTREE-01` / `V-STACK-02` |
| `V-CHAIN-01`, `V-EXT-01`, `V-EXT-02` | `N/A` | Mercure multi-skill chaining (`AskUserQuestion`) and SKILL.md extension tax; Blackhole uses a fixed agent roster and `V-CONTENTGATE-01..03` |
| `V-DELEG-01`, `V-DELEG-02`, `V-DELEG-03` | `N/A` | Interactive subagent/Workflow delegation contract; Blackhole enforces fixed 5-field worker briefs via `V-BRIEF-01` and `agents.check.ts` |
| `V-CHOICE-01` | `N/A` | Interactive Hard Choice protocol; covered autonomously by Blackhole's planner Design Track and `decision_records[]` |
