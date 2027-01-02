---
type: plan
summary: "Split plans and reviews into generated per-folder indexes (documentation/plans/INDEX.md, documentation/reviews/INDEX.md) to bring documentation/INDEX.md under its 200-row ceiling (#4047)"
status: archived
outcome: implemented
review_trigger: "on issue-close #4047"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: Split plans and reviews into per-folder generated indexes

Issue #4047 (`M21` of `ready-backlog`). `documentation/INDEX.md` grew past 1,180 lines against its 200-row ceiling (~594 plans, ~457 reviews, ~129 other docs). Every row is already derived from frontmatter by `scripts/generate-doc-index.ts`, and a review file per PR is no longer required (owner answer 2026-12-28).

## Changes

1. Amend `documentation/decisions/ADR-031-generate-documentation-index.md` and `documentation/decisions/ADR-055-regenerated-files-exempt-from-stack-overlap.md` in place (`## Post-acceptance amendments`, keeping `status: accepted` and leaving `documentation/decisions/INDEX.md` untouched).
2. Extend `scripts/lib/doc-index-generate.ts` and `scripts/generate-doc-index.ts` to generate and check `documentation/plans/INDEX.md` and `documentation/reviews/INDEX.md` (folder-relative paths) alongside `documentation/INDEX.md` (static pointer rows `plans/INDEX.md` and `reviews/INDEX.md`), staying repo-agnostic for consumers without per-folder index files.
3. Update `scripts/lib/doc-health-index.ts` so `V-DOCHEALTH-01`, `-02`, and `-04` verify every active per-folder index against its own directory alongside root `documentation/INDEX.md`.
4. Add `documentation/plans/INDEX.md` and `documentation/reviews/INDEX.md` to `REGENERATED_PATHS` (`scripts/lib/stack-overlap.ts`) via `GENERATED_DOC_INDEX_PATHS`.
5. Update `scripts/lib/carry-writer.ts`, `scripts/lib/carry-staged-artifacts.ts`, `scripts/lib/staged-promotion-sweep.ts`, `scripts/lib/doc-curate.ts`, `scripts/lib/doc-lifecycle-apply.ts`, and `scripts/lib/roadmap/sync.ts` to route writes to the owning active per-folder index when present, falling back to root `documentation/INDEX.md` in repos without per-folder indexes.
6. Update `src/references/doc-governance.md` and `src/references/merge-conflict-protocol.md`, run `bun run build`, and regenerate all three documentation indexes with `bun run scripts/generate-doc-index.ts --write`.
