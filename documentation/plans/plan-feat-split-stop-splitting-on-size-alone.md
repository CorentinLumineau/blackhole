---
type: plan
summary: "Stop splitting issues on size alone: split only on separately-revertable concerns (issue #1792)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1792"
created: 2026-12-03
last_updated: 2026-12-03
---
# Plan: stop splitting on size alone (issue #1792)

## Objective

Size alone no longer sets `needs_split`. The campaign splits an issue only when it holds two or more separately-revertable concerns (a part one could revert alone while the rest stays correct). Slice S7 of #1679, depends on #1788.

## Touch-Paths

- `src/references/issue-splitting.md`
- `src/references/epic-orchestration.md`
- `src/references/phase-handle.md` (two one-line size-to-epic routes)
- `src/agents/router.md`
- `scripts/pr-sizing-docs-contract.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Codebase Conventions

- Doc-contract tests in `scripts/pr-sizing-docs-contract.test.ts` read reference prose through the file's `ref()` and `section()` helpers; reuse them, add no new reader (`V-INT-02`).
- Router classification sections state a rule once and cite `queue-dag.md` § `route` object for the confidence gate rather than restating it (`V-DRY-01`).
- Build outputs are regenerated with `bun run build`, never hand-edited.

## Task Steps

1. Red first: replace the two `test.todo` entries (revert-unit rule, router answers `needs_split`) with doc-contract tests against today's prose.
2. `issue-splitting.md`: add a `## Revert-unit rule`, state that size alone never splits, drop the size, LOC and duration triggers, add a "Not triggers" line and a "one large concern" do-not-split case.
3. `epic-orchestration.md`: epic detection fires only on the `epic` label or separately-revertable concerns.
4. `router.md`: add `### needs_split classification` (single-concern `size:xl` is `false`, mixed revertable concerns `true`).
5. `phase-handle.md`: remove the two size-to-epic routes for consistency.
6. Regenerate build output.

## Acceptance Criteria

- **AC1**: `issue-splitting.md` contains `separately-revertable` and matches `/size alone/i`; its `## Split triggers` section no longer matches `~400|>1 day|would be huge`. Verified by the new doc-contract tests in CI.
- **AC2**: the `## 1. Detect epic` section of `epic-orchestration.md` has no `Labelled \`size:l\``, no `~400 LOC` or "too big for one comfortable review", and contains `separately-revertable`.
- **AC3**: the router `### needs_split classification` section contains `separately-revertable`, states a `size:xl` single concern is `false`, and names size label and LOC as non-grounds.
- **AC4**: `phase-handle.md` matches neither `Epic-shaped / size:l/xl` nor `` `size:l` / `size:xl` / epic-shaped ``.
- **AC5**: the two `test.todo` entries for revert-unit and `needs_split` are gone from `scripts/pr-sizing-docs-contract.test.ts`; CI is green on the pushed head.

## Documentation Impact

None beyond the edited reference docs: they are the documentation of this behavior.

## Reuse Check

Reusing the `section()` helper in `scripts/pr-sizing-docs-contract.test.ts`.
