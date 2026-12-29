---
type: plan
summary: "[Kaizen] Guard resolveAdrAmendmentTruth against malformed critics and adr_citations in design-aggregate CLI"
status: archived
outcome: implemented
review_trigger: "on issue-close #3638"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3638"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan: Guard `resolveAdrAmendmentTruth` against malformed inputs

## Objective

Prevent the `scripts/design-aggregate.ts` CLI entrypoint from throwing an unhandled `TypeError` (exiting 1 with no JSON output) when `resolveAdrAmendmentTruth` runs before `aggregateDesign` / `validateInput` on malformed `critics`, `primary`, or `adr_citations` shapes. Malformed shapes must pass through `resolveAdrAmendmentTruth` safely so `validateInput` returns exit 0 with fail-safe JSON `{ status: 'blocked', winner: null, reasons: ['malformed-input'], scorer_results: [], detail }`.

## Touch-Paths

- `scripts/design-aggregate.ts` — guard `resolveCitations` (non-array citations, non-plain-object entries, non-string `adr`), `input.primary` (`isPlainObject`), and `input.critics` (`Array.isArray` + per-element `isPlainObject`) in `resolveAdrAmendmentTruth`.
- `scripts/design-aggregate.test.ts` — add DRY regression unit tests on `resolveAdrAmendmentTruth` and CLI subprocess tests covering malformed `critics`, `adr_citations`, and array `primary`.
- `.cursor/scripts/design-aggregate.ts` — build-synced copy (`bun run build`).
- `plugins/blackhole/scripts/design-aggregate.ts` — build-synced copy (`bun run build`).
- `plugins/blackhole-claude/scripts/design-aggregate.ts` — build-synced copy (`bun run build`).
- `documentation/plans/plan-kaizen-design-aggregate-resolveadramendmenttruth-malformed-input.md` — this carried plan.
- `documentation/INDEX.md` — regenerated via `bun run scripts/generate-doc-index.ts`.

## Documentation Impact

No public CLI flags, schemas, or ADRs change. Only this carried plan and its entry in `documentation/INDEX.md` are added.

## Verification

- `bun test scripts/design-aggregate.test.ts` (TDD red verified 13 failures before fix; 58/58 pass after fix)
- `bun run typecheck`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
