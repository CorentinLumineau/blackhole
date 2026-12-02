---
type: plan
summary: "Slice S1 of #1688: make route-artifacts a fail-closed, unwaivable dispatch verdict enforcing park flags, investigator outputs, and recorded owner concept approval keyed by issue and body_hash (ADR-069)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1704"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/decisions/ADR-069-route-flags-are-binding-at-dispatch.md
---

# Plan - Issue #1704 (Slice S1 of #1688)

## Objective
Make `scripts/route-artifacts.ts` and `scripts/lib/route-artifacts.ts` an unwaivable, fail-closed dispatch verdict (`dispatchVerdict`) enforcing park rules (`needs_clarification`, `needs_split`), investigator outputs (`needs_research`, `needs_investigation`, `needs_analysis`), and recorded owner concept approval (`needs_design`, `needs_brainstorm`) keyed by `(issue, route.body_hash)`.

## Touch-Paths
- `scripts/route-artifacts.ts`, `scripts/lib/route-artifacts.ts`, `scripts/route-artifacts.test.ts`, `scripts/lib/route-artifacts.test.ts`
- `scripts/lib/concept-approval.ts`, `scripts/lib/concept-approval.test.ts`
- `scripts/campaign-record.ts`, `scripts/lib/campaign-status/record.ts`, `scripts/lib/campaign-status/types.ts`
- `src/references/phase-implement.md`, `src/references/claude-code-native.md`, `src/references/orchestrator-dispatch.md`, `src/references/decision-parking.md`, `src/references/blackhole-vcodes.md`
- `documentation/decisions/ADR-069-route-flags-are-binding-at-dispatch.md`, `documentation/decisions/INDEX.md`, durable plan, `documentation/INDEX.md`
- generated dist trees via `bun run build`

## Task Breakdown
1. **S1.0 Baseline**: Quote `bun test scripts/route-artifacts.test.ts scripts/lib/route-artifacts.test.ts`.
2. **S1.1-S1.2 `dispatchVerdict`**: Distinct reason lines for missing route, `needs_clarification`, `needs_split`, missing investigator notes, and plain-issue pass.
3. **S1.3 Close fail-open path**: Run route-flag refusals even when `docs_governance.enabled` is false; keep only manifest checks behind `docs_governance`.
4. **S1.4-S1.5 Concept approval reader & writer**: `conceptApprovalsFor` in `scripts/lib/concept-approval.ts`; `campaign-record.ts resolve` records `concept_approval: {issue, body_hash}` on `concept-approval` decisions (one approval covers both `needs_design` and `needs_brainstorm`, invalidated only by `body_hash` change).
5. **S1.6-S1.7 Prose, carry, build & verify**: Update docs, carry ADR-069 and plan, run `bun run build` twice (zero diff on 2nd run) and `bun run verify`.
