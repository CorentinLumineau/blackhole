---
type: plan
summary: "Archive deprecated docs to documentation/_archive/ and exclude any _archive/ path from index generation"
status: archived
outcome: implemented
review_trigger: "on issue-close #1396"
created: 2026-11-29
last_updated: 2026-11-29
---
# Plan: one archive terminus, `documentation/_archive/`, excluded from index generation

## Objective
A deprecated doc is archived to `documentation/_archive/<original path under documentation/>` (mercure's terminus, owner comment: none, issue body is binding), and every blackhole walker that excludes archived docs treats any `_archive/` path segment as archived, so an archived doc is never re-indexed as live. The legacy `milestones/_archived/` stays excluded (four existing docs live there; moving them is out of scope, YAGNI).

## Touch-Paths
- `scripts/lib/doc-index-generate.ts` (export one `isArchivedDocPath`, use it inside `isExcludedPath`; update the two comments naming `milestones/_archived/**`)
- `scripts/checks/doc-health.check.ts` (replace `isArchivedMilestone` with the imported shared predicate; update the two comments)
- `scripts/migrate-doc-index-summaries.ts` (drop its third copy of `isExcludedPath`, import the shared one)
- `scripts/lib/doc-index-generate.test.ts`, `scripts/verify.doc-health.test.ts`, `scripts/migrate-doc-index-summaries.test.ts` (add `_archive/` cases next to the existing `milestones/_archived/` ones)
- `src/references/doc-governance.md` (§ Supersede-on-Overwrite archival terminus ~line 91; § generated index exclusion list ~line 204)
- `src/references/artifact-contract.md` (line 26, `milestones/` row: drop "`_archived/` holds curated deprecated docs"; add a `_archive/` row stating the terminus)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (regenerate with `bun run build`; no hand edits)

No owner-gated paths: this repo has no `contributor-contract.json`; no workflow, secret or gate-code path is touched.

## Documentation Impact
`src/references/doc-governance.md` and `src/references/artifact-contract.md` (above); generated copies (`references/`, `rules/doc-governance.mdc`, per-target trees) follow from the build. `documentation/reference/decision-log.md` already uses `reference/_archive/` and is covered by the segment match, no edit. `documentation/audits/mercure-parity-matrix.md` row PM-066 ("not applicable ... exempt") becomes stale for the archive terminus; add it to Touch-Paths only if the implementer finds the row now contradicts the new behavior (flag, one-line edit).

## Codebase Conventions
- `isExcludedPath` is currently copied in `doc-index-generate.ts` and `migrate-doc-index-summaries.ts`, and `isArchivedMilestone` is a third variant in `doc-health.check.ts`; this plan collapses the archive half into ONE exported predicate in `doc-index-generate.ts` (the generator already owns the walk exclusion and `doc-health.check.ts` already imports from it; V-DRY-01, V-INT-02). `decisions/` and `INDEX.md` exclusions stay where they are.
- Match on path segments, not prefix: `relPath.split('/').includes('_archive')` OR `relPath.startsWith('milestones/_archived/')`. Segment match covers both `_archive/…` and mercure's/decision-log's `reference/_archive/…` rotation target.
- Do not copy `DOC_HEALTH_THRESHOLDS`-style numbers; no `facts.ts` change.
- Archival is a moved file with its frontmatter intact; no new frontmatter key.

## Task Steps
1. Tests first. Add cases: `buildDocIndexRows` excludes `_archive/old.md` and `reference/_archive/x.md` (like the existing `milestones/_archived/` test); `findMissingFrontmatter` ignores `_archive/old.md` lacking frontmatter; `computeSummaryMigrationPlan` excludes `_archive/old.md`.
   - **AC**: `bun test scripts/lib/doc-index-generate.test.ts` fails on the new `_archive` case before step 2 and passes after; same for the other two test files (each run as a single file).
2. Add exported `isArchivedDocPath(relPath)` in `doc-index-generate.ts`; use it in `isExcludedPath`; import it in `doc-health.check.ts` (replacing `isArchivedMilestone`) and `migrate-doc-index-summaries.ts` (replacing its local `isExcludedPath` archive half, keeping `INDEX.md`/`decisions/`).
   - **AC**: `grep -rn "milestones/_archived/'" scripts --include=*.ts` outside test files matches exactly once (the predicate); `bun run typecheck` passes.
3. Update `doc-governance.md` archival sentence to "move the file to `documentation/_archive/<original path under documentation/>`" and the generator exclusion list to `decisions/**`, `_archive/**` (any depth), legacy `milestones/_archived/**`, `INDEX.md`; update `artifact-contract.md` row.
   - **AC**: `grep -n "milestones/_archived/\` (preserving" src/references/doc-governance.md` returns nothing; `grep -n "documentation/_archive/" src/references/doc-governance.md` returns the new line. Sweep scope: `src/references/*.md`; exemption: the "legacy `milestones/_archived/**`" exclusion mention.
4. `bun run build` twice, then `bun run verify`.
   - **AC**: `git status --short` shows only Touch-Paths plus generated trees; the second build adds no diff; `bun run verify` exits 0 (quote output).

## Scope notes
Not moving the four docs in `documentation/milestones/_archived/`; `agents/orchestrator.md:107` is correct as is. CI runs the full suite; locally run only the scoped test files above (one at a time).
