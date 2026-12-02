---
type: plan
summary: "Slice S2 of #1688: implementer refuses unapproved dispatch and validate-worker-json re-evaluates dispatchVerdict"
status: archived
outcome: implemented
review_trigger: "on issue-close #1705"
created: 2026-12-01
last_updated: 2026-12-01
related:
  - documentation/decisions/ADR-069-route-flags-are-binding-at-dispatch.md
---

# Plan - Issue #1705 (Slice S2 of #1688)

## Objective
Make dispatch refusals tamper-evident across the worker boundary: `implementer` runs `route-artifacts.ts --phase dispatch` first and returns `status: blocked` with `escalation_trigger: dispatch_refused` on non-zero exit, and `validate-worker-json.ts` (when given `--campaign-dir <abs>` and `--issue <N>`) independently re-evaluates `dispatchVerdict` on `implementer` `complete` returns.

## Touch-Paths
- `src/agents/implementer.md`
- `src/references/implementer-schemas.md`
- `src/references/orchestrator-runtime.md`
- `scripts/validate-worker-json.ts`
- `scripts/lib/worker-json/validators/implementer.ts`
- `scripts/lib/worker-json/validate.ts`
- `scripts/lib/worker-json/constants.ts`
- `scripts/validate-worker-json.test.ts`
- `scripts/lib/worker-json/dispatch-reverify.test.ts`
- Built plugin outputs regenerated via `bun run build`
- `documentation/plans/plan-implementer-refuse-dispatch-reverify.md`
- `documentation/INDEX.md`

## Approach
1. Add `'dispatch_refused'` to `ESCALATION_TRIGGERS` in `scripts/lib/worker-json/constants.ts` (reused by `validators/implementer.ts`).
2. Add optional `--campaign-dir <abs>` and `--issue <N>` flags to `scripts/validate-worker-json.ts`. When both are supplied on an `implementer` payload with `status === "complete"` (or `pr_number` present), re-evaluate `dispatchVerdict` from `scripts/lib/route-artifacts.ts` + `conceptApprovalsFor`; exit 1 naming `V-AUTO-03` on refusal. `status === "blocked"` exits 0 either way. Absent flags keep existing behavior unchanged.
3. Update `src/agents/implementer.md`, `src/references/implementer-schemas.md`, and `src/references/orchestrator-runtime.md` (preserving all `V-WRITE-01` markers).
4. Add `scripts/lib/worker-json/dispatch-reverify.test.ts` including a `needs_design` refusal-path test and verify it fails when `dispatchVerdict`'s approval clause is temporarily removed.
