---
type: plan
summary: "test(design-aggregate): pin adr_citations: null and non-array critics as fail-safe blocked"
status: archived
outcome: implemented
review_trigger: "on issue-close #4076"
created: 2026-12-30
last_updated: 2026-12-30
issue: "#4076"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan #4076 — Pin `adr_citations: null` and Non-Array `critics` as Fail-Safe Blocked in `design-aggregate`

## Problem & Objective

During independent review of PR #4018, two fail-closed guards in `scripts/design-aggregate.ts` were found without regression tests or companion reference documentation:

- `scripts/design-aggregate.ts` (`resolveCitations` / `validateInput`): an explicit `adr_citations: null` on `primary` or a critic fails closed with `status: "blocked"` and `reasons: ["malformed-input"]`, rather than normalizing to absent (`ready`).
- `scripts/design-aggregate.ts` (`resolveAdrAmendmentTruth` / `validateInput`): a non-array `critics` value passes through without throwing and produces the same fail-safe `blocked` / `malformed-input` output.

Pin both behaviours with unit and CLI tests in `scripts/design-aggregate.test.ts` and document them in `src/references/worker-schemas.md` (with mirrors rebuilt via `bun run build`).

## Scope

- Add a unit test in `scripts/design-aggregate.test.ts` asserting `aggregateDesign` rejects explicit `adr_citations: null` on `primary` and on a critic with `status: "blocked"` and `reasons: ["malformed-input"]`.
- Extend `MALFORMED_RESOLVE_CASES` in `scripts/design-aggregate.test.ts` with `primary.adr_citations: null`, first-critic `adr_citations: null`, and second-critic `adr_citations: null` so both `resolveAdrAmendmentTruth` + `aggregateDesign` and the CLI entrypoint are covered.
- Add `NON_ARRAY_CRITICS_CASES` (`object`, `string`, `number`, `boolean`, `null`) in `scripts/design-aggregate.test.ts` verifying `resolveAdrAmendmentTruth` passes non-array `critics` through without throwing and `aggregateDesign` returns fail-safe `blocked` / `malformed-input` (`got non-array`).
- Document the fail-closed `adr_citations: null` / non-array and non-array `critics` behaviour in `src/references/worker-schemas.md` (§ Design Track Critic and § Design aggregate) and rebuild generated mirrors via `bun run build`.
- Stage and carry this plan into `documentation/plans/` and update `documentation/INDEX.md`.

## Touch-Paths

- `scripts/design-aggregate.test.ts`
- `src/references/worker-schemas.md`
- `.agents/build/skills/blackhole/references/worker-schemas.md` (build-synced copy via `bun run build`)
- `.claude/skills/blackhole/references/worker-schemas.md` (build-synced copy via `bun run build`)
- `.cursor/skills/blackhole/references/worker-schemas.md` (build-synced copy via `bun run build`)
- `plugins/blackhole/skills/blackhole/references/worker-schemas.md` (build-synced copy via `bun run build`)
- `plugins/blackhole-claude/skills/blackhole/references/worker-schemas.md` (build-synced copy via `bun run build`)
- `references/worker-schemas.md` (build-synced copy via `bun run build`)
- `skills/blackhole/references/worker-schemas.md` (build-synced copy via `bun run build`)
- `documentation/plans/plan-test-design-aggregate-pin-adr-citations-null-and-non-array-critics-as-fail-safe.md`
- `documentation/INDEX.md`

## Acceptance Criteria

- A test in `scripts/design-aggregate.test.ts` asserts `adr_citations: null` (primary and critic) yields `blocked` with reason `malformed-input`.
- A test asserts a non-array `critics` value yields the same fail-safe blocked JSON without throwing.
- The fail-closed behaviour is stated in `src/references/worker-schemas.md` where `adr_citations` and `design-aggregate` are described, and all mirrors are rebuilt cleanly.

## Documentation Impact

`docs_governance.enabled` is `true`. Updates `src/references/worker-schemas.md` (and its build-synced mirrors) to document the fail-closed `adr_citations: null` and non-array `critics` behaviour, carries this plan into `documentation/plans/`, and updates `documentation/INDEX.md`.

## Verification

- `bun test scripts/design-aggregate.test.ts`
- `bun run build`
- `bun run scripts/generate-doc-index.ts --check`
- `bun run scripts/route-artifacts.ts --campaign-dir <campaign-dir> --issue 4076 --phase pr --diff-file <path> --base-ref origin/main`
