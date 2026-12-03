---
type: plan
summary: "Use the resolved archive rule in the root-index generator, carry step and roadmap sync (#1402 slice 2)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1803"
created: 2026-12-03
last_updated: 2026-12-03
---
# Issue 1803: use the resolved archive rule in index generator, carry step and roadmap sync

## Objective

Slice 2 of #1402 (follow-up to PR #1745, finding F-01024): the root-index generator CLI, the carry step and the roadmap sync pass `resolveDocContract(root).contract.archive` to the archive predicate instead of the bundled default, as ADR-077 decision 4 requires. Implemented in PR #1838. Track: quick (route plan_mode quick, task_type refactor).

## Touch-Paths

- scripts/generate-doc-index.ts
- scripts/lib/carry-staged-artifacts.ts
- scripts/lib/roadmap/sync.ts
- scripts/lib/roadmap/sync.test.ts
- src/references/doc-governance.md (plus all generated dist trees per `scripts/lib/build/targets.ts`)

## Documentation Impact

`src/references/doc-governance.md` § Doc Contract: the sentence listing which callers still use the bundled default now says the root-index generator, carry step and roadmap sync resolve the campaign's contract; the lifecycle sweep and health signal still use the bundled default.

## Task Steps

1. `scripts/generate-doc-index.ts`: resolve `ARCHIVE_RULE` once and pass it to `renderRootIndexFile`, `buildDocIndexRows` and `renderFullIndexFile`.
2. `scripts/lib/carry-staged-artifacts.ts`: resolve `archiveRule` from `repoRoot` and pass it to `rootIndexRowFor` and `renderRootIndexFile`.
3. `scripts/lib/roadmap/sync.ts`: pass the resolved archive rule to `rootIndexRowFor`.
4. `scripts/lib/roadmap/sync.test.ts`: add a case where a roadmap under the consumer contract's archive segment gets no index row.
5. `src/references/doc-governance.md`: update the archive-predicate caller sentence.

## Acceptance Criteria

1. **AC**: the three callers pass `resolveDocContract(<root>).contract.archive` to the archive-aware generator functions. Verify: grep shows `resolveDocContract` in the three scripts.
2. **AC**: with a consumer `documentation/schema/doc-contract.json` declaring archive segment `old`, `roadmap.path: documentation/old/roadmap.md` is written but the root index is unchanged (`index: 'none'`). Verify: the new sync.test.ts case passes in CI.
3. **AC**: `src/references/doc-governance.md` no longer lists the generator, carry step or roadmap sync among bundled-default callers. Verify: grep of the sentence.
4. **AC**: generated build trees match the source. Verify: CI build-drift check green.

## Codebase Conventions

- `scripts/lib/doc-contract.ts` `resolveDocContract` is the single resolver (V-INT-02); no new resolver.
- `rootIndexRowFor`, `renderRootIndexFile`, `buildDocIndexRows`, `renderFullIndexFile` already accept an optional archive rule (slice 1).
- Edit `src/**` and regenerate dist trees; do not hand-edit them. CI verifies; no local full suite.
- Out of scope: lifecycle sweep and health signal still use the bundled default.
